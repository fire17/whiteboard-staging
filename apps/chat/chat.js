// [chat] S Whiteboard chat app (lane R, Tami AC81C41B). Runs as an APP card on a board, or as a screen-space PANEL opened
// from a genie card (💬 שיחה). Data: board:<CODE>:chat (./chat-contract.js, notes/chat-contract.md).
// Privacy: every message/name is rendered with textContent (never HTML); phones arrive masked (the contract masks raw
// numbers on ingest) and are shown LTR-isolated in <bdi>. Sending only publishes { t:'send' } on the board bus.
import { connect } from '/apps/_host.js'
import * as C from './chat-contract.js'

const $ = id => document.getElementById(id)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e }
const svg = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild } // static, author-written markup only
const params = new URLSearchParams(location.search)
const NARROW = matchMedia('(max-width: 719px)')
const TOUCH = matchMedia('(pointer: coarse)')

// ---------------------------------------------------------------- state
let state = C.emptyState()
let got = false // a snapshot arrived
let ctx = null
let host = null
const ui = { conv: null, filter: 'all', q: '', compact: false, drawer: false, reply: null, newCount: 0, genieFilter: null, pendingIntent: null, readOnly: false }
const stats = { renders: 0, threadRenders: 0, lastThreadMs: 0, sent: [], recv: 0, snapshots: 0, deltas: 0 }
const app = $('app')

// ---------------------------------------------------------------- formatting
const HE_DAY = new Intl.DateTimeFormat('he-IL', { weekday: 'long' })
const HE_DAY_S = new Intl.DateTimeFormat('he-IL', { weekday: 'short' })
const HE_DATE = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'long', year: 'numeric' })
const HE_DATE_S = new Intl.DateTimeFormat('he-IL', { day: '2-digit', month: '2-digit', year: '2-digit' })
const HM = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false })
const dayKey = t => { const d = new Date(t); return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate() }
const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
function dayLabel (t) {
  const d0 = startOfDay(Date.now()); const d = startOfDay(t); const diff = Math.round((d0 - d) / 86400000)
  if (diff === 0) return 'היום'
  if (diff === 1) return 'אתמול'
  if (diff > 1 && diff < 7) return HE_DAY.format(t)
  return HE_DATE.format(t)
}
function listTime (t) {
  const d0 = startOfDay(Date.now()); const diff = Math.round((d0 - startOfDay(t)) / 86400000)
  if (diff <= 0) return HM.format(t)
  if (diff === 1) return 'אתמול'
  if (diff < 7) return HE_DAY_S.format(t)
  return HE_DATE_S.format(t)
}
function ago (t) {
  if (!t) return ''
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (s < 45) return 'עכשיו'
  if (s < 3600) return `לפני ${Math.round(s / 60)} דק׳`
  if (s < 86400) return `לפני ${Math.round(s / 3600)} ש׳`
  return `לפני ${Math.round(s / 86400)} ימים`
}
function dur (ms) {
  const m = Math.max(0, Math.round(ms / 60000))
  if (m < 60) return `${m} דק׳`
  const h = Math.floor(m / 60); if (h < 48) return `${h} ש׳ ${m % 60} דק׳`
  return `${Math.floor(h / 24)} ימים ${h % 24} ש׳`
}
const usd = v => v == null ? '—' : '$' + (v >= 100 ? Math.round(v).toLocaleString('en-US') : v.toFixed(2))
const PAL = ['#a78bfa', '#f472b6', '#34d399', '#fbbf24', '#60a5fa', '#fb923c', '#22d3ee', '#f87171', '#a3e635', '#e879f9']
const PAL_BG = ['#6d4be0', '#c0267a', '#06805c', '#b45309', '#2558d9', '#c2410c', '#0e7490', '#c62828', '#4d7c0f', '#a21caf']
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
const colorOf = (id, p) => (p && p.color) || PAL[hash(String(id)) % PAL.length]
const bgOf = (id, p) => (p && p.color) || PAL_BG[hash(String(id)) % PAL_BG.length]
const initial = name => { const s = String(name || '?').trim(); const ch = [...s][0] || '?'; return ch.toUpperCase() }
const ACT_HE = { working: 'עובד', waiting: 'מחכה לך', idle: 'פנוי', offline: 'לא מחובר' }

// ---------------------------------------------------------------- lookups
const convOf = id => state.convs.find(c => c.id === id) || null
const partOf = (conv, id) => (conv && conv.participants.find(p => p.id === id)) || null
const nameOf = (conv, id) => id === C.ME ? 'אני' : ((partOf(conv, id) || {}).name || id)
const sessOf = g => (g && state.session[g]) || null
const geniesOf = conv => [...C.genieIds(conv)]
function mainGenie (conv) { if (!conv) return null; if (conv.genie) return conv.genie; const p = conv.participants.find(x => x.genie); return p ? (p.genie || p.id) : null }
const genieKey = (conv, pid) => { const p = partOf(conv, pid); return p && p.genie ? p.genie : (conv && conv.genie === pid ? pid : null) }

