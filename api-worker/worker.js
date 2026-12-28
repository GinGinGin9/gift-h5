/**
 * 互换礼物抽签 · Cloudflare Workers 版
 *
 * - 静态页面由 Workers Assets 托管（public/ 目录）
 * - 所有 /api/* 请求交给一个全局 Durable Object（GiftRoom）串行处理，状态存进 DO 的 SQLite 存储
 * - 配对结果只存在 DO 里，未揭晓前任何接口都不会下发
 */

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const MAX_BODY = 64 * 1024
const DEFAULT_MIN_DELAY = 60 * 1000

class Fail extends Error {
  constructor(message, code) {
    super(message)
    this.code = code || 'FAIL'
  }
}

function fail(message, code) {
  throw new Fail(message, code)
}

function ok(data) {
  return { ok: true, data: data === undefined ? null : data }
}

function sendJson(status, payload) {
  const body = JSON.stringify(payload)
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  })
}

function clean(value, max) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function cleanCode(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6)
}

function newId() {
  const buf = new Uint8Array(8)
  crypto.getRandomValues(buf)
  let s = ''
  for (let i = 0; i < buf.length; i++) s += buf[i].toString(16).padStart(2, '0')
  return s
}

/* ------------------------------ 抽签算法 ------------------------------ */

function randInt(max) {
  // 拒绝采样，避免取模偏差
  const limit = Math.floor(0x100000000 / max) * max
  const buf = new Uint32Array(1)
  for (;;) {
    crypto.getRandomValues(buf)
    if (buf[0] < limit) return buf[0] % max
  }
}

function shuffle(arr) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(i + 1)
    const t = a[i]
    a[i] = a[j]
    a[j] = t
  }
  return a
}

function singleCycle(ids) {
  const n = ids.length
  const a = ids.slice()
  for (let i = n - 1; i > 0; i--) {
    const j = randInt(i)
    const t = a[i]
    a[i] = a[j]
    a[j] = t
  }
  return ids.map((id, i) => ({ from: id, to: a[i] }))
}

function derangement(ids) {
  const n = ids.length
  if (n < 2) fail('至少要有 2 个人才能抽签')
  if (n === 2) {
    return [
      { from: ids[0], to: ids[1] },
      { from: ids[1], to: ids[0] }
    ]
  }
  for (let attempt = 0; attempt < 2000; attempt++) {
    const p = shuffle(ids)
    let hasFixed = false
    for (let i = 0; i < n; i++) {
      if (p[i] === ids[i]) {
        hasFixed = true
        break
      }
    }
    if (!hasFixed) return ids.map((id, i) => ({ from: id, to: p[i] }))
  }
  return singleCycle(ids)
}

function buildPairs(ids, avoidMutual) {
  const list = Array.from(new Set(ids))
  if (list.length !== ids.length) fail('参与者数据异常（存在重复）')
  if (list.length < 2) fail('至少要有 2 个人才能抽签')
  if (avoidMutual && list.length >= 3) return singleCycle(list)
  return derangement(list)
}

/* ------------------------------ 业务逻辑（纯函数，操作传入的 db 对象） ------------------------------ */

function genCode(db) {
  for (let i = 0; i < 50; i++) {
    let code = ''
    for (let k = 0; k < 6; k++) code += CODE_CHARS[randInt(CODE_CHARS.length)]
    if (!db.rooms[code]) return code
  }
  fail('生成房间码失败，请重试')
}

function mustRoom(db, rawCode) {
  const code = cleanCode(rawCode)
  const room = code && db.rooms[code]
  if (!room) fail('房间不存在，检查一下房间码', 'NO_ROOM')
  return room
}

function createRoom(db, payload, uid, minDelay) {
  const name = clean(payload.name, 20)
  const meaning = clean(payload.meaning, 120)
  const roomName = clean(payload.roomName, 30) || '互换礼物'
  const revealAt = Number(payload.revealAt)
  const avoidMutual = !!payload.avoidMutual
  const nowMs = Date.now()

  if (!name) fail('请填写你的名字')
  if (!meaning) fail('请填写礼物的寓意')
  if (!Number.isFinite(revealAt)) fail('揭晓时间不正确')
  if (revealAt < nowMs + minDelay) fail('揭晓时间至少要晚于现在 1 分钟')

  const code = genCode(db)
  db.rooms[code] = {
    code,
    name: roomName,
    creatorUid: uid,
    creatorName: name,
    revealAt,
    revealed: false,
    drawn: false,
    avoidMutual,
    createdAt: nowMs,
    drawnAt: 0,
    revealedAt: 0,
    members: [{ id: newId(), uid, name, meaning, isCreator: true, joinedAt: nowMs }],
    pairs: null
  }
  return { data: { code }, dirty: true }
}

