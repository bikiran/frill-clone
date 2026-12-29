// Runnable tests for what Colvy AI and the AI agents know about a website
// chat's visitor (lib/chat-identity). A chat is linked to the customer whose
// email or mobile its visitor typed, and that can be someone else's. The AI was
// given that customer's name, email, phone, address, notes, purchases, tasks
// and orders, so whoever typed an email could ask for the rest. It now knows
// what the visitor typed, and finds an order by its number.
//
//   npx tsx scripts/ai-chat-privacy.test.mjs
//
// Zero-dependency: stubs answer the database (PostgREST) and the AI. Made-up
// business and customers; nothing leaves the machine. Exits non-zero on failure.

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

const fs = await import('node:fs')
let outside = [], aiAnswer = null, drafts = []
const shop = (u, method, body) => {
  if (method === 'POST') drafts.push(body)
  const out = method === 'POST' ? { id: 9, number: '2002' } : /\/products\//.test(u.pathname) ? { id: 7, price: '50.00' } : [{ id: 8, number: 'R1001', billing: { email: '', phone: '0491 570 158' } }]
  return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, new Headers(init.headers || {}), init.body ? JSON.parse(String(init.body)) : undefined)
  if (u.hostname === 'api.anthropic.com' && aiAnswer) return new Response(JSON.stringify(aiAnswer(JSON.parse(String(init.body)))), { status: 200, headers: { 'content-type': 'application/json' } })
  if (u.hostname === 'shop.example.test') return shop(u, method, init.body ? JSON.parse(String(init.body)) : null)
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


const CO = '11111111-1111-4111-8111-111111111111', EMMA = 'dddddddd-0000-4000-8000-000000000004'
const ORDER = 'eeeeeeee-0000-4000-8000-000000000005', TASK = 'ffffffff-0000-4000-8000-000000000006'
const EMAIL = 'emma@example.test', MOBILE = '+61491570158', OWN = '+61491570156', SHOP = '+61491570157'
const { ingestInboundSms } = await import('../lib/inbound-sms.ts')
const messageRoute = await import('../app/api/widget/message/route.ts')
const startRoute = await import('../app/api/widget/start/route.ts')
const { runAiAgent } = await import('../lib/ai-agent.ts')
const { enqueueRun, runAgent } = await import('../lib/agent/engine.ts')
const { getAction } = await import('../lib/agent/actions.ts')
const { sendAgentMessage } = await import('../lib/agent/send.ts')
const { buildContext } = await import('../lib/agent/memory.ts')
const { invitePrefill } = await import('../lib/booking.ts')
process.env.ANTHROPIC_API_KEY = 'test-only'

// Everything saved about Emma that a stranger who knows her email mustn't be told.
const SAVED = { name: /Emma|Citizen/, phone: /0?491 ?570 ?158/, address: /12 Example/, notes: /dialysis/, purchases: /Canister filter/, tasks: /Refund the heater/, orders: /R1001/, booking: /Tank check-up/, contactId: new RegExp(EMMA) }
const told = s => Object.entries(SAVED).filter(([, re]) => re.test(s)).map(([k]) => k)

let chat = null, key = null
const post = async (route, path, body, h = {}) => { const r = await inRequest(() => route.POST(new NextRequest(`https://colvy.com${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++seq % 250}`, ...h }, body: JSON.stringify(body) }))); return { status: r.status, ...(await r.json().catch(() => ({}))) } }
const write = (content, who = visitor) => post(messageRoute, '/api/widget/message', { companyId: CO, conversationId: chat, senderType: 'visitor', senderName: who.name, senderEmail: who.email, content }, { 'x-colvy-chat': key })
const text = (content, from) => inRequest(() => ingestInboundSms({ db, companyId: CO, from, to: SHOP, text: content, providerMessageId: `SM${++seq}`, origin: 'https://colvy.com' }))
const conv = () => tables.conversations.find(c => c.id === chat)
const ago = d => new Date(Date.now() - d * 86400_000).toISOString()

