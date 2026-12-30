// Runnable tests for a mobile, email or address given in the website chat or on
// a public form (lib/typed-details). Both are linked to the saved customer whose
// email or mobile was typed, and anyone can type someone else's: what they give
// goes on a record the chat or form itself made, never on a customer the
// business had.
//
//   npx tsx scripts/typed-details.test.mjs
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
  // Only the columns asked for, as the database answers.
  const cols = u.searchParams.get('select')
  if (cols && !/[*(]/.test(cols)) r = r.map(x => Object.fromEntries(cols.split(',').map(c => [c.trim(), x[c.trim()] ?? null])))
  return answer(r)
}

const fs = await import('node:fs')
let outside = [], realTexts = false, sendsFail = false, aiAnswer = null, drafts = []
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
  // The booking and waitlist texts go through the real send route, which decides whose number a conversation has.
  if (realTexts && u.pathname === '/api/telnyx/sms/send') {
    outside.push({ url: String(u), body: String(init.body) })
    return inRequest(() => smsRoute.POST(new NextRequest(String(u), { method, headers: init.headers, body: init.body })))
  }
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
const startRoute = await import('../app/api/widget/start/route.ts')
const calendarRoute = await import('../app/api/calendar/route.ts')
const { runOrderAutomation } = await import('../lib/order-automation.ts')
const { sendBulkMessage } = await import('../lib/order-bulk-message.ts')
const { deliverScheduled } = await import('../lib/scheduled-send.ts')
const trackingRoute = await import('../app/api/orders/send-tracking/route.ts')
const { captureContactFromSms } = await import('../lib/contact-capture.ts')
const { ingestInboundSms } = await import('../lib/inbound-sms.ts')

const KIM = 'kim@example.test'
const { onlyTypedNumber } = await import('../lib/contact-capture.ts')
const { givenInChat } = await import('../lib/typed-details.ts')
// The AI that reads details out of a text (lib/contact-capture).
process.env.ANTHROPIC_API_KEY = 'test-only'
aiAnswer = b => ({ content: [{ type: 'text', text: JSON.stringify({ name: null, suburb: null, email: String(b.messages[0].content).match(/[\w.]+@[\w.]+\w/)?.[0] || null }) }] })
let chat = null
const post = async (route, path, body, h = {}) => { const r = await inRequest(() => route.POST(new NextRequest(`https://colvy.com${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++seq % 250}`, ...h }, body: JSON.stringify(body) }))); return { status: r.status, ...(await r.json()) } }
const now = () => new Date().toISOString()
/** What went out, and where. */
const sent = () => outside.filter(o => /\/api\/(telnyx\/sms\/send|email\/reply)/.test(o.url)).map(o => { const b = JSON.parse(o.body); return { by: /sms/.test(o.url) ? 'sms' : 'email', to: b.to, text: b.text || b.content } })
const emma = () => tables.contacts.find(c => c.id === EMMA)
const conv = () => tables.conversations.find(c => c.id === chat)
const texted = async (from, text) => { await inRequest(() => ingestInboundSms({ db, companyId: CO, from, to: SHOP, text, providerMessageId: `in${++seq}`, origin: 'https://colvy.com' })); await captureContactFromSms({ db, companyId: CO, conversationId: chat, from, text }); await tick() }

