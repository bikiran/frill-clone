// Runnable tests for one "dispatched" message per order: when Colvy's own
// tracking message ("Your order 1354 has been dispatched. Aramex tracking: …",
// from the Orders page or the inbox) has reached the customer, the store's
// Completed update doesn't send a second "has been dispatched" message
// (lib/order-messages trackingMessageReached, used by the WooCommerce webhook
// and lib/order-automation for Shopify and Prexty).
//
//   • the rule: this order's tracking message, sent or held (not failed), the
//     order's own tracking event, the inbox's message that names no order
//   • WooCommerce, end to end: no second message; without tracking from
//     Colvy, or when it failed to send, the dispatched message goes as before
//   • Prexty (the shared order automation): the same
//
//   npx tsx scripts/one-dispatch-message.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST) and the text and
// email routes, so nothing is sent. Made-up business, customers and orders;
// numbers in ACMA's fiction ranges. Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'https://colvy.com'
process.env.RECEIPT_LINK_SECRET = 'test-receipt-secret'

// ── A small PostgREST stand-in ──────────────────────────────────────────────
let tables = {}
let seq = 0
let sends = []
let failPost = null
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
  if (name.startsWith('rpc/')) return json(null)
  const rows = (tables[name] ||= [])
  const filters = []
  let order = null, limit = null
  for (const [k, v] of u.searchParams) {
    if (k === 'select' || k === 'columns' || k === 'on_conflict') continue
    if (k === 'order') { const [col, dir] = v.split('.'); order = [col, dir !== 'desc']; continue }
    if (k === 'limit') { limit = Number(v); continue }
    if (k === 'offset') continue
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
    if (failPost && failPost(name, body)) return json(failPost(name, body), 400)
    const keys = u.searchParams.get('on_conflict').split(',')
    const out = []
    for (const n of (Array.isArray(body) ? body : [body])) {
      const have = rows.find(r => keys.every(k => String(r[k]) === String(n[k])))
      if (have) { Object.assign(have, n); out.push(have) } else { const row = { id: (++seq, crypto.randomUUID()), created_at: new Date().toISOString(), ...n }; rows.push(row); out.push(row) }
    }
    return answer(out)
  }
  if (method === 'POST') {
    if (failPost && failPost(name, body)) return json(failPost(name, body), 400)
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
  if (limit != null) r = r.slice(0, limit)
  return answer(r)
}

let smsAnswer = () => ({ ok: true, id: 'SM1' })
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  const body = init.body ? JSON.parse(String(init.body)) : undefined
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, headers, body)
  if (u.hostname === '127.0.0.1' && u.pathname === '/auth/v1/user') {
    const signedIn = headers.get('authorization') === 'Bearer owner-token'
    return new Response(JSON.stringify(signedIn ? { id: '22222222-2222-4222-8222-222222222222', aud: 'authenticated', email: 'owner@example.test' } : { message: 'invalid JWT' }), { status: signedIn ? 200 : 401, headers: { 'content-type': 'application/json' } })
  }
  if (u.pathname.endsWith('/api/email/reply')) { emails.push(body); return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }) }
  if (u.pathname.endsWith('/api/telnyx/sms/send')) {
    sends.push(body)
    const a = smsAnswer(body)
    return new Response(JSON.stringify(a), { status: a.optedOut ? 409 : 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}

const CO = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-222222222222'
const INTEG = '33333333-3333-4333-8333-333333333333'
let emails = []
const fresh = (automation = { enabled: true }) => {
  seq = 0; sends = []; emails = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER, order_chat_automation: automation }],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', is_active: true }],
    woocommerce_integrations: [{ id: INTEG, company_id: CO, store_url: 'https://shop.petsupplytest.example', consumer_key: 'ck_test', consumer_secret: 'cs_test', is_active: true }],
    // The business's texting number (02 5550 1234).
    telnyx_integrations: [{ company_id: CO, api_key: 'test-key-not-real', phone_number: '+61255501234' }],
    contacts: [], conversations: [], messages: [], order_chat_events: [], notifications: [], orders: [], order_items: [], order_events: [],
    abandoned_carts: [], abandoned_cart_hits: [], company_locations: [], review_requests: [], scheduled_messages: [], short_links: [], team_members: [],
    woocommerce_orders: [], woocommerce_customers: [],
  }
}

