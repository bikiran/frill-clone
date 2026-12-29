// Runnable tests for what the automatic claim form shows in a website chat
// (app/api/inbox/smart-trigger, lib/claim-form): a chat is linked to the contact
// whose email or mobile its visitor typed, and that can be someone else's. The
// offer and its form used to carry the saved contact's name, email and phone, so
// typing a customer's email and mentioning a problem showed who they are. They
// now start with what this visitor typed, and nothing else.
//
//   npx tsx scripts/claim-form-privacy.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST). Made-up business and
// customers; nothing leaves the machine. Exits non-zero on failure.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'https://colvy.com'
process.env.RECEIPT_LINK_SECRET = 'test-receipt-secret'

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

let outside = [], offerRoute = null
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, new Headers(init.headers || {}), init.body ? JSON.parse(String(init.body)) : undefined)
  // What the chat's message route asks of our own server: the real claim offer.
  if (u.pathname === '/api/inbox/smart-trigger') return offerRoute.POST(new NextRequest(String(u), init))
  outside.push({ url: String(u), body: init.body ? String(init.body) : '' })
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}
// after() only runs inside a Next request, so give the routes one, and wait for what it was handed.
const { AsyncLocalStorage } = await import('node:async_hooks')
globalThis.AsyncLocalStorage = AsyncLocalStorage
const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external.js')
const inRequest = async fn => {
  const jobs = []
  const out = await workAsyncStorage.run({ route: '/test', afterContext: { after: t => { jobs.push(t) } } }, fn)
  for (const j of jobs) await (typeof j === 'function' ? j() : j)
  return out
}
const { createClient } = await import('@supabase/supabase-js')
const { NextRequest } = await import('next/server')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, 'test-only', { auth: { persistSession: false } })

offerRoute = await import('../app/api/inbox/smart-trigger/route.ts')
const startRoute = await import('../app/api/widget/start/route.ts')
const messageRoute = await import('../app/api/widget/message/route.ts')
const messagesRoute = await import('../app/api/widget/messages/route.ts')
const { internalHeaders } = await import('../lib/internal-call.ts')
const form = await import('../lib/claim-form.ts').catch(() => null)

const CO = '11111111-1111-4111-8111-111111111111', FORM = 'ffffffff-0000-4000-8000-00000000000f'
const EMMA = { id: 'dddddddd-0000-4000-8000-000000000004', company_id: CO, name: 'Emma Lane', email: 'emma@example.test', phone: '+61491570156', address: '12 Example St', is_blocked: false }
const QUESTIONS = [{ id: 'q1', title: 'First name' }, { id: 'q2', title: 'Last name' }, { id: 'q3', title: 'Email address' }, { id: 'q4', title: 'Phone number' }, { id: 'q5', title: 'What happened?' }]
// Anything of Emma's that the visitor didn't type.
const EMMAS = /Emma|Lane|491570156|491 570 156|12 Example/

const world = (actions = { doa: { enabled: true, form_id: FORM } }) => {
  outside = []
  tables = {
    companies: [{ id: CO, name: 'Reef Test Shop', slug: 'reef-test', plan: 'everything', trial_ends_at: null, widget_config: {}, conversation_actions: actions }],
    company_entitlements: [{ company_id: CO, features: { aiAutomation: true } }],
    contacts: [{ ...EMMA }],
    woocommerce_customers: [{ id: 'wc-1', company_id: CO, email: EMMA.email, phone: '0491570156' }],
    forms: [{ id: FORM, company_id: CO, title: 'DOA claim', questions: QUESTIONS, is_published: false }],
    conversations: [], messages: [], conversation_events: [],
  }
}
const post = async (route, path, body, headers = {}) => {
  const r = await inRequest(() => route.POST(new NextRequest(`https://colvy.com${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++seq % 250}`, ...headers }, body: JSON.stringify(body) })))
  return { status: r.status, ...(await r.json().catch(() => ({}))) }
}
// A visitor opens a chat with these details, says something, and this is all their browser is sent.
const chat = async (who, says = 'My order arrived damaged') => {
  const s = await post(startRoute, '/api/widget/start', { companyId: CO, visitorId: `v${++seq}`, page: { url: 'https://reef.example.test/' }, ...who })
  const h = { 'x-colvy-chat': s.chatKey }
  await post(messageRoute, '/api/widget/message', { companyId: CO, conversationId: s.conversationId, senderType: 'visitor', senderName: who.name, content: says }, h)
  const read = async () => (await (await messagesRoute.GET(new NextRequest(`https://colvy.com/api/widget/messages?companyId=${CO}&conversationId=${s.conversationId}`, { headers: h }))).json()).messages || []
  const seen = await read()
  return { id: s.conversationId, start: s, read, seen, offer: seen.find(m => m.metadata?.smart_trigger) }
}