// Emma has been a customer since March. x: what's different about her record.
const world = async (x = {}) => {
  outside = []; chat = null
  tables = {
    companies: [{ id: CO, owner_id: 'u1', name: 'Reef Test Shop', slug: 'reef-test', plan: 'enterprise', widget_config: {}, order_chat_automation: { enabled: true, messages: {}, channel: 'auto' } }],
    contacts: [{ id: EMMA, company_id: CO, name: 'Emma Citizen', email: EMAIL, phone: null, phone_norm: null, created_at: '2026-03-02T00:00:00.000Z', ...x }],
    orders: [], conversations: [], messages: [], conversation_events: [], scheduled_messages: [], order_chat_events: [], order_events: [], delivery_updates: [], customer_identities: [],
    calendar_events: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', company_id: CO, contact_id: EMMA, event_type: 'delivery', status: 'scheduled', starts_at: now() }],
    telnyx_integrations: [{ id: 't1', company_id: CO, api_key: 'test-only', phone_number: SHOP }],
  }
}
const start = async (who, visitorId = `v-${++seq}`) => {
  const s = await post(startRoute, '/api/widget/start', { companyId: CO, name: who.name, email: who.email || '', phone: who.phone || '', visitorId, smsOptIn: true, page: { url: 'https://reef.example.test/' } })
  chat = s.conversationId; tables.calendar_events[0].conversation_id = chat
  await tick(); outside = []
  return s
}
// 11am in Melbourne, so texts aren't held.
const RealDate = Date
const at = iso => { const off = new RealDate(iso).getTime() - RealDate.now(); globalThis.Date = class extends RealDate { constructor(...a) { a.length ? super(...a) : super(RealDate.now() + off) } static now() { return RealDate.now() + off } } }
const day = () => at('2026-11-18T00:00:00Z')
const hooks = { priorConversationId: async () => null, persist: async () => {} }
const order = (status, x = {}) => ({ channel: 'shopify', externalId: '7001', number: 'R1001', status, total: 320, currency: 'AUD', email: EMAIL, phone: null, firstName: 'Emma', lastName: 'Citizen', address: null, isPos: false, createdAt: now(), ...x })
const onWay = () => post(calendarRoute, '/api/calendar', { companyId: CO, action: 'set_status', id: tables.calendar_events[0].id, status: 'in_progress', notifyCustomer: true }, { authorization: 'Bearer t' })
const orderRow = x => ({ id: ORDER, company_id: CO, contact_id: EMMA, conversation_id: chat, order_number: 'R1001', external_order_id: '7001', sales_channel: 'shopify', status: 'shipped', payment_status: 'paid', total: 320, currency: 'AUD', order_date: now(), created_at: now(), customer_name: 'Emma Citizen', customer_email: null, customer_phone: null, tracking_number: 'TR1', tracking_url: 'https://track.example.test/TR1', order_items: [], ...x })
const toKim = () => sent().filter(s => [OWN, KIM].includes(s.to))

console.log('A stranger types Emma’s email with their own mobile; she has no mobile saved')
{
  day(); await world(); await start({ name: 'Kim', email: EMAIL, phone: OWN })
  ok(conv()?.contact_id === EMMA && conv().sms_number === OWN, 'the chat is linked to Emma for the team, and keeps the mobile', conv())
  ok(emma().phone === null, 'the mobile isn’t saved on her record', emma())
  await texted(OWN, 'Hi, it’s Kim. My email is kim@example.test')
  ok(emma().phone === null && emma().email === EMAIL && tables.contacts.length === 1, 'nor when they text from it', tables.contacts)
  ok(tables.messages.at(-1)?.conversation_id === chat, 'and the text lands in the same conversation')
}

console.log('What the inbox offers the team instead')
{
  const found = t => ({ phone: null, email: null, address: t.match(/\d+ [A-Z]\w+ St, \w+/)?.[0] || null })
  const said = [...tables.messages, { conversation_id: chat, sender_type: 'visitor', sender_email: EMAIL, content: 'Please deliver to 5 Test St, Geelong', delivery_channel: 'chat' }]
  const g = givenInChat(conv(), emma(), said, found)
  ok(JSON.stringify(g) === JSON.stringify([{ field: 'phone', value: OWN }, { field: 'address', value: '5 Test St, Geelong' }]), 'the mobile and the address given in the chat', g)
  ok(!givenInChat(conv(), { ...emma(), phone: MOBILE, address: '1 Example St' }, said, found).length, 'nothing she already has')
  ok(!givenInChat(conv(), { ...emma(), id: 'someone-else' }, said, found).length, 'nothing while another contact is loading')
  ok(!givenInChat(conv(), { ...emma(), created_at: conv().created_at }, said, found).length, 'nothing for a record the chat made (it’s saved)')
  ok(await onlyTypedNumber(db, CO, conv(), emma(), OWN) && !(await onlyTypedNumber(db, CO, { ...conv(), visitor_id: null }, emma(), OWN)), 'a call to that number doesn’t count as hers, one on a phone conversation does')
}

