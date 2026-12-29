// Runnable tests for automatic updates about a customer (orders, refunds,
// tracking, deliveries, carts, receipts) and Colvy's notes for the team: they go
// to the customer by text or email and never show in the website chat, which can
// have been opened by someone who only typed the customer's email
// (lib/chat-visible aboutCustomer, lib/channel-fallback).
//
//   npx tsx scripts/order-updates-private.test.mjs
//
// Zero-dependency: stubs answer the database (PostgREST) and the send routes.
// Made-up business and customers; nothing leaves the machine. Exits non-zero on
// failure.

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
let outside = [], sendsFail = false, aiAnswer = null, drafts = []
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
  if (u.pathname === '/auth/v1/user') return new Response(JSON.stringify({ id: 'u1', email: 'sam@reef.example.test', aud: 'authenticated' }), { status: 200, headers: { 'content-type': 'application/json' } })
  if (sendsFail && /sms\/send|email\/reply/.test(u.pathname)) return new Response('{"error":"Not set up"}', { status: 400, headers: { 'content-type': 'application/json' } })
  if (u.hostname === 'api.telnyx.com') { outside.push({ url: String(u), body: init.body ? String(init.body) : '' }); return new Response(JSON.stringify({ data: { id: `tx${++seq}` } }), { status: 200, headers: { 'content-type': 'application/json' } }) }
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
const ORDER = 'eeeeeeee-0000-4000-8000-000000000005'
const EMAIL = 'emma@example.test', MOBILE = '+61491570158', OWN = '+61491570156', SHOP = '+61491570157'
const messageRoute = await import('../app/api/widget/message/route.ts')
const messagesRoute = await import('../app/api/widget/messages/route.ts')
const startRoute = await import('../app/api/widget/start/route.ts')
const calendarRoute = await import('../app/api/calendar/route.ts')
const { runOrderAutomation } = await import('../lib/order-automation.ts')
const { sendForOrder } = await import('../lib/agent/ops-actions.ts')
const { deliverCartMessage } = await import('../lib/cart-recovery.ts')
const { sendBulkMessage } = await import('../lib/order-bulk-message.ts')
const { deliverScheduled } = await import('../lib/scheduled-send.ts')
const smsRoute = await import('../app/api/telnyx/sms/send/route.ts')
const { internalHeaders } = await import('../lib/internal-call.ts')
const { ingestInboundSms } = await import('../lib/inbound-sms.ts')
const { runAiAgent } = await import('../lib/ai-agent.ts')
process.env.ANTHROPIC_API_KEY = 'test-only'

let chat = null, key = null, visitor = null
let tock = 0
const now = () => new Date(Date.now() + ++tock).toISOString()   // each later than the last
const post = async (route, path, body, h = {}) => { const r = await inRequest(() => route.POST(new NextRequest(`https://colvy.com${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++seq % 250}`, ...h }, body: JSON.stringify(body) }))); return { status: r.status, ...(await r.json().catch(() => ({}))) } }
const write = content => post(messageRoute, '/api/widget/message', { companyId: CO, conversationId: chat, senderType: 'visitor', senderName: visitor.name, senderEmail: visitor.email, content }, { 'x-colvy-chat': key })
/** What the chat shows its visitor. */
const seen = async () => { const r = await messagesRoute.GET(new NextRequest(`https://colvy.com/api/widget/messages?companyId=${CO}&conversationId=${chat}`, { headers: { 'x-colvy-chat': key } })); return (await r.json()).messages.map(m => m.content) }
/** What went out to the customer, and where. */
const sent = () => outside.filter(o => /\/api\/(telnyx\/sms\/send|email\/reply)/.test(o.url)).map(o => { const b = JSON.parse(o.body); return { by: /sms/.test(o.url) ? 'sms' : 'email', to: b.to, text: b.text || b.content } })
const thread = re => tables.messages.find(m => re.test(m.content || ''))