// ---------------------------------------------------------------- avatars
function avatar (conv, size = '') {
  const isGrp = conv.kind === 'group'
  const a = el('span', 'av' + (size ? ' ' + size : '') + (isGrp ? ' grp' : ''))
  a.style.setProperty('--c', bgOf(conv.id, null))
  if (isGrp) a.style.setProperty('--c2', bgOf(conv.id + '2', null))
  const ic = conv.icon || (conv.genie && (partOf(conv, conv.genie) || {}).icon) || ''
  if (ic) a.append(el('span', 'emo', ic)); else a.append(document.createTextNode(isGrp ? '👥' : initial(conv.title)))
  const s = sessOf(mainGenie(conv))
  if (s && conv.kind === 'dm') a.append(el('span', 'dot ' + s.act))
  return a
}
function personAv (conv, pid) {
  const p = partOf(conv, pid) || { id: pid, name: pid }
  const a = el('span', 'av xs'); a.style.setProperty('--c', bgOf(pid, p))
  if (p.icon) a.append(el('span', 'emo', p.icon)); else a.append(document.createTextNode(initial(p.name)))
  return a
}

// ---------------------------------------------------------------- list pane
let listRaf = 0
const scheduleList = () => { if (!listRaf) listRaf = requestAnimationFrame(() => { listRaf = 0; renderList() }) }
function convMatches (c) {
  if (ui.filter === 'genies' && !geniesOf(c).length) return false
  if (ui.filter === 'groups' && c.kind !== 'group') return false
  if (ui.filter === 'unread' && !c.unread) return false
  if (!ui.q) return true
  const q = ui.q.toLowerCase()
  if (c.title.toLowerCase().includes(q)) return true
  if (c.participants.some(p => p.name.toLowerCase().includes(q))) return true
  return (state.msgs[c.id] || []).some(m => m.text && m.text.toLowerCase().includes(q))
}
function renderList () {
  if (ui.compact) { renderFeed(); return }
  stats.renders++
  const box = $('convs'); box.textContent = ''
  const tot = state.convs.reduce((n, c) => n + (c.unread ? 1 : 0), 0)
  $('total').hidden = !tot; $('total').textContent = tot
  for (const b of document.querySelectorAll('.tabs .chip[data-f]')) {
    const f = b.dataset.f; let n = b.querySelector('.n')
    const cnt = f === 'unread' ? tot : 0
    if (cnt) { if (!n) { n = el('span', 'n'); b.append(n) } n.textContent = cnt } else if (n) n.remove()
  }
  if (!got) { for (let i = 0; i < 6; i++) box.append(el('div', 'skel')); return }
  const list = state.convs.filter(convMatches)
  if (!list.length) { const e = el('div', 'empty'); e.append(el('b', null, ui.q ? '🔍' : '💬'), document.createTextNode(ui.q ? 'לא נמצא · nothing found' : 'אין שיחות עדיין · no conversations yet')); box.append(e); return }
  const frag = document.createDocumentFragment()
  for (const c of list) {
    const b = el('button', 'conv' + (c.unread ? ' unread' : '')); b.type = 'button'; b.dataset.id = c.id; b.setAttribute('role', 'listitem')
    if (ui.conv === c.id) b.setAttribute('aria-current', 'true')
    const t = el('span', 't'); t.append(el('span', 'tt', c.title))
    if (c.kind === 'group') t.append(el('span', 'kind', `${c.participants.length}`))
    if (c.pinned) t.append(el('span', null, '📌'))
    const tm = el('span', 'tm', c.last ? listTime(c.last.t) : '')
    const pv = el('span', 'pv')
    const s = sessOf(mainGenie(c))
    if (s && s.act === 'working' && c.kind === 'dm') pv.append(el('span', 'act', s.tool ? `עובד · ${s.tool}…` : 'עובד…'))
    else if (c.last) {
      if (c.kind === 'group' && c.last.from) pv.append(el('b', null, nameOf(c, c.last.from) + ': '))
      else if (c.last.from === C.ME) pv.append(el('b', null, 'אני: '))
      pv.append(document.createTextNode(c.last.text || ''))
    }
    b.append(avatar(c), t, tm, pv)
    if (c.unread) b.append(el('span', 'badge', c.unread > 99 ? '99+' : String(c.unread))); else b.append(el('span'))
    b.addEventListener('click', () => openConv(c.id))
    frag.append(b)
  }
  box.append(frag)
}