const { NextRequest } = await import('next/server')
const { createHmac } = await import('node:crypto')
const { trackingMessageReached } = await import('../lib/order-messages.ts')
const { wooIntegrationSecret } = await import('../lib/woo-webhook.ts')
const { POST: PREXTY } = await import('../app/api/webhooks/prexty/route.ts')
const { POST: WOO } = await import('../app/api/webhooks/woocommerce/route.ts')

const autoTexts = kind => tables.messages.filter(m => m.metadata?.order_automation === kind)
const dispatched = () => tables.messages.filter(m => m.metadata?.order_automation && /has been dispatched/.test(m.content || ''))
// Colvy sends at most one order message per customer per hour; a later change
// comes later, so the earlier messages are made an hour and more old.
const later = () => { const t = new Date(Date.now() - 2 * 3600000).toISOString(); tables.messages.forEach(m => { m.created_at = t }) }

// Colvy's own tracking message, as the Orders page sends it (app/api/orders/send-tracking):
// the message in the thread, and the order's "tracking_sent" event.
const colvyTracking = ({ number, convId, orderRowId, failed = false, held = false, withEvent = true, text }) => {
  tables.messages.push({
    id: `trk-${++seq}`, conversation_id: convId, company_id: CO, sender_type: 'agent', sender_name: 'Sam',
    content: text ?? `Your order ${number} has been dispatched.\n\nAramex tracking: MP0101554259\n\nhttps://petsupplytest.colvy.com/l/abc123`,
    delivery_channel: 'email', created_at: new Date().toISOString(),
    metadata: { auto: true, tracking: true, ...(failed ? { delivery_failed: true, delivery_error: 'No email' } : {}), ...(held ? { deferred_until: new Date(Date.now() + 3600000).toISOString() } : {}) },
  })
  if (withEvent && orderRowId) tables.order_events.push({
    id: `ev-${++seq}`, order_id: orderRowId, company_id: CO, type: 'tracking_sent', created_at: new Date().toISOString(),
    detail: failed ? 'Tracking saved, but not sent to the customer · MP0101554259 · No email' : held ? 'Tracking saved, the text is held until sending hours (9am–8pm) · MP0101554259' : 'Tracking sent to customer · MP0101554259',
  })
}

