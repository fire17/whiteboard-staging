// [chat] The CHAT data contract (lane R, Tami AC81C41B). Pure + isomorphic: the chat app page (public/apps/chat/chat.js),
// the fake feeder (agent/chat-fake-feeder.mjs) and tests normalise with the SAME code. No DOM, no Node APIs.
// Human-readable version: notes/chat-contract.md.
//
// Bus channel board:<CODE>:chat (big values are chunked by src/bus-chunks.js; the app SDK reassembles). Messages:
//   { t:'need-snapshot', v:1 }                              a viewer asks; whoever holds the state answers with a snapshot
//   { t:'snapshot', v:1, at, convs:[Conv], msgs:{ [convId]:[Msg] }, session:{ [genie]:Session } }      full replace
//   { t:'delta', v:1, at, convs?:[Conv], msgs?:{ [convId]:[Msg] }, gone?:{ convs?:[id], msgs?:{ [convId]:[id] } },
//                        session?:{ [genie]:Session|null } }   upserts by id (a Msg with a known id replaces it, e.g. st)
//   { t:'send', v:1, id, conv, text, reply?, at }           the composer (Tami). Never leaves the bus here.
//   { t:'read', v:1, conv, at }                             Tami opened a conversation (unread -> 0 on every device)
// Shapes:
//   Conv        { id, title, kind:'dm'|'group', genie?, icon?, participants:[Part], last?:{t,text,from}, unread, pinned?, muted? }
//   Part        { id, name, color?, phone?, genie?, icon? }        phone is shown MASKED (050•••1020) — masked here on ingest
//   Msg         { id, from, t, text? | voice:{sec}, reply?, reacts?, st?, sys? }   from = a Part id ('me' = Tami)
//                 reacts: { '👍': 2 } or { '👍': ['p1','me'] } -> [{ e, n, me }]   st: pending|sent|delivered|read|failed
//   Session     { m, model?, tier, eff, act, tool?, ctx, usd, rl?:{h5,d7}, tools:[{n,t}], since?, at? }
//                 Also accepts the genie-x map fields (agent/feeds/genie-activity.mjs): m tier eff st usd ctx tools last lastAge.
// Bounds: <= 100 conversations, <= 200 messages per conversation (oldest dropped), text <= 2000 chars, <= 64 participants,
// <= 12 recent tools. Ids are opaque ([A-Za-z0-9_.:@-]{1,64}) and must NOT carry a phone number / JID (7+ digits refused).
export const V = 1
export const CHANNEL = 'chat'
export const ME = 'me'
export const MAX_CONVS = 100
export const MAX_MSGS = 200
export const MAX_TEXT = 2000
export const MAX_PARTS = 64
export const MAX_TOOLS = 12
const ID_RE = /^[A-Za-z0-9_.:@-]{1,64}$/
const COLOR_RE = /^#[0-9a-fA-F]{6}$/
const TOOL_RE = /^[A-Za-z0-9_.:/×-]{1,64}$/
const TIERS = new Set(['opus', 'sonnet', 'haiku', 'fable', 'other', 'none'])
const STS = new Set(['pending', 'sent', 'delivered', 'read', 'failed'])
const ACTS = { busy: 'working', working: 'working', waiting: 'waiting', idle: 'idle', shell: 'idle', offline: 'offline', asleep: 'offline' }
const BAD = new Set(['__proto__', 'constructor', 'prototype'])
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x)
const num = (x, lo, hi) => { const n = Number(x); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : null }

export const okId = id => typeof id === 'string' && ID_RE.test(id) && !BAD.has(id) && !/\d{7,}/.test(id)
// control characters out (keeps \n and \t), length-capped. Rendered with textContent ONLY (never HTML).
export function cleanText (s, max = MAX_TEXT) {
  if (s == null) return ''
  return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g, '').slice(0, max)
}
const short = (s, max) => cleanText(s, max).replace(/\s+/g, ' ').trim()

// 050•••1020 style. Raw digits never survive ingest; +972 becomes a local 0.
export function maskPhone (p) {
  let d = String(p == null ? '' : p).replace(/\D/g, '')
  if (!d) return ''
  if (d.startsWith('972')) d = '0' + d.slice(3)
  if (d.length < 7) return '•••'
  return d.slice(0, 3) + '•••' + d.slice(-4)
}
const isMasked = s => typeof s === 'string' && /^\d{0,3}•••\d{0,4}$/.test(s)

export function cleanPart (p) {
  if (!isObj(p) || !okId(p.id)) return null
  const o = { id: p.id, name: short(p.name, 60) }
  if (typeof p.color === 'string' && COLOR_RE.test(p.color)) o.color = p.color
  if (p.phone != null && p.phone !== '') { const m = isMasked(p.phone) ? p.phone : maskPhone(p.phone); if (m) o.phone = m }
  if (p.genie != null && okId(String(p.genie))) o.genie = String(p.genie)
  if (p.icon) o.icon = short(p.icon, 8)
  return o
}