// ---------------------------------------------------------------- compact feed: genie <-> person, one line each
const FEED_MAX = 400
// the genie(s) a compact-view message belongs to: its sender when that is a genie, else every genie of the conversation
const feedGenies = (c, m) => { const g = C.genieIds(c); return g.has(m.from) ? [m.from] : [...g] }
function feedItems () {
  const out = []
  for (const c of state.convs) {
    if (!geniesOf(c).length) continue
    if (ui.q && !convMatches(c)) continue
    for (const m of state.msgs[c.id] || []) {
      if (!C.isGeniePerson(c, m)) continue
      if (ui.genieFilter && !feedGenies(c, m).includes(ui.genieFilter)) continue
      if (ui.q && !(m.text || '').toLowerCase().includes(ui.q.toLowerCase()) && !c.title.toLowerCase().includes(ui.q.toLowerCase())) continue
      out.push([c, m])
    }
  }
  out.sort((a, b) => b[1].t - a[1].t)
  return out.slice(0, FEED_MAX)
}
function renderFeed () {
  stats.renders++
  const box = $('feed'); box.textContent = ''
  const items = feedItems()
  // per-genie chips (tap = only that genie)
  const fs = $('fstat'); fs.textContent = ''
  const counts = new Map()
  for (const c of state.convs) for (const m of state.msgs[c.id] || []) {
    if (!C.isGeniePerson(c, m)) continue
    for (const g of feedGenies(c, m)) { if (!counts.has(g)) counts.set(g, { n: 0, c, p: partOf(c, g) }); const x = counts.get(g); x.n++; if (!x.p) x.p = partOf(c, g) }
  }
  for (const [g, x] of [...counts].sort((a, b) => b[1].n - a[1].n)) {
    const b = el('button', 'chip'); b.type = 'button'; b.dataset.genie = g; b.setAttribute('aria-pressed', String(ui.genieFilter === g))
    const p = x.p || {}
    const s = sessOf(g)
    b.append(document.createTextNode(`${p.icon || '✨'} ${p.name || x.c.title}`), el('span', 'n', String(x.n)))
    if (s) b.title = `${s.m} · ${ACT_HE[s.act] || s.act}`
    b.addEventListener('click', () => { ui.genieFilter = ui.genieFilter === g ? null : g; renderFeed() })
    fs.append(b)
  }
  if (!got) { for (let i = 0; i < 8; i++) box.append(el('div', 'skel')); return }
  if (!items.length) { const e = el('div', 'empty'); e.append(el('b', null, '✨'), document.createTextNode('אין הודעות ג׳יני ↔ אדם · no genie messages')); box.append(e); return }
  const frag = document.createDocumentFragment()
  let lastDay = null
  for (const [c, m] of items) {
    const dk = dayKey(m.t)
    if (dk !== lastDay) { lastDay = dk; frag.append(el('div', 'fday', dayLabel(m.t))) }
    const r = el('button', 'frow'); r.type = 'button'; r.setAttribute('role', 'listitem'); r.dataset.conv = c.id; r.dataset.msg = m.id
    const who = el('span', 'who' + (m.from === C.ME ? ' me' : ''), nameOf(c, m.from))
    if (m.from !== C.ME) who.style.color = colorOf(m.from, partOf(c, m.from))
    const fx = el('span', 'fx', m.voice ? `🎤 הודעה קולית · ${C.fmtDur(m.voice.sec)}` : firstLine(m.text))
    fx.dir = 'auto'
    r.append(m.from === C.ME ? meAv() : personAv(c, m.from), who, el('span', 'sep', '·'), el('span', 'ft', HM.format(m.t)), el('span', 'sep', '·'), fx)
    if (c.kind === 'group') r.append(el('span', 'to', '↩ ' + c.title))
    r.addEventListener('click', () => { setCompact(false); openConv(c.id, { focus: m.id }) })
    frag.append(r)
  }
  box.append(frag)
}
const firstLine = t => String(t || '').split('\n').find(x => x.trim()) || ''
function meAv () { const a = el('span', 'av xs'); a.style.setProperty('--c', '#6d4be0'); a.textContent = 'ת'; return a }
function setCompact (on) {
  ui.compact = !!on
  app.classList.toggle('compact', ui.compact)
  $('compactBtn').setAttribute('aria-pressed', String(ui.compact))
  $('convs').hidden = ui.compact; $('feed').hidden = !ui.compact; $('fstat').hidden = !ui.compact
  if (ui.compact) app.dataset.pane = 'list'
  renderList()
}

