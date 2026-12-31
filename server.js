'use strict'

/**
 * 互换礼物抽签 · H5 版服务端（零依赖，只需 Node.js 18+）
 *
 * 设计要点：
 * - 配对结果存在服务端 data/db.json，未揭晓前任何接口都不会下发
 * - 身份 = 浏览器本地随机 uid（请求头 X-UID），发起人权限由服务端校验
 * - 揭晓时间用服务端时间判断；到点后任意一次查询都会自动把 revealed 置为 true
 */

const http = require('http')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')

const { buildPairs } = require('./lib/draw')

const PUBLIC_DIR = path.join(__dirname, 'public')
const DATA_FILE = path.join(__dirname, 'data', 'db.json')
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const MAX_BODY = 64 * 1024
const DEFAULT_PORT = 8787

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
}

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

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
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
  return crypto.randomBytes(8).toString('hex')
}

function createApp(opts) {
  opts = opts || {}
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const dataFile = opts.dataFile || DATA_FILE

  let db = loadDb()

  function loadDb() {
    try {
      const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.rooms) return parsed
    } catch (e) {
      // 首次启动或文件损坏：从空库开始
    }
    return { rooms: {} }
  }

  function saveDb() {
    try {
      fs.mkdirSync(path.dirname(dataFile), { recursive: true })
      const tmp = dataFile + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(db))
      fs.renameSync(tmp, dataFile)
    } catch (e) {
      console.error('[gift-h5] 写入数据失败：', e.message)
    }
  }

  function genCode() {
    for (let i = 0; i < 50; i++) {
      let code = ''
      for (let k = 0; k < 6; k++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]
      if (!db.rooms[code]) return code
    }
    fail('生成房间码失败，请重试')
  }

  function mustRoom(rawCode) {
    const code = cleanCode(rawCode)
    const room = code && db.rooms[code]
    if (!room) fail('房间不存在，检查一下房间码', 'NO_ROOM')
    return room
  }

  /* ------------------------------ 业务逻辑 ------------------------------ */

  function createRoom(payload, uid) {
    // 先只建房间（名称 + 发起人），名字 / 礼物寓意 / 揭晓时间都进房间之后再填
    const roomName = clean(payload.roomName, 30) || '互换礼物'
    const nowMs = now()
    const code = genCode()
    db.rooms[code] = {
      code,
      name: roomName,
      creatorUid: uid,
      creatorName: '',
      revealAt: 0,
      revealed: false,
      drawn: false,
      avoidMutual: false,
      createdAt: nowMs,
      drawnAt: 0,
      revealedAt: 0,
      members: [],
      pairs: null
    }
    saveDb()
    return { code }
  }

  function joinRoom(payload, uid) {
    const room = mustRoom(payload.code)
    if (room.drawn) fail('发起人已经开始抽签，不能加入了', 'LOCKED')

    const name = clean(payload.name, 20)
    const meaning = clean(payload.meaning, 120)
    if (!name) fail('请填写你的名字')
    if (!meaning) fail('请填写礼物的寓意')

    const mine = memberOf(room, uid)
    const dup = room.members.find((m) => m !== mine && m.name === name)
    if (dup) fail('这个名字已经被用了，换一个吧', 'DUP_NAME')

    if (mine) {
      mine.name = name
      mine.meaning = meaning
    } else {
      room.members.push({
        id: newId(),
        uid,
        uids: [uid],
        claimCode: genClaimCode(room),
        name,
        meaning,
        isCreator: room.creatorUid === uid,
        joinedAt: now()
      })
    }
    const cm = room.members.find((m) => m.isCreator)
    if (cm) room.creatorName = cm.name
    else if (room.creatorUid === uid) room.creatorName = name
    saveDb()
    return { code: room.code }
  }

  // 一个成员可以绑定多台设备（uids）；老数据只有 uid 字段
  function memberUids(m) {
    if (Array.isArray(m.uids)) return m.uids
    return m.uid ? [m.uid] : []
  }

  function memberOf(room, uid) {
    return room.members.find((m) => memberUids(m).indexOf(uid) !== -1) || null
  }

  function isCreator(room, uid) {
    const c = room.members.find((m) => m.isCreator)
    if (c) return memberUids(c).indexOf(uid) !== -1
    return room.creatorUid === uid
  }

  function genClaimCode(room) {
    const used = room.members.map((m) => m.claimCode || '')
    for (let i = 0; i < 50; i++) {
      let cc = ''
      for (let k = 0; k < 6; k++) cc += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]
      if (used.indexOf(cc) === -1) return cc
    }
    fail('生成身份码失败，请重试')
  }

  function getRoom(rawCode, uid) {
    const room = mustRoom(rawCode)
    return roomPayload(room, uid)
  }

  function roomPayload(room, uid) {
    const nowMs = now()

    // 到点自动揭晓：任何人查一次房间就触发
    if (room.drawn && !room.revealed && nowMs >= room.revealAt) {
      room.revealed = true
      room.revealedAt = nowMs
      saveDb()
    }

    // 老数据补全：多设备绑定 + 身份码
    room.members.forEach((m) => {
      if (!Array.isArray(m.uids)) {
        m.uids = memberUids(m)
        dirty = true
      }
      if (!m.claimCode) {
        m.claimCode = genClaimCode(room)
        dirty = true
      }
    })

    const me = memberOf(room, uid)
    let result = null
    if (room.revealed && me && room.pairs) {
      const byUid = {}
      room.members.forEach((m) => {
        memberUids(m).forEach((u) => {
          byUid[u] = m
        })
        if (m.uid) byUid[m.uid] = m
      })
      const myKeys = memberUids(me).concat(me.uid ? [me.uid] : [])
      const out = room.pairs.find((p) => myKeys.indexOf(p.from) !== -1)
      const inc = room.pairs.find((p) => myKeys.indexOf(p.to) !== -1)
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
      room: {
        code: room.code,
        name: room.name || '互换礼物',
        revealAt: room.revealAt,
        revealed: !!room.revealed,
        drawn: !!room.drawn,
        avoidMutual: !!room.avoidMutual,
        creatorName: room.creatorName || '发起人',
        isCreator: isCreator(room, uid)
      },
      me: me ? { id: me.id, name: me.name, meaning: me.meaning, claimCode: me.claimCode } : null,
      members: room.members.map((m) => ({
        id: m.id,
        name: m.name,
        meaning: m.meaning,
        isCreator: !!m.isCreator,
        isSelf: me === m
      })),
      result,
      serverNow: nowMs
    }
  }

  function draw(payload, uid) {
    const room = mustRoom(payload.code)
    if (!isCreator(room, uid)) fail('只有发起人可以抽签', 'FORBIDDEN')
    if (room.drawn) fail('已经抽过签了')
    if (!room.revealAt) fail('先定好揭晓时间，再开始抽签')
    if (room.members.length < 2) fail('至少要有 2 个人才能抽签')

    room.pairs = buildPairs(
      room.members.map((m) => m.uid),
      !!room.avoidMutual
    )
    room.drawn = true
    room.drawnAt = now()
    saveDb()
    return { drawn: true }
  }

  function revealNow(payload, uid) {
    const room = mustRoom(payload.code)
    if (!isCreator(room, uid)) fail('只有发起人可以提前揭晓', 'FORBIDDEN')
    if (!room.drawn) fail('还没有抽签，抽完签才能揭晓')
    if (room.revealed) return { revealed: true }
    room.revealed = true
    room.revealedAt = now()
    saveDb()
    return { revealed: true }
  }

  function updateSettings(payload, uid) {
    const room = mustRoom(payload.code)
    if (!isCreator(room, uid)) fail('只有发起人可以修改设置', 'FORBIDDEN')
    if (room.revealed) fail('已经揭晓了')

    let changed = false
    if (payload.revealAt !== undefined && payload.revealAt !== null) {
      const revealAt = Number(payload.revealAt)
      if (!Number.isFinite(revealAt) || revealAt <= 0) fail('揭晓时间不正确')
      if (revealAt < now() + 10 * 1000) fail('揭晓时间要晚于现在')
      room.revealAt = revealAt
      changed = true
    }
    if (typeof payload.avoidMutual === 'boolean') {
      if (room.drawn) fail('已经抽签了，不能再改这个设置')
      room.avoidMutual = payload.avoidMutual
      changed = true
    }
    if (!changed) fail('没有要修改的内容')
    saveDb()
    return { revealAt: room.revealAt, avoidMutual: !!room.avoidMutual }
  }

  function removeMember(payload, uid) {
    const room = mustRoom(payload.code)
    if (!isCreator(room, uid)) fail('只有发起人可以移除成员', 'FORBIDDEN')
    if (room.drawn) fail('已经抽签了，不能再改成员')
    const idx = room.members.findIndex((m) => m.id === payload.memberId)
    if (idx < 0) fail('成员不存在')
    if (room.members[idx].isCreator) fail('不能移除发起人')
    room.members.splice(idx, 1)
    saveDb()
    return { removed: 1 }
  }

  // 作废这次抽签，重新开放加入（成员的名字和寓意都保留）
  function reopenRoom(payload, uid) {
    const room = mustRoom(payload.code)
    if (!isCreator(room, uid)) fail('只有发起人可以重新开放', 'FORBIDDEN')
    if (!room.drawn && !room.revealed) fail('房间本来就是开放的，让朋友直接加入就行')
    room.pairs = null
    room.drawn = false
    room.drawnAt = 0
    room.revealed = false
    room.revealedAt = 0
    saveDb()
    return { reopened: true, members: room.members.length }
  }

  function leaveRoom(payload, uid) {
    const room = mustRoom(payload.code)
    if (isCreator(room, uid)) fail('发起人不能退出房间')
    if (room.drawn) fail('已经抽签了，不能退出')
    const mine = memberOf(room, uid)
    if (mine) {
      mine.uids = memberUids(mine).filter((x) => x !== uid)
      if (!mine.uids.length) {
        const idx = room.members.indexOf(mine)
        if (idx >= 0) room.members.splice(idx, 1)
      }
    }
    saveDb()
    return { left: true }
  }

  // 用身份码把旧身份接到这台设备（可多设备同时用，原设备不受影响）
  function claimMember(payload, uid) {
    const room = mustRoom(payload.code)
    const cc = String(payload.claimCode || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6)
    if (!cc) fail('请输入身份码')

    const target = room.members.find((m) => (m.claimCode || '') === cc)
    if (!target) fail('身份码不对，检查一下再试', 'NO_CLAIM')
    if (memberUids(target).indexOf(uid) !== -1) {
      return { code: room.code, claimed: true }
    }
    const mine = memberOf(room, uid)
    if (mine) fail('这台设备已经是房间里的成员了', 'ALREADY_MEMBER')

    target.uids = memberUids(target).concat([uid])
    if (target.isCreator) room.creatorUid = uid
    saveDb()
    return { code: room.code, claimed: true }
  }

  /* ------------------------------ HTTP ------------------------------ */

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (c) => {
        size += c.length
        if (size > MAX_BODY) {
          reject(new Fail('请求太大', 'TOO_LARGE'))
          req.destroy()
          return
        }
        chunks.push(c)
      })
      req.on('end', () => {
        if (!chunks.length) return resolve({})
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          resolve(parsed && typeof parsed === 'object' ? parsed : {})
        } catch (e) {
          reject(new Fail('请求格式不对', 'BAD_JSON'))
        }
      })
      req.on('error', reject)
    })
  }

  const postRoutes = {
    create: createRoom,
    join: joinRoom,
    draw: draw,
    reveal: revealNow,
    time: updateSettings,
    settings: updateSettings,
    claim: claimMember,
    reopen: reopenRoom,
    remove: removeMember,
    leave: leaveRoom
  }

  async function handleApi(req, res, url) {
    try {
      if (url.pathname === '/api/ping') {
        const port = Number(url.port || String(req.headers.host || '').split(':')[1] || 80)
        return sendJson(res, 200, ok({ serverNow: now(), urls: lanUrls(port) }))
      }

      const uid = String(req.headers['x-uid'] || '')
        .trim()
        .slice(0, 80)
      if (!uid) fail('没有拿到设备标识，刷新页面试试', 'NO_UID')

      if (req.method === 'GET' && url.pathname === '/api/room') {
        return sendJson(res, 200, ok(getRoom(url.searchParams.get('code'), uid)))
      }

      if (req.method !== 'POST') fail('请求方式不对', 'BAD_METHOD')
      const action = url.pathname.replace(/^\/api\//, '')
      const fn = postRoutes[action]
      if (!fn) fail('未知操作', 'BAD_ACTION')
      const body = await readJson(req)
      return sendJson(res, 200, ok(fn(body, uid)))
    } catch (err) {
      if (err instanceof Fail) return sendJson(res, 200, { ok: false, error: err.message, code: err.code })
      console.error('[gift-h5] 处理请求出错：', err)
      return sendJson(res, 500, { ok: false, error: '服务器开小差了，看一下启动窗口里的日志', code: 'INTERNAL' })
    }
  }

  function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('Method Not Allowed')
    }
    let rel = decodeURIComponent(url.pathname)
    if (rel === '/' || rel === '') rel = '/index.html'
    const filePath = path.join(PUBLIC_DIR, path.normalize(rel))
    if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('Forbidden')
    }
    fs.readFile(filePath, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        return res.end('404 Not Found')
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      })
      res.end(buf)
    })
  }

  function handler(req, res) {
    let url
    try {
      url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'))
    } catch (e) {
      res.writeHead(400)
      return res.end('Bad Request')
    }
    if (url.pathname.startsWith('/api/')) return handleApi(req, res, url)
    return serveStatic(req, res, url)
  }

  return { handler, db: () => db, dataFile }
}