console.log('Then Colvy has something to tell Emma')
{
  outside = []; await runOrderAutomation(db, CO, order('processing'), hooks); await tick()
  ok(sent().length === 1 && sent()[0].to === EMAIL, 'her order update goes to her email', sent())
  outside = []; const r = await onWay()
  ok(r.ok && sent().length === 1 && sent()[0].to === EMAIL, 'so does “Tell the customer” on a delivery', [r, sent()])
  emma().email = null
  outside = []; await onWay()
  ok(!toKim().length && tables.messages.at(-1).metadata?.delivery_failed === true, 'with no way to reach her, nobody is texted and the team is told', [sent(), tables.messages.at(-1)])
  outside = []; tables.orders = [orderRow()]
  await post(trackingRoute, '/api/orders/send-tracking', { companyId: CO, orderId: ORDER, text: 'Your order R1001 has shipped.', trackingNumber: 'TR1', carrier: 'AusPost', trackingUrl: 'https://track.example.test/TR1' }, { authorization: 'Bearer t' })
  ok(!toKim().length, 'nor is her tracking', sent())
  outside = []; await sendBulkMessage(db, { companyId: CO, orderIds: [ORDER], template: 'Hi {name}, about order {order}', batchId: 'b1', origin: 'https://colvy.com', senderName: 'Sam' })
  ok(!toKim().length, 'nor a message to selected orders’ customers', sent())
  outside = []; await deliverScheduled(db, 'https://colvy.com', { message: 'Hi Emma, R1001 has shipped.', conversation_id: chat, channel: 'sms_auto' })
  ok(!toKim().length, 'nor a text held overnight', sent())
}

console.log('The team says the mobile is hers')
{
  emma().phone = OWN
  outside = []; await onWay()
  ok(sent().length === 1 && sent()[0].to === OWN, 'once saved on her, it’s texted', sent())
  emma().phone = null; tables.customer_identities = [{ id: 'i1', company_id: CO, contact_id: EMMA, kind: 'phone', value: '491570156', status: 'confirmed' }]
  outside = []; await onWay()
  ok(sent().length === 1 && sent()[0].to === OWN, 'or confirmed as her other mobile', sent())
}

console.log('A stranger types Emma’s mobile with their own email; she has no email saved')
{
  day(); await world({ email: null, phone: MOBILE, phone_norm: '491570158' }); await start({ name: 'Kim', email: KIM, phone: MOBILE })
  ok(conv()?.contact_id === EMMA && emma().email === null, 'the email isn’t saved on her record', emma())
  await texted(MOBILE, 'Emma here, my email is emma@example.test')
  ok(emma().email === EMAIL, 'what she texts from her own mobile still is', emma())
}

console.log('Emma has a mobile, and someone else typed another')
{
  day(); await world({ phone: MOBILE, phone_norm: '491570158', email: null }); tables.contacts[0].email = EMAIL
  await start({ name: 'Kim', email: EMAIL, phone: OWN }); emma().email = null
  tables.orders = [orderRow()]
  await post(trackingRoute, '/api/orders/send-tracking', { companyId: CO, orderId: ORDER, text: 'Your order R1001 has shipped.', trackingNumber: 'TR1', carrier: 'AusPost', trackingUrl: 'https://track.example.test/TR1' }, { authorization: 'Bearer t' })
  ok(!toKim().length && sent()[0]?.to === MOBILE, 'tracking for an order with no mobile on it goes to hers', sent())
  outside = []; await sendBulkMessage(db, { companyId: CO, orderIds: [ORDER], template: 'Hi {name}, about order {order}', batchId: 'b2', origin: 'https://colvy.com', senderName: 'Sam' })
  ok(!toKim().length && sent()[0]?.to === MOBILE, 'and so does a message to selected orders’ customers', sent())
}

console.log('Someone new, whose record the chat made')
{
  day(); await world(); const s = await start({ name: 'Lee', email: 'lee@example.test' }, 'browser-lee')
  const lee = () => tables.contacts.find(c => c.email === 'lee@example.test')
  ok(!!lee() && !lee().phone, 'typing an email makes their record')
  const again = await start({ name: 'Lee', email: 'lee@example.test', phone: OWN }, 'browser-lee')
  ok(again.conversationId === s.conversationId && lee().phone === OWN, 'the mobile they add in the same browser is saved', [again, lee()])
  lee().phone = null; at('2026-11-18T03:00:00Z'); await start({ name: 'Kim', email: 'lee@example.test', phone: OWN }, 'browser-kim')
  ok(lee().phone === null && conv().sms_number === OWN, 'one typed with that email in another browser isn’t', [lee(), conv()])
}