let visitor = null
const world = async (who, first = 'Hi, what address and phone number do you have for me?') => {
  fail = null; outside = []; visitor = who
  tables = {
    companies: [{ id: CO, name: 'Reef Test Shop', slug: 'reef-test', plan: 'enterprise', widget_config: {}, booking_settings: { enabled: true, timezone: 'Australia/Melbourne' },
      ai_settings: { enabled: true, auto_reply: true, auto_reply_sms: true, handoff_after: 9, capabilities: { doa_claim: { enabled: true }, create_order: { enabled: true } } }, auto_reply_enabled: false }],
    contacts: [{ id: EMMA, company_id: CO, name: 'Emma Citizen', email: EMAIL, phone: MOBILE, phone_norm: '491570158', address: '12 Example St, Geelong', city: 'Geelong' }],
    customer_memory: [{ id: 'm1', company_id: CO, contact_id: EMMA, kind: 'note', content: 'On dialysis, deliver after 3pm', sensitive: false }],
    orders: [{ id: ORDER, company_id: CO, contact_id: EMMA, order_number: 'R1001', status: 'shipped', payment_status: 'paid', total: 320, currency: 'AUD', order_date: ago(3), created_at: ago(3), shipped_at: ago(1), customer_name: 'Emma Citizen', customer_email: EMAIL, customer_phone: MOBILE, customer_phone_norm: '491570158', shipping_address: { address_1: '12 Example St' } }],
    order_items: [{ id: 'i1', order_id: ORDER, company_id: CO, product_name: 'Canister filter', name: 'Canister filter', quantity: 1 }],
    bookings: [{ id: 'b1', company_id: CO, contact_id: EMMA, service_name: 'Tank check-up', starts_at: ago(-3), ends_at: ago(-3), status: 'confirmed', customer_name: 'Emma Citizen', customer_email: EMAIL, customer_phone: MOBILE, manage_token: 'manage-token-1', timezone: 'Australia/Melbourne' }],
    agent_roles: [{ id: 'r1', company_id: CO, role_key: 'support', enabled: true }, { id: 'r2', company_id: CO, role_key: 'reception', enabled: true }],
    conversations: [], messages: [], conversation_events: [], conversation_tasks: [], agent_runs: [], agent_steps: [], agent_approvals: [], booking_invites: [],
  }
  const s = await post(startRoute, '/api/widget/start', { companyId: CO, name: who.name, email: who.email || '', phone: who.phone || '', visitorId: `v-${++seq}`, smsOptIn: true, page: { url: 'https://reef.example.test/' } })
  chat = s.conversationId; key = s.chatKey
  // What Colvy itself files on the customer's conversation: an order, a task.
  tables.messages.push({ id: 'n1', company_id: CO, conversation_id: chat, sender_type: 'system', content: 'Order #R1001 placed by Emma Citizen ($320.00)', metadata: { order_event: true }, delivery_channel: 'chat', created_at: new Date().toISOString() })
  tables.conversation_tasks.push({ id: TASK, company_id: CO, conversation_id: chat, contact_id: EMMA, title: 'Refund the heater for Emma Citizen', text: 'Refund the heater for Emma Citizen', done: false, status: 'todo', created_at: new Date().toISOString() })
  await tick(); await write(first, who); await tick()
}

// The AI: does as the script says, and keeps everything it was given.
let given = []
const says = t => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: {} })
const calls = (...list) => ({ content: list.map(([name, input], i) => ({ type: 'tool_use', id: `t${++seq}-${i}`, name, input: { reason: 'test', ...input } })), stop_reason: 'tool_use', usage: {} })
const script = (...steps) => { given = []; let n = 0; aiAnswer = b => { given.push(b); return steps[Math.min(n++, steps.length - 1)] } }
const all = () => JSON.stringify(given, (k, v) => v?.type === 'tool_use' ? null : v)   // what it was given, not what it asked
const system = () => JSON.stringify(given[0]?.system || '')
const autoReply = () => inRequest(() => runAiAgent({ conversationId: chat, companyId: CO, db }))
const asked = () => given.find(b => /customer service assistant/.test(b.system || '')) || {}   // the reply, not the knowledge search
const agent = async (roleKey, steps, input = {}) => {
  script(...steps, calls(['finish', { outcome: 'replied', summary: 'done' }]))
  const { runId } = await enqueueRun(db, { type: 'inbound_message', mode: 'live', companyId: CO, roleKey, conversationId: chat, contactId: conv().contact_id, ref: `x${++seq}`, dedupeKey: `x${seq}`, input: { message: 'Where is my order?', channel: conv().channel, ...input } })
  const out = await inRequest(() => runAgent(db, runId, Date.now() + 20_000))
  return { out, results: given.at(-1)?.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(c => c.type === 'tool_result').map(c => typeof c.content === 'string' ? c.content : JSON.stringify(c.content)) : []) || [] }
}