/* ------------------------------ 启动 ------------------------------ */

function lanUrls(port) {
  const out = []
  const ifaces = os.networkInterfaces()
  Object.keys(ifaces).forEach((name) => {
    ;(ifaces[name] || []).forEach((it) => {
      if (it.family === 'IPv4' && !it.internal) out.push({ name, url: 'http://' + it.address + ':' + port + '/' })
    })
  })
  return out
}

function asciiQr(text) {
  try {
    const qrcode = require('./public/vendor/qrcode.js')
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    return qr.createASCII(1, 1)
  } catch (e) {
    return ''
  }
}

if (require.main === module) {
  const port = Number(process.env.PORT || process.argv[2] || DEFAULT_PORT)
  const app = createApp({ dataFile: process.env.GIFT_DATA_FILE || undefined })
  const server = http.createServer(app.handler)

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error('\n端口 ' + port + ' 被占用了。换个端口再启动，例如：\n  PORT=8790 node server.js\n')
    } else {
      console.error(err)
    }
    process.exit(1)
  })

  server.listen(port, '0.0.0.0', () => {
    const urls = lanUrls(port)
    console.log('\n=====================================================')
    console.log('  🎁 互换礼物抽签已启动')
    console.log('=====================================================')
    if (urls.length) {
      urls.forEach((u) => console.log('  手机打开：' + u.url + '   (' + u.name + ')'))
    } else {
      console.log('  没找到局域网地址，只能本机打开：http://localhost:' + port + '/')
    }
    console.log('  本机打开：http://localhost:' + port + '/')
    console.log('\n  手机和这台电脑要连同一个 Wi-Fi（同一个热点也行）。')
    console.log('  让朋友扫下面这个二维码（或在微信里打开上面的链接）：')
    console.log('')
    const first = (urls[0] && urls[0].url) || 'http://localhost:' + port + '/'
    console.log(asciiQr(first))
    console.log('')
    console.log('  数据保存在：' + app.dataFile)
    console.log('  关闭这个窗口或按 Ctrl+C 就停止服务')
    console.log('=====================================================\n')
  })
}

module.exports = { createApp, lanUrls }