// ---------------------------------------------------------------- thread
const ICON = {
  pending: '<svg viewBox="0 0 16 11"><circle cx="8" cy="5.5" r="4.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 3.2v2.5l1.6 1" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  sent: '<svg viewBox="0 0 16 11"><path d="M3 5.8l2.7 2.7L12.5 1.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  delivered: '<svg viewBox="0 0 16 11"><path d="M1 5.8l2.7 2.7L10.5 1.8M6.6 8.4l.2.1L13.6 1.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4 2.6v10.8a.8.8 0 001.2.7l8.6-5.4a.8.8 0 000-1.4L5.2 1.9A.8.8 0 004 2.6z"/></svg>',
  pause: '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="3.5" y="2" width="3.2" height="12" rx="1"/><rect x="9.3" y="2" width="3.2" height="12" rx="1"/></svg>',
  reply: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5l7 7-7 7v-4.1c-5 0-8.5 1.6-11 5.1 1-5 4-10 11-11z"/></svg>'
}
function statusMark (st) {
  const s = el('span', st === 'read' ? 'st-read' : st === 'failed' ? 'st-failed' : '')
  if (st === 'failed') { s.textContent = '!'; s.title = 'לא נשלח · failed'; return s }
  s.append(svg(ICON[st === 'read' ? 'delivered' : st] || ICON.sent)); s.title = { pending: 'שולח… · sending', sent: 'נשלח · sent', delivered: 'נמסר · delivered', read: 'נקרא · read' }[st] || ''
  return s
}
function quote (conv, mid, { inComposer = false } = {}) {
  const list = state.msgs[conv.id] || []
  const t = list.find(m => m.id === mid)
  const q = el('span', 'q'); q.dataset.to = mid
  const who = t ? nameOf(conv, t.from) : '—'
  q.style.setProperty('--qc', t && t.from !== C.ME ? colorOf(t.from, partOf(conv, t.from)) : '#c4b5fd')
  q.append(el('span', 'qn', who), el('span', 'qt', t ? (t.voice ? `🎤 ${C.fmtDur(t.voice.sec)}` : firstLine(t.text)) : 'ההודעה לא זמינה · not loaded'))
  if (!inComposer) q.addEventListener('click', e => { e.stopPropagation(); jumpTo(mid) })
  return q
}
function wave (id, n = 34) { const h = hash(id); const out = []; for (let i = 0; i < n; i++) { const v = (Math.sin(i * 0.9 + (h % 97)) + Math.sin(i * 0.37 + (h % 13)) + 2.2) / 4.4; out.push(Math.max(0.12, Math.min(1, v))) } return out }
const playing = { id: null, raf: 0, t0: 0, sec: 0, btn: null, bars: null }
function stopVoice () { if (!playing.id) return; cancelAnimationFrame(playing.raf); playing.btn.textContent = ''; playing.btn.append(svg(ICON.play)); playing.bars.forEach(b => b.classList.remove('on')); playing.id = null }
function voiceEl (m) {
  const v = el('div', 'voice')
  const b = el('button', 'play'); b.type = 'button'; b.setAttribute('aria-label', 'השמעה · play (placeholder)'); b.append(svg(ICON.play))
  const w = el('div', 'wave'); const bars = wave(m.id).map(x => { const i = el('i'); i.style.height = Math.round(x * 100) + '%'; w.append(i); return i })
  const d = el('span', 'dur', C.fmtDur(m.voice.sec))
  b.addEventListener('click', e => { // a placeholder: animates over the duration (no audio is carried by the contract yet)
    e.stopPropagation()
    if (playing.id === m.id) { stopVoice(); return }
    stopVoice()
    Object.assign(playing, { id: m.id, t0: performance.now(), sec: Math.max(1, m.voice.sec), btn: b, bars })
    b.textContent = ''; b.append(svg(ICON.pause))
    const step = () => { const p = (performance.now() - playing.t0) / (playing.sec * 1000); const k = Math.floor(p * bars.length); bars.forEach((x, i) => x.classList.toggle('on', i <= k)); d.textContent = C.fmtDur(Math.min(playing.sec, (performance.now() - playing.t0) / 1000)); if (p >= 1) { stopVoice(); d.textContent = C.fmtDur(m.voice.sec); return } playing.raf = requestAnimationFrame(step) }
    playing.raf = requestAnimationFrame(step)
  })
  v.append(b, w, d)
  return v
}
const GAP = 5 * 60000
function renderThread ({ keep = 'auto' } = {}) {
  const t0 = performance.now()
  stats.threadRenders++
  const conv = convOf(ui.conv)
  const box = $('msgs'); const sc = $('scroller')
  const atBottom = nearBottom()
  const prevTop = sc.scrollTop
  stopVoice()
  box.textContent = ''
  $('noThread').hidden = !!conv; $('thHead').hidden = !conv; $('composer').hidden = !conv
  if (!conv) return
  renderHead(conv)
  const list = state.msgs[conv.id] || []
  const grp = conv.kind === 'group'
  const frag = document.createDocumentFragment()
  if (!list.length) { const e = el('div', 'sys', got ? 'אין עדיין הודעות בשיחה הזו · no messages yet' : 'טוען… · loading'); frag.append(e) }
  let lastDay = null
  for (let i = 0; i < list.length; i++) {
    const m = list[i]; const prev = list[i - 1]; const next = list[i + 1]
    const dk = dayKey(m.t)
    if (dk !== lastDay) { lastDay = dk; frag.append(el('div', 'day', dayLabel(m.t))) }
    if (m.sys) { const s = el('div', 'sys', m.text || ''); s.dir = 'auto'; frag.append(s); continue }
    const mine = m.from === C.ME
    const first = !prev || prev.sys || prev.from !== m.from || m.t - prev.t > GAP || dayKey(prev.t) !== dk
    const last = !next || next.sys || next.from !== m.from || next.t - m.t > GAP || dayKey(next.t) !== dk
    const row = el('div', `row ${mine ? 'mine' : 'theirs'}${grp && !mine ? ' grp' : ''}${first ? ' first' : ''}${last ? ' last' : ''}${m.st === 'pending' ? ' pending' : ''}`)
    row.dataset.id = m.id
    const p = partOf(conv, m.from)
    if (grp && !mine) { const g = el('span', 'gut'); if (last) g.append(personAv(conv, m.from)); row.append(g) }
    const bub = el('div', 'bub')
    if (grp && !mine && first) {
      const sn = el('span', 'snd', (p && p.name) || m.from); sn.style.setProperty('--sc', colorOf(m.from, p))
      if (p && p.phone) { const ph = el('bdi', 'ph ltr', p.phone); sn.append(ph) }
      if (p && p.genie) sn.append(document.createTextNode(' ✨'))
      bub.append(sn)
    }
    if (m.reply) bub.append(quote(conv, m.reply))
    if (m.voice) bub.append(voiceEl(m))
    const meta = el('span', 'meta'); meta.append(el('span', null, HM.format(m.t)))
    if (mine) meta.append(statusMark(m.st || 'sent'))
    if (!m.voice) { const tx = el('span', 'tx'); tx.dir = 'auto'; tx.textContent = m.text || ''; bub.append(tx) }
    bub.append(meta, el('span', 'clear'))
    bub.title = new Date(m.t).toLocaleString('he-IL')
    row.append(bub)
    const tools = el('span', 'tools'); const rb = el('button', 'icon-btn'); rb.type = 'button'; rb.setAttribute('aria-label', 'תגובה · Reply'); rb.append(svg(ICON.reply))
    rb.addEventListener('click', e => { e.stopPropagation(); setReply(m.id) })
    tools.append(rb); row.append(tools)
    bub.addEventListener('dblclick', () => setReply(m.id))
    frag.append(row)
    if (m.reacts && m.reacts.length) {
      const rr = el('div', `row-rx ${mine ? 'mine' : 'theirs'}${grp && !mine ? ' grp' : ''}`); const rx = el('div', 'rx')
      for (const r of m.reacts) { const s = el('span', r.me ? 'me' : ''); s.append(document.createTextNode(r.e)); if (r.n > 1) s.append(el('i', null, String(r.n))); s.title = `${r.n}`; rx.append(s) }
      rr.append(rx); frag.append(rr)
    }
  }
  box.append(frag)
  if (keep === 'bottom' || (keep === 'auto' && atBottom)) scrollBottom(false)
  else if (keep === 'auto') sc.scrollTop = prevTop
  stats.lastThreadMs = Math.round((performance.now() - t0) * 10) / 10
  updateToBot()
}
function renderHead (conv) {
  const a = $('thAv'); a.textContent = ''; const av = avatar(conv, 'sm'); a.append(av)
  $('thName').textContent = conv.title
  const sub = $('thSub'); sub.className = 's'
  const g = mainGenie(conv); const s = sessOf(g)
  if (conv.kind === 'group') sub.textContent = conv.participants.map(p => p.name).join(', ')
  else if (s) { sub.classList.add(s.act); sub.textContent = s.act === 'working' ? (s.tool ? `עובד · ${s.tool}…` : 'עובד…') : `${ACT_HE[s.act] || s.act} · ${s.m}` }
  else { const p = conv.participants.find(x => x.id !== C.ME); sub.textContent = p && p.phone ? '' : (g ? 'ג׳יני' : ''); if (p && p.phone) { const b = el('bdi', 'ltr', p.phone); sub.append(b) } }
  $('infoBtn').hidden = false
}
const nearBottom = () => { const sc = $('scroller'); return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80 }
function scrollBottom (smooth) { const sc = $('scroller'); sc.scrollTo({ top: sc.scrollHeight, behavior: smooth ? 'smooth' : 'auto' }); ui.newCount = 0; updateToBot() }
function updateToBot () {
  const show = !!ui.conv && !nearBottom()
  if (!show && ui.newCount) ui.newCount = 0
  $('tobot').classList.toggle('off', !show)
  $('newp').hidden = !ui.newCount; $('newp').textContent = ui.newCount ? `${ui.newCount} חדשות` : ''
}
function jumpTo (mid) {
  const r = $('msgs').querySelector(`.row[data-id="${CSS.escape(mid)}"]`)
  if (!r) { host && host.toast && host.toast('ההודעה כבר לא בהיסטוריה · not in history'); return }
  r.scrollIntoView({ block: 'center', behavior: 'smooth' })
  r.classList.remove('flash'); void r.offsetWidth; r.classList.add('flash')
}