// Emma is a customer; someone opens the website chat, types her email, and has it open.
const world = async (who, { hour = 2 } = {}) => {
  outside = []; visitor = who
  tables = {
    companies: [{ id: CO, owner_id: 'u1', name: 'Reef Test Shop', slug: 'reef-test', plan: 'enterprise', widget_config: {}, order_chat_automation: { enabled: true, messages: {}, channel: 'auto' } }],
    contacts: [{ id: EMMA, company_id: CO, name: 'Emma Citizen', email: EMAIL, phone: MOBILE, phone_norm: '491570158' }],
    orders: [{ id: ORDER, company_id: CO, contact_id: EMMA, order_number: 'R1001', status: 'shipped', payment_status: 'paid', total: 320, currency: 'AUD', order_date: now(), created_at: now(), customer_name: 'Emma Citizen', customer_email: EMAIL, customer_phone: MOBILE, customer_phone_norm: '491570158' }],
    conversations: [], messages: [], conversation_events: [], scheduled_messages: [], order_chat_events: [], order_events: [], delivery_updates: [],
    calendar_events: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', company_id: CO, contact_id: EMMA, event_type: 'delivery', status: 'scheduled', starts_at: now() }],
    telnyx_integrations: [{ id: 't1', company_id: CO, api_key: 'test-only', phone_number: SHOP }],
  }
  const s = await post(startRoute, '/api/widget/start', { companyId: CO, name: who.name, email: who.email || '', phone: who.phone || '', visitorId: `v-${++seq}`, smsOptIn: true, page: { url: 'https://reef.example.test/' } })
  chat = s.conversationId; key = s.chatKey
  tables.calendar_events[0].conversation_id = chat
  await tick(); await write('Hi, do you have any bettas?'); await tick()
  tables.messages.push({ id: 'reply', company_id: CO, conversation_id: chat, sender_type: 'agent', sender_id: 'u1', sender_name: 'Sam', content: 'Yes, twelve today!', delivery_channel: 'chat', created_at: now() })
  outside = []
}
// 11am in Melbourne, so texts aren't held; night() for the ones that are.
const RealDate = Date
const at = iso => { const off = new RealDate(iso).getTime() - RealDate.now(); globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(RealDate.now() + off) } static now() { return RealDate.now() + off } } }
const day = () => at('2026-11-18T00:00:00Z'), night = () => at('2026-11-18T14:00:00Z')

const hooks = { priorConversationId: async () => null, persist: async () => {} }
const order = (status, x = {}) => ({ channel: 'shopify', externalId: '7001', number: 'R1001', status, total: 320, currency: 'AUD', email: EMAIL, phone: MOBILE, firstName: 'Emma', lastName: 'Citizen', address: null, isPos: false, createdAt: now(), ...x })
const update = async (status, x) => { await runOrderAutomation(db, CO, order(status, x), hooks); await tick() }

const STRANGER = { name: 'Kim', email: EMAIL }   // knows Emma's email, nothing else
const CHAT = ['Hi, do you have any bettas?', 'Yes, twelve today!']
const onlyChat = async (name) => { const s = await seen(); ok(s.join('|') === CHAT.join('|'), name, s) }

console.log('Emma’s order moves on while a stranger has the chat open with her email')
{
  day(); await world(STRANGER)
  ok(tables.conversations.length === 1 && tables.conversations[0].contact_id === EMMA, 'the chat is linked to Emma, as the team sees it')
  await update('processing')
  const m = tables.messages.find(x => x.metadata?.order_automation)
  ok(m?.conversation_id === chat && /Emma/.test(m.content), 'the update is on her conversation for the team', m)
  await onlyChat('the chat doesn’t show it')
  ok(sent().length === 1 && [EMAIL, MOBILE].includes(sent()[0].to) && sent()[0].text === m?.content, 'and it’s sent to Emma, though the chat page is open', sent())
  ok(m?.delivery_channel === sent()[0]?.by && !m.metadata.delivery_failed, 'marked with how it went', m)
  await update('refunded')
  await onlyChat('nor the next one')
  ok(sent().length === 2, 'which also reaches her', sent())
}

