(function () {
  'use strict'

  var UID_KEY = 'gift_h5_uid'
  var ROOMS_KEY = 'gift_h5_rooms'

  var state = {
    uid: '',
    view: 'home',
    code: '',
    data: null,
    error: '',
    busy: '',
    requesting: false,
    editing: false,
    joinName: '',
    joinMeaning: '',
    form: { name: '', meaning: '', roomName: '', revealLocal: '', avoidMutual: false, joinCode: '' },
    offset: 0,
    lastCountdown: '',
    pollTick: 0,
    revealTriggered: false,
    showQR: false,
    showClaim: false,
    claimCode: '',
    editingTime: false,
    editDate: '',
    editTime: '',
    tickTimer: null,
    toastTimer: null,
    lanBase: ''
  }

  /* ------------------------------ 小工具 ------------------------------ */

  function $(id) {
    return document.getElementById(id)
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function pad(n) {
    return n < 10 ? '0' + n : '' + n
  }

  function fmtDate(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
  }

  function fmtTime(d) {
    return pad(d.getHours()) + ':' + pad(d.getMinutes())
  }

  function fmtDateTime(ms) {
    var d = new Date(ms)
    return fmtDate(d) + ' ' + fmtTime(d)
  }

  function toLocalInput(ms) {
    var d = new Date(ms)
    return fmtDate(d) + 'T' + fmtTime(d)
  }

  function fromLocalInput(str) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(str || '')
    if (!m) return 0
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0).getTime()
  }

  function fmtLeft(ms) {
    if (ms <= 0) return '00:00:00'
    var s = Math.floor(ms / 1000)
    var days = Math.floor(s / 86400)
    s -= days * 86400
    var h = Math.floor(s / 3600)
    var m = Math.floor((s % 3600) / 60)
    var sec = s % 60
    return (days > 0 ? days + ' 天 ' : '') + pad(h) + ':' + pad(m) + ':' + pad(sec)
  }

  function defaultRevealDate() {
    var d = new Date()
    d.setHours(20, 0, 0, 0)
    if (d.getTime() < Date.now() + 10 * 60 * 1000) d.setDate(d.getDate() + 1)
    return d
  }

  function toast(msg) {
    var el = $('toast')
    el.textContent = msg
    el.classList.add('show')
    clearTimeout(state.toastTimer)
    state.toastTimer = setTimeout(function () {
      el.classList.remove('show')
    }, 2200)
  }

  /* ------------------------------ 身份 / 本地记录 ------------------------------ */

  function getUid() {
    var v = ''
    try {
      v = localStorage.getItem(UID_KEY) || ''
    } catch (e) {}
    if (!v) {
      v =
        'u' +
        Math.random().toString(36).slice(2) +
        Date.now().toString(36) +
        Math.random().toString(36).slice(2)
      try {
        localStorage.setItem(UID_KEY, v)
      } catch (e) {}
    }
    return v
  }

  function getRooms() {
    try {
      var v = JSON.parse(localStorage.getItem(ROOMS_KEY) || '[]')
      return Array.isArray(v) ? v : []
    } catch (e) {
      return []
    }
  }

  function saveRoom(code, role, name) {
    var list = getRooms()
    var hit = null
    for (var i = 0; i < list.length; i++) {
      if (list[i].code === code) hit = list[i]
    }
    var displayName = name || '互换礼物'
    if (hit && hit.role === role && (hit.name || '互换礼物') === displayName) return
    var next = list.filter(function (r) {
      return r.code !== code
    })
    next.unshift({ code: code, role: role || 'member', name: displayName })
    try {
      localStorage.setItem(ROOMS_KEY, JSON.stringify(next.slice(0, 30)))
    } catch (e) {}
  }

  function dropRoom(code) {
    try {
      localStorage.setItem(
        ROOMS_KEY,
        JSON.stringify(
          getRooms().filter(function (r) {
            return r.code !== code
          })
        )
      )
    } catch (e) {}
  }

  /* ------------------------------ 网络 ------------------------------ */

  function api(method, path, body) {
    var opt = { method: method, headers: { 'X-UID': state.uid } }
    if (body) {
      opt.headers['Content-Type'] = 'application/json'
      opt.body = JSON.stringify(body)
    }
    return fetch(path, opt)
      .then(function (res) {
        return res.json().catch(function () {
          return { ok: false, error: '服务器返回看不懂的东西（HTTP ' + res.status + '）' }
        })
      })
      .then(function (r) {
        if (r && r.ok) return r.data
        var err = new Error((r && r.error) || '请求失败')
        err.code = (r && r.code) || 'FAIL'
        throw err
      })
      .catch(function (err) {
        if (err && err.code) throw err
        var e = new Error('连不上服务器：检查一下网络，然后刷新重试')
        e.code = 'NETWORK'
        throw e
      })
  }

  function copyText(text) {
    function fallback() {
      var ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.left = '-9999px'
      document.body.appendChild(ta)
      ta.select()
      var done = false
      try {
        done = document.execCommand('copy')
      } catch (e) {}
      document.body.removeChild(ta)
      toast(done ? '已复制' : '复制不了，长按链接手动复制吧')
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('已复制')
      }, fallback)
    } else {
      fallback()
    }
  }

  /* ------------------------------ 首页 ------------------------------ */

  function homeHtml() {
    var f = state.form
    var rooms = getRooms()
    var roomsHtml = ''
    if (rooms.length) {
      roomsHtml =
        '<div class="card">' +
        '<div class="card-title">我参与的房间</div>' +
        '<div class="card-sub">点进去可以继续填信息、看进度</div>' +
        rooms
          .map(function (r) {
            return (
              '<div class="room-item" data-act="open-room" data-code="' +
              esc(r.code) +
              '">' +
              '<div><div class="room-name-item">' +
              esc(r.name || '互换礼物') +
              '</div><div class="muted">房间码 ' +
              esc(r.code) +
              ' · ' +
              (r.role === 'creator' ? '我发起的' : '我参与的') +
              '</div></div>' +
              '<div class="room-go">进入 ›</div></div>'
            )
          })
          .join('') +
        '</div>'
    }

    return (
      '<div class="hero">' +
      '<div class="hero-title">🎁 互换礼物 · 抽签</div>' +
      '<div class="hero-sub">写下名字和礼物寓意 · 不到点谁都看不到结果</div>' +
      '</div>' +
      '<div class="card">' +
      '<div class="card-title">发起一场互换</div>' +
      '<div class="card-sub">先建个房间，名字、揭晓时间这些进房间后再填</div>' +
      '<div class="field"><div class="label">房间名称（选填）</div>' +
      '<input class="input" id="c-room" placeholder="比如：2026 年会互换礼物" maxlength="30" value="' +
      esc(f.roomName) +
      '" /></div>' +
      '<div class="readonly-tip" style="margin-bottom:14px">建好后：填自己的名字和礼物寓意 → 定揭晓时间 → 发链接给朋友 → 抽签</div>' +
      '<button class="btn" data-act="create" ' +
      (state.busy === 'create' ? 'disabled' : '') +
      '>' +
      (state.busy === 'create' ? '创建中…' : '创建房间') +
      '</button>' +
      '</div>' +
      '<div class="card">' +
      '<div class="card-title">加入朋友的房间</div>' +
      '<div class="card-sub">输入 6 位房间码，或直接点朋友分享的链接</div>' +
      '<div class="join-row">' +
      '<input class="input join-input" id="j-code" placeholder="房间码" maxlength="6" value="' +
      esc(f.joinCode) +
      '" />' +
      '<button class="btn btn-join" data-act="join-code">加入</button></div>' +
      '</div>' +
      roomsHtml
    )
  }

  function renderHome() {
    $('room').hidden = true
    $('room').innerHTML = ''
    var home = $('home')
    home.hidden = false
    home.innerHTML = homeHtml()
  }

  function openHome() {
    stopTimers()
    state.view = 'home'
    state.data = null
    state.error = ''
    state.busy = ''
    state.editing = false
    state.editingTime = false
    state.showQR = false
    renderHome()
  }

  function onCreate() {
    if (state.busy) return
    var f = state.form
    var roomName = (f.roomName || '').trim()

    state.busy = 'create'
    renderHome()
    api('POST', '/api/create', { roomName: roomName })
      .then(function (d) {
        state.busy = ''
        state.form.roomName = ''
        saveRoom(d.code, 'creator', roomName || '互换礼物')
        toast('房间已创建，先填你自己的信息吧')
        location.hash = '#/room/' + d.code
      })
      .catch(function (err) {
        state.busy = ''
        renderHome()
        toast(err.message || '创建失败')
      })
  }

  function onJoinByCode() {
    var code = String(state.form.joinCode || '')
      .trim()
      .toUpperCase()
    if (code.length !== 6) return toast('房间码是 6 位字母数字')
    location.hash = '#/room/' + code
  }

  /* ------------------------------ 房间 ------------------------------ */

  function inviteUrl(code) {
    var base = location.origin
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(base) && state.lanBase) {
      base = state.lanBase.replace(/\/$/, '')
    }
    return base + '/?code=' + code
  }

  function roomHtml() {
    if (state.error) {
      return (
        '<div class="card"><div class="card-title">😵 打不开这个房间</div>' +
        '<div class="card-sub">' +
        esc(state.error) +
        '</div>' +
        '<button class="btn btn-ghost" data-act="go-home">回到首页</button></div>'
      )
    }
    if (!state.data) return '<div class="loading-box">载入中…</div>'

    var d = state.data
    var room = d.room
    var me = d.me
    var members = d.members || []
    var revealed = !!room.revealed
    var drawn = !!room.drawn
    var needJoin = !me && !drawn
    var locked = !me && drawn

    var html = ''
    html +=
      '<div class="card room-head"><div class="row"><div class="room-title">' +
      '<div class="room-name">' +
      esc(room.name || '互换礼物') +
      '</div>' +
      '<div class="code-row"><span class="muted">房间码</span>' +
      '<span class="code-big" data-act="copy-code">' +
      esc(room.code) +
      '</span></div></div>' +
      '<div class="head-actions">' +
      '<button class="btn btn-sm btn-ghost" data-act="copy-link">复制链接</button>' +
      '<button class="btn btn-sm btn-gold" data-act="toggle-qr">' +
      (state.showQR ? '收起二维码' : '二维码') +
      '</button></div></div>' +
      '<div class="room-note">' +
      (members.length
        ? esc(room.creatorName) + ' 发起 · ' + members.length + ' 人参与'
        : '还没有人填写信息') +
      (room.revealAt ? '' : ' · 还没定揭晓时间') +
      (drawn ? ' · 已抽签' : '') +
      (revealed ? ' · 已揭晓' : '') +
      '</div>' +
      (state.showQR
        ? '<div class="qr-box"><div class="qr-img" id="qr-slot"></div><div class="muted">用微信扫这个码，或者把链接发到群里，点开就能加入</div></div>'
        : '') +
      '</div>'

    if (needJoin || state.editing) {
      html +=
        '<div class="card">' +
        '<div class="card-title">' +
        (state.editing ? '修改我的信息' : room.isCreator ? '先填你自己的信息' : '加入这场互换') +
        '</div>' +
        '<div class="card-sub">' +
        (state.editing
          ? '抽签前可以改名字和礼物寓意'
          : room.isCreator
            ? '你是发起人，填好名字和礼物寓意，再把链接发给朋友'
            : '礼物寓意是给抽到的人看的提示，不直接说礼物是什么') +
        '</div>' +
        '<div class="field"><div class="label">你的名字</div>' +
        '<input class="input" id="jn" placeholder="比如：小鱼" maxlength="20" value="' +
        esc(state.joinName) +
        '" /></div>' +
        '<div class="field"><div class="label">你这份礼物的寓意</div>' +
        '<textarea class="textarea" id="jm" placeholder="一句话提示，比如“给熬夜的人一点温暖”" maxlength="120">' +
        esc(state.joinMeaning) +
        '</textarea></div>' +
        '<button class="btn" data-act="join-submit" ' +
        (state.busy === 'join' ? 'disabled' : '') +
        '>' +
        (state.busy === 'join' ? '提交中…' : state.editing ? '保存' : '加入') +
        '</button>' +
        (state.editing
          ? '<button class="btn btn-ghost btn-gap" data-act="cancel-edit">取消</button>'
          : '') +
        '</div>'
    } else if (locked) {
      html +=
        '<div class="card"><div class="card-title">' +
        (revealed ? '这场已经揭晓啦' : '已经抽完签了') +
        '</div><div class="card-sub">' +
        (revealed
          ? '只有当时参与的成员能看到结果，下次让发起人早点叫你～'
          : '发起人已经抽完签，这次没赶上，下次让发起人早点叫你～') +
        '</div><button class="btn btn-ghost" data-act="go-home">回到首页</button></div>'
    } else if (me) {
      if (!revealed) html += waitHtml(room, drawn, d)
      html += membersHtml(room, members, drawn)
      if (revealed) html += resultHtml(d)
      html += idCardHtml(me)
      if (room.isCreator && (drawn || revealed)) {
        html +=
          '<div class="footer-actions"><button class="link-btn" data-act="reopen">重新开放加入（作废这次抽签）</button></div>'
      }
      if (!revealed && !room.isCreator) {
        html += '<div class="footer-actions"><button class="link-btn" data-act="leave">退出房间</button></div>'
      }
    }

    if (!me) html += claimCardHtml()

    return html
  }

  function waitHtml(room, drawn, d) {
    var creator = !!room.isCreator
    var busy = state.busy
    var hasTime = !!room.revealAt
    var html = '<div class="card wait">'

    if (hasTime) {
      html +=
        '<div class="card-title">' +
        (drawn ? '结果已封存' : '还在等大家加入') +
        '</div>' +
        '<div class="card-sub">统一揭晓时间 ' +
        esc(fmtDateTime(room.revealAt)) +
        '</div>' +
        '<div class="countdown-label">距离揭晓还有</div>' +
        '<div class="countdown" data-countdown>' +
        esc(fmtLeft(room.revealAt - (Date.now() + state.offset))) +
        '</div>'
    } else {
      html +=
        '<div class="card-title">还没定揭晓时间</div>' +
        '<div class="card-sub">' +
        (creator
          ? '点下面的按钮定个时间，定好后大家就能看到倒计时'
          : '等发起人定好时间，这里就会开始倒计时') +
        '</div>'
    }

    if (!drawn) {
      if (creator) {
        if (hasTime) {
          html +=
            '<button class="btn" data-act="draw" ' +
            (busy ? 'disabled' : '') +
            '>' +
            (busy === 'draw' ? '抽签中…' : '开始抽签') +
            '</button>' +
            '<div class="readonly-tip">人齐了点这里，抽完结果会封存，到点自动揭晓</div>'
        } else {
          html += '<div class="readonly-tip">先定好揭晓时间，再开始抽签</div>'
        }
      } else {
        html += '<div class="readonly-tip">等发起人抽签，抽完就把结果封存起来</div>'
      }
    } else if (creator) {
      html +=
        '<button class="btn btn-gold" data-act="reveal" ' +
        (busy ? 'disabled' : '') +
        '>' +
        (busy === 'reveal' ? '揭晓中…' : '立刻揭晓') +
        '</button>' +
        '<div class="readonly-tip">只有发起人能点“立刻揭晓”，别人看不到结果</div>'
    } else {
      html += '<div class="readonly-tip">想提前揭晓？要由发起人来点哦 · 不到时间任何人都看不到结果</div>'
    }

    if (creator && !hasTime && !state.editingTime) {
      html +=
        '<button class="btn" data-act="toggle-time" ' +
        (busy ? 'disabled' : '') +
        '>设置揭晓时间</button>'
    }

    if (creator) {
      html += '<div class="time-edit">'
      if (hasTime) {
        html +=
          '<button class="link-btn" data-act="toggle-time">' +
          (state.editingTime ? '收起' : '修改时间 / 设置') +
          '</button>'
      }
      if (state.editingTime) {
        if (!hasTime) html += '<div class="label" style="margin-bottom:8px">设置揭晓时间</div>'
        html +=
          '<div class="picker-row">' +
          '<input class="input" type="date" id="ed-date" value="' +
          esc(state.editDate) +
          '" />' +
          '<input class="input" type="time" id="ed-time" value="' +
          esc(state.editTime) +
          '" /></div>' +
          '<div class="row switch-row">' +
          '<div class="switch-text"><div class="label">避免两人互送</div><div class="muted">3 人以上才有区别</div></div>' +
          '<input class="switch" type="checkbox" id="ed-avoid" ' +
          (state.editAvoid ? 'checked' : '') +
          (drawn ? ' disabled' : '') +
          ' /></div>' +
          '<button class="btn btn-sm" data-act="save-time" ' +
          (busy ? 'disabled' : '') +
          '>保存设置</button>'
      }
      html += '</div>'
    }

    html += '</div>'
    return html
  }

  function membersHtml(room, members, drawn) {
    var rows = members
      .map(function (m) {
        return (
          '<div class="member"><div class="member-main">' +
          '<div class="member-name">' +
          esc(m.name) +
          (m.isSelf ? '<span class="tag">我</span>' : '') +
          (m.isCreator ? '<span class="tag tag-gold">发起人</span>' : '') +
          '</div>' +
          '<div class="member-meaning">' +
          esc(m.meaning) +
          '</div></div>' +
          (room.isCreator && !drawn && !m.isCreator
            ? '<button class="member-remove" data-act="remove" data-id="' +
              esc(m.id) +
              '" data-name="' +
              esc(m.name) +
              '">移除</button>'
            : '') +
          '</div>'
        )
      })
      .join('')

    return (
      '<div class="card"><div class="row"><div>' +
      '<div class="card-title">参与的人</div>' +
      '<div class="card-sub">名字下面写着 ta 的礼物寓意</div></div>' +
      (!drawn && !state.editing
        ? '<button class="link-btn" data-act="edit">改我的信息</button>'
        : '') +
      '</div>' +
      rows +
      (members.length < 2 && !drawn
        ? '<div class="readonly-tip">还少人，把链接或二维码发给朋友吧</div>'
        : '') +
      '</div>'
    )
  }

  function idCardHtml(me) {
    if (!me || !me.claimCode) return ''
    return (
      '<div class="card id-card">' +
      '<div class="row"><div>' +
      '<div class="label" style="margin-bottom:2px">我的身份码</div>' +
      '<div class="id-code">' +
      esc(me.claimCode) +
      '</div></div>' +
      '<button class="btn btn-sm btn-ghost" data-act="copy-claim">复制</button></div>' +
      '<div class="muted" style="margin-top:8px">想在手机 / 另一台设备上看房间和结果：在新设备打开房间链接 → 点「在别的设备上填过？用身份码继续」→ 输入这串码就行，原来那台设备不受影响。</div>' +
      '</div>'
    )
  }

  function claimCardHtml() {
    return (
      '<div class="card claim-card">' +
      '<button class="link-btn" data-act="toggle-claim">' +
      (state.showClaim ? '收起' : '在别的设备上填过？用身份码继续') +
      '</button>' +
      (state.showClaim
        ? '<div class="claim-box">' +
          '<div class="muted" style="margin-bottom:8px">在之前填过的那台设备上，房间页底部有「我的身份码」，输进来就能把身份接到这台设备（原设备不受影响）。</div>' +
          '<div class="picker-row">' +
          '<input class="input" id="claim-code" placeholder="6 位身份码" maxlength="6" value="' +
          esc(state.claimCode) +
          '" />' +
          '<button class="btn btn-sm btn-claim" data-act="claim-submit" ' +
          (state.busy === 'claim' ? 'disabled' : '') +
          '>' +
          (state.busy === 'claim' ? '…' : '继续') +
          '</button></div></div>'
        : '') +
      '</div>'
    )
  }

  function onClaimSubmit() {
    if (state.busy) return
    var cc = String(state.claimCode || '')
      .trim()
      .toUpperCase()
    if (cc.length !== 6) return toast('身份码是 6 位字母数字')
    state.busy = 'claim'
    renderRoom()
    api('POST', '/api/claim', { code: state.code, claimCode: cc })
      .then(function () {
        state.busy = ''
        state.showClaim = false
        state.claimCode = ''
        toast('已接上你的身份')
        loadRoom(true)
      })
      .catch(function (err) {
        state.busy = ''
        renderRoom()
        toast(err.message || '切换失败')
      })
  }

  function onReopen() {
    if (state.busy) return
    if (
      !window.confirm(
        '作废这次抽签、重新开放加入？配对结果会清掉，大家的名字和寓意都保留；等最后一位加入后，你再重新抽一次。'
      )
    )
      return
    state.busy = 'reopen'
    renderRoom()
    api('POST', '/api/reopen', { code: state.code })
      .then(function () {
        state.busy = ''
        toast('已重新开放，等人齐了再抽一次')
        loadRoom(true)
      })
      .catch(function (err) {
        state.busy = ''
        renderRoom()
        toast(err.message || '操作失败')
      })
  }

  function resultHtml(d) {
    var r = d.result
    if (!r) {
      return (
        '<div class="card result"><div class="card-title">🎉 揭晓啦</div>' +
        '<div class="empty">结果数据异常，找发起人确认一下</div></div>'
      )
    }
    return (
      '<div class="card result">' +
      '<div class="card-title">🎉 揭晓啦</div>' +
      '<div class="result-block">' +
      '<div class="result-label">你准备的礼物，送给了</div>' +
      '<div class="result-big">' +
      esc(r.toName) +
      '</div>' +
      '<div class="result-sub">礼物的寓意：' +
      esc(r.toMeaning) +
      '</div></div>' +
      '<div class="result-divider"></div>' +
      '<div class="result-block">' +
      '<div class="result-label">你收到的礼物，来自</div>' +
      '<div class="result-big">' +
      esc(r.fromName) +
      '</div>' +
      '<div class="result-sub">礼物的寓意：' +
      esc(r.fromMeaning) +
      '</div></div></div>'
    )
  }

  function fillQR() {
    var slot = $('qr-slot')
    if (!slot) return
    var url = inviteUrl(state.data.room.code)
    try {
      var qr = window.qrcode(0, 'M')
      qr.addData(url)
      qr.make()
      slot.innerHTML = qr.createSvgTag(5, 2)
    } catch (e) {
      slot.textContent = '二维码生成失败，直接复制链接吧'
    }
  }

  function renderRoom() {
    var el = $('room')
    el.hidden = false
    $('home').hidden = true
    el.innerHTML = roomHtml()
    if (state.showQR && state.data) fillQR()
    updateCountdownDom()
  }

  function openRoom(code) {
    state.code = code
    state.data = null
    state.error = ''
    state.busy = ''
    state.editing = false
    state.editingTime = false
    state.showQR = false
    state.showClaim = false
    state.claimCode = ''
    state.joinName = ''
    state.joinMeaning = ''
    state.lastCountdown = ''
    state.pollTick = 0
    state.revealTriggered = false
    state.view = 'room'
    $('room').hidden = false
    $('home').hidden = true
    $('room').innerHTML = '<div class="loading-box">载入中…</div>'
    window.scrollTo(0, 0)
    loadRoom(true)
  }

  function loadRoom(silent) {
    if (state.requesting) return
    state.requesting = true
    api('GET', '/api/room?code=' + encodeURIComponent(state.code))
      .then(function (d) {
        state.requesting = false
        applyRoom(d)
      })
      .catch(function (err) {
        state.requesting = false
        if (!silent || !state.data) {
          state.error = err.message || '加载失败'
          stopTimers()
          renderRoom()
        }
      })
  }

  function applyRoom(d) {
    state.data = d
    state.error = ''
    state.offset = d.serverNow - Date.now()
    state.editAvoid = !!d.room.avoidMutual
    if (d.me) saveRoom(d.room.code, d.room.isCreator ? 'creator' : 'member', d.room.name)
    document.title = (d.room.name || '互换礼物') + ' · 互换礼物抽签'

    if (d.room.revealed) {
      stopTimers()
      state.editingTime = false
      state.lastCountdown = ''
    } else {
      if (!d.room.drawn || d.room.revealAt - (Date.now() + state.offset) > 1500) {
        state.revealTriggered = false
      }
      startTimers()
    }
    renderRoom()
  }

  /* ------------------------------ 计时 ------------------------------ */

  function startTimers() {
    if (!state.tickTimer) state.tickTimer = setInterval(onTick, 1000)
  }

  function stopTimers() {
    if (state.tickTimer) {
      clearInterval(state.tickTimer)
      state.tickTimer = null
    }
  }

  function shouldPoll() {
    if (document.hidden) return false
    var d = state.data
    if (!d || !d.me) return false
    if (d.room.revealed) return false
    if (state.editing || state.editingTime) return false
    if (state.busy) return false
    return true
  }

  function onTick() {
    if (state.view !== 'room') return
    updateCountdownDom()
    state.pollTick++
    if (state.pollTick >= 3) {
      state.pollTick = 0
      if (shouldPoll()) loadRoom(true)
    }
  }

  function updateCountdownDom() {
    var d = state.data
    if (!d || !d.room) return
    if (!d.room.revealAt) return
    var left = d.room.revealAt - (Date.now() + state.offset)
    var el = document.querySelector('[data-countdown]')
    var text = fmtLeft(left)
    if (el && text !== state.lastCountdown) {
      state.lastCountdown = text
      el.textContent = text
    }
    if (
      left <= 0 &&
      d.room.drawn &&
      !d.room.revealed &&
      !state.revealTriggered &&
      !document.hidden
    ) {
      state.revealTriggered = true
      loadRoom(true)
    }
  }

  /* ------------------------------ 房间操作 ------------------------------ */

  function onJoinSubmit() {
    if (state.busy) return
    var name = String(state.joinName || '').trim()
    var meaning = String(state.joinMeaning || '').trim()
    if (!name) return toast('先填一下你的名字')
    if (!meaning) return toast('写一句礼物的寓意吧')
    var isEdit = !!state.data && !!state.data.me

    state.busy = 'join'
    renderRoom()
    api('POST', '/api/join', { code: state.code, name: name, meaning: meaning })
      .then(function () {
        state.busy = ''
        state.editing = false
        state.joinName = ''
        state.joinMeaning = ''
        toast(isEdit ? '已保存' : state.data && state.data.room && state.data.room.isCreator ? '已填好' : '已加入')
        loadRoom(true)
      })
      .catch(function (err) {
        state.busy = ''
        renderRoom()
        toast(err.message || '提交失败')
      })
  }

  function onDraw() {
    if (state.busy) return
    var d = state.data
    if (!d) return
    if (d.members.length < 2) return toast('至少要有 2 个人才能抽签')
    if (!window.confirm('共 ' + d.members.length + ' 人参与。抽签后成员不能再增减，结果会封存到 ' + fmtDateTime(d.room.revealAt) + ' 揭晓（你也可以提前点“立刻揭晓”）。')) return

    state.busy = 'draw'
    renderRoom()
    api('POST', '/api/draw', { code: state.code })
      .then(function () {
        state.busy = ''
        toast('抽签完成，结果已封存')
        loadRoom(true)
      })
      .catch(function (err) {
        state.busy = ''
        renderRoom()
        toast(err.message || '抽签失败')
      })
  }

  function onReveal() {
    if (state.busy) return
    if (!window.confirm('揭晓后所有人都能看到自己送给了谁、收到了谁准备的礼物，操作不能撤回。')) return
    state.busy = 'reveal'
    renderRoom()
    api('POST', '/api/reveal', { code: state.code })
      .then(function () {
        state.busy = ''
        loadRoom(true)
      })
      .catch(function (err) {
        state.busy = ''
        renderRoom()
        toast(err.message || '揭晓失败')
      })
  }

  function onRemove(memberId, name) {
    if (state.busy) return
    if (!window.confirm('把「' + name + '」移出房间？抽签前对方还可以重新加入。')) return
    state.busy = 'remove'
    api('POST', '/api/remove', { code: state.code, memberId: memberId })
      .then(function () {
        state.busy = ''
        loadRoom(true)
      })
      .catch(function (err) {
        state.busy = ''
        toast(err.message || '移除失败')
      })
  }

  function saveAvoid(val) {
    if (state.busy) return
    state.busy = 'avoid'
    renderRoom()
    api('POST', '/api/time', { code: state.code, avoidMutual: !!val })
      .then(function () {
        state.busy = ''
        toast(val ? '已开启：避免两人互送' : '已关闭：避免两人互送')
        loadRoom(true)
      })
      .catch(function (err) {
        state.busy = ''
        state.editAvoid = !val
        renderRoom()
        toast(err.message || '保存失败')
      })
  }

  function onSaveTime() {
    if (state.busy) return
    var revealAt = fromLocalInput(state.editDate + 'T' + state.editTime)
    if (!revealAt || revealAt < Date.now() + 10 * 1000) return toast('揭晓时间要晚于现在')
    state.busy = 'time'
    renderRoom()
    api('POST', '/api/time', { code: state.code, revealAt: revealAt })
      .then(function () {
        state.busy = ''
        state.editingTime = false
        toast('已保存')
        loadRoom(true)
      })
      .catch(function (err) {
        state.busy = ''
        renderRoom()
        toast(err.message || '修改失败')
      })
  }

  function onLeave() {
    if (!window.confirm('退出后这台设备就不在房间里了；如果这是你唯一填过的设备，你的名字和寓意也会被删掉。抽签前可以重新加入。')) return
    api('POST', '/api/leave', { code: state.code })
      .then(function () {
        dropRoom(state.code)
        location.hash = '#/'
      })
      .catch(function (err) {
        toast(err.message || '退出失败')
      })
  }

  /* ------------------------------ 事件 ------------------------------ */

  function onHomeInput(e) {
    var t = e.target
    if (!t || !t.id) return
    if (t.id === 'c-name') state.form.name = t.value
    else if (t.id === 'c-room') state.form.roomName = t.value
    else if (t.id === 'c-meaning') state.form.meaning = t.value
    else if (t.id === 'c-reveal') state.form.revealLocal = t.value
    else if (t.id === 'c-avoid') state.form.avoidMutual = !!t.checked
    else if (t.id === 'j-code') state.form.joinCode = t.value
  }

  function onRoomInput(e) {
    var t = e.target
    if (!t || !t.id) return
    if (t.id === 'jn') state.joinName = t.value
    else if (t.id === 'jm') state.joinMeaning = t.value
    else if (t.id === 'ed-date') state.editDate = t.value
    else if (t.id === 'ed-time') state.editTime = t.value
    else if (t.id === 'claim-code') state.claimCode = t.value
    else if (t.id === 'ed-avoid' && e.type === 'change') {
      state.editAvoid = !!t.checked
      if (state.data && state.data.room && !state.data.room.drawn) saveAvoid(state.editAvoid)
    }
  }

  function onClick(e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-act]') : null
    if (!el) return
    var act = el.getAttribute('data-act')

    if (act === 'create') return onCreate()
    if (act === 'join-code') return onJoinByCode()
    if (act === 'open-room') {
      var code = el.getAttribute('data-code')
      if (code) location.hash = '#/room/' + code
      return
    }
    if (act === 'go-home') {
      location.hash = '#/'
      return
    }
    if (!state.data) return

    if (act === 'copy-code') return copyText(state.data.room.code)
    if (act === 'copy-link') {
      return copyText(
        '来「' + (state.data.room.name || '互换礼物') + '」一起互换礼物：' + inviteUrl(state.data.room.code)
      )
    }
    if (act === 'toggle-qr') {
      state.showQR = !state.showQR
      renderRoom()
      return
    }
    if (act === 'join-submit') return onJoinSubmit()
    if (act === 'toggle-claim') {
      state.showClaim = !state.showClaim
      renderRoom()
      return
    }
    if (act === 'claim-submit') return onClaimSubmit()
    if (act === 'reopen') return onReopen()
    if (act === 'copy-claim') {
      return copyText((state.data && state.data.me && state.data.me.claimCode) || '')
    }
    if (act === 'edit') {
      var me = state.data.me || {}
      state.editing = true
      state.joinName = me.name || ''
      state.joinMeaning = me.meaning || ''
      renderRoom()
      return
    }
    if (act === 'cancel-edit') {
      state.editing = false
      state.joinName = ''
      state.joinMeaning = ''
      renderRoom()
      return
    }
    if (act === 'draw') return onDraw()
    if (act === 'reveal') return onReveal()
    if (act === 'toggle-time') {
      state.editingTime = !state.editingTime
      if (state.editingTime && state.data.room) {
        if (state.data.room.revealAt) {
          var dt = new Date(state.data.room.revealAt)
          state.editDate = fmtDate(dt)
          state.editTime = fmtTime(dt)
        } else {
          var dd = defaultRevealDate()
          state.editDate = fmtDate(dd)
          state.editTime = fmtTime(dd)
        }
        state.editAvoid = !!state.data.room.avoidMutual
      }
      renderRoom()
      return
    }
    if (act === 'save-time') return onSaveTime()
    if (act === 'remove') {
      return onRemove(el.getAttribute('data-id'), el.getAttribute('data-name'))
    }
    if (act === 'leave') return onLeave()
  }

  /* ------------------------------ 路由 / 启动 ------------------------------ */

  function route() {
    var hash = location.hash || '#/'
    var m = hash.match(/^#\/room\/([A-Za-z0-9]{6})/)
    if (m) openRoom(m[1].toUpperCase())
    else openHome()
  }

  function init() {
    state.uid = getUid()

    // 默认揭晓时间：今晚 20:00；已经过了就明天 20:00
    var d = new Date()
    d.setHours(20, 0, 0, 0)
    if (d.getTime() < Date.now() + 10 * 60 * 1000) d.setDate(d.getDate() + 1)
    state.form.revealLocal = toLocalInput(d.getTime())

    // 链接带 ?code= 时直接进房间，顺便把 query 清掉
    try {
      var params = new URLSearchParams(location.search)
      var c = String(params.get('code') || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 6)
      if (c) history.replaceState(null, '', location.pathname + '#/room/' + c)
    } catch (e) {}

    api('GET', '/api/ping')
      .then(function (d) {
        if (d && d.urls && d.urls.length) state.lanBase = d.urls[0].url
      })
      .catch(function () {})

    ;['input', 'change'].forEach(function (evt) {
      $('home').addEventListener(evt, onHomeInput)
      $('room').addEventListener(evt, onRoomInput)
    })
    document.addEventListener('click', onClick)
    window.addEventListener('hashchange', route)
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.view === 'room' && state.code) loadRoom(true)
    })

    route()
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init)
  } else {
    init()
  }
})()