function openConv (id, { focus = null, from = 'user' } = {}) {
  const conv = convOf(id); if (!conv) return
  const changed = ui.conv !== id
  ui.conv = id; ui.newCount = 0
  if (changed) setReply(null)
  app.dataset.pane = 'thread'
  renderThread({ keep: focus ? 'none' : 'bottom' })
  if (focus) requestAnimationFrame(() => jumpTo(focus))
  if (conv.unread) { conv.unread = 0; if (!ui.readOnly && host) host.publish(C.CHANNEL, { t: 'read', v: C.V, conv: id, at: Date.now() }) }
  scheduleList()
  if (ui.drawer) renderDrawer()
  if (from === 'user' && !TOUCH.matches) setTimeout(() => { if (!$('ta').disabled) $('ta').focus({ preventScroll: true }) }, 50)
}

// ---------------------------------------------------------------- session drawer
function setDrawer (on) {
  ui.drawer = !!on
  $('drawer').classList.toggle('open', ui.drawer); $('drawer').setAttribute('aria-hidden', String(!ui.drawer))
  app.classList.toggle('drawer-on', ui.drawer)
  $('infoBtn').setAttribute('aria-pressed', String(ui.drawer))
  if (ui.drawer) renderDrawer()
}
function bar (v, max = 100) { const b = el('div', 'bar' + (v >= 85 ? ' hot' : v >= 65 ? ' warn' : '')); const i = el('i'); b.append(i); requestAnimationFrame(() => { i.style.width = Math.max(0, Math.min(100, v / max * 100)) + '%' }); return b }
function kv (k, v, cls) { const r = el('div', 'kv'); r.append(el('span', null, k)); const b = el('b', cls || null); if (v instanceof Node) b.append(v); else b.textContent = v; r.append(b); return r }
function sessionCards (g, label) {
  const s = sessOf(g); const out = []
  if (!s) { const c = el('div', 'card'); c.append(el('h4', null, label ? `🫧 ${label}` : '🫧 סשן'), el('div', 'upd', 'אין נתוני סשן כרגע · no session data')); return [c] }
  // NOW: activity + tool
  const now = el('div', 'card'); now.dataset.sess = g
  now.append(el('h4', null, label ? `⚡ עכשיו · ${label}` : '⚡ עכשיו · now'))
  const n = el('div', 'now'); n.append(el('span', 'pulse ' + s.act), el('span', null, s.act === 'working' ? (s.tool ? `עובד · ` : 'עובד') : (ACT_HE[s.act] || s.act)))
  if (s.act === 'working' && s.tool) { const c = el('code', null, s.tool); c.style.font = '600 13px ui-monospace, Menlo, monospace'; n.append(c) }
  now.append(n)
  if (s.since) now.append(kv('זמן פעילות · uptime', dur(Date.now() - s.since)))
  out.push(now)
  // stats
  const g2 = el('div', 'grid2')
  const st1 = el('div', 'stat'); st1.dataset.k = 'ctx'; st1.append(el('div', 'v', s.ctx == null ? '—' : `${Math.round(s.ctx)}%`), el('div', 'l', 'הקשר · context'), bar(s.ctx || 0))
  const st2 = el('div', 'stat'); st2.dataset.k = 'cost'; st2.append(el('div', 'v ltr', usd(s.usd)), el('div', 'l', 'עלות · cost'))
  g2.append(st1, st2); out.push(g2)
  // model + effort
  const mc = el('div', 'card'); mc.append(el('h4', null, '🧠 מודל · model'))
  const pl = el('div', 'pills'); pl.style.justifyContent = 'flex-start'
  const mp = el('span', 'pill ' + s.tier); mp.dataset.k = 'model'; mp.append(document.createTextNode(s.m)); pl.append(mp)
  const ep = el('span', 'pill'); ep.dataset.k = 'effort'; ep.textContent = `⚡ ${s.eff}`; pl.append(ep)
  mc.append(pl)
  if (s.model && s.model !== s.m) { const b = el('bdi', 'ltr', s.model); mc.append(kv('מזהה · id', b)) }
  out.push(mc)
  // rate limits
  if (s.rl && (s.rl.h5 != null || s.rl.d7 != null)) {
    const rc = el('div', 'card'); rc.dataset.k = 'rl'; rc.append(el('h4', null, '⏱️ מגבלת קצב · rate limit'))
    if (s.rl.h5 != null) { rc.append(kv('5 שעות', `${Math.round(s.rl.h5)}%` + (s.rl.reset5 ? ` · מתאפס ${HM.format(s.rl.reset5)}` : '')), bar(s.rl.h5)) }
    if (s.rl.d7 != null) { rc.append(kv('7 ימים', `${Math.round(s.rl.d7)}%`), bar(s.rl.d7)) }
    out.push(rc)
  }
  // last tools
  if (s.tools.length) {
    const tc = el('div', 'card'); tc.append(el('h4', null, '🛠️ כלים אחרונים · last tools'))
    const ul = el('ul', 'tl'); ul.dataset.k = 'tools'
    for (const t of [...s.tools].reverse().slice(0, 8)) { const li = el('li'); li.append(el('code', null, t.n), el('span', 'ago', t.t ? ago(t.t) : '')); ul.append(li) }
    tc.append(ul); out.push(tc)
  }
  if (s.at) out.push(el('div', 'upd', `עודכן ${ago(s.at)} · updated`))
  return out
}
function renderDrawer () {
  const body = $('drBody'); body.textContent = ''
  const conv = convOf(ui.conv)
  if (!conv) { body.append(el('div', 'empty', 'בחרו שיחה · pick a conversation')); return }
  const g = mainGenie(conv); const s = sessOf(g)
  const who = el('div', 'who-card'); who.append(avatar(conv, 'xl'), el('div', 'nm', conv.title))
  const pills = el('div', 'pills')
  if (conv.kind === 'group') pills.append(el('span', 'pill', `👥 ${conv.participants.length} משתתפים`))
  if (s) { pills.append(el('span', 'pill ' + s.tier, s.m), el('span', 'pill st-' + s.act, `● ${ACT_HE[s.act] || s.act}`)) }
  who.append(pills); body.append(who)
  $('drTitle').textContent = conv.kind === 'group' ? 'פרטי הקבוצה · group' : (g ? 'מצב הסשן · session' : 'פרטים · details')
  if (conv.kind === 'group') {
    for (const gid of geniesOf(conv)) { const p = partOf(conv, gid); for (const c of sessionCards(genieKey(conv, gid) || gid, p ? p.name : gid)) body.append(c) }
    const pc = el('div', 'card'); pc.append(el('h4', null, `👥 משתתפים · ${conv.participants.length}`))
    const ul = el('ul', 'ppl')
    for (const p of conv.participants) {
      const li = el('li'); const a = el('span', 'av xs'); a.style.setProperty('--c', bgOf(p.id, p)); if (p.icon) a.append(el('span', 'emo', p.icon)); else a.textContent = initial(p.name)
      li.append(a, el('span', 'nm', p.name))
      if (p.genie) li.append(el('span', 'tag', 'ג׳יני'))
      if (p.phone) li.append(el('bdi', 'phone ltr', p.phone))
      ul.append(li)
    }
    pc.append(ul); body.append(pc)
  } else if (g) for (const c of sessionCards(g)) body.append(c)
  else {
    const p = conv.participants.find(x => x.id !== C.ME)
    const pc = el('div', 'card'); pc.append(el('h4', null, '👤 איש קשר · contact'))
    if (p && p.phone) pc.append(kv('טלפון · phone', el('bdi', 'ltr', p.phone)))
    pc.append(kv('הודעות · messages', String((state.msgs[conv.id] || []).length)))
    body.append(pc)
  }
}