console.log('The rule')
{
  fresh()
  tables.orders.push({ id: 'row-1354', company_id: CO, sales_channel: 'woocommerce', external_order_id: '1354', order_number: '1354' })
  tables.conversations.push({ id: 'conv-1', company_id: CO })
  const { createClient } = await import('@supabase/supabase-js')
  const db = createClient('http://127.0.0.1:1', 'test-only', { auth: { persistSession: false } })
  const reached = (over) => trackingMessageReached(db, CO, { channel: 'woocommerce', externalId: '1354', number: '1354', createdAt: new Date(Date.now() - 86400000).toISOString(), conversationIds: ['conv-1'], ...over })
  ok(!(await reached()), 'no tracking message yet: no')

  colvyTracking({ number: '1354', convId: 'conv-1', orderRowId: 'row-1354', withEvent: false })
  ok(await reached(), 'a tracking message naming the order: yes')
  ok(!(await reached({ number: '13540', externalId: '13540' })), 'it doesn’t count for order 13540')
  ok(!(await reached({ number: '135' , externalId: '135' })), '…nor for order 135')

  tables.messages = []
  colvyTracking({ number: '1354', convId: 'conv-1', orderRowId: 'row-1354', failed: true })
  ok(!(await reached()), 'one that failed to send: no (the store’s message still goes)')

  tables.messages = []; tables.order_events = []
  colvyTracking({ number: '1354', convId: 'conv-1', orderRowId: 'row-1354', held: true })
  ok(await reached(), 'a text held for sending hours: yes')

  tables.messages = []; tables.order_events = []
  colvyTracking({ number: '1354', convId: 'other-conv', orderRowId: 'row-1354' })
  ok(await reached(), 'the order’s own tracking event, in another conversation: yes')

  tables.messages = []; tables.order_events = []
  colvyTracking({ number: null, convId: 'conv-1', withEvent: false, text: 'Your order has been dispatched.\n\nAusPost tracking: 33ABC1234567' })
  ok(await reached(), 'the inbox’s tracking message, naming no order, since the order was placed: yes')
  ok(!(await reached({ createdAt: new Date(Date.now() + 60000).toISOString() })), '…but not one sent before the order was placed')

  tables.messages = []
  colvyTracking({ number: '1299', convId: 'conv-1', withEvent: false })
  ok(!(await reached()), 'tracking for another order: no')

  tables.messages = [{ id: 'auto-1', conversation_id: 'conv-1', company_id: CO, content: 'Hi Blake, your order #1354 has been dispatched. https://track.example/1', created_at: new Date().toISOString(), metadata: { auto: true, tracking: true, order_automation: 'completed' } }]
  ok(!(await reached()), 'the store’s own dispatch message isn’t Colvy’s tracking message')
}

// ── WooCommerce ────────────────────────────────────────────────────────────
const wooOrder = (status, over = {}) => ({
  id: 1354, number: '1354', status, currency: 'AUD', total: '89.00', customer_id: 0,
  date_created: new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 19), date_created_gmt: new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 19),
  billing: { first_name: 'Blake', last_name: 'Tester', email: 'blake@example.test', phone: '0491 570 156' },
  shipping: { first_name: 'Blake', last_name: 'Tester', address_1: '1 Test St', city: 'Testville', state: 'VIC', postcode: '3999', country: 'AU' },
  shipping_lines: [{ method_title: 'Flat rate', method_id: 'flat_rate' }],
  line_items: [{ id: 1, name: 'Test Filter', quantity: 1, total: '89.00', sku: 'TF1', product_id: 12 }],
  meta_data: [], refunds: [], payment_method: 'stripe', created_via: 'checkout',
  ...over,
})
const woo = async (order) => {
  const raw = JSON.stringify(order)
  const sig = createHmac('sha256', wooIntegrationSecret(INTEG)).update(raw, 'utf8').digest('base64')
  const res = await WOO(new NextRequest(`https://app.colvy.com/api/webhooks/woocommerce?company=${CO}&integration=${INTEG}`, {
    method: 'POST', body: raw,
    headers: { 'content-type': 'application/json', 'x-wc-webhook-topic': 'order.updated', 'x-wc-webhook-resource': 'order', 'x-wc-webhook-signature': sig, 'x-wc-webhook-delivery-id': `d-${++seq}`, 'x-wc-webhook-source': 'https://shop.petsupplytest.example/' },
  }))
  return { ...(await res.json().catch(() => ({}))), http: res.status }
}

console.log('WooCommerce: tracking sent from Colvy, then the order is completed')
{
  fresh()
  const r1 = await woo(wooOrder('processing'))
  ok(r1.http === 200 && autoTexts('processing').length === 1, 'the thank-you for the new order', { r1, texts: tables.messages.map(m => m.metadata?.order_automation).filter(Boolean) })
  const conv = tables.conversations[0]
  later()
  colvyTracking({ number: '1354', convId: conv?.id, orderRowId: tables.orders.find(o => o.external_order_id === '1354')?.id })
  const before = sends.length + emails.length
  const r2 = await woo(wooOrder('completed'))
  ok(r2.http === 200 && dispatched().length === 0, 'no second “has been dispatched” message', dispatched().map(m => m.content))
  ok(sends.length + emails.length === before, 'nothing sent to the customer', { sent: sends.length + emails.length - before })
  ok(tables.messages.some(m => m.metadata?.order_event && m.metadata?.status === 'completed'), 'the order’s line in the thread still moves to completed', tables.messages.filter(m => m.metadata?.order_event).map(m => m.metadata.status))
}

