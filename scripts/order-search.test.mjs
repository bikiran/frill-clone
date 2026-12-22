// Runnable tests for the "Link to an order" search (app/api/orders/search,
// lib/order-search-query) and opening a linked Prexty sale or order
// (app/api/orders/detail, lib/prexty-order-ref):
//
//   • Prexty's own register sales (OAK1094) and online orders (WEB-00030) are
//     found, by number, customer, phone and item name, and open from Colvy's
//     copy with their items and options
//   • a sale number with letters doesn't match phone numbers or WooCommerce
//     order numbers that happen to share its digits
//   • WooCommerce: by number, email, billing name and item name (through the
//     Orders board's lines, no scan of recent orders), and a Prexty sale
//     copied into WooCommerce shows once when Colvy has its own copy
//   • Shopify, as before; only the business's own orders; members only
//
//   npx tsx scripts/order-search.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST). Made-up business,
// customers and orders; numbers in ACMA's fiction ranges. Exits non-zero if
// any check fails.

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
let joinOff = false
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
  // The order_items → orders join (select=order_id,orders(…)), as PostgREST answers it.
  if (!joinOff && name === 'order_items' && /orders\(/.test(u.searchParams.get('select') || '')) r = r.map(l => ({ ...l, orders: (tables.orders || []).find(o => o.id === l.order_id) || null }))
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
const OTHER = '33333333-3333-4333-8333-333333333333'
const SALE = 'aaaaaaaa-0000-4000-8000-000000001094'
const WEB = 'aaaaaaaa-0000-4000-8000-000000000030'
let emails = []
const fresh = () => {
  seq = 0; failPost = null
  const item = (order_id, product_name, extra = {}) => ({ id: `${order_id}-${product_name}`, order_id, company_id: CO, product_name, quantity: 1, total_price: 10, ...extra })
  tables = {
    companies: [{ id: CO, name: 'Reef Supply Test', owner_id: OWNER }, { id: OTHER, name: 'Someone Else', owner_id: '44444444-4444-4444-8444-444444444444' }],
    team_members: [],
    order_items: [
      item(SALE, 'Aquarium Fish Tank 243L', { metadata: { variation: 'Glass Thickness: 8mm · Glass Type: Low Iron' }, sku: '1204545LOW', image_url: 'https://cdn.example.test/tank.jpg', total_price: 319.99 }),
      item(SALE, 'SF-2200F UV Canister Filter'),
      item(WEB, 'NG10 River Sand Substrate (1KG)', { metadata: { variation: 'Unit: 5 kg' } }),
      item('woo-board-1', 'Fluval 307 Canister Filter'),
      item('shop-1', 'Turtle Dock'),
    ],
    orders: [
      // Prexty's register sale (lib/prexty-sales), with its items as the join returns them.
      { id: SALE, company_id: CO, sales_channel: 'pos', pos_source: 'prexty', pos_sale_id: 'OAK1094', order_number: 'OAK1094', external_order_id: '7701',
        customer_name: 'Steve Pham', customer_email: 'steve@example.test', customer_phone: '0491 570 156', customer_phone_norm: '491570156',
        total: 1104, status: 'awaiting_shipment', payment_status: 'paid', order_date: '2026-12-20T02:36:00Z', currency: 'AUD',
        metadata: { prexty: { in_store: true, outlet: 'Oakleigh Store' } },
        order_items: [{ product_name: 'Aquarium Fish Tank 243L' }, { product_name: 'SF-2200F UV Canister Filter' }] },
      // Prexty's online order (lib/prexty-orders).
      { id: WEB, company_id: CO, sales_channel: 'prexty', order_number: 'WEB-00030', external_order_id: '30',
        customer_name: 'Nick Henderson', customer_email: 'nick@example.test', customer_phone: '0491 570 157', customer_phone_norm: '491570157',
        total: 1567.7, tax_total: 142.52, status: 'awaiting_shipment', payment_status: 'paid', order_date: '2026-12-16T08:04:00Z',
        shipping_method: 'Delivery: Flat Rate Shipping', shipping_address: { first_name: 'Nick', address_1: '9 Test Crescent', city: 'Testville', state: 'VIC', postcode: '3999' },
        order_items: [{ product_name: 'NG10 River Sand Substrate (1KG)' }] },
      // A Shopify order.
      { id: 'shop-1', company_id: CO, sales_channel: 'shopify', order_number: '1150', external_order_id: '9150', customer_name: 'Kim Test', customer_email: 'kim@example.test',
        total: 95, status: 'awaiting_shipment', order_date: '2026-12-10T00:00:00Z', order_items: [{ product_name: 'Turtle Dock' }] },
      // A WooCommerce order on the Orders board (its lines in order_items).
      { id: 'woo-board-1', company_id: CO, sales_channel: 'woocommerce', external_order_id: '133398', order_number: '133398', order_date: '2026-12-08T00:00:00Z' },
      // Another business's Prexty sale with the same number.
      { id: 'bbbbbbbb-0000-4000-8000-000000001094', company_id: OTHER, sales_channel: 'pos', pos_source: 'prexty', pos_sale_id: 'OAK1094', order_number: 'OAK1094', customer_name: 'Not Ours', total: 1, order_date: '2026-12-21T00:00:00Z' },
    ],
    woocommerce_orders: [
      { id: 'w1', company_id: CO, woo_order_id: 133398, customer_email: 'ian@example.test', billing: { first_name: 'Ian', last_name: 'Emslie', phone: '0491 571 094' }, billing_phone_norm: '491571094',
        total: 95, status: 'processing', order_date: '2026-12-08T00:00:00Z', line_items: [{ name: 'Leporinus Banded' }] },
      { id: 'w2', company_id: CO, woo_order_id: 1094, customer_email: 'dor@example.test', billing: { first_name: 'Dor', last_name: 'Arvile' }, total: 50, status: 'completed', order_date: '2025-10-17T00:00:00Z', line_items: [] },
      // A Prexty sale Prexty copied into WooCommerce, which Colvy now also has as its own.
      { id: 'w3', company_id: CO, woo_order_id: 140001, pos_source: 'prexty', pos_sale_id: 'OAK1094', pos_outlet: 'Oakleigh Store', customer_email: 'steve@example.test', billing: { first_name: 'Steve', last_name: 'Pham' }, total: 1104, status: 'completed', order_date: '2026-12-20T02:36:00Z', line_items: [] },
      // An older copied sale Colvy has no own copy of.
      { id: 'w4', company_id: CO, woo_order_id: 120001, pos_source: 'prexty', pos_sale_id: 'R49966', pos_outlet: 'Somerton Store', customer_email: 'jo@example.test', billing: { first_name: 'Jo', last_name: 'Citizen' }, total: 30, status: 'completed', order_date: '2026-06-01T00:00:00Z', line_items: [] },
    ],
  }
}

const { NextRequest } = await import('next/server')
const search = await import('../app/api/orders/search/route.ts')
const detail = await import('../app/api/orders/detail/route.ts')
const { queryShape } = await import('../lib/order-search-query.ts')
const find = async (q, token = 'owner-token', company = CO) => {
  const res = await search.GET(new NextRequest(`https://app.colvy.com/api/orders/search?companyId=${company}&q=${encodeURIComponent(q)}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }))
  return { ...(await res.json()), http: res.status }
}
const open = async (orderId) => {
  const res = await detail.GET(new NextRequest(`https://app.colvy.com/api/orders/detail?companyId=${CO}&orderId=${encodeURIComponent(orderId)}`, { headers: { authorization: 'Bearer owner-token' } }))
  return { ...(await res.json()), http: res.status }
}
const nums = r => (r.orders || []).map(o => `${o.source}:${o.order_number}`)

console.log('Reading the query')
{
  const a = queryShape('OAK1094'), b = queryShape('0412 570'), c = queryShape('#10452'), d = queryShape('Jo Citizen')
  ok(!a.numericOnly && !a.phoneLike && a.hasLetters, 'OAK1094: a sale number, not a phone or a WooCommerce number', a)
  ok(b.phoneLike && !b.numericOnly && c.numericOnly, '“0412 570” reads as a phone; “#10452” as an order number')
  ok(JSON.stringify(d.nameParts) === '["Jo","Citizen"]', 'a full name splits into first and last', d.nameParts)
}

console.log('Prexty’s own sales and online orders')
{
  fresh()
  const r = await find('OAK1094')
  ok(r.http === 200 && r.orders?.[0]?.order_number === 'OAK1094' && r.orders[0].order_id === `prexty-sale-${SALE}` && r.orders[0].kind === 'in_store' && r.orders[0].outlet === 'Oakleigh Store', 'OAK1094 is found first, as an in-store sale at Oakleigh', r.orders?.[0])
  ok(r.orders[0].items.join('|') === 'Aquarium Fish Tank 243L|SF-2200F UV Canister Filter', 'with its items', r.orders[0].items)
  ok(!nums(r).includes('woocommerce:133398') && !nums(r).includes('woocommerce:1094'), 'not orders whose phone or number just contains 1094', nums(r))
  ok(nums(r).filter(n => n.endsWith('OAK1094')).length === 1, 'WooCommerce’s copy of the same sale isn’t listed again', nums(r))
  ok(!(r.orders || []).some(o => o.customer === 'Not Ours'), 'another business’s sale with the same number: not shown')

  const w = await find('WEB-00030')
  ok(w.orders?.[0]?.order_id === `prexty-web-${WEB}` && w.orders[0].kind === 'online', 'WEB-00030: the online order', w.orders?.[0])
  ok((await find('Henderson')).orders?.some(o => o.order_number === 'WEB-00030'), 'by the customer’s name')
  ok((await find('0491 570 156')).orders?.some(o => o.order_number === 'OAK1094'), 'by their mobile')
  ok((await find('River Sand')).orders?.some(o => o.order_number === 'WEB-00030'), 'by an item on it')
}

console.log('WooCommerce and Shopify')
{
  fresh()
  ok(nums(await find('133398')).includes('woocommerce:133398'), 'a WooCommerce order by number')
  ok(nums(await find('ian@example')).includes('woocommerce:133398'), 'by email')
  ok(nums(await find('Emslie')).includes('woocommerce:133398'), 'by billing name')
  ok(nums(await find('Fluval 307')).includes('woocommerce:133398'), 'by an item, through the Orders board’s lines')
  ok(nums(await find('0491 571 094')).includes('woocommerce:133398'), 'by a phone number typed as one')
  const r = await find('R49966')
  ok(r.orders?.[0]?.order_id === 'prexty-120001' && r.orders[0].source === 'prexty' && !r.orders[0].kind, 'an older sale Prexty copied into WooCommerce, as before', r.orders?.[0])
  joinOff = true
  ok(nums(await find('Fluval 307')).includes('woocommerce:133398') && (await find('River Sand')).orders?.some(o => o.order_number === 'WEB-00030'), 'items found the same way without the lines → orders join')
  joinOff = false
  ok(nums(await find('1150')).includes('shopify:1150'), 'a Shopify order by number')
  ok(nums(await find('Turtle Dock')).includes('shopify:1150'), 'and by an item on it')
}

console.log('Opening a linked Prexty sale or order')
{
  fresh()
  const s = await open(`prexty-sale-${SALE}`)
  ok(s.http === 200 && s.order?.number === 'OAK1094' && s.order.status === 'processing' && s.order.billing.first_name === 'Steve Pham', 'the sale opens from Colvy’s copy', s.order && { number: s.order.number, status: s.order.status })
  ok(s.order?.line_items?.[0]?.name === 'Aquarium Fish Tank 243L — Glass Thickness: 8mm · Glass Type: Low Iron' && s.order.line_items[0].image?.src === 'https://cdn.example.test/tank.jpg', 'its items, with their options and photos', s.order?.line_items?.[0])
  ok(s.order?.prexty?.prexty_outlet === 'Oakleigh Store' && s.order.shipping === null, 'where it was sold; no delivery address for a sale', s.order?.prexty)
  const w = await open(`prexty-web-${WEB}`)
  ok(w.order?.number === 'WEB-00030' && w.order.total_tax === 142.52 && w.order.shipping?.address_1 === '9 Test Crescent' && /Unit: 5 kg/.test(w.order.line_items?.[0]?.name || ''), 'the online order: its GST, delivery address and the item’s unit', w.order && { tax: w.order.total_tax, ship: w.order.shipping })
  ok((await open('prexty-sale-bbbbbbbb-0000-4000-8000-000000001094')).http === 404, 'another business’s sale: not opened')
}

console.log('Who may')
{
  fresh()
  ok((await find('OAK1094', null)).http === 403 && (await find('OAK1094', 'someone-else')).http === 403, 'signed out, or not on the team: refused')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