// ---------------------------------------------------------------- composer
const ta = $('ta')
function setReply (mid) {
  ui.reply = mid
  const rp = $('rp'); rp.textContent = ''
  rp.hidden = !mid
  if (!mid) return
  const conv = convOf(ui.conv); if (!conv) return
  const x = el('button', 'icon-btn'); x.type = 'button'; x.setAttribute('aria-label', 'ביטול תגובה · Cancel reply'); x.textContent = '✕'
  x.addEventListener('click', () => setReply(null))
  rp.append(quote(conv, mid, { inComposer: true }), x)
  ta.focus({ preventScroll: true })
}
function autosize () { ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight + 2) + 'px'; const n = ta.value.length; $('cnt').hidden = n < 1800; $('cnt').textContent = `${n}/2000`; $('send').setAttribute('aria-disabled', String(!ta.value.trim() || ui.readOnly)) }
const rid = () => { const a = new Uint8Array(8); crypto.getRandomValues(a); return 'm' + [...a].map(x => (x % 36).toString(36)).join('') }
async function send () {
  if (ui.readOnly) { host && host.toast('צפייה בלבד · view only', 'warn'); return }
  const conv = convOf(ui.conv); if (!conv) return
  const id = rid()
  const msg = C.makeSend({ conv: conv.id, text: ta.value, reply: ui.reply, id })
  if (!msg) return
  // optimistic: Tami's bubble appears at once (pending), then sent / failed by the bus ack
  C.applyDelta(state, { msgs: { [conv.id]: [{ id, from: C.ME, t: msg.at, text: msg.text, reply: msg.reply, st: 'pending' }] } })
  ta.value = ''; setReply(null); autosize()
  renderThread({ keep: 'bottom' }); scheduleList()
  stats.sent.push({ id, conv: conv.id, at: msg.at })
  let r = { ok: false, error: 'unavailable' }
  try { r = host ? await host.publish(C.CHANNEL, msg) : r } catch {}
  const cur = (state.msgs[conv.id] || []).find(m => m.id === id)
  if (cur && cur.st === 'pending') cur.st = r.ok ? 'sent' : 'failed'
  stats.sent[stats.sent.length - 1].ack = r
  if (!r.ok && host) host.toast(r.error === 'forbidden' ? 'צפייה בלבד · view only' : `לא נשלח · ${r.error || 'error'}`, 'warn')
  if (ui.conv === conv.id) patchStatus(id)
}
function patchStatus (id) {
  const row = $('msgs').querySelector(`.row[data-id="${CSS.escape(id)}"]`); if (!row) return
  const m = (state.msgs[ui.conv] || []).find(x => x.id === id); if (!m) return
  row.classList.toggle('pending', m.st === 'pending')
  const meta = row.querySelector('.meta'); const old = meta && meta.lastChild
  if (old && meta.childNodes.length > 1) old.replaceWith(statusMark(m.st || 'sent'))
}
ta.addEventListener('input', autosize)
ta.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !TOUCH.matches) { e.preventDefault(); send() }
  if (e.key === 'Escape' && ui.reply) { e.preventDefault(); e.stopPropagation(); setReply(null) }
})
$('send').addEventListener('click', () => { if ($('send').getAttribute('aria-disabled') !== 'true') send() })

