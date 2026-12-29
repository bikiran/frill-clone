// Runnable tests for two things that hid work from the team:
//   • a customer writing (chat, email, WhatsApp) to a conversation that was
//     merged into another one: it must land in the one the inbox shows
//     (lib/widget-access, lib/same-customer liveConversation)
//   • an order marking a cart "recovered" that was left after it was placed
//     (lib/abandoned-carts recoverAbandonedCarts), for each store
//
//   npx tsx scripts/merged-chats-and-carts.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST). Made-up business,
// customers and orders; nothing leaves the machine. Exits non-zero on failure.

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
const DEFAULTS = { stock_waitlist: { status: 'waiting' } }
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

let outside = []
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, new Headers(init.headers || {}), init.body ? JSON.parse(String(init.body)) : undefined)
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

const CO = '11111111-1111-4111-8111-111111111111', OTHER = '33333333-3333-4333-8333-333333333333'
const CHAT = 'aaaaaaaa-0000-4000-8000-000000000001', TEXTS = 'bbbbbbbb-0000-4000-8000-000000000002', THIRD = 'cccccccc-0000-4000-8000-000000000003'
const CONTACT = 'dddddddd-0000-4000-8000-000000000004'
const VISITOR = 'visitor-key-1', MOBILE = '+61491570156', EMAIL = 'sam@example.test'
const { chatKeyFor } = await import('../lib/widget-access.ts')
const { mergeConversations } = await import('../lib/conversation-merge.ts')
const messagesRoute = await import('../app/api/widget/messages/route.ts')
const messageRoute = await import('../app/api/widget/message/route.ts')
const updateRoute = await import('../app/api/widget/update/route.ts')
const startRoute = await import('../app/api/widget/start/route.ts')

const convOf = id => tables.conversations.find(c => c.id === id)
const inThread = id => tables.messages.filter(m => m.conversation_id === id)
const headers = (extra = { 'x-colvy-chat': chatKeyFor(CHAT) }) => ({ 'content-type': 'application/json', ...extra })
const call = async (route, path, body, h) => { const r = await inRequest(() => route.POST(new NextRequest(`https://colvy.com${path}`, { method: 'POST', headers: headers(h), body: JSON.stringify(body) }))); return { status: r.status, ...(await r.json()) } }
const write = (content, h) => call(messageRoute, '/api/widget/message', { companyId: CO, conversationId: CHAT, senderType: 'visitor', senderName: 'Sam', content }, h)
const read = async (h, since) => { const r = await messagesRoute.GET(new NextRequest(`https://colvy.com/api/widget/messages?companyId=${CO}&conversationId=${CHAT}${since ? `&since=${encodeURIComponent(since)}` : ''}`, { headers: headers(h) })); return { status: r.status, texts: ((await r.json()).messages || []).map(m => m.content) } }

const world = () => {
  fail = null; outside = []
  tables = {
    companies: [{ id: CO, name: 'Reef Test Shop', slug: 'reef-test', plan: 'business', widget_config: {} }],
    contacts: [{ id: CONTACT, company_id: CO, name: 'Sam', email: EMAIL, phone: MOBILE }],
    conversations: [
      { id: CHAT, company_id: CO, contact_id: CONTACT, channel: 'chat', status: 'open', visitor_id: VISITOR, sms_number: null, last_message: 'Hi from the website', last_message_at: '2026-12-28T05:00:00.000Z', created_at: '2026-12-28T04:00:00.000Z', merged_into: null },
      { id: TEXTS, company_id: CO, contact_id: CONTACT, channel: 'sms', status: 'open', visitor_id: null, sms_number: MOBILE, last_message: 'Your order is on its way', last_message_at: '2026-12-22T05:00:00.000Z', created_at: '2026-12-20T04:00:00.000Z', merged_into: null },
      { id: THIRD, company_id: CO, contact_id: CONTACT, channel: 'sms', status: 'open', visitor_id: null, sms_number: null, last_message: 'x', last_message_at: '2026-12-01T00:00:00.000Z', created_at: '2026-12-01T00:00:00.000Z', merged_into: null },
    ],
    messages: [
      { id: 'm1', company_id: CO, conversation_id: TEXTS, sender_type: 'agent', content: 'Private text from before', delivery_channel: 'sms', created_at: '2026-12-22T05:00:00.000Z' },
      { id: 'm2', company_id: CO, conversation_id: CHAT, sender_type: 'visitor', content: 'Hi from the website', created_at: '2026-12-28T05:00:00.000Z' },
      { id: 'm3', company_id: CO, conversation_id: CHAT, sender_type: 'internal', content: 'Staff note', created_at: '2026-12-28T05:01:00.000Z' },
    ],
    conversation_events: [],
  }
}

