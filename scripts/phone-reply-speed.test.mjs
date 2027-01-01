// Runnable tests for how soon the AI phone agent starts its replies, and that
// being quick never costs a call its record. Runs the real relay route
// (app/api/phone-agent/relay) with a database that takes its time, as the real
// one does, and a stand-in for the AI.
//
//   npx tsx scripts/phone-reply-speed.test.mjs
//
// Zero-dependency. Made-up business, caller and numbers; nothing leaves the
// machine. Exits non-zero on failure.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-only'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'https://colvy.example.test'
process.env.VOICE_RELAY_SECRET = 'test-relay-secret'
process.env.ANTHROPIC_API_KEY = 'test-only'
delete process.env.PHONE_AGENT_MODEL

// ── A small PostgREST stand-in, as slow as it's told to be ──────────────────
let tables = {}, seq = 0, dbMs = 0, reads = []
let gate = null           // (method, table, body) → holds that one request up until it resolves
const fail = null
const UNIQUE = { messages: ['id'] }
const UNIQUE_FN = {}
const DEFAULTS = { messages: { delivery_channel: 'chat' } }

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
  reads.push(`${method} ${u.pathname.slice('/rest/v1/'.length)}`)
  await new Promise(r => setTimeout(r, dbMs))
  await gate?.(method, u.pathname.slice('/rest/v1/'.length), body)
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