function joinRoom(db, payload, uid) {
  const room = mustRoom(db, payload.code)
  if (room.drawn) fail('发起人已经开始抽签，不能加入了', 'LOCKED')

  const name = clean(payload.name, 20)
  const meaning = clean(payload.meaning, 120)
  if (!name) fail('请填写你的名字')
  if (!meaning) fail('请填写礼物的寓意')

  const dup = room.members.find((m) => m.uid !== uid && m.name === name)
  if (dup) fail('这个名字已经被用了，换一个吧', 'DUP_NAME')

  const mine = room.members.find((m) => m.uid === uid)
  if (mine) {
    mine.name = name
    mine.meaning = meaning
  } else {
    room.members.push({
      id: newId(),
      uid,
      name,
      meaning,
      isCreator: room.creatorUid === uid,
      joinedAt: Date.now()
    })
  }
  return { data: { code: room.code }, dirty: true }
}

function roomPayload(room, uid) {
  const nowMs = Date.now()
  let dirty = false

  // 到点自动揭晓：任何人查一次房间就触发
  if (room.drawn && !room.revealed && nowMs >= room.revealAt) {
    room.revealed = true
    room.revealedAt = nowMs
    dirty = true
  }

  const me = room.members.find((m) => m.uid === uid) || null
  let result = null
  if (room.revealed && me && room.pairs) {
    const byUid = {}
    room.members.forEach((m) => {
      byUid[m.uid] = m
    })
    const out = room.pairs.find((p) => p.from === uid)
    const inc = room.pairs.find((p) => p.to === uid)
    const toM = out ? byUid[out.to] : null
    const fromM = inc ? byUid[inc.from] : null
    result = {
      toName: toM ? toM.name : '？',
      toMeaning: me.meaning,
      fromName: fromM ? fromM.name : '？',
      fromMeaning: fromM ? fromM.meaning : ''
    }
  }

  return {
    dirty,
    data: {
      room: {
        code: room.code,
        name: room.name || '互换礼物',
        revealAt: room.revealAt,
        revealed: !!room.revealed,
        drawn: !!room.drawn,
        avoidMutual: !!room.avoidMutual,
        creatorName: room.creatorName,
        isCreator: room.creatorUid === uid
      },
      me: me ? { id: me.id, name: me.name, meaning: me.meaning } : null,
      members: room.members.map((m) => ({
        id: m.id,
        name: m.name,
        meaning: m.meaning,
        isCreator: !!m.isCreator,
        isSelf: m.uid === uid
      })),
      result,
      serverNow: nowMs
    }
  }
}

function drawRoom(db, payload, uid) {
  const room = mustRoom(db, payload.code)
  if (room.creatorUid !== uid) fail('只有发起人可以抽签', 'FORBIDDEN')
  if (room.drawn) fail('已经抽过签了')
  if (room.members.length < 2) fail('至少要有 2 个人才能抽签')

  room.pairs = buildPairs(
    room.members.map((m) => m.uid),
    !!room.avoidMutual
  )
  room.drawn = true
  room.drawnAt = Date.now()
  return { data: { drawn: true }, dirty: true }
}

function revealRoom(db, payload, uid) {
  const room = mustRoom(db, payload.code)
  if (room.creatorUid !== uid) fail('只有发起人可以提前揭晓', 'FORBIDDEN')
  if (!room.drawn) fail('还没有抽签，抽完签才能揭晓')
  if (room.revealed) return { data: { revealed: true }, dirty: false }
  room.revealed = true
  room.revealedAt = Date.now()
  return { data: { revealed: true }, dirty: true }
}