console.log('A website chat merged into the customer’s texts')
{
  world()
  const r = await mergeConversations(db, { companyId: CO, sourceId: CHAT, targetId: TEXTS })
  ok(r.ok && convOf(CHAT).merged_into === TEXTS, 'it merges', r)
  ok(convOf(CHAT).last_message_at < convOf(TEXTS).last_message_at, 'the open one counts as their latest conversation', [convOf(CHAT).last_message_at, convOf(TEXTS).last_message_at])
  const before = await read()
  ok(before.status === 200 && before.texts.join('|') === 'Hi from the website', 'their chat window still shows their chat: not the older texts, nor staff notes', before)

  await tick()
  const w = await write('Is the tank still there?')
  ok(w.status === 200, 'they write again', w)
  ok(inThread(TEXTS).some(m => m.content === 'Is the tank still there?') && inThread(CHAT).length === 0, 'it lands in the conversation the inbox shows', tables.messages)
  const t = convOf(TEXTS)
  ok(t.last_message === 'Is the tank still there?' && t.is_unread === true && t.status === 'open', 'which is open and unread again', t)
  ok(convOf(CHAT).is_archived === true && convOf(CHAT).status === 'resolved', 'the merged one stays put away', convOf(CHAT))
  ok(t.channel === 'widget', 'and is a live chat while they chat, so the thank-you isn’t texted and replies go there', t.channel)
  const followOn = ['/api/ai/reply', '/api/inbox/auto-reply', '/api/inbox/keyword-reply', '/api/inbox/smart-trigger']
  ok(followOn.every(p => outside.some(o => o.url.endsWith(p) && JSON.parse(o.body).conversationId === TEXTS)) && !outside.some(o => o.body.includes(CHAT)), 'AI, auto-replies and triggers all work on the open one', outside)
  tables.messages.push({ id: 'm9', company_id: CO, conversation_id: TEXTS, sender_type: 'agent', content: 'Yes it is!', created_at: new Date(Date.now() + 5).toISOString() })
  const after = await read()
  ok(after.texts.join('|') === 'Hi from the website|Is the tank still there?|Yes it is!', 'and the reply reaches their chat window', after)
  const since = await read(undefined, tables.messages.find(m => m.content === 'Is the tank still there?').created_at)
  ok(since.texts.join('|') === 'Yes it is!', 'asking only for what’s new works too', since)

  const u = await call(updateRoute, '/api/widget/update', { companyId: CO, conversationId: CHAT, fields: { page_seen_at: '2026-12-29T01:00:00.000Z' } })
  ok(u.ok && convOf(TEXTS).page_seen_at === '2026-12-29T01:00:00.000Z' && !convOf(CHAT).page_seen_at, 'the open one knows they’re on the website, so replies go to the chat')
}

console.log('Who gets in')
{
  world(); await mergeConversations(db, { companyId: CO, sourceId: CHAT, targetId: TEXTS })
  const count = tables.messages.length
  ok((await read({ 'x-colvy-chat': 'made-up' })).texts.length === 0 && (await write('hello', { 'x-colvy-chat': 'made-up' })).status !== 200, 'not someone without the chat’s key')
  ok((await read({ 'x-colvy-chat': chatKeyFor(THIRD) })).texts.length === 0, 'not someone with another chat’s key')
  const r = await messagesRoute.GET(new NextRequest(`https://colvy.com/api/widget/messages?companyId=${CO}&conversationId=${TEXTS}`, { headers: { 'x-colvy-chat': chatKeyFor(CHAT) } }))
  ok(((await r.json()).messages || []).length === 0, 'the chat’s key doesn’t open the texts directly')
  ok((await read({ 'x-colvy-visitor': VISITOR })).texts.length === 1, 'chats from before keys existed still work')
  convOf(TEXTS).company_id = OTHER
  ok((await write('hello')).status >= 400 && tables.messages.length === count, 'a merge that points at another business is refused, and the visitor is told it didn’t send')
}

