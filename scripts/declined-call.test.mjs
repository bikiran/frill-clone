// Runnable tests for "Answer declined calls straight away" (lib/declined-call):
// someone presses Decline, the other phones stop and the AI receptionist takes
// the call. Runs the real routes: the app's decline, and Twilio's callback when
// the ring ends. With the setting off, every call must go as it did before.
//
//   npx tsx scripts/declined-call.test.mjs
//
// Zero-dependency: stubs answer the database (PostgREST), sign-in and Twilio.
// Made-up business and numbers; nothing leaves the machine. Exits non-zero on failure.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-only'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'https://colvy.example.test'
process.env.TWILIO_MASTER_ACCOUNT_SID = 'ACmaster'
process.env.TWILIO_MASTER_AUTH_TOKEN = 'test-master-token'
// A stand-in for the real-time voice server, on this machine: it takes
// WebSockets at /relay, answers 404 anywhere else, and never answers at /hang.
const http = await import('node:http')
const nodeCrypto = await import('node:crypto')
let sockets = 0, goodbyes = 0
const relay = http.createServer((q, r) => { if (q.url !== '/hang') { r.writeHead(404); r.end('Application not found') } })
relay.on('upgrade', (q, socket) => {
  socket.on('error', () => {})
  if (q.url === '/hang') return
  if (!q.url.startsWith('/relay')) { socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n'); return }
  sockets++
  const key = nodeCrypto.createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`)
  socket.on('data', d => { if (d[0] === 0x88) goodbyes++ })
})
await new Promise(r => relay.listen(0, '127.0.0.1', r))
const RELAY = `ws://127.0.0.1:${relay.address().port}`
process.env.VOICE_RELAY_URL = `${RELAY}/relay`
process.env.VOICE_RELAY_SECRET = 'test-relay-secret'
delete process.env.TWILIO_WEBHOOK_VERIFY

// ── A small PostgREST stand-in ──────────────────────────────────────────────
let tables = {}
let seq = 0
let fail = null   // (method, table, body) → a PostgREST error to answer with
const UNIQUE = { order_chat_events: ['company_id', 'order_id', 'status'] }
// Unique indexes on expressions: (existing row, new row) → clash?
const UNIQUE_FN = {}
// Column defaults the database would fill in.
const DEFAULTS = { messages: { delivery_channel: 'chat' } }
const tick = () => new Promise(r => setTimeout(r, 1))

const unquote = v => v.replace(/^"(.*)"$/, '$1')
const listOf = v => v.replace(/^\(|\)$/g, '').split(',').map(s => unquote(s.trim()))
const likeRe = p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*') + '$', 'i')
const field = (r, k) => {
  const [col, ...path] = k.split(/->>?/)
  return path.reduce((v, p) => v?.[p], r[col])
}
function test(op, val) {
  if (op.startsWith('not.')) { const t = test(op.slice(4), val); return r => !t(r) }
  const [o, ...rest] = op.split('.')
  const v = rest.join('.')
  return k => r => {
    const x = field(r, k)
    switch (o) {
      case 'eq': return String(x) === v
      case 'neq': return String(x) !== v
      case 'is': return v === 'null' ? x == null : String(x) === v
      case 'ilike': case 'like': return likeRe(v).test(String(x ?? ''))
      case 'in': return listOf(v).includes(String(x))
      case 'gte': return String(x ?? '') >= v
      case 'lte': return String(x ?? '') <= v
      case 'gt': return String(x ?? '') > v
      case 'lt': return String(x ?? '') < v
      case 'cs': { try { const want = JSON.parse(v); return Array.isArray(x) ? want.every(w => x.includes(w)) : true } catch { return true } }
      default: return true
    }
  }
}
// A filter "col=op.value" (or "col.op.value" inside or=(…)).
const filterOf = (k, v) => {
  if (v.startsWith('not.')) { const f = filterOf(k, v.slice(4)); return r => !f(r) }
  return test(v)(k)
}
function orFilter(v) {
  const parts = listOf(v)  // a,b — values here have no commas
  const fs = parts.map(p => { const m = p.match(/^([^.]+)\.(.*)$/); return m ? filterOf(m[1], m[2]) : () => false })
  return r => fs.some(f => f(r))
}

async function rest(u, method, headers, body) {
  await tick()
  const json = (b, status = 200) => new Response(b === undefined ? null : JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  const name = u.pathname.slice('/rest/v1/'.length)
  const err = fail && fail(method, name, body)
  if (err) return json(err, 400)
  if (name.startsWith('rpc/')) return json(null)
  const rows = (tables[name] ||= [])
  const filters = []
  let order = null, limit = null, offset = 0
  for (const [k, v] of u.searchParams) {
    if (k === 'select' || k === 'columns' || k === 'on_conflict') continue
    if (k === 'order') { const [col, dir] = v.split('.'); order = [col, dir !== 'desc']; continue }
    if (k === 'limit') { limit = Number(v); continue }
    if (k === 'offset') { offset = Number(v); continue }
    if (k === 'or') { filters.push(orFilter(v)); continue }
    filters.push(filterOf(k, v))
  }
  const hit = () => rows.filter(r => filters.every(f => f(r)))
  const one = /vnd\.pgrst\.object/.test(headers.get('accept') || '')
  const answer = list => {
    if (!one) return json(list)
    if (list.length === 1) return json(list[0])
    return json({ code: 'PGRST116', details: `The result contains ${list.length} rows`, hint: null, message: 'JSON object requested, multiple (or no) rows returned' }, 406)
  }
  if (method === 'POST' && u.searchParams.get('on_conflict') && /merge-duplicates/.test(headers.get('prefer') || '')) {
    const keys = u.searchParams.get('on_conflict').split(',')
    const out = []
    for (const n of (Array.isArray(body) ? body : [body])) {
      const have = rows.find(r => keys.every(k => String(r[k]) === String(n[k])))
      if (have) { Object.assign(have, n); out.push(have) } else { const row = { id: (++seq, crypto.randomUUID()), created_at: new Date().toISOString(), ...n }; rows.push(row); out.push(row) }
    }
    return answer(out)
  }
  if (method === 'POST') {
    const list = (Array.isArray(body) ? body : [body]).map(r => ({ id: (++seq, crypto.randomUUID()), created_at: new Date().toISOString(), ...(DEFAULTS[name] || {}), ...r }))
    const keys = UNIQUE[name], same = UNIQUE_FN[name]
    if ((keys && list.some(n => rows.some(r => keys.every(k => String(r[k]) === String(n[k]))))) || (same && list.some(n => rows.some(r => same(r, n))))) {
      return json({ code: '23505', details: null, hint: null, message: `duplicate key value violates unique constraint "${name}_uniq"` }, 409)
    }
    rows.push(...list)
    return answer(list)
  }
  if (method === 'PATCH') { const h = hit(); h.forEach(r => Object.assign(r, body)); return answer(h) }
  if (method === 'DELETE') { const h = hit(); tables[name] = rows.filter(r => !h.includes(r)); return answer(h) }
  let r = hit()
  if (order) { const [k, asc] = order; r = r.slice().sort((a, b) => (String(a[k] ?? '') < String(b[k] ?? '') ? -1 : String(a[k] ?? '') > String(b[k] ?? '') ? 1 : 0) * (asc ? 1 : -1)) }
  const total = r.length
  r = r.slice(offset, offset + Math.min(limit ?? 1000, 1000))   // Supabase answers with 1,000 rows at most
  if (/count=exact/.test(headers.get('prefer') || '')) return new Response(JSON.stringify(r), { status: 206, headers: { 'content-type': 'application/json', 'content-range': `${offset}-${offset + r.length - 1}/${total}` } })
  return answer(r)
}


// ── Twilio, sign-in and the rest of the internet ────────────────────────────
const USERS = { 'sam-token': 'aaaaaaaa-0000-4000-8000-000000000001', 'alex-token': 'aaaaaaaa-0000-4000-8000-000000000002', 'visitor-token': 'aaaaaaaa-0000-4000-8000-000000000003', 'stranger-token': 'aaaaaaaa-0000-4000-8000-000000000004' }
const NAMES = { [USERS['sam-token']]: 'Sam Test', [USERS['alex-token']]: 'Alex Test' }
let twilio = []          // what Twilio was asked to do
let legs = {}            // child call → its state at Twilio
let outside = []
const J = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
let onTwilio = null
function twilioApi(u, method, form) {
  if (method === 'GET') return J({ calls: Object.entries(legs).map(([sid, status]) => ({ sid, status, to: 'client:u_x' })) })
  const sid = u.pathname.split('/').at(-1).replace('.json', '')
  twilio.push({ sid, ...form })
  // As Twilio does: only a ringing call can be canceled.
  if (form.Status === 'canceled' && legs[sid] && legs[sid] !== 'ringing') return J({ code: 21220, message: 'Call is not in a state that can be canceled' }, 400)
  if (form.Status && legs[sid]) legs[sid] = form.Status
  onTwilio?.(sid)
  return J({ sid, status: form.Status })
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, headers, init.body ? JSON.parse(String(init.body)) : undefined)
  if (u.hostname === '127.0.0.1' && u.pathname === '/auth/v1/user') {
    const id = USERS[(headers.get('authorization') || '').replace('Bearer ', '')]
    return id ? J({ id, email: `${id.slice(-1)}@example.test`, user_metadata: {} }) : J({ message: 'bad token' }, 401)
  }
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/auth/v1/admin/users/')) {
    const id = u.pathname.split('/').at(-1)
    return J({ id, email: `${id.slice(-1)}@example.test`, user_metadata: { display_name: NAMES[id] || '' } })
  }
  if (u.hostname === 'api.twilio.com') return twilioApi(u, method, Object.fromEntries(new URLSearchParams(String(init.body || ''))))
  outside.push(String(u))
  return J({})
}
const { AsyncLocalStorage } = await import('node:async_hooks')
globalThis.AsyncLocalStorage = AsyncLocalStorage
const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external.js')
const inRequest = async fn => {
  const jobs = []
  const out = await workAsyncStorage.run({ route: '/test', afterContext: { after: t => { jobs.push(t) } } }, fn)
  for (const j of jobs) await (typeof j === 'function' ? j() : j)
  return out
}
const { NextRequest } = await import('next/server')
const { sign } = await import('../lib/twilio-signature.ts')
const R = await import('../lib/phone-receptionist.ts')
const declineRoute = await import('../app/api/calls/[callId]/decline/route.ts')
const ringEnded = await import('../app/api/twilio/voice/inbound-status/route.ts')
const settingsRoute = await import('../app/api/phone-agent/route.ts')

const CO = '11111111-1111-4111-8111-111111111111', CALL = 'cccccccc-0000-4000-8000-000000000001', OWNER = USERS['sam-token'], ALEX = USERS['alex-token']
const CALLER = '+61491570156', SHOP = '+61370101234'
const row = () => tables.calls[0]

const world = ({ mode = 'no_answer', onDecline = true, alsoNoAnswer = false, enabled = true, call = {}, ring = null, paused = false, phones = 3 } = {}) => {
  twilio = []; outside = []; onTwilio = null
  legs = Object.fromEntries(Array.from({ length: phones }, (_, i) => [`CAleg${i + 1}`, 'ringing']))
  tables = {
    companies: [{ id: CO, name: 'Reef Test Shop', owner_id: OWNER, number_provider: 'twilio', plan: 'enterprise' }],
    team_members: [
      { id: 't1', company_id: CO, user_id: ALEX, role: 'admin', status: 'active', email: '2@example.test' },
      { id: 't2', company_id: CO, user_id: USERS['visitor-token'], role: 'viewer', status: 'active', email: '3@example.test' },
    ],
    twilio_integrations: [{ id: 'i1', company_id: CO, account_sid: 'ACmaster', auth_token: 'test-master-token', voicemail_enabled: true, ring_seconds: 25 }],
    agent_policies: [
      { id: 'p1', company_id: CO, role_key: 'phone', action_key: 'answer_calls', autonomy: enabled ? 'act_within_limits' : 'off', limits: { mode, also_no_answer: alsoNoAnswer, ...(onDecline === null ? {} : { on_decline: onDecline }), test_numbers: [] } },
      ...(paused ? [{ id: 'p2', company_id: CO, role_key: null, action_key: '*', autonomy: 'off', limits: {} }] : []),
    ],
    calls: [{ id: CALL, company_id: CO, direction: 'inbound', provider: 'twilio', from_number: CALLER, to_number: SHOP, status: 'ringing_agents', twilio_call_sid: 'CAparent', ended_at: null, answered_by_user_id: null, routing_state: null, conversation_id: null, contact_id: null, created_at: new Date().toISOString(), ...call }],
    call_legs: Array.from({ length: phones }, (_, i) => ({ id: `l${i}`, call_id: CALL, company_id: CO, child_sid: `CAleg${i + 1}`, user_id: i ? ALEX : OWNER })),
    call_routing: ring ? [{ id: 'cr', company_id: CO, phone_number: SHOP, config: ring }] : [],
    push_tokens: [{ id: 'pt1', user_id: OWNER }, { id: 'pt2', user_id: ALEX }],
    agent_presence: [], conversations: [], contacts: [], messages: [],
  }
}
const decline = async (token = 'sam-token', id = CALL) => {
  const r = await inRequest(() => declineRoute.POST(new NextRequest(`https://colvy.example.test/api/calls/${id}/decline`, { method: 'POST', headers: token ? { authorization: `Bearer ${token}` } : {} }), { params: Promise.resolve({ callId: id }) }))
  return { status: r.status, ...(await r.json()) }
}
// Twilio's signed callback: the ring has ended.
const ended = async (form, query = '') => {
  const url = `https://colvy.example.test/api/twilio/voice/inbound-status?callRowId=${CALL}&companyId=${CO}&conversationId=&rang=3${query}`
  const fd = new URLSearchParams({ AccountSid: 'ACmaster', CallSid: 'CAparent', CallStatus: 'in-progress', DialCallDuration: '0', ...form })
  const signed = new FormData(); fd.forEach((v, k) => signed.append(k, v))
  const r = await inRequest(() => ringEnded.POST(new NextRequest(url, { method: 'POST', body: fd.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sign('test-master-token', url, signed) } })))
  return await r.text()
}
const took = xml => /<ConversationRelay|<Gather/.test(xml) ? 'ai' : /<Record/.test(xml) ? 'voicemail' : /<Dial/.test(xml) ? 'ringing' : /<Hangup/.test(xml) ? 'hangup' : xml

// ── The rules ───────────────────────────────────────────────────────────────
console.log('When the AI takes a declined call')
{
  const s = (o = {}) => ({ enabled: true, testNumbers: [], mode: 'no_answer', alsoNoAnswer: false, onDecline: true, ...o })
  const d = (o, c = {}) => R.aiAnswerDecision(s(o), { from: CALLER, moment: 'declined', ...c })
  ok(d() === 'declined' && d({ mode: 'after_hours' }) === 'declined', 'on, in both modes where the team’s phones ring')
  ok(d({ onDecline: false }) === null && d({ onDecline: undefined }) === null, 'off: no')
  ok(d({ mode: 'test' }) === null && d({ mode: 'always' }) === null && d({ enabled: false }) === null, 'not for test numbers only, always, or with the AI off')
  ok(d({}, { paused: true }) === null, 'not while all agents are paused')
  ok(R.aiAnswerDecision(s({ mode: 'after_hours' }), { from: CALLER, moment: 'no_answer' }) === null, 'out of hours + declined: a call nobody declined still goes to voicemail')
  ok(R.cleanReceptionist({ mode: 'no_answer', also_no_answer: false }).onDecline === false, 'settings saved before this read as off')
  ok(R.cleanReceptionist(R.receptionistLimits(R.cleanReceptionist({ mode: 'no_answer', onDecline: true }))).onDecline === true, 'saved and read back')
  ok(/straight away when someone declines/.test(R.receptionistSummary(s())) && !/declines/.test(R.receptionistSummary(s({ onDecline: false }))), 'the card’s summary says so, only when it’s on')
  ok(/out of hours, and straight away when someone declines/.test(R.receptionistSummary(s({ mode: 'after_hours' }))), 'and for out of hours')
  ok(!/declin/i.test(R.defaultGreeting('Reef Test Shop', { reason: 'declined', skills: R.DEFAULT_SKILLS, bookable: false })), 'the caller is never told they were declined')
}

console.log('Pressing Decline')
{
  world()
  let r = await decline()
  ok(r.status === 200 && r.ai === true, 'the AI takes it', r)
  ok(row().routing_state?.declined?.by === OWNER && row().routing_state.declined.name === 'Sam Test', 'noted on the call, with who', row().routing_state)
  ok(Object.values(legs).every(s => s === 'canceled') && twilio.length === 3, 'every other phone stops ringing', twilio)
  ok(twilio.every(t => t.Status === 'canceled') && !twilio.some(t => t.sid === 'CAparent'), 'only ringing phones are stopped; the caller is left alone', twilio)

  world(); tables.call_legs = tables.call_legs.slice(0, 1)
  await decline()
  ok(Object.values(legs).every(s => s === 'canceled'), 'a phone Colvy hadn’t heard about stops too', legs)

  world({ onDecline: false }); r = await decline()
  ok(r.ai === false && !twilio.length && !row().routing_state, 'setting off: nobody else’s phone is touched', { r, twilio })
  world({ onDecline: null }); r = await decline()
  ok(r.ai === false && !twilio.length, 'nor with settings saved before this')
  world({ paused: true }); r = await decline()
  ok(r.ai === false && !twilio.length && !row().routing_state, 'nor while agents are paused', r)

  world({ call: { answered_by_user_id: ALEX, status: 'in_progress' } }); r = await decline()
  ok(r.ai === false && !twilio.length, 'a call a teammate has answered is never touched', r)
  world({ call: { direction: 'outbound' } }); r = await decline()
  ok(r.ai === false && !twilio.length, 'nor an outgoing call')

  // A teammate answers in the same moment.
  world(); legs.CAleg2 = 'in-progress'; r = await decline()
  ok(legs.CAleg2 === 'in-progress', 'a phone that has just answered stays connected', legs)
}

console.log('Who can')
{
  for (const [who, token] of [['not signed in', null], ['a board visitor', 'visitor-token'], ['another business', 'stranger-token']]) {
    world(); const r = await decline(token)
    ok(r.status === 404 && !twilio.length && !row().routing_state, `${who}: refused`, r)
  }
  world(); const r = await decline('alex-token'); ok(r.ai === true, 'any of the team')
  const bad = await decline('sam-token', 'not-a-call'); ok(bad.status === 404, 'a made-up call id')
}

console.log('The ring ends')
{
  world(); await decline(); twilio = []
  let x = await ended({ DialCallStatus: 'canceled' })
  ok(took(x) === 'ai', 'after a decline, the AI answers the caller', x.slice(0, 200))
  ok(/declined by Sam Test/.test(row().cause || '') && /a team member declined/.test(row().cause), 'Call Diagnostics says who declined', row().cause)
  ok(row().routing_state?.phone_agent && row().status === 'completed' && !row().is_voicemail, 'the call is the AI’s, not a missed call', row().status)
  ok(!outside.length, 'no missed-call text or alert goes out', outside)

  world({ onDecline: false, phones: 1 })
  ok(took(await ended({ DialCallStatus: 'busy' }, `&soloUser=${OWNER}`)) === 'ai', 'setting off, “when nobody answers”: the AI still answers once every phone is done')

  world({ mode: 'after_hours', onDecline: false })
  ok(took(await ended({ DialCallStatus: 'busy' })) === 'voicemail', 'setting off, out of hours only: voicemail, as before')

  // One phone ringing: Twilio's callback can beat the app's Decline.
  world({ mode: 'after_hours', phones: 1 })
  const late = new Promise(res => setTimeout(() => res(decline()), 500))
  ok(took(await ended({ DialCallStatus: 'busy' }, `&soloUser=${OWNER}`)) === 'ai', 'a Decline that arrives just after the ring ended still counts')
  await late

  world({ mode: 'after_hours' })
  const t0 = Date.now()
  ok(took(await ended({ DialCallStatus: 'no-answer' })) === 'voicemail', 'nobody declined: voicemail, as before')
  ok(Date.now() - t0 < 3500, 'after only a short wait', Date.now() - t0)

  world(); const t1 = Date.now(); const y = await ended({ DialCallStatus: 'no-answer' })
  ok(took(y) === 'ai' && Date.now() - t1 < 900, 'nobody answered, and the AI takes it either way: no wait', Date.now() - t1)

  world(); await decline()
  ok(took(await ended({ DialCallStatus: 'canceled', CallStatus: 'completed' })) !== 'ai', 'the caller hung up: no AI')

  world(); await decline()
  ok(took(await ended({ DialCallStatus: 'completed', DialCallDuration: '40' })) === 'hangup' && !row().routing_state?.phone_agent, 'a teammate answered in the same moment: it’s their call')

  // The AI is already on the call when the Decline lands: its notes are kept.
  world({ phones: 1 })
  await ended({ DialCallStatus: 'busy' }, `&soloUser=${OWNER}`)
  const before = JSON.stringify(row().routing_state)
  const r = await decline()
  ok(r.ai === false && JSON.stringify(row().routing_state) === before, 'a late Decline never disturbs the AI’s call', r)
}

console.log('Ringing people in order')
{
  const ring = { strategy: 'in_order', order: { steps: [{ userId: OWNER, seconds: 20 }, { userId: ALEX, seconds: 20 }], thenAll: false, thenAllSeconds: 20, thenForward: null } }
  const q = `&soloUser=${OWNER}&route=main&step=0`
  world({ ring, onDecline: false, phones: 1 })
  const was = took(await ended({ DialCallStatus: 'busy' }, q))
  ok(was === 'ringing', 'setting off: the next person rings, as before', was)
  world({ ring, phones: 1 }); await decline()
  ok(took(await ended({ DialCallStatus: 'busy' }, q)) === 'ai', 'setting on: the AI takes it instead of the next person')
  world({ ring, phones: 1 })
  ok(took(await ended({ DialCallStatus: 'no-answer' }, q)) === 'ringing', 'setting on, not declined: the next person rings')
}

console.log('The settings')
{
  world({ onDecline: null })
  const auth = { authorization: 'Bearer sam-token', 'content-type': 'application/json' }
  const get = async () => (await inRequest(() => settingsRoute.GET(new NextRequest(`https://colvy.example.test/api/phone-agent?companyId=${CO}`, { headers: auth })))).json()
  const save = async b => (await inRequest(() => settingsRoute.PATCH(new NextRequest('https://colvy.example.test/api/phone-agent', { method: 'PATCH', headers: auth, body: JSON.stringify({ companyId: CO, ...b }) })))).json()
  ok((await get()).onDecline === false, 'starts off')
  const s = await save({ onDecline: true })
  ok(s.onDecline === true && (await get()).onDecline === true && tables.agent_policies[0].limits.on_decline === true, 'switched on and kept', s.error)
  await save({ greeting: 'Hi from {business}, this is the AI assistant.' })
  ok((await get()).onDecline === true, 'another change leaves it on')
}

console.log('The real-time voice server')
{
  const use = u => { process.env.VOICE_RELAY_URL = u }
  const handOver = async () => { world(); await decline(); const t0 = Date.now(); const x = await ended({ DialCallStatus: 'canceled' }); return { x, ms: Date.now() - t0 } }
  const turnByTurn = x => /<Gather/.test(x) && !/<ConversationRelay/.test(x)
  const quiet = console.error; const logged = []; console.error = (...a) => logged.push(a.join(' '))

  use(`${RELAY}/relay?a`); sockets = goodbyes = 0
  let r = await handOver()
  ok(/<ConversationRelay/.test(r.x) && row().routing_state.phone_agent.realtime === true, 'answering: the caller is connected in real time', r.x.slice(0, 200))
  ok(!/voice server/.test(row().cause), 'and nothing is said about it in Call Diagnostics', row().cause)
  await new Promise(res => setTimeout(res, 50))
  ok(sockets === 1 && goodbyes === 1, 'the check opens one connection and closes it properly', { sockets, goodbyes })
  await handOver()
  ok(sockets === 1, 'calls close together share the check', sockets)

  use(`${RELAY}/gone?b`); r = await handOver()
  ok(turnByTurn(r.x), 'switched off at the host (it answers “not found”): the AI takes the call turn by turn', r.x.slice(0, 200))
  ok(row().routing_state.phone_agent.realtime === false && row().routing_state.phone_agent.contextReady === true, 'with what it needs to know already read', row().routing_state.phone_agent)
  ok(/turn by turn, the real-time voice server isn’t answering/.test(row().cause) && /declined by Sam Test/.test(row().cause), 'Call Diagnostics says why, and who declined', row().cause)
  ok(logged.some(l => /voice server isn’t answering/.test(l)), 'and it’s in the server’s log')

  const free = await new Promise(res => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)) }) })
  use(`ws://127.0.0.1:${free}/relay`); r = await handOver()
  ok(turnByTurn(r.x), 'nothing there at all: turn by turn')
  use(`${RELAY}/hang`); r = await handOver()
  ok(turnByTurn(r.x) && r.ms < 4000, 'no answer: turn by turn, without keeping the caller waiting', r.ms)
  use('not an address'); r = await handOver()
  ok(turnByTurn(r.x), 'a mistyped address: turn by turn')
  use(`${RELAY}/relay?c`); r = await handOver()
  ok(/<ConversationRelay/.test(r.x), 'back in real time by itself once the server answers')

  const card = async () => (await inRequest(() => settingsRoute.GET(new NextRequest(`https://colvy.example.test/api/phone-agent?companyId=${CO}`, { headers: { authorization: 'Bearer sam-token' } })))).json()
  world(); let c = await card(); ok(c.realtime === true && c.realtimeUp === true, 'the settings card knows it’s answering', c)
  use(`${RELAY}/gone?d`); c = await card(); ok(c.realtime === true && c.realtimeUp === false, 'and when it isn’t', c)
  use(`${RELAY}/relay?e`)
  console.error = quiet
}

console.log('A call that never reached the voice server')
{
  const statusRoute = await import('../app/api/twilio/voice/status/route.ts')
  const over = async () => {
    const url = 'https://colvy.example.test/api/twilio/voice/status'
    const fd = new URLSearchParams({ AccountSid: 'ACmaster', CallSid: 'CAparent', CallStatus: 'no-answer' })
    const signed = new FormData(); fd.forEach((v, k) => signed.append(k, v))
    await inRequest(() => statusRoute.POST(new NextRequest(url, { method: 'POST', body: fd.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': sign('test-master-token', url, signed) } })))
  }
  world(); await decline(); await ended({ DialCallStatus: 'canceled' })
  ok(row().status === 'completed', 'handed over in real time')
  await over()
  ok(row().status === 'missed' && /wasn’t connected to the AI/.test(row().cause), 'the call ends without the AI ever hearing of it: a missed call, not “Answered by AI”', { s: row().status, c: row().cause })

  world(); await decline(); await ended({ DialCallStatus: 'canceled' })
  row().routing_state.phone_agent.contextReady = true   // the voice server said "start"
  await over()
  ok(row().status === 'completed', 'one that did reach it is left to the voice server to report, as before', row().status)
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