console.log('WooCommerce: no tracking from Colvy')
{
  fresh()
  await woo(wooOrder('processing'))
  later()
  await woo(wooOrder('completed'))
  const d = dispatched()
  ok(d.length === 1 && /We'll send tracking details soon/.test(d[0].content), 'the dispatched message goes, as before', d.map(m => m.content))
}

console.log('WooCommerce: Colvy’s tracking message failed to send')
{
  fresh()
  await woo(wooOrder('processing'))
  const conv = tables.conversations[0]
  later()
  colvyTracking({ number: '1354', convId: conv.id, orderRowId: tables.orders.find(o => o.external_order_id === '1354')?.id, failed: true })
  await woo(wooOrder('completed'))
  ok(dispatched().length === 1, 'the dispatched message goes: the customer has heard nothing yet', dispatched().map(m => m.content))
}

// ── Shopify and Prexty (lib/order-automation) ─────────────────────────────
const prexty = async (body) => {
  const res = await PREXTY(new NextRequest('https://app.colvy.com/api/webhooks/prexty?t=tok-test', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { ...(await res.json()), http: res.status }
}
const pOrder = (over = {}) => ({
  event: 'online_order', id: '41', number: 'WEB-00041', status: 'processing', stage: null,
  prexty: { payment_state: 2, fulfilment_status: 2, payment_method: 1, ready: false },
  currency: 'AUD', subtotal: 54.45, tax: 5.45, discount: 0, shipping_total: 0, total: 59.9, refunded_total: 0,
  created_at: new Date(Date.now() - 3 * 3600000).toISOString(), paid_at: new Date().toISOString(),
  fulfilment: 'delivery', shipping_method: 'Delivery: Flat Rate Shipping', collection_outlet: null, tracking: null,
  customer: { id: '77', first_name: 'Alex', last_name: 'Shopper', email: 'alex@example.test', mobile: '0491 570 157' },
  address: { address_1: '1 Test St', address_2: '', city: 'Testville', state: 'VIC', postcode: '3999', country: 'Australia' },
  note: null, items: [{ product_id: 12, variant_id: 34, name: 'Test Plant', sku: 'TP1', qty: 2, price: 29.95, total: 59.9, image: null }],
  order_url: 'https://shop.petsupplytest.example/order/abc123', admin_url: 'https://prexty.example/pet-supply-test/storefront/orders/41',
  ...over,
})

console.log('Prexty (the shared order automation): tracking sent from Colvy, then dispatched')
{
  fresh()
  await prexty(pOrder())
  const conv = tables.conversations[0]
  later()
  colvyTracking({ number: 'WEB-00041', convId: conv.id, orderRowId: tables.orders.find(o => o.sales_channel === 'prexty')?.id })
  const before = sends.length + emails.length
  await prexty(pOrder({ status: 'completed', prexty: { payment_state: 2, fulfilment_status: 6 }, tracking: 'Aramex MP0101554259' }))
  ok(dispatched().length === 0 && sends.length + emails.length === before, 'no second “has been dispatched” message', dispatched().map(m => m.content))
}

console.log('Prexty: no tracking from Colvy')
{
  fresh()
  await prexty(pOrder())
  later()
  await prexty(pOrder({ status: 'completed', prexty: { payment_state: 2, fulfilment_status: 6 }, tracking: 'Aramex MP0101554259 https://www.aramex.com.au/tools/track?l=MP0101554259' }))
  const d = dispatched()
  ok(d.length === 1 && /aramex\.com\.au/.test(d[0].content), 'the dispatched message goes with the store’s tracking, as before', d.map(m => m.content))
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