console.log('Everything else sent about her orders')
{
  day(); await world(STRANGER)
  await sendForOrder(db, CO, tables.orders[0], 'Hi Emma, R1001 is running a day late.', 'https://colvy.com', {})
  ok(sent().length === 1 && sent()[0].to === MOBILE, 'an update from the Operations Agent is texted to her', sent())
  await deliverCartMessage(db, { companyId: CO, business: 'Reef Test Shop', cart: { id: 'c1', phone: MOBILE, email: EMAIL }, conv: { id: chat }, contact: tables.contacts[0], text: 'Hi Emma, you left a canister filter in your cart.', origin: 'https://colvy.com' })
  ok(sent().length === 2, 'so is a cart reminder', sent())
  tables.orders[0].conversation_id = chat
  const [b] = await sendBulkMessage(db, { companyId: CO, orderIds: [ORDER], template: 'Hi {name}, about order {order}: we’re closed Monday.', batchId: 'b1', origin: 'https://colvy.com', senderName: 'Sam' })
  ok(b?.status === 'sent' && sent().length === 3, 'and a message to selected orders’ customers', [b, sent()])
  const r = await post(calendarRoute, '/api/calendar', { companyId: CO, action: 'set_status', id: tables.calendar_events[0].id, status: 'in_progress', notifyCustomer: true }, { authorization: 'Bearer t' })
  const d = thread(/delivery is on its way/)
  ok(r.ok && sent().length === 4 && d?.delivery_channel === sent()[3]?.by, '“Tell the customer” on a delivery reaches her by text or email', [r, sent(), d])
  await onlyChat('the chat shows none of them')
}

console.log('Colvy’s notes for the team')
{
  await world(STRANGER)
  const note = (content, metadata, x = {}) => tables.messages.push({ id: `n${++seq}`, company_id: CO, conversation_id: chat, sender_type: 'system', content, metadata: metadata || {}, delivery_channel: 'chat', created_at: now(), ...x })
  note('Delivery booked: Friday 20 Nov · 12 Example St, Geelong', { kind: 'delivery_scheduled', address: '12 Example St, Geelong' })
  note('↩️ Order #R1001 refunded $50.00', { prexty_refund: 'r1' })
  note('🛒→✅ Abandoned cart recovered — order #R1001 placed ($320.00)', { cart_recovered: true })
  note('In-store purchase R51757 · $42.00', { prexty_order: true })
  note('📅 Booked online: Tank check-up for Emma Citizen — Fri 3:00pm', { booking_id: 'b1' })
  note('Sale recorded · $320.00', { sale_event: true })
  note('✅ Card saved — visa ending 4242. You can charge it from the chat.', { card_saved: true })
  note('✅ Payment received — $650.00', { payment_confirmed: true, kind: 'payment_received' })
  note('🛒 Order #R1001 marked paid & completed.')
  note('✏️ Order #R1001 updated — new total AUD $340.00 (processing).')
  tables.messages.push({ id: 'rcpt', company_id: CO, conversation_id: chat, sender_type: 'agent', content: 'Thanks Emma, your receipt: https://colvy.com/r/x', delivery_channel: 'sms', metadata: { notice: true }, created_at: now() })
  await onlyChat('aren’t in the chat: deliveries and addresses, refunds, sales, bookings, payments, receipts')
}