// ── The AI, and the rest of the internet ────────────────────────────────────
let ai = []               // what the AI was asked
let answer = () => ({ text: ['We close at ', 'five today.'] })   // (request) → { text, tool?, firstMs, gapMs }
let outside = []
const wait = ms => new Promise(r => setTimeout(r, ms))
function model(body) {
  ai.push({ at: performance.now(), ...body })
  if (!body.stream) return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: 'max_tokens', usage: { input_tokens: 0, cache_creation_input_tokens: 900, output_tokens: 0 } }), { headers: { 'content-type': 'application/json' } })
  const a = answer(body)
  const enc = new TextEncoder()
  const ev = (c, type, o) => c.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`))
  return new Response(new ReadableStream({
    async start(c) {
      ev(c, 'message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 20, cache_read_input_tokens: 900, output_tokens: 1 } } })
      await wait(a.firstMs || 0)
      let i = 0
      if (a.text?.length) {
        ev(c, 'content_block_start', { index: i, content_block: { type: 'text', text: '' } })
        for (const t of a.text) { ev(c, 'content_block_delta', { index: i, delta: { type: 'text_delta', text: t } }); await wait(a.gapMs || 0) }
        ev(c, 'content_block_stop', { index: i++ })
      }
      if (a.tool) {
        ev(c, 'content_block_start', { index: i, content_block: { type: 'tool_use', id: `tu_${ai.length}`, name: a.tool[0], input: {} } })
        ev(c, 'content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(a.tool[1]) } })
        ev(c, 'content_block_stop', { index: i++ })
      }
      ev(c, 'message_delta', { delta: { stop_reason: a.tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 12 } })
      ev(c, 'message_stop', {})
      c.close()
    },
  }), { headers: { 'content-type': 'text/event-stream' } })
}
let prexty = null
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, new Headers(init.headers || {}), init.body ? JSON.parse(String(init.body)) : undefined)
  if (u.hostname === 'api.anthropic.com') return model(JSON.parse(String(init.body)))
  if (prexty && u.hostname === 'prexty.example.test') return prexty(u)
  outside.push(String(u))
  return new Response('{}', { headers: { 'content-type': 'application/json' } })
}
const { AsyncLocalStorage } = await import('node:async_hooks')
globalThis.AsyncLocalStorage = AsyncLocalStorage
const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external.js')
const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/phone-agent/relay/route.ts')
const { newPhoneCall, noteIdOf } = await import('../lib/phone-agent.ts')
const { sealCall, openCall } = await import('../lib/phone-memo.ts')
const { modelForNow, getAiSettings, clearAiSettingsCache } = await import('../lib/ai-models.ts')
const log = console.log, warn = console.warn
let lines = []
console.log = (...a) => (/^\[phone agent\]/.test(String(a[0])) ? lines.push(a.join(' ')) : log(...a))

const CO = '11111111-1111-4111-8111-111111111111', CALL = 'cccccccc-0000-4000-8000-000000000001', CONV = 'dddddddd-0000-4000-8000-000000000001', CUST = 'eeeeeeee-0000-4000-8000-000000000001'
const CALLER = '+61491570156', SHOP = '+61370101234'
const row = () => tables.calls[0]
const state = () => row().routing_state.phone_agent
const notes = () => tables.messages.filter(m => m.metadata?.phone_agent)
const world = () => {
  ai = []; outside = []; reads = []; lines = []; dbMs = 0; prexty = null; gate = null
  answer = () => ({ text: ['We close at ', 'five today.'] })
  tables = {
    companies: [{ id: CO, name: 'Reef Test Shop', plan: 'enterprise' }],
    contacts: [{ id: CUST, company_id: CO, name: 'Robin Test', phone: CALLER }],
    conversations: [{ id: CONV, company_id: CO, channel: 'sms', status: 'open', contact_id: CUST }],
    messages: [],
    calls: [{ id: CALL, company_id: CO, direction: 'inbound', from_number: CALLER, to_number: SHOP, caller_name: 'Robin Test', status: 'in_progress', answered_at: new Date(Date.now() - 20_000).toISOString(), conversation_id: CONV, contact_id: CUST, routing_state: { routing: { route: 'main' }, phone_agent: { ...newPhoneCall('Reef Test Shop'), realtime: true } } }],
  }
}
/** One event from the voice server. Returns the lines as they arrive, each with when. */
const send = async (body, { secret = 'test-relay-secret' } = {}) => {
  const jobs = []
  const t0 = performance.now()
  const res = await workAsyncStorage.run({ route: '/test', afterContext: { after: t => { jobs.push(typeof t === 'function' ? Promise.resolve().then(t) : t) } } }, () =>
    POST(new NextRequest('https://colvy.example.test/api/phone-agent/relay', { method: 'POST', headers: { 'content-type': 'application/json', 'x-relay-secret': secret }, body: JSON.stringify({ callRowId: CALL, companyId: CO, ...body }) })))
  if (!/ndjson/.test(res.headers.get('content-type') || '')) { const j = await res.json(); return { status: res.status, ...j, ms: performance.now() - t0, settle: () => Promise.all(jobs) } }
  const out = []
  let buf = ''
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buf += chunk
    for (let nl; (nl = buf.indexOf('\n')) >= 0; buf = buf.slice(nl + 1)) out.push({ ...JSON.parse(buf.slice(0, nl)), ms: performance.now() - t0 })
  }
  await Promise.all(jobs)
  return { status: res.status, lines: out, said: out.filter(l => l.t === 'text').map(l => l.text).join(''), at: t => out.find(l => l.t === t)?.ms, done: out.find(l => l.t === 'done') }
}
const begin = async () => { const s = await send({ event: 'start' }); await s.settle(); return s.memo }

console.log('The start of a call')
world()
{
  const s = await send({ event: 'start' }); await s.settle()
  ok(s.ok === true && typeof s.memo === 'string', 'Colvy hands the voice server the call to hold', Object.keys(s))
  const raw = Buffer.from(s.memo, 'base64url').toString('latin1')
  ok(!/Robin|Reef|61491570156|phone_agent/.test(raw + s.memo), 'sealed: nothing about the business or caller can be read from it')
  ok(ai.length === 1 && ai[0].max_tokens === 0 && !ai[0].stream, 'the AI reads its instructions while the greeting plays', ai.map(a => a.max_tokens))
  const r = await send({ event: 'prompt', said: 'When do you close?', memo: s.memo, n: 1 })
  const first = ai[0], real = ai[1]
  ok(JSON.stringify(first.system[0]) === JSON.stringify(real.system[0]) && JSON.stringify(first.tools) === JSON.stringify(real.tools) && first.model === real.model && JSON.stringify(first.output_config) === JSON.stringify(real.output_config) && first.system[0].cache_control?.type === 'ephemeral',
    'word for word what the first reply sends, so it can be reused')
  ok(r.said === 'We close at five today.', 'and the caller is answered', r.said)
  ok(lines.length === 1 && /"textMs":\d+/.test(lines[0]) && !/close|Robin|614/.test(lines[0]), 'the log says where the time went, and nothing that was said', lines)
}

console.log('A reply doesn’t wait for the database')
world()
{
  let memo = await begin()
  dbMs = 250
  let r = await send({ event: 'prompt', said: 'When do you close?', memo, n: 1 })
  ok(r.at('text') < 150, 'the first words come before the database could have answered once', r.at('text'))
  ok(r.at('last') < 200 && r.done.ms > r.at('last') + 400, 'the reply is marked finished at once; the call is saved after', [r.at('last'), r.done.ms])
  ok(state().turns.map(t => t.text).join('|') === 'When do you close?|We close at five today.' && state().n === 1, 'the call is saved', state().turns)
  ok(row().routing_state.routing?.route === 'main', 'with everything else on it kept')
  ok(notes().length === 1 && notes()[0].id === noteIdOf(CALL) && /Caller: When do you close\?/.test(notes()[0].content), 'and its transcript')
  // The next turn, on the memo the last one gave back
  reads = []
  r = await send({ event: 'prompt', said: 'And tomorrow?', memo: r.done.memo, n: 2 })
  ok(r.at('text') < 150, 'the next reply is as quick', r.at('text'))
  const asked = ai.at(-1).messages.map(m => m.content.map(c => c.text).join(' '))
  ok(asked.slice(-3).join('|') === 'When do you close?|We close at five today.|And tomorrow?', 'and knows everything said so far', asked)
  ok(state().turns.length === 4 && notes().length === 1, 'still one transcript', [state().turns.length, notes().length])
}

console.log('The held call is only trusted when it’s Colvy’s own, for this call')
world()
{
  const memo = await begin()
  const want = { callRowId: CALL, companyId: CO }
  ok(openCall(memo, want)?.id === CALL, 'opens for its own call')
  ok(openCall(memo, { ...want, callRowId: 'another' }) === null && openCall(memo, { ...want, companyId: 'another' }) === null, 'not for another call or business')
  const bent = Buffer.from(memo, 'base64url'); bent[40] ^= 1
  ok(openCall(bent.toString('base64url'), want) === null && openCall('nonsense', want) === null && openCall(null, want) === null, 'not when changed, or made up')
  const was = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'someone-else'
  const forged = sealCall({ id: CALL, company_id: CO })
  process.env.SUPABASE_SERVICE_ROLE_KEY = was
  ok(openCall(forged, want) === null, 'not when sealed with another key')
  const real = Date.now; Date.now = () => real() + 3 * 3600_000
  ok(openCall(memo, want) === null, 'not hours later'); Date.now = real
  reads = []
  const r = await send({ event: 'prompt', said: 'Hello?', memo: forged, n: 1 })
  ok(r.said === 'We close at five today.' && reads[0] === 'GET calls' && state().turns.length === 2, 'the caller is still answered, from the database', reads.slice(0, 2))
  ok((await send({ event: 'prompt', said: 'Hi', memo, n: 1 }, { secret: 'wrong' })).status === 403, 'and nobody without the secret gets in')
  ok((await send({ event: 'prompt', said: 'Hi', memo, n: 1, companyId: 'another' })).status === 404, 'nor with another business’s name')
}

console.log('A voice server from before this')
world()
{
  await send({ event: 'start' }).then(s => s.settle())
  const r = await send({ event: 'prompt', said: 'When do you close?' })
  ok(r.said === 'We close at five today.' && r.done.end === false && state().turns.length === 2 && notes().length === 1, 'works as it did: answered from the database, and saved', r.lines)
}

console.log('Talking over the AI')
world()
{
  let r = await send({ event: 'prompt', said: 'When do you close?', memo: await begin(), n: 1 })
  r = await send({ event: 'prompt', said: 'No, on Sunday', memo: r.done.memo, heard: 'We close at', n: 2 })
  ok(state().turns[1].text === 'We close at —', 'what they heard of the last reply is what’s kept', state().turns)
  r = await send({ event: 'prompt', said: 'in Richmond?', memo: r.done.memo, cut: [{ said: 'Do you have rummy nose', heard: '' }, { said: 'tetras', heard: 'Let me' }], n: 5 })
  ok(state().turns.slice(4).map(t => `${t.who}:${t.text}`).join('|') === 'caller:Do you have rummy nose|caller:tetras|agent:Let me —|caller:in Richmond?|agent:We close at five today.', 'words from replies they cut short aren’t lost', state().turns.slice(4))
  const roles = ai.at(-1).messages.map(m => m.role)
  ok(roles.every((x, i) => i === 0 || x !== roles[i - 1]), 'and the AI gets a proper conversation', roles)
}

console.log('A reply that was cut off finishes saving late')
world()
{
  const memo = await begin()
  dbMs = 30
  answer = b => (/slow/.test(JSON.stringify(b.messages.at(-1))) ? { text: ['Old reply.'], firstMs: 500 } : { text: ['New reply.'] })
  const late = send({ event: 'prompt', said: 'slow question', memo, n: 1 })
  await wait(50)
  const now = await send({ event: 'prompt', said: 'actually, hours?', memo, cut: [{ said: 'slow question', heard: '' }], n: 2 })
  await late
  ok(state().turns.map(t => t.text).join('|') === 'slow question|actually, hours?|New reply.' && state().n === 2, 'the newer reply’s record stands', state().turns)
  ok(notes().length === 1 && /New reply/.test(notes()[0].content) && !/Old reply/.test(notes()[0].content), 'one transcript, the right one', notes().map(n => n.content))
  ok(typeof now.done.memo === 'string', 'and the call carries on')
}
world()
{
  // Both at the same moment: still one note
  const memo = await begin()
  dbMs = 40
  await Promise.all([send({ event: 'prompt', said: 'one', memo, n: 1 }), send({ event: 'prompt', said: 'two', memo, n: 2 })])
  ok(notes().length === 1, 'two saves at the same moment make one transcript, not two', notes().length)
}

console.log('Cut off around something the AI did')
const taking = { text: ['Sure. '], tool: ['take_message', { about: 'a tank install quote' }] }
const openIt = m => openCall(m, { callRowId: CALL, companyId: CO })?.routing_state.phone_agent
world()
{
  const memo = await begin()
  answer = () => taking
  const r = await send({ event: 'prompt', said: 'Can someone call me back about a tank install quote?', memo, n: 1 })
  const mids = r.lines.filter(l => l.t === 'memo')
  ok(mids.length === 2 && mids[0].memo === null && openIt(mids[1].memo)?.messageTaken === true && openIt(mids[1].memo).turns.length === 0, 'the held call is set aside while a message is taken, then knows it was', mids.map(m => !!m.memo))
  ok(tables.conversation_tasks?.length === 1 && state().messageTaken === true, 'one call-back task is made', Object.keys(tables))
  // They cut that reply off: the next one starts from the memo given mid-reply
  answer = () => ({ text: ['No worries.'] })
  await send({ event: 'prompt', said: 'thanks', memo: mids[1].memo, cut: [{ said: 'Can someone call me back about a tank install quote?', heard: 'Sure.' }], n: 2 })
  const sys = JSON.stringify(ai.at(-1).system)
  ok(/already taken a message on this call/.test(sys) && /tank install quote/.test(sys), 'the next reply knows not to take it again')
  ok(state().turns.map(t => t.text).join('|') === 'Can someone call me back about a tank install quote?|Sure. —|thanks|No worries.', 'and the record is right', state().turns)
}
for (const [name, first] of [['before', 0], ['after', 350]]) {
  world()
  const memo = await begin()
  answer = b => (/quote/.test(JSON.stringify(b.messages.at(-1))) ? { ...taking, firstMs: first } : { text: ['Yes?'], firstMs: 150 })
  const old = send({ event: 'prompt', said: 'call me about a quote', memo, n: 1 })
  await wait(20)
  await send({ event: 'prompt', said: 'hello?', memo, n: 2 })
  await old
  ok(state().messageTaken === true && state().messageAbout === 'a tank install quote' && state().turns.at(-1).text === 'Yes?', `a message taken in a cut-off reply still counts when it’s saved ${name} the next reply`, state())
  ok(notes().length === 1, 'with one transcript')
}
world()
{
  // The conversation is linked to the call only after the memo was made
  row().conversation_id = null
  const memo = await begin()
  row().conversation_id = CONV
  const r = await send({ event: 'prompt', said: 'Hi', memo, n: 1 })
  ok(notes().length === 1 && notes()[0].conversation_id === CONV && openCall(r.done.memo, { callRowId: CALL, companyId: CO }).conversation_id === CONV, 'a conversation linked during the call gets the transcript', notes())
}

console.log('Two saves at the same moment')
// Holds the first matching write to the call (already worked out from what it
// read) until `meanwhile` has finished, then lets it through.
const overlap = (match, meanwhile) => {
  let used = false
  gate = async (method, name, body) => {
    if (used || method !== 'PATCH' || name !== 'calls' || !match(body?.routing_state?.phone_agent || {})) return
    used = true
    await meanwhile()
  }
  return () => used
}
const Q = 'call me about a quote'
const quoteFirst = b => (/quote/.test(JSON.stringify(b.messages.at(-1))) ? taking : { text: ['Yes?'] })
const both = () => state().messageTaken === true && state().messageAbout === 'a tank install quote'
world()
{
  const memo = await begin()
  answer = quoteFirst
  // "They spoke" for the second turn is being written while the whole first turn is saved
  const held = overlap(s => s.callerSpoke && !s.n, () => send({ event: 'prompt', said: Q, memo, n: 1 }))
  await send({ event: 'prompt', said: 'hello?', memo, n: 2 })
  ok(held() && both(), 'noting that the caller spoke doesn’t undo the reply saved meanwhile', { held: held(), ...state() })
}
world()
{
  const memo = await begin()
  answer = quoteFirst
  const held = overlap(s => s.n === 2, () => send({ event: 'prompt', said: Q, memo, n: 1 }))
  const r = await send({ event: 'prompt', said: 'hello?', memo, cut: [{ said: Q, heard: '' }], n: 2 })
  ok(held() && both() && state().n === 2 && state().turns.map(t => t.text).join('|') === `${Q}|hello?|Yes?`, 'the newer reply is saved on top of the older one', state())
  ok(openIt(r.done.memo).messageTaken === true, 'and the next reply knows the message was taken')
  ok(notes().length === 1 && /Yes\?/.test(notes()[0].content) && notes()[0].metadata.message_taken === true, 'as does the transcript', notes())
}
world()
{
  const memo = await begin()
  answer = quoteFirst
  const held = overlap(s => s.n === 1, () => send({ event: 'prompt', said: 'hello?', memo, cut: [{ said: Q, heard: '' }], n: 2 }))
  await send({ event: 'prompt', said: Q, memo, n: 1 })
  ok(held() && both() && state().n === 2 && state().turns.at(-1).text === 'Yes?', 'an older reply saved late adds what it did, and changes nothing else', state())
  ok(notes().length === 1 && /Yes\?/.test(notes()[0].content), 'with the newer transcript kept', notes().map(n => n.content))
}
world()
{
  const memo = await begin()
  answer = quoteFirst
  const held = overlap(s => s.ended, () => send({ event: 'prompt', said: Q, memo, n: 1 }))
  await send({ event: 'closed' })
  ok(held() && both() && state().ended === true && state().turns.length === 2, 'hanging up while a reply is being saved keeps that reply', state())
}
world()
{
  // The caller speaks while the greeting's details are still being saved
  const held = overlap(s => s.contextReady && !s.n, () => send({ event: 'prompt', said: 'Hi', n: 1 }))
  const s = await send({ event: 'start' }); await s.settle()
  ok(held() && s.memo === null && state().contextReady === true && state().turns.length === 2 && state().callerSpoke === true, 'speaking over the greeting isn’t lost either', { memo: s.memo, ...state() })
}

console.log('The row changes while the AI is talking')
world()
{
  const memo = await begin()
  setTimeout(() => { row().answered_at = null; row().status = 'missed'; row().routing_state = { ...row().routing_state, routing: { route: 'later' } } }, 60)
  answer = () => ({ text: ['Hello there.'], firstMs: 120 })
  await send({ event: 'prompt', said: 'Hi', memo, n: 1 })
  ok(row().answered_at === null && row().duration_seconds === undefined && row().routing_state.routing.route === 'later' && state().turns.length === 2, 'a call marked missed stays missed, and nothing else is lost', row())
}

console.log('Which AI model')
{
  world(); clearAiSettingsCache()
  tables.platform_settings = [{ key: 'ai_models', value: { models: { phone_agent: 'claude-haiku-5-5' } } }]
  ok(await modelForNow('phone_agent') === 'claude-haiku-5-5', 'the owner’s choice')
  tables.platform_settings[0].value.models.phone_agent = 'claude-sonnet-5'
  const real = Date.now; Date.now = () => real() + 120_000
  dbMs = 200; const t = performance.now()
  ok(await modelForNow('phone_agent') === 'claude-haiku-5-5' && performance.now() - t < 50, 'a minute-old choice answers without waiting')
  await wait(260)
  ok(await modelForNow('phone_agent') === 'claude-sonnet-5', 'and a change reaches the next reply')
  Date.now = () => real() + 3600_000
  tables.platform_settings[0].value.models.phone_agent = 'claude-opus-5-5'
  ok(await modelForNow('phone_agent') === 'claude-opus-5-5', 'an old one is read again first')
  Date.now = real; clearAiSettingsCache()
}

console.log('Checking stock in Prexty')
{
  world()
  const { prextyCheckStock } = await import('../lib/prexty-catalogue.ts')
  tables.company_locations = [{ id: 'loc-r', company_id: CO, label: 'Richmond', suburb: 'Richmond', phone: SHOP }, { id: 'loc-f', company_id: CO, label: 'Fitzroy', suburb: 'Fitzroy', phone: '+61370109999' }]
  tables.prexty_integrations = [{ company_id: CO, api_key: 'k', base_url: 'https://prexty.example.test', outlet_map: {} }]
  tables.phone_numbers = []
  prexty = async () => { await wait(250); return new Response(JSON.stringify({ data: { products: { data: [{ id: 7, product_id: 3, sku: 'RN', name: 'Rummy Nose Tetra', price: '8.50', track_inventory: true, inventory: { total_available: 12, outlets: [{ outlet_id: 1, name: 'Richmond', available: 12 }, { outlet_id: 2, name: 'Fitzroy', available: 0 }] } }] } } }), { headers: { 'content-type': 'application/json' } }) }
  dbMs = 200; const t = performance.now()
  const { createClient } = await import('@supabase/supabase-js')
  const r = await prextyCheckStock(createClient('http://127.0.0.1:1', 'test-only'), { companyId: CO, dialledNumber: SHOP }, { company_id: CO, api_key: 'k', base_url: 'https://prexty.example.test' }, 'rummy nose', { money: n => `$${n}` })
  const ms = performance.now() - t
  ok(ms < 400, 'the stores are read while Prexty is asked, not after', ms)
  ok(r.products[0].name === 'Rummy Nose Tetra' && JSON.stringify(r).includes('Richmond') && r.storeStock !== undefined, 'with the same answer as before', r)
  ok(outside.length === 0, 'nothing else was contacted', outside)
}

console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
