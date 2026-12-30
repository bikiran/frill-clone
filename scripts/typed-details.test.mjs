// Runnable tests for a mobile, email or address given in the website chat
// (lib/typed-details). A chat is linked to the saved customer whose email or
// mobile its visitor typed, and anyone can type someone else's: what they give
// goes on a record the chat itself made, never on a customer the business had.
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

globalThis.Date = RealDate
console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