console.log('What belongs in the chat still shows')
{
  await world({ name: 'Emma', email: EMAIL, phone: MOBILE })
  const add = (sender_type, content, x = {}) => tables.messages.push({ id: `n${++seq}`, company_id: CO, conversation_id: chat, sender_type, content, metadata: {}, delivery_channel: 'chat', created_at: now(), ...x })
  await post(messageRoute, '/api/widget/message', { companyId: CO, conversationId: chat, senderType: 'system', content: 'Emma started a chat' }, { 'x-colvy-chat': key })
  add('agent', '💳 Payment request: $650.00 AUD', { message_type: 'payment', message_payload: { amount_cents: 65000 } })
  add('system', '✅ Payment received — $650.00', { metadata: { payment_confirmed: true, kind: 'payment_received' } })
  add('system', '🛒 Shopify order #2002 created', { message_type: 'order', message_payload: { kind: 'order' } })
  add('system', '🎟️ Store credit issued: coupon code **DOA-1** for AUD $20, valid once for emma@example.test.')
  add('agent', 'Thanks, we’ll get back to you shortly.', { metadata: { auto: true } })
  add('agent', 'We’ll keep one aside. – Sam', { delivery_channel: 'sms' })
  const s = await seen()
  ok(s.length === CHAT.length + 7, 'a payment asked for there and paid, an order made there, a claim’s outcome, the thank-you, a texted reply', s)
}

console.log('Held until sending hours')
{
  night(); await world({ name: 'Kim', email: EMAIL, phone: OWN })
  await update('processing', { email: null })
  const held = tables.scheduled_messages[0]
  ok(held?.channel === 'sms_auto' && !sent().length, 'at night a text waits for the morning', [held, sent()])
  day(); if (held) await deliverScheduled(db, 'https://colvy.com', held)
  ok(sent().length === 1 && sent()[0].to === MOBILE, 'then goes to Emma’s mobile, not the one typed in the chat', sent())
}

console.log('Nothing reached her')
{
  day(); await world(STRANGER); sendsFail = true
  await update('processing'); sendsFail = false
  const m = tables.messages.find(x => x.metadata?.order_automation)
  ok(!sent().length && m?.metadata.delivery_failed === true, 'the team sees it wasn’t delivered, even with the chat open', m)
}

console.log('Texts Colvy sends about her: receipts, bookings, invoices')
{
  day(); await world(STRANGER)
  const text = (body, h) => post(smsRoute, '/api/telnyx/sms/send', { companyId: CO, conversationId: chat, to: MOBILE, ...body }, h)
  const a = await text({ text: 'Thanks Emma, your receipt for $320.00' }, internalHeaders())
  const b = await text({ text: 'We’ll keep one aside.' }, { authorization: 'Bearer t' })
  const c = await text({ text: 'See you Friday.', fromPerson: true }, internalHeaders())
  ok(a.ok && b.ok && c.ok && !!thread(/your receipt/), 'they’re on her conversation for the team', [a, b, c])
  const s = await seen()
  ok(!s.some(x => /receipt/.test(x)) && s.includes('We’ll keep one aside.') && s.includes('See you Friday.'), 'the chat shows only what the team wrote, now or scheduled', s)
}

console.log('A stranger who typed Emma’s email and their own mobile, then texts')
{
  day(); await world({ name: 'Kim', email: EMAIL, phone: OWN })
  tables.companies[0].ai_settings = { enabled: true, auto_reply: true, auto_reply_sms: true, handoff_after: 9, capabilities: {} }
  await update('processing')
  await inRequest(() => ingestInboundSms({ db, companyId: CO, from: OWN, to: SHOP, text: 'What did I order?', providerMessageId: 'in1', origin: 'https://colvy.com' })); await tick()
  const given = []
  aiAnswer = b => { given.push(b); return { content: [{ type: 'text', text: 'Could you give me the order number?' }], stop_reason: 'end_turn', usage: {} } }
  const r = await inRequest(() => runAiAgent({ conversationId: chat, companyId: CO, db }))
  ok(r.replied && /What did I order/.test(JSON.stringify(given)) && !/R1001|Emma/.test(JSON.stringify(given)), 'Colvy AI isn’t given the update Emma was sent', [r, JSON.stringify(given).match(/.{60}(R1001|Emma).{40}/)?.[0]])
}
globalThis.Date = RealDate

console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