// ---------------------------------------------------------------- inputs
$('q').addEventListener('input', e => { ui.q = String(e.target.value || '').slice(0, 64).trim(); renderList() })
for (const b of document.querySelectorAll('.tabs .chip[data-f]')) b.addEventListener('click', () => {
  ui.filter = b.dataset.f
  for (const x of document.querySelectorAll('.tabs .chip[data-f]')) x.setAttribute('aria-pressed', String(x === b))
  if (ui.compact) setCompact(false); else renderList()
})
$('compactBtn').addEventListener('click', () => setCompact(!ui.compact))
$('back').addEventListener('click', () => { app.dataset.pane = 'list'; setDrawer(false) })
$('infoBtn').addEventListener('click', () => setDrawer(!ui.drawer))
$('thWho').addEventListener('click', () => setDrawer(true))
$('thWho').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDrawer(true) } })
$('drClose').addEventListener('click', () => setDrawer(false))
$('tobot').addEventListener('click', () => scrollBottom(true))
$('closeL').addEventListener('click', () => host && host.exit())
$('closeT').addEventListener('click', () => host && host.exit())
let scRaf = 0
$('scroller').addEventListener('scroll', () => { if (!scRaf) scRaf = requestAnimationFrame(() => { scRaf = 0; updateToBot() }) }, { passive: true })
addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented) return
  if (ui.drawer && !(NARROW.matches === false && innerWidth >= 1180)) { setDrawer(false); return }
  if (ui.reply) { setReply(null); return }
  if (NARROW.matches && app.dataset.pane === 'thread') { app.dataset.pane = 'list'; return }
  if (host) host.exit()
})

