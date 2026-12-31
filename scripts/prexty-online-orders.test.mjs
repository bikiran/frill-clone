// Runnable tests for Prexty online store orders in Colvy (event "online_order"
// on the Prexty webhook, lib/prexty-orders, lib/order-automation channel
// 'prexty'):
//
//   • a paid order: on the Orders board, the customer and their conversation,
//     the order's line, one team alert, the Order Automation thank-you text
//   • sent again: nothing twice; dispatched with tracking, collected,
//     cancelled, refunded: the board follows and the right message goes out
//   • a Prexty order and a WooCommerce order with the same number stay apart
//   • the customer's abandoned carts are marked bought
//   • Order Automation off: the order still shows, the customer isn't texted
//
//   npx tsx scripts/prexty-online-orders.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST) and the text route.
// Made-up business, customers and orders; numbers in ACMA's fiction ranges.
// Exits non-zero if any check fails.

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
let emails = []
const fresh = (automation = { enabled: true }) => {
  seq = 0; sends = []; emails = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER, order_chat_automation: automation }],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', is_active: true }],
    // The business's texting number (02 5550 1234).
    telnyx_integrations: [{ company_id: CO, api_key: 'test-key-not-real', phone_number: '+61255501234' }],
    contacts: [], conversations: [], messages: [], order_chat_events: [], notifications: [], orders: [], order_items: [], order_events: [],
    abandoned_carts: [], abandoned_cart_hits: [], company_locations: [{ id: 'loc-somerton', company_id: CO, label: 'Roxy Somerton', suburb: 'Somerton' }],
    review_requests: [], scheduled_messages: [], short_links: [], team_members: [],
  }
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { ...(await res.json()), http: res.status }
}

const order = (over = {}) => ({
  event: 'online_order', id: '41', number: 'WEB-00041', status: 'processing',
  prexty: { payment_state: 2, fulfilment_status: 2, payment_method: 1, ready: false },
  currency: 'AUD', subtotal: 54.45, tax: 5.45, discount: 0, shipping_total: 0, total: 59.9, refunded_total: 0,
  created_at: new Date().toISOString(), paid_at: new Date().toISOString(),
  fulfilment: 'delivery', shipping_method: 'Delivery: Flat Rate Shipping', collection_outlet: null, tracking: null,
  customer: { id: '77', first_name: 'Alex', last_name: 'Shopper', email: 'alex@example.test', mobile: '0491 570 157' },
  address: { address_1: '1 Test St', address_2: '', city: 'Testville', state: 'VIC', postcode: '3999', country: 'Australia' },
  note: 'Leave at the door',
  items: [{ product_id: 12, variant_id: 34, name: 'Test Plant', sku: 'TP1', qty: 2, price: 29.95, total: 59.9, image: 'https://shop.petsupplytest.example/img/tp1.jpg' }],
  order_url: 'https://shop.petsupplytest.example/order/abc123', admin_url: 'https://prexty.example/pet-supply-test/storefront/orders/41',
  ...over,
})
const board = () => tables.orders.filter(o => o.sales_channel === 'prexty')
const lines = () => tables.messages.filter(m => m.metadata?.order_event)
const autoTexts = kind => tables.messages.filter(m => m.metadata?.order_automation === kind)
// Colvy sends at most one order message per customer per hour; a later change
// comes later, so the earlier messages are made an hour and more old.
const later = () => { const t = new Date(Date.now() - 2 * 3600000).toISOString(); tables.messages.forEach(m => { m.created_at = t }) }