// ── Public forms: the booking page, both waitlists, payment links, passes, the
//    contact form. The same rule, and the texts they send are real sends here.
realTexts = true
process.env.STRIPE_SECRET_KEY = 'sk_test_made_up'
const smsRoute = await import('../app/api/telnyx/sms/send/route.ts')
const { confirmBooking, ensureContact, resolveBookingSettings } = await import('../lib/booking.ts')
const { joinWaitlist } = await import('../lib/booking-waitlist.ts')
const { openWaitlistConversation } = await import('../lib/waitlist.ts')
const { payLinkCollect, collectParams, captureFromPayLink } = await import('../lib/paylink-capture.ts')
const contactForm = await import('../app/api/contact-form/submit/route.ts')
// Stripe's SDK makes its own HTTPS requests, not through fetch. None may leave:
// each is answered here with what was typed at checkout.
let paid = null
const { default: https } = await import('node:https')
const { EventEmitter } = await import('node:events')
const { Readable } = await import('node:stream')
https.request = o => {
  if (!/(^|\.)stripe\.com$/.test(o.host || o.hostname)) throw new Error('Only Stripe is stood in for here')
  const req = Object.assign(new EventEmitter(), { setTimeout() {}, write() {}, destroy() {}, end() {} })
  setTimeout(() => { req.emit('socket', { connecting: false, once() {} }); req.emit('response', Object.assign(Readable.from([JSON.stringify(paid)]), { statusCode: 200, headers: { 'content-type': 'application/json' } })) }, 1)
  return req
}

const SERVICE = { id: 'bbbbbbbb-0000-4000-8000-000000000002', company_id: CO, name: 'Tank service', slug: 'tank', kind: 'appointment', active: true, duration_min: 60, max_days_ahead: 60 }
const HERS = 'cccccccc-0000-4000-8000-000000000003'
const threads = () => tables.conversations.filter(c => c.contact_id === EMMA)
const herThread = () => tables.conversations.find(c => c.id === HERS)
const notes = () => tables.messages.filter(m => m.sender_type === 'system')
const none = () => ({ phone: null, email: null, address: null })
// Emma, and the text conversation she already has with the shop.
const known = async (x = {}) => {
  day(); await world(x)
  Object.assign(tables, { bookings: [], booking_invites: [], booking_services: [SERVICE], booking_waitlist: [], stock_waitlist: [], contact_addresses: [], saved_cards: [], sms_consent: [] })
  tables.conversations = [{ id: HERS, company_id: CO, contact_id: EMMA, channel: 'email', status: 'open', subject: 'Emma', sms_number: x.phone || null, sms_enabled: !!x.phone, visitor_id: null, created_at: '2026-03-02T00:00:00.000Z', last_message_at: '2026-10-01T00:00:00.000Z', last_message: 'Thanks!' }]
}
const book = async (who, x = {}) => {
  const id = crypto.randomUUID()
  tables.bookings.push({ id, company_id: CO, service_id: SERVICE.id, service_name: SERVICE.name, status: 'pending', source: 'page', hold_expires_at: new RealDate(Date.now() + 600_000).toISOString(), starts_at: '2026-11-20T00:00:00.000Z', ends_at: '2026-11-20T01:00:00.000Z', timezone: 'Australia/Melbourne', manage_token: `t${++seq}`, created_at: now(), customer_name: who.name, customer_email: who.email || null, customer_phone: who.phone || null, seats: 1, ...x })
  outside = []
  await inRequest(() => confirmBooking(db, id, { origin: 'https://colvy.com', ...x.opts })); await tick()
  return tables.bookings.find(b => b.id === id)
}
const settings = resolveBookingSettings({ waitlist: { enabled: true } })
const join = async (who, x = {}) => { outside = []; const r = await inRequest(() => joinWaitlist(db, { company: tables.companies[0], settings: { ...settings, waitlist: { ...settings.waitlist, enabled: true } }, service: SERVICE, input: { phone: '', email: null, days: ['2026-11-21'], window: 'any', source: 'page', ...who, ...x } })); return { ...r, entry: tables.booking_waitlist.at(-1) } }
const stock = async (who, x = {}) => { const id = crypto.randomUUID(); tables.stock_waitlist.push({ id, company_id: CO, item_name: 'Moon Jellyfish', status: 'waiting', source: 'website', contact_id: null, conversation_id: null, created_at: now(), customer_name: who.name, phone: who.phone || null, email: who.email || null, ...x }); return openWaitlistConversation(db, CO, id) }
const orderGoesTo = async () => { outside = []; await runOrderAutomation(db, CO, order('processing', { externalId: `7${++seq}` }), hooks); await tick(); return sent() }