function cleanReacts (r) {
  const out = []
  if (Array.isArray(r)) { for (const x of r) if (isObj(x) && x.e) { const n = num(x.n, 0, 1e6); if (n) out.push({ e: short(x.e, 8), n, me: !!x.me }) } } else if (isObj(r)) {
    for (const [e, v] of Object.entries(r)) {
      if (BAD.has(e) || !e) continue
      if (Array.isArray(v)) { if (v.length) out.push({ e: short(e, 8), n: Math.min(v.length, 1e6), me: v.includes(ME) }) } else { const n = num(v, 0, 1e6); if (n) out.push({ e: short(e, 8), n: Math.round(n), me: false }) }
    }
  }
  return out.slice(0, 12)
}

export function cleanMsg (m) {
  if (!isObj(m) || !okId(m.id) || !okId(String(m.from || ''))) return null
  const t = num(m.t, 0, 8.64e15)
  if (t == null) return null
  const o = { id: m.id, from: String(m.from), t: Math.round(t) }
  if (isObj(m.voice)) o.voice = { sec: Math.round(num(m.voice.sec, 0, 36000) || 0) }
  else o.text = cleanText(m.text)
  if (m.reply != null && okId(String(m.reply))) o.reply = String(m.reply)
  const rx = cleanReacts(m.reacts); if (rx.length) o.reacts = rx
  if (STS.has(m.st)) o.st = m.st
  if (m.sys) o.sys = true
  return o
}

export function cleanConv (c) {
  if (!isObj(c) || !okId(c.id)) return null
  const parts = (Array.isArray(c.participants) ? c.participants : []).slice(0, MAX_PARTS).map(cleanPart).filter(Boolean)
  const o = { id: c.id, title: short(c.title, 80) || c.id, kind: c.kind === 'group' ? 'group' : 'dm', participants: parts, unread: Math.round(num(c.unread, 0, 99999) || 0) }
  if (c.genie != null && okId(String(c.genie))) o.genie = String(c.genie)
  if (c.icon) o.icon = short(c.icon, 8)
  if (isObj(c.last)) { const t = num(c.last.t, 0, 8.64e15); if (t != null) o.last = { t, text: short(c.last.text, 140), from: okId(String(c.last.from || '')) ? String(c.last.from) : '' } }
  if (c.pinned) o.pinned = true
  if (c.muted) o.muted = true
  return o
}

const fmtModel = s => short(s, 40)
export function cleanSession (s) {
  if (!isObj(s)) return null
  const o = {}
  o.m = fmtModel(s.m || s.model || '—') || '—'
  if (s.model && s.model !== s.m) o.model = fmtModel(s.model)
  o.tier = TIERS.has(s.tier) ? s.tier : 'other'
  o.eff = short(s.eff || s.effort || '—', 16) || '—'
  o.act = ACTS[s.act] || ACTS[s.st] || (s.on === 0 ? 'offline' : 'idle')
  const tool = s.tool != null ? String(s.tool) : null
  if (tool && TOOL_RE.test(tool)) o.tool = tool
  o.ctx = num(s.ctx, 0, 100)
  o.usd = num(s.usd ?? s.cost, 0, 1e7)
  if (isObj(s.rl)) o.rl = { h5: num(s.rl.h5, 0, 100), d7: num(s.rl.d7, 0, 100), reset5: num(s.rl.reset5, 0, 8.64e15), reset7: num(s.rl.reset7, 0, 8.64e15) }
  let tools = []
  if (Array.isArray(s.tools)) tools = s.tools.map(x => isObj(x) ? { n: String(x.n || x.name || ''), t: num(x.t, 0, 8.64e15) } : { n: String(x), t: null })
  else if (typeof s.tools === 'string') tools = s.tools.split('·').map(x => ({ n: x.trim(), t: null })) // genie-x: 'Read · Edit · Bash'
  o.tools = tools.filter(x => TOOL_RE.test(x.n)).slice(-MAX_TOOLS)
  if (!o.tools.length && typeof s.last === 'string' && TOOL_RE.test(s.last)) o.tools = [{ n: s.last, t: Number.isFinite(s.lastAge) ? Date.now() - s.lastAge * 1000 : null }]
  o.since = num(s.since, 0, 8.64e15)
  o.at = num(s.at, 0, 8.64e15)
  return o
}

export const emptyState = () => ({ v: V, at: 0, convs: [], msgs: {}, session: {} })

function putMsgs (state, convId, list, { replace = false } = {}) {
  if (!okId(convId) || !Array.isArray(list)) return 0
  const cur = replace ? [] : (state.msgs[convId] || [])
  const byId = new Map(cur.map(m => [m.id, m]))
  let n = 0
  for (const raw of list) { const m = cleanMsg(raw); if (m) { byId.set(m.id, { ...(byId.get(m.id) || {}), ...m }); n++ } }
  const all = [...byId.values()].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1))
  state.msgs[convId] = all.length > MAX_MSGS ? all.slice(-MAX_MSGS) : all
  return n
}
function refreshLast (state, convId) {
  const c = state.convs.find(x => x.id === convId); const l = state.msgs[convId]
  if (!c || !l || !l.length) return
  const m = l[l.length - 1]
  if (!c.last || c.last.t <= m.t) c.last = { t: m.t, text: m.voice ? `🎤 ${fmtDur(m.voice.sec)}` : short(m.text, 140), from: m.from }
}
const sortConvs = state => { state.convs.sort((a, b) => (!!b.pinned - !!a.pinned) || ((b.last ? b.last.t : 0) - (a.last ? a.last.t : 0))); if (state.convs.length > MAX_CONVS) state.convs.length = MAX_CONVS }