console.log('A paid online order')
{
  fresh()
  const r = await post(order())
  ok(r.http === 200 && r.ok && r.handled && r.status === 'processing', 'handled', r)
  const b = board()[0]
  ok(board().length === 1 && b.order_number === 'WEB-00041' && b.external_order_id === '41' && b.status === 'awaiting_shipment' && b.payment_status === 'paid' && b.total === 59.9 && b.customer_phone_norm === '491570157', 'on the Orders board, as a Prexty order', b)
  ok(b.metadata?.prexty?.admin_url === 'https://prexty.example/pet-supply-test/storefront/orders/41' && tables.order_items.length === 1 && tables.order_items[0].quantity === 2, 'with its items and a link back to Prexty', { meta: b.metadata, items: tables.order_items })
  const contact = tables.contacts[0], conv = tables.conversations[0]
  ok(tables.contacts.length === 1 && contact.email === 'alex@example.test' && tables.conversations.length === 1 && conv.contact_id === contact.id, 'the customer and their conversation', { contact, conv })
  ok(b.conversation_id === conv.id, 'the order points at the conversation', b)
  ok(lines().length === 1 && /Order #WEB-00041 — processing · \$59\.90/.test(lines()[0].content) && lines()[0].metadata.channel === 'prexty', 'the order’s line in the thread', lines())
  ok(tables.notifications.length >= 1 && tables.notifications.some(n => /New order #WEB-00041 from Alex Shopper/.test(n.message || n.body || n.title || '')), 'the team is alerted', tables.notifications)
  const thanks = autoTexts('processing')
  ok(thanks.length === 1 && /Thank you for your recent order #WEB-00041/.test(thanks[0].content), 'the thank-you, in their conversation', thanks.map(m => m.content))
  // A first-time customer with an email gets order messages by email (Colvy's rule for every store).
  ok(emails.length + sends.length === 1 && (emails[0]?.to === 'alex@example.test' || sends[0]?.to === '+61491570157'), 'and sent to them', { emails, sends })

  const again = await post(order())
  ok(again.handled && board().length === 1 && lines().length === 1 && autoTexts('processing').length === 1 && emails.length + sends.length === 1, 'sent again: nothing twice')
}

console.log('Dispatched, with tracking')
{
  fresh()
  await post(order())
  later()
  const r = await post(order({ status: 'completed', prexty: { payment_state: 2, fulfilment_status: 6 }, tracking: 'AusPost 33ABC1234567 https://auspost.com.au/mypost/track/#/details/33ABC1234567' }))
  const b = board()[0]
  ok(r.handled && b.status === 'shipped' && b.fulfilment_status === 'fulfilled' && /33ABC1234567/.test(b.tracking_number || ''), 'the board shows it shipped, with the tracking', b)
  ok(lines().length === 1 && lines()[0].metadata.status === 'completed', 'the same line, now completed', lines().map(l => l.metadata.status))
  const done = autoTexts('completed')
  ok(done.length === 1 && /has been dispatched/.test(done[0].content) && /auspost\.com\.au/.test(done[0].content), 'the dispatched text, with the tracking link', done.map(d => d.content))
}

console.log('Collected')
{
  fresh()
  const pickup = { fulfilment: 'collection', shipping_method: 'Click & Collect - Somerton', collection_outlet: 'Somerton', address: null }
  await post(order(pickup))
  ok(board()[0].status === 'click_and_collect' && board()[0].store_location_id === 'loc-somerton', 'a collection order is Click & Collect at its shop', board()[0])
  later()
  await post(order({ ...pickup, status: 'completed', prexty: { payment_state: 2, fulfilment_status: 7 } }))
  const done = autoTexts('completed')
  ok(done.length === 1 && /thanks for collecting your order #WEB-00041/.test(done[0].content), 'collected: the pickup thank-you', done.map(d => d.content))
}

console.log('Cancelled and refunded')
{
  fresh()
  await post(order())
  later()
  await post(order({ status: 'cancelled', prexty: { payment_state: 2, fulfilment_status: 8 } }))
  ok(board()[0].status === 'cancelled' && autoTexts('cancelled').length === 1 && /was cancelled/.test(autoTexts('cancelled')[0].content), 'cancelled: the board and the text', board()[0].status)
  later()
  await post(order({ status: 'refunded', refunded_total: 59.9, prexty: { payment_state: 5, fulfilment_status: 8 } }))
  ok(board()[0].status === 'refunded' && board()[0].payment_status === 'refunded' && autoTexts('refunded').length === 1 && /\$59\.90/.test(autoTexts('refunded')[0].content), 'refunded: the board and the text', { b: board()[0], t: autoTexts('refunded').map(x => x.content) })
}

console.log('A WooCommerce order with the same number')
{
  fresh()
  await post(order())
  const conv = tables.conversations[0]
  // WooCommerce order 41 was in this conversation once, at the same status.
  tables.order_chat_events.push({ id: 'woo-ev', company_id: CO, order_id: 41, status: 'processing', conversation_id: conv.id })
  tables.messages.push({ id: 'woo-line', conversation_id: conv.id, company_id: CO, sender_type: 'system', content: 'Order #41 — processing · $10.00', metadata: { order_event: true, order_id: 41, status: 'processing' }, created_at: new Date(Date.now() - 86400000).toISOString() })
  // Prexty order 41 is dispatched: its own line moves on, not WooCommerce's.
  const r = await post(order({ status: 'completed', prexty: { payment_state: 2, fulfilment_status: 6 } }))
  ok(r.handled && lines().filter(l => l.metadata.channel === 'prexty').length === 1 && lines().find(l => l.metadata.channel === 'prexty').metadata.status === 'completed', 'the Prexty line moves on', lines())
  const woo = tables.messages.find(m => m.id === 'woo-line')
  ok(woo.metadata.status === 'processing' && /\$10\.00/.test(woo.content), 'the WooCommerce line is left alone', woo)
  ok(tables.order_chat_events.some(e => e.order_id > 9e15 && e.status === 'completed'), 'the Prexty order’s claims sit apart from WooCommerce’s', tables.order_chat_events.map(e => [e.order_id, e.status]))
}

console.log('Their abandoned cart is bought')
{
  fresh()
  tables.abandoned_carts.push({ id: 'cart-1', company_id: CO, external_id: 'prexty:9', status: 'abandoned', email: 'alex@example.test', phone: '+61491570157', total: 59.9 })
  await post(order())
  ok(tables.abandoned_carts[0].status === 'recovered' && tables.abandoned_carts[0].recovered_order_id === '41', 'marked recovered by this order', tables.abandoned_carts[0])
}

console.log('Order Automation off')
{
  // As for WooCommerce and Shopify: the thank-you and dispatched messages still
  // go; the others (cancelled, refunded, failed) only with it on.
  fresh({ enabled: false })
  await post(order())
  later()
  await post(order({ status: 'cancelled', prexty: { payment_state: 2, fulfilment_status: 8 } }))
  ok(board().length === 1 && board()[0].status === 'cancelled' && lines().length === 1, 'the order still shows and follows Prexty', board()[0]?.status)
  ok(autoTexts('cancelled').length === 0, 'no “cancelled” message', autoTexts('cancelled').map(m => m.content))
}

console.log('Not an order')
{
  fresh()
  const r = await post({ event: 'online_order', number: 'WEB-1', status: 'processing' })
  ok(r.http === 200 && r.handled === false && board().length === 0, 'no id: nothing saved', r)
  const s = await post(order({ status: 'shipped-ish' }))
  ok(s.handled === false && board().length === 0, 'an unknown status: nothing saved', s)
  const t = await post(order(), 'not-a-token')
  ok(t.http === 401 && board().length === 0, 'an unknown token: refused', t)
}

console.log('What each line is: options, unit, a reduction, a bundle')
{
  const { prextyLineExtras, bundleSummary } = await import('../lib/prexty-lines.ts')
  const { taxIncludedInPrices, variationLabel } = await import('../lib/orders.ts')
  const x = prextyLineExtras({ price: 20, options: 'Glass Thickness: 10mm · Glass Type: "A" Grade Low Iron', unit: '5 kg', original_price: 25,
    bundle: [{ name: 'Filter', sku: 'FLT1', qty: 2 }, { name: 'Net', sku: null, options: 'Colour: Blue', qty: 1 }, { name: 'Nothing', qty: 0 }] })
  ok(x.variation === 'Glass Thickness: 10mm · Glass Type: "A" Grade Low Iron · Unit: 5 kg' && x.unit === '5 kg' && x.original_price === 25, 'options and unit as the line’s variation; the price before the reduction', x)
  ok(x.bundle?.length === 2 && bundleSummary(x.bundle) === '2 × Filter (FLT1), 1 × Net · Colour: Blue', 'a bundle’s parts (none of a part: left out)', x.bundle)
  ok(prextyLineExtras({ price: 18.95, original_price: 18.954 }).original_price === null && prextyLineExtras({ name: 'Plain' }).variation === null, 'no reduction to the cent, or a plain line: nothing extra')

  ok(taxIncludedInPrices({ subtotal: 1567.7, shipping_total: 0, total: 1567.7, tax_total: 142.52 }), 'prices with GST in them (WEB-00030): the tax is included, not $0.00')
  ok(taxIncludedInPrices({ subtotal: 100, shipping_total: 9.95, total: 104.95, tax_total: 9.09 }), '…with a discount, too')
  ok(!taxIncludedInPrices({ subtotal: 100, shipping_total: 10, total: 120, tax_total: 10 }) && !taxIncludedInPrices({ subtotal: 50, total: 50, tax_total: 0 }), 'GST added on top (WooCommerce), or no tax: not')

  fresh()
  const items = [
    { product_id: 12, variant_id: 34, name: 'Aquarium Fish Tank 486L', sku: '1804560LOW', qty: 1, price: 795, total: 795, options: 'Glass Thickness: 10mm · Glass Type: Low Iron' },
    { product_id: 13, variant_id: 35, name: 'NG10 River Sand Substrate (1KG)', sku: '1201044', qty: 1, price: 20, total: 20, unit: '5 kg', original_price: 25 },
    { product_id: 14, variant_id: 36, name: 'Turtle Starter Kit', sku: 'KIT1', qty: 1, price: 49, total: 49, bundle: [{ name: 'API Turtle Fix', sku: '317163442043', qty: 2 }, { name: 'Turtle Dock', sku: 'TD2021', options: 'Size: 20cm x 21cm', qty: 1 }] },
  ]
  await post(order({ items, subtotal: 864, tax: 78.55, total: 864 }))
  const rows = tables.order_items
  ok(rows.length === 3 && variationLabel(rows[0]) === 'Glass Thickness: 10mm · Glass Type: Low Iron', 'the tank’s options, where the order panel and slip show variations', rows[0]?.metadata)
  ok(rows[1].sku === '1201044' && variationLabel(rows[1]) === 'Unit: 5 kg' && rows[1].metadata.original_price === 25, 'the sand: the 5 kg bag’s own SKU, its unit and was-price', rows[1])
  ok(rows[2].metadata.bundle?.length === 2 && rows[2].metadata.bundle[1].options === 'Size: 20cm x 21cm', 'the kit: what’s in it', rows[2].metadata.bundle)
  ok(board()[0].tax_total === 78.55, 'the order’s GST kept', board()[0].tax_total)

  // Prexty sends it again with the details (prexty:colvy-resend-orders): the lines are brought up to date, no one is messaged twice.
  const before = { msgs: tables.messages.length, out: emails.length + sends.length }
  await post(order({ items: items.map(i => ({ ...i, options: i.options ? `${i.options} · Edge: Polished` : i.options })), subtotal: 864, tax: 78.55, total: 864 }))
  ok(tables.order_items.length === 3 && variationLabel(tables.order_items[0]) === 'Glass Thickness: 10mm · Glass Type: Low Iron · Edge: Polished', 'sent again: the lines updated', tables.order_items[0]?.metadata)
  ok(tables.messages.length === before.msgs && emails.length + sends.length === before.out, 'and no message, text or email a second time', { before, after: { msgs: tables.messages.length, out: emails.length + sends.length } })
}

console.log('Its row on Prexty’s own orders page')
{
  const item = (over = {}) => ({ name: 'Test Plant', note: null, qty: 2, image: 'https://shop.petsupplytest.example/img/tp1.jpg', held: false, gift: false, tag: null, back: false, ...over })
  const row = (over = {}) => ({
    label: 'To pack', packer: null, held: false, gift: null, part: null, pay: 'Card (Stripe)', due: 0,
    next: { label: 'Start packing', ask: null, stage: 'processing', url: null }, till: null, exchange: null,
    outlets: [{ name: 'Roxy Somerton', colour: 1, bring: false, verb: 'Send from', items: [item()] }], ...over,
  })
  const prexty = (stage, next_stages = []) => ({ payment_state: 2, fulfilment_status: 2, stage, next_stages })
  const open = ['processing', 'ready_for_delivery', 'dispatched', 'completed']
  const quietly = async body => { const b = { msgs: tables.messages.length, out: emails.length + sends.length, bells: tables.notifications.length }; const r = await post({ ...body, quiet: true }); return { r, same: tables.messages.length === b.msgs && emails.length + sends.length === b.out && tables.notifications.length === b.bells } }

  fresh()
  tables.company_locations = [{ id: 'loc-somerton', company_id: CO, label: 'Roxy Somerton', suburb: 'Somerton' }, { id: 'loc-oakleigh', company_id: CO, label: 'Roxy Oakleigh', suburb: 'Oakleigh' }]
  await post(order({ prexty: prexty('awaiting_fulfilment', open), board: row() }))
  const o = () => board()[0]
  ok(o().metadata.prexty.board?.next?.stage === 'processing' && o().metadata.prexty.board.outlets[0].loc === 'loc-somerton' && o().metadata.prexty.board.outlets[0].items[0].image, 'kept with the order, its outlet matched to Colvy’s', o().metadata.prexty.board)
  ok(o().store_location_id === 'loc-somerton', 'a delivery is at the outlet that sends it', o().store_location_id)

  const moved = await quietly(order({ prexty: prexty('awaiting_fulfilment', open), board: row({ outlets: [{ name: 'Roxy Oakleigh', colour: 2, bring: false, verb: 'Send from', items: [item()] }] }) }))
  ok(moved.r.quiet && o().store_location_id === 'loc-oakleigh', 'another store takes it on in Prexty: Colvy follows', o().store_location_id)
  ok(moved.same, 'without a message, text, email or alert')

  await quietly(order({ prexty: prexty('processing', open.slice(1)), board: row({ label: 'Being packed', packer: 'Sam', next: { label: 'Mark packed', ask: null, stage: 'ready_for_delivery', url: null } }) }))
  ok(o().status === 'awaiting_shipment' && o().metadata.prexty.board.packer === 'Sam', 'being packed, and by whom', o().metadata.prexty.board.packer)

  o().store_location_id = 'loc-by-hand'
  await quietly(order({ prexty: prexty('ready_for_delivery', open.slice(2)), board: row({ label: 'Ready to send' }) }))
  ok(o().status === 'packed', 'ready in Prexty: Packed in Colvy', o().status)
  ok(o().store_location_id === 'loc-by-hand', 'an outlet the team picked in Colvy stays', o().store_location_id)

  later()
  await post(order({ status: 'completed', prexty: prexty('dispatched', ['completed']), board: row({ label: 'On the way' }) }))
  ok(o().status === 'shipped' && o().metadata.prexty.board.outlets[0].items.length === 1, 'on the way: what’s in it still shown', o().metadata.prexty.board)
  ok(autoTexts('completed').length === 1, 'and the customer told, as before')
  await quietly(order({ status: 'completed', prexty: prexty('completed'), board: row({ label: 'Delivered', next: null }) }))
  ok(o().metadata.prexty.board.label === 'Delivered' && o().metadata.prexty.board.outlets[0].items.length === 0, 'finished: the row stays light', o().metadata.prexty.board.outlets)

  // Every order sent again after the update (prexty:colvy-resend-orders): one Colvy never had is added, silently.
  const old = await quietly(order({ id: '7', number: 'WEB-00007', created_at: new Date(Date.now() - 20 * 864e5).toISOString(), status: 'completed', prexty: prexty('completed'), board: row({ label: 'Delivered', next: null }) }))
  ok(old.same && board().length === 2 && board()[1].status === 'shipped', 'an old order sent again: added, and no one hears of it', { same: old.same, n: board().length })
}

console.log('Waiting for payment, then paid')
{
  fresh()
  const wait = { status: 'on-hold', paid_at: null, prexty: { payment_state: 1, stage: 'pending_payment', next_stages: [] } }
  await post(order(wait))
  ok(board()[0].status === 'on_hold', 'a bank transfer not in yet: on hold', board()[0].status)
  later()
  await post(order({ prexty: { payment_state: 2, stage: 'awaiting_fulfilment', next_stages: ['processing'] } }))
  ok(board()[0].status === 'awaiting_shipment', 'paid: to pack', board()[0].status)
  board()[0].status = 'on_hold'
  tables.order_events.push({ id: 'ev-hold', order_id: board()[0].id, company_id: CO, type: 'status_changed', detail: 'Status set to On Hold' })
  await post(order({ prexty: { payment_state: 2, stage: 'processing', next_stages: ['dispatched'] } }))
  ok(board()[0].status === 'on_hold', 'held by the team: stays on hold', board()[0].status)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