console.log('More than one merge, older merges, and before the database update')
{
  world()
  await mergeConversations(db, { companyId: CO, sourceId: CHAT, targetId: TEXTS })
  await mergeConversations(db, { companyId: CO, sourceId: TEXTS, targetId: THIRD })
  await tick(); await write('Third time')
  ok(inThread(THIRD).some(m => m.content === 'Third time'), 'a chain of merges leads to the last one')
  ok((await read()).texts.join('|') === 'Hi from the website|Third time', 'and they still see their own chat', await read())

  world()   // merged before the fix: no note of which messages were the chat's, and one already left behind
  Object.assign(convOf(CHAT), { merged_into: TEXTS, status: 'resolved', is_archived: true, updated_at: '2026-12-28T06:00:00.000Z' })
  tables.messages.find(m => m.id === 'm2').conversation_id = TEXTS
  tables.messages.push({ id: 'lost', company_id: CO, conversation_id: CHAT, sender_type: 'visitor', content: 'Anyone there?', created_at: '2026-12-28T07:00:00.000Z' })
  await write('Hello?')
  ok(['Anyone there?', 'Hello?'].every(x => inThread(TEXTS).some(m => m.content === x)), 'a chat merged earlier brings its left-behind messages when they next write')
  ok(!(await read()).texts.includes('Private text from before'), 'and still doesn’t show them the older texts')

  world(); tables.conversations.forEach(c => delete c.merged_into)
  ok((await write('Not merged')).status === 200 && inThread(CHAT).some(m => m.content === 'Not merged'), 'without the merged_into column, chats work as they did')
}

console.log('Coming back to the website after a merge')
{
  world(); await mergeConversations(db, { companyId: CO, sourceId: CHAT, targetId: TEXTS })
  Object.assign(convOf(TEXTS), { status: 'closed' })
  const s = await call(startRoute, '/api/widget/start', { companyId: CO, name: 'Sam Test', email: EMAIL, phone: MOBILE, visitorId: VISITOR, smsOptIn: false, page: { url: 'https://reef.example.test/tanks' } }, {})
  ok(s.conversationId === CHAT && tables.conversations.length === 3, 'their chat picks up where it was, with no new conversation', s)
  ok(convOf(TEXTS).status === 'open' && convOf(TEXTS).page_url === 'https://reef.example.test/tanks' && convOf(CHAT).status === 'resolved', 'the open conversation reopens, not the hidden one', convOf(TEXTS))
  ok(convOf(TEXTS).sms_number === MOBILE && convOf(TEXTS).sms_enabled !== false, 'and texting them still works', convOf(TEXTS))
}

console.log('Email and WhatsApp')
{
  world()
  const { findEmailThread } = await import('../lib/inbound-email.ts')
  Object.assign(convOf(CHAT), { channel: 'email', email_subject: 'Tank question', email_message_id: '<a@example.test>', whatsapp_number: MOBILE })
  await mergeConversations(db, { companyId: CO, sourceId: CHAT, targetId: TEXTS })
  const byId = await findEmailThread(db, { companyId: CO, contactId: CONTACT, ids: ['<a@example.test>'], subject: null })
  const bySubject = await findEmailThread(db, { companyId: CO, contactId: CONTACT, ids: [], subject: 'Re: Tank question' })
  ok(byId?.conv?.id === TEXTS && bySubject?.conv?.id === TEXTS, 'a reply to an email in the merged one goes to the open one', [byId, bySubject])
  const src = (await import('node:fs')).readFileSync(new URL('../lib/inbound-whatsapp.ts', import.meta.url), 'utf8')
  ok(/conv = await liveConversation\(db, companyId, data \|\| null\)/.test(src), 'WhatsApp follows it too')
}

// ── Carts ───────────────────────────────────────────────────────────────────
const { recoverAbandonedCarts, placedMs, couldHaveBought } = await import('../lib/abandoned-carts.ts')
const CARTCONV = 'eeeeeeee-0000-4000-8000-000000000005'
const cartWorld = (left, over = {}) => {
  world()
  tables.conversations.push({ id: CARTCONV, company_id: CO, contact_id: CONTACT, channel: 'chat', status: 'open', subject: 'Abandoned cart — $650.00', cart_status: null, created_at: left, last_message_at: left })
  tables.abandoned_carts = [{ id: 'cart-1', company_id: CO, external_id: 'prexty:9', email: EMAIL, phone: MOBILE, total: 650, status: 'abandoned', conversation_id: CARTCONV, created_at: left, updated_at: left, ...over }]
}
const cart = () => tables.abandoned_carts[0]
const said = () => tables.messages.filter(m => m.metadata?.cart_recovered).length