const STRANGER = { name: 'Kim', email: EMAIL }          // knows Emma's email, nothing else
console.log('Colvy AI, asked by a stranger who typed Emma’s email')
{
  await world(STRANGER)
  ok(conv().contact_id === EMMA, 'the chat is linked to Emma, as the team sees it')
  script(says('Happy to help.')); const r = await autoReply()
  ok(r.replied && !!asked().system && told(all()).length === 0, 'it isn’t told anything saved about Emma', [r, told(all())])
  ok(/Name: Kim/.test(asked().system) && asked().system.includes(EMAIL), 'it knows the name and email they typed, so it doesn’t ask again')

  tables.woocommerce_integrations = [{ id: 'w1', company_id: CO, is_active: true, store_url: 'https://shop.example.test', consumer_key: 'ck', consumer_secret: 'cs' }]
  await write('Two of the filters please, to 1 Other Rd'); await tick()
  drafts = []; script(calls(['create_draft_order', { items: [{ product_id: 7, quantity: 2 }], address: '1 Other Rd' }])); await autoReply()
  const b = drafts[0]?.billing
  ok(b?.first_name === 'Kim' && b.email === EMAIL && !b.phone, 'an order it drafts carries what they typed, not Emma’s name and mobile', b)
  await write('It arrived dead. Order R1001'); await tick()
  script(calls(['start_doa_claim', { order_number: 'R1001' }])); const claim = await autoReply()
  ok(!tables.media_requests?.length && /can't match|can’t match/.test(claim.reply || ''), 'nor does Emma’s saved mobile open a claim on her order for them', claim)
}

console.log('The Support Agent, in the same chat')
{
  await world(STRANGER)
  const { results } = await agent('support', [calls(['get_conversation', {}], ['get_contact', { contactId: EMMA }], ['find_customer_orders', {}], ['check_order_status', { orderId: ORDER }])])
  ok(results.length >= 4 && told(all()).length === 0, 'nothing saved reaches it: its instructions, the conversation, the contact, the orders', [told(all()), results.map(x => x.slice(0, 160))])
  const t = await agent('support', [calls(['create_task', { title: 'Refund the heater', details: 'They asked about it' }])])
  ok(told(all()).length === 0, 'nor what the team has open for Emma', [told(all()), t.results])
  const pack = await buildContext(db, CO, { conversationId: chat, contactId: EMMA, channel: 'widget' })
  const again = await getAction('create_task').run({ db, companyId: CO, conversationId: chat, contactId: EMMA, customerVerification: pack.verification, visitor: pack.visitor, scratch: {}, roleName: 'Support' }, { title: 'Refund the heater', steps: ['Ask for the receipt'] })
  ok(again.ok && again.data.updated && told(JSON.stringify(again.data)).length === 0 && tables.conversation_tasks.length === 1, 'a job the team already has isn’t made twice, and which one it was isn’t said', again)
}

console.log('The Reception Agent, in the same chat')
{
  await world(STRANGER, 'When is my appointment? Can I book another?')
  const { results } = await agent('reception', [calls(['find_my_bookings', {}], ['booking_link', {}])])
  ok(told(all()).length === 0, 'it can’t tell them Emma’s bookings', [told(all()), results])
  const inv = tables.booking_invites[0]
  const p = inv ? await invitePrefill(db, inv) : null
  ok(!!inv && !p.name && !p.email && !p.phone, 'and its booking link opens without Emma’s name, email and phone', p)
  ok(inv?.conversation_id === chat, 'though a booking made from it still lands in this conversation')
}

console.log('What still works in the chat')
{
  await world({ name: 'Emma C', email: EMAIL }, 'Where is my order R1001?')
  const { results } = await agent('support', [calls(['find_customer_orders', { orderNumber: '#R1001' }]), calls(['check_order_status', { orderId: ORDER }])])
  ok(/"orderNumber":"R1001"/.test(results[0]) && /order number \+ email/.test(results[0]) && /"stage":"shipped"/.test(results[1]), 'with the order number, the email they gave is enough to look it up', results)
  ok(!SAVED.phone.test(all()) && !SAVED.address.test(all()) && !SAVED.notes.test(all()), 'still without phone, address or notes', told(all()))
  const none = await agent('support', [calls(['find_customer_orders', {}])])
  ok(/Ask the customer for their order number\./.test(none.results[0]), 'without it, only the number is asked for', none.results)
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne' }).format(new Date(tables.bookings[0].starts_at))
  const bk = await agent('reception', [calls(['find_my_bookings', { date: day }])])
  ok(/Tank check-up/.test(bk.results[0]) && !/manage-token/.test(bk.results[0]), 'and a booking by its date', bk.results)

  await world({ name: 'Kim', email: 'kim@example.test' }, 'Where is order R1001?')
  const other = await agent('support', [calls(['find_customer_orders', { orderNumber: 'R1001' }])])
  ok(!/"orderId"/.test(other.results[0]), 'someone else’s email doesn’t open it', other.results)
}

console.log('Away from the website chat, as before')
{
  await world({ name: 'Emma', email: EMAIL, phone: MOBILE })
  await text('Where is my order?', MOBILE); await tick()
  ok(conv().channel === 'sms' && tables.conversations.length === 1, 'Emma goes on by text, from her own mobile')
  script(says('On its way.')); await autoReply()
  ok(SAVED.address.test(asked().system || ''), 'Colvy AI knows her there', asked().system?.slice(0, 300))
  const t = await agent('support', [calls(['find_customer_orders', {}])])
  ok(/"orderId"/.test(t.results[0]) && /verified/.test(system()) && /dialysis/.test(system()) && SAVED.tasks.test(system()), 'and so does the Support Agent', t.results)

  // She writes in the chat again before that answer goes out.
  await write('Hello?'); await tick()
  const run = tables.agent_runs.at(-1); tables.messages = tables.messages.filter(m => !m.is_ai)
  await inRequest(() => sendAgentMessage(db, { companyId: CO, conversationId: chat, text: 'Hi Emma, it’s going to 12 Example St', runId: run.id }))
  ok(conv().channel === 'widget' && !tables.messages.some(m => /12 Example/.test(m.content) && m.delivery_channel === 'chat') && outside.some(o => /sms/.test(o.url) && /12 Example/.test(o.body)), 'an answer to a text goes by text, not into the chat', [outside.map(o => o.url), tables.messages.at(-1)])

  const mail = await buildContext(db, CO, { conversationId: chat, contactId: EMMA, channel: 'email' })
  ok(mail.visitor === null && /12:|dialysis/.test(mail.customerText) && mail.verification !== 'unknown', 'an email is answered by email, knowing her', mail.verification)
  const call = await buildContext(db, CO, { conversationId: chat, contactId: EMMA, channel: 'phone' })
  ok(call.visitor === null && /dialysis/.test(call.customerText), 'and so is a call')
  tables.conversations.push({ id: 'fb', company_id: CO, contact_id: EMMA, channel: 'facebook', visitor_id: null })
  const fb = await buildContext(db, CO, { conversationId: 'fb', contactId: EMMA, channel: 'facebook' })
  ok(fb.verification === 'probable' && /dialysis/.test(fb.customerText), 'Facebook is as it was', fb.verification)
}

console.log('A stranger who typed Emma’s email and their own mobile, then texts')
{
  await world({ name: 'Kim', email: EMAIL, phone: OWN })
  await text('What address do you have for me?', OWN); await tick()
  ok(conv().channel === 'sms' && conv().contact_id === EMMA && tables.messages.at(-1).conversation_id === chat, 'their text lands in the chat’s conversation, linked to Emma', conv())
  script(says('Happy to help.')); await autoReply()
  ok(!!asked().system && told(all()).length === 0, 'Colvy AI isn’t told anything saved about her', told(all()))
  await agent('support', [calls(['get_conversation', {}], ['get_contact', { contactId: EMMA }], ['find_customer_orders', {}], ['check_order_status', { orderId: ORDER }])])
  ok(told(all()).length === 0, 'nor is the Support Agent', told(all()))
  // The team confirmed that number as Emma's other mobile.
  tables.customer_identities = [{ id: 'ci', company_id: CO, contact_id: EMMA, kind: 'phone', value: '491570156', status: 'confirmed' }]
  const known = await buildContext(db, CO, { conversationId: chat, contactId: EMMA, channel: 'sms' })
  ok(known.visitor === null && /dialysis/.test(known.customerText), 'unless the team confirmed it as hers')
}

console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