console.log('Someone types a customer’s email')
{
  world()
  const c = await chat({ name: 'Alex', email: EMMA.email })
  ok(tables.conversations[0].contact_id === EMMA.id, 'the chat is linked to that customer for the team, as before')
  ok(!!c.offer && c.offer.message_type === 'form' && c.offer.message_payload.ref_id === FORM, 'the claim form is still offered', c.seen)
  ok(!EMMAS.test(JSON.stringify([c.start, c.seen])), 'and nothing sent to their browser says who the customer is', c.offer)
  ok(/^Hi Alex,/.test(c.offer?.content || ''), 'it greets them by the name they typed', c.offer?.content)
}

console.log('Someone types a customer’s mobile')
{
  world()
  const c = await chat({ name: 'Alex', email: null, phone: '0491 570 156' })
  const text = JSON.stringify([c.start, c.seen])
  ok(!!c.offer && !/Emma|Lane|emma@example/.test(text), 'their name and email stay private too', c.offer)
}

console.log('An offer without a form')
{
  world({ return_refund: { enabled: true }, claim_auto_offer: { enabled: true, message: 'Hello {name}, {business} can help with that.' } })
  const c = await chat({ name: 'Alex Reed', email: EMMA.email }, 'I want a refund')
  ok(c.offer?.content === 'Hello Alex, Reef Test Shop can help with that.' && c.offer.message_payload.claim_offer === true, 'the business’s own wording greets them by the name they typed', c.offer)
  world()
  const id = (await chat({ name: 'Alex', email: EMMA.email }, 'Hello')).id
  await inRequest(() => offerRoute.POST(new NextRequest('https://colvy.com/api/inbox/smart-trigger', { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ conversationId: id, text: 'It arrived broken' }) })))
  const o = tables.messages.find(m => m.metadata?.smart_trigger)
  ok(/^Hi there,/.test(o?.content || '') && !EMMAS.test(JSON.stringify(o)), 'asked for without a name, it says “there”, not the customer’s name', o)
}

console.log('Offers sent before this')
{
  world()
  const c = await chat({ name: 'Alex', email: EMMA.email }, 'Hello')
  tables.messages.push({ id: crypto.randomUUID(), company_id: CO, conversation_id: c.id, sender_type: 'agent', content: 'Would you like to start a claim?', message_type: 'form', delivery_channel: 'chat', created_at: new Date().toISOString(), metadata: { auto: true, smart_trigger: 'damaged' },
    message_payload: { kind: 'form', ref_id: FORM, title: 'DOA claim', options: QUESTIONS, prefill: { first_name: 'Emma', last_name: 'Lane', email: EMMA.email, phone: EMMA.phone } } })
  const old = (await c.read()).find(m => m.metadata?.smart_trigger)
  ok(!!old && !EMMAS.test(JSON.stringify(old)), 'the saved details in them are no longer sent to the browser', old)
  ok(old.message_payload.ref_id === FORM && old.message_payload.options.length === 5 && old.message_payload.prefill === true, 'and the form still opens', old.message_payload)
}

console.log('The customer themselves')
{
  world()
  const c = await chat({ name: 'Emma Lane', email: EMMA.email, phone: '0491 570 156' })
  const fill = who => form?.claimAnswers(QUESTIONS, who)
  ok(c.offer?.message_payload.prefill === true, 'the card asks the widget to fill in what they typed', c.offer?.message_payload)
  ok(JSON.stringify(fill({ name: 'Emma Lane', email: EMMA.email, phone: '0491 570 156' })) === JSON.stringify({ q1: 'Emma', q2: 'Lane', q3: EMMA.email, q4: '0491 570 156' }), 'so their form starts filled in as before', fill({ name: 'Emma Lane', email: EMMA.email, phone: '0491 570 156' }))
  ok(JSON.stringify(fill({ name: 'Alex', email: EMMA.email })) === JSON.stringify({ q1: 'Alex', q3: EMMA.email }), 'what they left out is left blank')
  ok(JSON.stringify(form?.claimAnswers([{ label: 'Full name' }, { question: 'Name' }, { title: 'Your story' }], { name: ' Emma  Lane ' })) === JSON.stringify({ 0: 'Emma Lane', 1: 'Emma Lane' }), 'a full-name question gets the whole name')
  ok(JSON.stringify(form?.claimAnswers([{ id: 'a', title: 'Email or phone?', type: 'dropdown' }, { id: 'b', title: 'Phone', type: 'phone' }], { email: EMMA.email, phone: '0491 570 156' })) === JSON.stringify({ b: '0491 570 156' }), 'a question answered by choosing is left alone')
  ok(JSON.stringify(fill({})) === '{}' && JSON.stringify(form?.claimAnswers(null, null)) === '{}', 'nothing typed, nothing filled in')
}

console.log('Unchanged')
{
  world()
  ok(!(await chat({ name: 'Alex', email: 'new@example.test' })).offer, 'someone who isn’t a store customer gets no offer')
  world(); ok(!(await chat({ name: 'Alex', email: EMMA.email }, 'What time do you open?')).offer, 'no problem mentioned, no offer')
}

console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