console.log('A stranger books with Emma’s email and their own mobile')
{
  await known(); const b = await book({ name: 'Kim', email: EMAIL, phone: '0491 570 156' })
  ok(b.contact_id === EMMA && emma().phone === null, 'the booking is Emma’s for the team, the mobile isn’t saved on her', [b.contact_id, emma()])
  ok(sent().some(s => s.by === 'sms' && s.to.replace(/\D/g, '').endsWith('491570156')), 'the confirmation goes to the mobile typed', sent())
  ok(herThread().sms_number === null && b.conversation_id !== HERS, 'Emma’s own conversation keeps no number of theirs', [herThread(), b.conversation_id])
  ok(tables.conversations.find(c => c.id === b.conversation_id)?.sms_number === OWN, 'the booking’s has it, as texts carry it', tables.conversations)
  const n = tables.conversations.length
  await inRequest(() => ingestInboundSms({ db, companyId: CO, from: OWN, to: SHOP, text: 'Can I move it?', providerMessageId: `in${++seq}`, origin: 'https://colvy.com' }))
  await captureContactFromSms({ db, companyId: CO, conversationId: b.conversation_id, from: OWN, text: 'Can I move it?' })
  ok(tables.messages.at(-1)?.conversation_id === b.conversation_id && tables.conversations.length === n && tables.contacts.length === 1 && emma().phone === null, 'their reply lands there and isn’t saved on her', [tables.messages.at(-1), tables.contacts])
  const again = await book({ name: 'Kim', email: EMAIL, phone: OWN })
  ok(again.conversation_id === b.conversation_id, 'a second booking from that mobile joins the first')
  const to = await orderGoesTo()
  ok(to.length === 1 && to[0].to === EMAIL, 'Emma’s next order update still goes to her email', to)
  const g = givenInChat(tables.conversations.find(c => c.id === b.conversation_id), emma(), tables.messages, none)
  ok(g.length === 1 && g[0].field === 'phone' && g[0].value.replace(/\D/g, '').endsWith('491570156'), 'and the inbox offers the mobile to the team', g)
  ok(notes().some(m => /Not saved on Emma’s details/.test(m.content)), 'the booking’s note says so', notes())
}

console.log('A stranger books with Emma’s mobile and their own email')
{
  await known({ phone: MOBILE, phone_norm: '491570158', email: null }); const b = await book({ name: 'Kim', email: KIM, phone: '0491 570 158' })
  ok(b.contact_id === EMMA && emma().email === null, 'the email isn’t saved on her', emma())
  ok(b.conversation_id === HERS && herThread().sms_number === MOBILE, 'her mobile is hers, so it’s in her conversation, number unchanged', [b.conversation_id, herThread()])
  ok(JSON.stringify(givenInChat(herThread(), emma(), tables.messages, none)) === JSON.stringify([{ field: 'email', value: KIM }]), 'and the inbox offers the email', givenInChat(herThread(), emma(), tables.messages, none))
}