// full replace -> a NEW state
export function applySnapshot (snap) {
  const s = emptyState()
  if (!isObj(snap)) return s
  s.at = num(snap.at, 0, 8.64e15) || Date.now()
  const seen = new Set()
  for (const raw of (Array.isArray(snap.convs) ? snap.convs : []).slice(0, MAX_CONVS * 2)) { const c = cleanConv(raw); if (c && !seen.has(c.id)) { seen.add(c.id); s.convs.push(c) } }
  if (isObj(snap.msgs)) for (const [cid, list] of Object.entries(snap.msgs)) if (seen.has(cid)) { putMsgs(s, cid, list, { replace: true }); refreshLast(s, cid) }
  if (isObj(snap.session)) for (const [g, x] of Object.entries(snap.session)) { if (!okId(g)) continue; const o = cleanSession(x); if (o) s.session[g] = o }
  sortConvs(s)
  return s
}

// upserts IN PLACE; -> { convs:Set(changed conv ids), msgs:Map(convId -> Set(msg ids)), session:Set(genies), removed:Set(conv ids) }
export function applyDelta (state, d) {
  const ch = { convs: new Set(), msgs: new Map(), session: new Set(), removed: new Set() }
  if (!isObj(d)) return ch
  if (Array.isArray(d.convs)) for (const raw of d.convs.slice(0, MAX_CONVS)) {
    const c = cleanConv(raw); if (!c) continue
    const i = state.convs.findIndex(x => x.id === c.id)
    if (i >= 0) state.convs[i] = { ...state.convs[i], ...c, participants: c.participants.length ? c.participants : state.convs[i].participants, last: c.last || state.convs[i].last }
    else state.convs.push(c)
    ch.convs.add(c.id)
  }
  if (isObj(d.msgs)) for (const [cid, list] of Object.entries(d.msgs)) {
    if (!state.convs.some(x => x.id === cid) || !Array.isArray(list)) continue
    const ids = new Set(list.map(m => m && m.id).filter(okId))
    if (putMsgs(state, cid, list.slice(0, MAX_MSGS))) { refreshLast(state, cid); ch.msgs.set(cid, ids); ch.convs.add(cid) }
  }
  if (isObj(d.gone)) {
    for (const id of Array.isArray(d.gone.convs) ? d.gone.convs : []) { const i = state.convs.findIndex(x => x.id === id); if (i >= 0) { state.convs.splice(i, 1); delete state.msgs[id]; ch.removed.add(id) } }
    if (isObj(d.gone.msgs)) for (const [cid, ids] of Object.entries(d.gone.msgs)) if (state.msgs[cid] && Array.isArray(ids)) { const g = new Set(ids); state.msgs[cid] = state.msgs[cid].filter(m => !g.has(m.id)); ch.convs.add(cid); ch.msgs.set(cid, new Set()) }
  }
  if (isObj(d.session)) for (const [g, x] of Object.entries(d.session)) {
    if (!okId(g)) continue
    if (x === null) { delete state.session[g]; ch.session.add(g); continue }
    const o = cleanSession({ ...(state.session[g] || {}), ...x }); if (o) { state.session[g] = o; ch.session.add(g) }
  }
  state.at = num(d.at, 0, 8.64e15) || Date.now()
  sortConvs(state)
  return ch
}

// the composer's bus message (validated; null = refuse)
export function makeSend ({ conv, text, reply, id, at = Date.now() }) {
  const tx = cleanText(text).trim()
  if (!okId(conv) || !okId(id) || !tx) return null
  const o = { t: 'send', v: V, id, conv, text: tx, at }
  if (reply && okId(reply)) o.reply = reply
  return o
}

// compact view: genie <-> person messages only. A message counts when its conversation has a genie AND
//   it was sent by a genie, or by Tami ('me'), or by anyone in a 1:1 genie conversation.
// Excluded: system lines, conversations without a genie, human-to-human chatter inside a group.
export const genieIds = conv => { const s = new Set((conv && conv.participants || []).filter(p => p.genie).map(p => p.id)); if (conv && conv.genie) s.add(conv.genie); return s }
export function isGeniePerson (conv, msg) {
  if (!conv || !msg || msg.sys) return false
  const g = genieIds(conv)
  if (!g.size) return false
  return g.has(msg.from) || msg.from === ME || conv.kind === 'dm'
}

export function fmtDur (sec) { sec = Math.max(0, Math.round(Number(sec) || 0)); const m = Math.floor(sec / 60); const s = sec % 60; return `${m}:${String(s).padStart(2, '0')}` }