function updateReveal(db, payload, uid) {
  const room = mustRoom(db, payload.code)
  if (room.creatorUid !== uid) fail('只有发起人可以修改揭晓时间', 'FORBIDDEN')
  if (room.revealed) fail('已经揭晓了')
  const revealAt = Number(payload.revealAt)
  if (!Number.isFinite(revealAt)) fail('揭晓时间不正确')
  if (revealAt < Date.now() + 10 * 1000) fail('揭晓时间要晚于现在')
  room.revealAt = revealAt
  return { data: { revealAt }, dirty: true }
}

function removeMember(db, payload, uid) {
  const room = mustRoom(db, payload.code)
  if (room.creatorUid !== uid) fail('只有发起人可以移除成员', 'FORBIDDEN')
  if (room.drawn) fail('已经抽签了，不能再改成员')
  const idx = room.members.findIndex((m) => m.id === payload.memberId)
  if (idx < 0) fail('成员不存在')
  if (room.members[idx].uid === room.creatorUid) fail('不能移除发起人')
  room.members.splice(idx, 1)
  return { data: { removed: 1 }, dirty: true }
}

function leaveRoom(db, payload, uid) {
  const room = mustRoom(db, payload.code)
  if (room.creatorUid === uid) fail('发起人不能退出房间')
  if (room.drawn) fail('已经抽签了，不能退出')
  const idx = room.members.findIndex((m) => m.uid === uid)
  if (idx >= 0) room.members.splice(idx, 1)
  return { data: { left: true }, dirty: true }
}

const POST_ROUTES = {
  create: createRoom,
  join: joinRoom,
  draw: drawRoom,
  reveal: revealRoom,
  time: updateReveal,
  remove: removeMember,
  leave: leaveRoom
}

/* ------------------------------ Worker 入口 ------------------------------ */

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (!url.pathname.startsWith('/api/')) {
      return new Response('Not Found', { status: 404 })
    }

    // 所有 API 交给同一个 Durable Object，天然串行、强一致
    const stub = env.GIFT.get(env.GIFT.idFromName('global'))
    return stub.fetch(request)
  }
}

export class GiftRoom {
  constructor(ctx, env) {
    this.ctx = ctx
    this.env = env
  }

  async loadDb() {
    const stored = await this.ctx.storage.get('db')
    if (stored && stored.rooms) return stored
    return { rooms: {} }
  }

  async saveDb(db) {
    await this.ctx.storage.put('db', db)
  }

  async fetch(request) {
    const url = new URL(request.url)
    const minDelay = Number(this.env.MIN_REVEAL_MS || DEFAULT_MIN_DELAY)

    try {
      if (url.pathname === '/api/ping') {
        return sendJson(200, ok({ serverNow: Date.now(), urls: [] }))
      }

      const uid = String(request.headers.get('x-uid') || '')
        .trim()
        .slice(0, 80)
      if (!uid) fail('没有拿到设备标识，刷新页面试试', 'NO_UID')

      const db = await this.loadDb()

      if (request.method === 'GET' && url.pathname === '/api/room') {
        const room = mustRoom(db, url.searchParams.get('code'))
        const out = roomPayload(room, uid)
        if (out.dirty) await this.saveDb(db)
        return sendJson(200, ok(out.data))
      }

      if (request.method !== 'POST') fail('请求方式不对', 'BAD_METHOD')

      const action = url.pathname.replace(/^\/api\//, '')
      const fn = POST_ROUTES[action]
      if (!fn) fail('未知操作', 'BAD_ACTION')

      let payload = {}
      const text = await request.text()
      if (text) {
        if (text.length > MAX_BODY) fail('请求太大', 'TOO_LARGE')
        try {
          const parsed = JSON.parse(text)
          if (parsed && typeof parsed === 'object') payload = parsed
        } catch (e) {
          fail('请求格式不对', 'BAD_JSON')
        }
      }
      if (action === 'create') {
        const out = createRoom(db, payload, uid, minDelay)
        if (out.dirty) await this.saveDb(db)
        return sendJson(200, ok(out.data))
      }

      const out = fn(db, payload, uid)
      if (out.dirty) await this.saveDb(db)
      return sendJson(200, ok(out.data))
    } catch (err) {
      if (err instanceof Fail) return sendJson(200, { ok: false, error: err.message, code: err.code })
      return sendJson(500, { ok: false, error: '服务开小差了，请稍后再试', code: 'INTERNAL' })
    }
  }
}