console.log('Bookings that do save what was given')
{
  await known(); const b = await book({ name: 'Lee', email: 'lee@example.test', phone: OWN })
  const lee = tables.contacts.find(c => c.id === b.contact_id)
  ok(lee?.email === 'lee@example.test' && lee.phone === OWN && !/Not saved/.test(notes().at(-1)?.content), 'someone new: both, on the record the booking made', [lee, notes()])
  await known(); await book({ name: 'Emma', email: EMAIL, phone: MOBILE }, { source: 'phone', opts: { byTeam: true, notifyCustomer: false } })
  ok(emma().phone === MOBILE, 'the team took the booking', emma())
  await known(); await book({ name: 'Emma', email: EMAIL, phone: MOBILE }, { pass_id: 'p1' })
  ok(emma().phone === MOBILE, 'they signed in to use their pass', emma())
  await known(); tables.booking_invites = [{ id: 'i1', company_id: CO, contact_id: EMMA, conversation_id: HERS, used_count: 0 }]
  await book({ name: 'Emma', email: EMAIL, phone: MOBILE }, { source: 'invite', invite_id: 'i1' })
  ok(emma().phone === MOBILE, 'the link was sent to her', emma())
  await known(); herThread().visitor_id = 'v-kim'; herThread().created_at = '2026-11-17T00:00:00.000Z'; tables.booking_invites = [{ id: 'i1', company_id: CO, contact_id: EMMA, conversation_id: HERS, used_count: 0 }]
  await book({ name: 'Kim', email: EMAIL, phone: OWN }, { source: 'invite', invite_id: 'i1' })
  ok(emma().phone === null, 'but not one sent in a chat where someone only typed her email', emma())
  await known(); const r = await ensureContact(db, CO, { name: 'Emma', email: EMAIL, phone: MOBILE }, { typed: false })
  ok(r.id === EMMA && emma().phone === MOBILE, 'and what staff type on a job')
}

console.log('The booking waitlist')
{
  await known({ phone: MOBILE, phone_norm: '491570158', email: null }); const r = await join({ name: 'Kim', phone: '0491 570 158', email: KIM })
  ok(r.ok && r.entry.contact_id === EMMA && emma().email === null && r.entry.conversation_id === HERS, 'with Emma’s mobile: their email isn’t saved on her', [r, emma()])
  ok(givenInChat(herThread(), emma(), tables.messages, none)[0]?.value === KIM, 'the inbox offers it')
  await known({ phone: MOBILE, phone_norm: '491570158', email: null }); await join({ name: 'Emma', phone: '0491 570 158', email: EMAIL }, { source: 'staff' })
  ok(emma().email === EMAIL, 'staff adding her: it is', emma())
  await known(); const k = await join({ name: 'Kim', phone: '0491 570 156', email: EMAIL }); const kim = tables.contacts.find(c => c.id === k.entry.contact_id)
  ok(kim.id !== EMMA && !kim.email && kim.phone === OWN, 'with Emma’s email: Kim’s new record doesn’t get it', tables.contacts)
  await known(); const l = await join({ name: 'Lee', phone: '0491 570 156', email: 'lee@example.test' })
  ok(tables.contacts.find(c => c.id === l.entry.contact_id)?.email === 'lee@example.test', 'someone new: saved')
}

console.log('The back-in-stock waitlist')
{
  await known({ phone: MOBILE, phone_norm: '491570158', email: null }); const r = await stock({ name: 'Kim', phone: MOBILE, email: KIM })
  ok(r.conversationId === HERS && emma().email === null, 'a website sign-up with Emma’s mobile: their email isn’t saved on her', [r, emma()])
  ok(givenInChat(herThread(), emma(), tables.messages, none)[0]?.value === KIM, 'the inbox offers it')
  await known({ phone: MOBILE, phone_norm: '491570158', email: null }); await stock({ name: 'Emma', phone: MOBILE, email: EMAIL }, { source: 'inbox', contact_id: EMMA })
  ok(emma().email === EMAIL, 'added by the team: it is')
  await known(); await stock({ name: 'Kim', phone: OWN, email: EMAIL }, { source: 'ai_agent', contact_id: EMMA })
  ok(emma().phone === null && herThread().sms_number === null && threads().length === 2, 'a mobile given to the AI in a chat linked to her: not saved, and its own conversation', [emma(), threads()])
  await known(); await stock({ name: 'Kim', phone: OWN, email: EMAIL })
  ok(tables.contacts.length === 2 && !tables.contacts[1].email && (await orderGoesTo())[0]?.to === EMAIL, 'with Emma’s email: the new record doesn’t get it', tables.contacts)
}