console.log('An order and a cart')
{
  const woo = (gmt, status = 'completed') => ({ id: 53, number: '53', status, total: '86.80', date_created_gmt: gmt, billing: { email: EMAIL, phone: MOBILE } })
  cartWorld('2026-12-26T03:00:00.000Z')
  await recoverAbandonedCarts(db, CO, woo('2026-12-22T02:00:00'))
  ok(cart().status === 'abandoned' && said() === 0 && convOf(CARTCONV).cart_status !== 'recovered', 'placed 22 Dec, cart left 26 Dec, order completed later: the cart stays open', cart())
  await recoverAbandonedCarts(db, CO, woo('2026-12-27T02:00:00', 'processing'))
  ok(cart().status === 'recovered' && said() === 1 && convOf(CARTCONV).cart_status === 'recovered', 'placed the day after the cart: recovered', cart())
  await recoverAbandonedCarts(db, CO, woo('2026-12-27T02:00:00', 'completed'))
  ok(said() === 1, 'and said once, however often the order changes')

  cartWorld('2026-12-26T03:00:00.000Z')
  await recoverAbandonedCarts(db, CO, woo('2026-12-26T02:15:00', 'processing'))
  ok(cart().status === 'recovered', 'a cart reported a little after the order that bought it still counts')
  cartWorld('2026-12-20T03:00:00.000Z', { updated_at: '2026-12-26T03:00:00.000Z' })
  await recoverAbandonedCarts(db, CO, woo('2026-12-22T02:00:00'))
  ok(cart().status === 'abandoned', 'an old cart they came back to after the order stays open')
  cartWorld('2026-12-26T03:00:00.000Z')
  await recoverAbandonedCarts(db, CO, { ...woo(null) })
  ok(cart().status === 'recovered', 'an order with no date works as before')
  ok(placedMs({ date_created_gmt: '2026-12-22T02:00:00' }) === Date.UTC(2026, 11, 22, 2), 'WooCommerce’s time is read as UTC')
  ok(placedMs({ placed_at: '2026-12-22T13:00:00+11:00' }) === Date.UTC(2026, 11, 22, 2) && couldHaveBought(NaN, '2026-12-26') === true, 'and other stores’ with their offset')
}

console.log('Each store passes when the order was placed')
{
  const { prextyOnlineOrder } = await import('../lib/prexty-orders.ts')
  const body = (created_at, status) => ({ event: 'online_order', id: 53, number: 'WEB-00053', status, created_at, total: 86.8, currency: 'AUD', items: [{ name: 'Fish food', qty: 1, price: 86.8, total: 86.8 }], customer: { name: 'Sam Test', email: EMAIL, mobile: MOBILE } })
  const { runShopifyOrderAutomations } = await import('../lib/shopify-automation.ts')
  cartWorld('2026-12-26T03:00:00.000Z')
  const r = await prextyOnlineOrder(db, CO, body('2026-12-22T13:00:00+11:00', 'completed'))
  ok(r?.handled !== false && cart().status === 'abandoned', 'Prexty: completing an older order leaves the cart open', [r, cart()])
  await prextyOnlineOrder(db, CO, { ...body('2026-12-27T13:00:00+11:00', 'processing'), id: 54, number: 'WEB-00054' })
  ok(cart().status === 'recovered', 'Prexty: a newer order recovers it', cart())
  cartWorld('2026-12-22T08:00:00.000Z')   // six hours after the order
  tables.orders = [{ id: 'o1', company_id: CO, sales_channel: 'prexty', external_order_id: '53', status: 'processing', metadata: {}, created_at: '2026-12-22T02:00:30.000Z' }]
  await prextyOnlineOrder(db, CO, body('2026-12-22T13:00:00+00:00', 'completed'))
  ok(cart().status === 'abandoned', 'Prexty: a local time marked as UTC doesn’t make the order look later than it was', cart())

  const shopify = processedAt => ({ id: 'gid://shopify/Order/77', legacyResourceId: '77', name: '#77', email: EMAIL, phone: MOBILE, processedAt, createdAt: processedAt, displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED', totalPriceSet: { shopMoney: { amount: '86.80', currencyCode: 'AUD' } }, lineItems: { nodes: [] } })
  const checkouts = () => [
    { company_id: CO, token: 'old', status: 'open', email: EMAIL, phone: null, checkout_updated_at: '2026-12-22T01:00:00.000Z', updated_at: '2026-12-22T01:00:00.000Z' },
    { company_id: CO, token: 'new', status: 'open', email: null, phone: '0491 570 156', checkout_updated_at: '2026-12-26T03:00:00.000Z', updated_at: '2026-12-26T03:00:00.000Z' },
  ]
  const state = t => tables.shopify_checkouts.find(c => c.token === t).status
  cartWorld('2026-12-26T03:00:00.000Z'); tables.shopify_checkouts = checkouts()
  await runShopifyOrderAutomations(db, CO, shopify('2026-12-22T02:00:00Z'))
  ok(cart().status === 'abandoned' && state('old') === 'completed' && state('new') === 'open', 'Shopify: an older order settles only the checkout it came from', [cart().status, tables.shopify_checkouts])
  await runShopifyOrderAutomations(db, CO, shopify('2026-12-27T02:00:00Z'))
  ok(cart().status === 'recovered' && state('new') === 'completed', 'Shopify: a newer one settles both', [cart().status, tables.shopify_checkouts])
}

console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