// ---------------------------------------------------------------- data in
function onData (d) {
  if (!d || typeof d !== 'object') return
  stats.recv++
  if (d.t === 'snapshot') {
    stats.snapshots++
    const keepConv = ui.conv
    // a local pending/sent bubble the feeder has not echoed yet survives the replace
    const mine = []
    for (const [cid, l] of Object.entries(state.msgs)) for (const m of l) if (m.from === C.ME && (m.st === 'pending' || m.st === 'sent')) mine.push([cid, m])
    state = C.applySnapshot(d)
    for (const [cid, m] of mine) if (convOf(cid) && !(state.msgs[cid] || []).some(x => x.id === m.id)) C.applyDelta(state, { msgs: { [cid]: [m] } })
    for (const c of localConvs.values()) if (!convOf(c.id) && !findGenieConv(c.genie)) state.convs.push(c)
    got = true
    if (keepConv && convOf(keepConv)) ui.conv = keepConv; else if (keepConv && !convOf(keepConv)) ui.conv = null
    if (ui.pendingIntent) { const it = ui.pendingIntent; ui.pendingIntent = null; applyIntent(it) }
    renderList(); renderThread({ keep: 'auto' }); if (ui.drawer) renderDrawer()
    return
  }
  if (d.t === 'delta') {
    stats.deltas++
    const beforeIds = new Set(ui.conv ? (state.msgs[ui.conv] || []).map(m => m.id) : [])
    const wasBottom = nearBottom()
    const ch = C.applyDelta(state, d)
    if (ui.conv && ch.removed.has(ui.conv)) ui.conv = null
    if (ui.conv && ch.msgs.has(ui.conv)) {
      // Arrival is identity-based, not a suffix of timestamp order: delayed messages may sort in the middle.
      const added = (state.msgs[ui.conv] || []).filter(m => !beforeIds.has(m.id) && m.from !== C.ME).length
      const conv = convOf(ui.conv)
      if (conv && conv.unread && document.visibilityState === 'visible' && (app.dataset.pane === 'thread' || !NARROW.matches)) { conv.unread = 0 }
      renderThread({ keep: wasBottom ? 'bottom' : 'auto' })
      if (!wasBottom && added) { ui.newCount += added; updateToBot() }
    } else if (ui.conv && ch.session.size) { const conv = convOf(ui.conv); if (conv) renderHead(conv) }
    if (ui.drawer && ch.session.size) renderDrawer()
    scheduleList()
    return
  }
  if (d.t === 'send') { // Tami sent from another device (or another panel in this tab)
    const m = { id: d.id, from: C.ME, t: d.at, text: d.text, reply: d.reply, st: 'sent' }
    if (!convOf(d.conv) || (state.msgs[d.conv] || []).some(x => x.id === d.id)) return
    const wasBottom = nearBottom()
    C.applyDelta(state, { msgs: { [d.conv]: [m] } })
    if (ui.conv === d.conv) renderThread({ keep: wasBottom ? 'bottom' : 'auto' })
    scheduleList()
    return
  }
  if (d.t === 'read') { const c = convOf(d.conv); if (c && c.unread) { c.unread = 0; scheduleList() } }
}

// ---------------------------------------------------------------- intent: open a genie's conversation
const localConvs = new Map()
function findGenieConv (g) {
  if (!g) return null
  return state.convs.find(c => c.kind === 'dm' && (c.genie === g || c.participants.some(p => p.genie === g))) ||
    state.convs.find(c => c.genie === g || c.participants.some(p => p.genie === g)) || null
}
function applyIntent (it) {
  if (!it || !it.genie) { app.dataset.pane = 'list'; return }
  if (!got) { ui.pendingIntent = it; return }
  setCompact(false)
  let c = findGenieConv(it.genie)
  if (!c && C.okId(it.genie)) { // no conversation yet: an empty one, local to this device, so Tami can start it
    c = C.cleanConv({ id: 'g-' + it.genie, title: it.label || it.genie, kind: 'dm', genie: it.genie, participants: [{ id: it.genie, name: it.label || it.genie, genie: it.genie }, { id: C.ME, name: 'תמי' }] })
    if (c) { localConvs.set(c.id, c); state.convs.unshift(c) }
  }
  if (c) { openConv(c.id, { from: 'intent' }); if (!NARROW.matches) setDrawer(true) }
}

// ---------------------------------------------------------------- host
function applyCtx (c) {
  ctx = c
  document.documentElement.dataset.theme = c.theme === 'light' ? 'light' : 'dark'
  ui.readOnly = !!c.readOnly
  ta.disabled = ui.readOnly
  ta.placeholder = ui.readOnly ? 'צפייה בלבד · view only' : 'הודעה…'
  $('cmpNote').textContent = ui.readOnly ? 'אין הרשאת כתיבה בלוח הזה · read-only' : 'נשלח לערוץ הלוח בלבד · bus only — לא לוואטסאפ'
  app.classList.toggle('panel', !!c.panel)
  $('closeL').hidden = !c.panel
  $('closeT').hidden = !c.panel || !NARROW.matches
  $('live').classList.toggle('on', !!c.bus)
  autosize()
}
NARROW.addEventListener('change', () => { if (ctx) $('closeT').hidden = !ctx.panel || !NARROW.matches })

window.__chat = {
  get state () { return state }, get ui () { return ui }, stats, get got () { return got }, get ctx () { return ctx },
  open: id => openConv(id), compact: on => setCompact(on), drawer: on => setDrawer(on), intent: it => applyIntent(it),
  atBottom: () => nearBottom(),
  publishRaw: v => host ? host.publish(C.CHANNEL, v) : Promise.resolve({ ok: false, error: 'unframed' }) // tests: bypasses the UI's read-only guard (the HOST must refuse)
}

renderList(); renderThread()
if (window.parent && window.parent !== window) {
  host = connect()
  host.on('init', c => applyCtx(c))
  host.on('bus', on => { $('live').classList.toggle('on', on); if (on && !got) host.requestSnapshot(C.CHANNEL) })
  host.on('intent', it => applyIntent(it))
  const c0 = await host.ready
  applyCtx(c0)
  host.setTitle('💬 שיחות')
  if (c0.panel) host.panelSize('wide')
  host.subscribe(C.CHANNEL, onData)
  if (c0.intent) applyIntent(c0.intent)
  // ask the room for the state; again a few times while nobody answered (a feeder may start after us)
  const ask = () => { if (!got) host.requestSnapshot(C.CHANNEL) }
  ask(); for (const ms of [1500, 4000, 9000, 20000]) setTimeout(ask, ms)
} else {
  const e = $('convs'); e.textContent = ''
  const d = el('div', 'empty'); d.append(el('b', null, '💬'), document.createTextNode('פתחו את השיחות מתוך לוח · open from a board'))
  e.append(d)
}
setInterval(() => { if (ui.drawer && document.visibilityState === 'visible') renderDrawer() }, 30000)