console.log('A payment link in a chat where someone typed Emma’s email')
{
  const typedAtCheckout = x => ({ object: 'checkout.session', metadata: { kind: 'chat_payment', conversationId: HERS, collectAddress: 'shipping' }, customer: 'cus_kim', customer_details: { name: 'Kim', email: KIM, phone: OWN }, shipping_details: { address: { line1: '5 Test St', city: 'Geelong', state: 'VIC', postal_code: '3220', country: 'AU' } }, payment_intent: { payment_method: { id: 'pm_kim', customer: 'cus_kim', card: { brand: 'visa', last4: '4242', exp_month: 1, exp_year: 2030 } } }, ...x })
  const chatWithHer = async x => { await known(x); Object.assign(herThread(), { visitor_id: 'v-kim', created_at: '2026-11-17T00:00:00.000Z' }) }
  await chatWithHer({ stripe_customer_id: 'cus_emma' })
  let c = await payLinkCollect(db, {}, HERS)
  ok(!c.customerId && !collectParams(c).customer && !collectParams(c).saved_payment_method_options, 'Stripe isn’t told who Emma is: no email of hers, no saved card', [c, collectParams(c)])
  await chatWithHer(); paid = typedAtCheckout()
  await captureFromPayLink(db, { companyId: CO, sessionId: 'cs_1', paymentId: 'p1' })
  ok(emma().phone === null && !emma().address && !emma().stripe_customer_id && !tables.saved_cards.length && !tables.contact_addresses.length, 'nothing typed at checkout is saved on her', [emma(), tables.saved_cards, tables.contact_addresses])
  const g = givenInChat(herThread(), emma(), tables.messages, none)
  ok(g.map(x => x.field).join() === 'phone,address' && /5 Test St/.test(g[1].value), 'the inbox offers the mobile and address', g)
  // Sent to her own mobile: as before.
  await known({ phone: MOBILE, stripe_customer_id: 'cus_emma' }); c = await payLinkCollect(db, {}, HERS)
  ok(c.customerId === 'cus_emma' && c.saveCard !== 'off', 'a link sent to Emma’s own mobile still knows her card', c)
  await known({ phone: MOBILE }); paid = typedAtCheckout({ customer: 'cus_e' }); await captureFromPayLink(db, { companyId: CO, sessionId: 'cs_1' })
  ok(emma().address === '5 Test St' && tables.saved_cards.length === 1 && emma().stripe_customer_id, 'and saves her address and card', [emma(), tables.saved_cards])
  // A conversation with nobody on it yet.
  await known(); Object.assign(herThread(), { contact_id: null, sms_number: OWN }); paid = typedAtCheckout({ customer_details: { name: 'Kim', email: EMAIL, phone: OWN } })
  await captureFromPayLink(db, { companyId: CO, sessionId: 'cs_1' })
  ok(herThread().contact_id === EMMA && emma().phone === null && !tables.saved_cards.length, 'Emma’s email typed at checkout links her, and saves nothing', [herThread(), emma()])
  const to = await orderGoesTo()
  ok(!to.some(s => s.to === OWN), 'her next order update doesn’t go to the number that paid', to)
  await known(); Object.assign(herThread(), { contact_id: null, sms_number: OWN }); paid = typedAtCheckout({ customer_details: { name: 'Lee', email: 'lee@example.test', phone: OWN } })
  await captureFromPayLink(db, { companyId: CO, sessionId: 'cs_1' })
  ok(tables.contacts.find(x => x.email === 'lee@example.test')?.phone === OWN && tables.saved_cards.length === 1, 'someone new: everything is', tables.contacts)
}

console.log('The contact form')
{
  await known(); tables.contact_forms = [{ id: 'f1', company_id: CO, name: 'Contact us', fields: ['name', 'email', 'phone', 'message'].map(key => ({ key, type: 'text', label: key })) }]
  const r = await post(contactForm, '/api/contact-form/submit', { formId: 'f1', data: { name: 'Kim', email: EMAIL, phone: OWN, message: 'Call me' } })
  const c = tables.conversations.find(x => x.id !== HERS)
  const g = c && givenInChat(c, emma(), tables.messages, t => ({ phone: t.match(/\+\d{11}/)?.[0] || null }))
  ok(c?.contact_id === EMMA && !!c.visitor_id && g?.[0]?.value === OWN, 'Emma’s email with their own mobile: offered to the team, not read onto her record', [r, c, g])
}

globalThis.Date = RealDate
console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
