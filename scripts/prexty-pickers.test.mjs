// Runnable tests for the store pickers reading Prexty (lib/prexty-picker,
// /api/orders/products?prefer=prexty, lib/prexty-catalogue pickerProducts):
// with Prexty connected, the checklist's "Add products", the inbox's product
// search, email/campaign product blocks, listings and the phone's pickers show
// Prexty's products, live: its stock, prices, pictures, sizes and links, not
// WooCommerce's old copy. Create Order, which doesn't ask, is unchanged.
//
//   npx tsx scripts/prexty-pickers.test.mjs
//
// Zero-dependency: stubs answer the database (PostgREST) and Prexty's API.
// Made-up business and products. Exits non-zero if any check fails.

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

// ── A made-up Prexty: its products API ──────────────────────────────────────
const SHOP = 'https://shop.petsupplytest.example'
const out = (som, oak) => ({ total_on_hand: som + oak, total_available: som + oak, outlets: [{ outlet_id: 1, name: 'Somerton Store', on_hand: som, reserved: 0, available: som }, { outlet_id: 2, name: 'Oakleigh Store', on_hand: oak, reserved: 0, available: oak }] })
const CATALOGUE = [
  { id: 101, product_id: 11, code: 'TAMA', sku: '8479', name: 'Tamasaba Sakura', variant: '', price: 49, image_url: `${SHOP}/assets/images/product/TAMA/t.jpg`, track_inventory: true, url: `${SHOP}/product/tamasaba-sakura`, inventory: out(0, 0) },
  { id: 201, product_id: 21, code: 'SSLD', sku: 'SSLD-S', name: 'Sakura Snakeskin Leopard Discus', variant: 'Small', price: 39, image_url: `${SHOP}/assets/images/product/SSLD/s.jpg`, track_inventory: true, url: `${SHOP}/product/sakura-discus`, inventory: out(2, 0) },
  { id: 202, product_id: 21, code: 'SSLD', sku: 'SSLD-L', name: 'Sakura Snakeskin Leopard Discus', variant: 'Large', price: 69, image_url: `${SHOP}/assets/images/product/SSLD/l.jpg`, track_inventory: true, url: `${SHOP}/product/sakura-discus`, inventory: out(0, 0) },
  { id: 301, product_id: 31, code: 'WTS', sku: 'WTS', name: 'Water Test Service', variant: '', price: 10, image_url: `${SHOP}/assets/images/default.png`, track_inventory: false, url: null, inventory: out(0, 0) },
]
let prextyCalls = []
let prextyDown = false
let oldPrexty = false   // a Prexty from before search=, ids= and product_ids=: every product
const before = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  if (u.origin === SHOP && u.pathname === '/api/v1/products') {
    prextyCalls.push(Object.fromEntries(u.searchParams))
    if (prextyDown) return new Response('down', { status: 503 })
    if (new Headers(init.headers || {}).get('x-prexty') !== 'key-test') return new Response('{}', { status: 401 })
    const p = u.searchParams
    let rows = CATALOGUE
    if (oldPrexty) {
      const data = rows.map(({ code, variant, track_inventory, url, ...r }) => r)
      return new Response(JSON.stringify({ remark: 'product', status: 'success', data: { products: { data, total: data.length } } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (p.get('search')) {
      const words = p.get('search').toLowerCase().split(/\s+/).filter(Boolean)
      rows = rows.filter(r => words.every(w => [r.name, r.sku, r.code, r.variant].some(f => String(f).toLowerCase().includes(w))))
    }
    if (p.get('ids')) { const ids = p.get('ids').split(',').map(Number); rows = rows.filter(r => ids.includes(r.id)) }
    if (p.get('product_ids')) { const ids = p.get('product_ids').split(',').map(Number); rows = rows.filter(r => ids.includes(r.product_id)) }
    if (p.get('sku')) rows = rows.filter(r => r.sku === p.get('sku') || r.code === p.get('sku'))
    const data = rows.map(({ code, ...r }) => r)
    return new Response(JSON.stringify({ remark: 'product', status: 'success', data: { products: { data, total: data.length } } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return before(url, init)
}

const CO = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-222222222222'
let emails = []
const OLD_SITE = 'https://old-woo.petsupplytest.example'
const fresh = (connected = true, woo = true) => {
  seq = 0; prextyCalls = []; prextyDown = false; oldPrexty = false
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER }],
    prexty_integrations: connected ? [{ company_id: CO, api_key: 'key-test', base_url: SHOP, is_active: true, webhook_token: 'tok' }] : [],
    woocommerce_integrations: woo ? [{ id: 'w-1', company_id: CO, store_url: OLD_SITE, consumer_key: 'ck_test', consumer_secret: 'cs_test', is_active: true, created_at: '2025-01-01' }] : [],
    shopify_integrations: [],
    // WooCommerce's old copy: stale stock and pictures on a site that's gone.
    woocommerce_products: [
      { company_id: CO, woo_product_id: 9001, name: 'Sakura Snakeskin Leopard Discus', sku: 'OLD-SSLD', type: 'simple', price: '35.00', stock_status: 'instock', stock_quantity: 6, manage_stock: true, image: `${OLD_SITE}/wp-content/uploads/ssld.jpg`, permalink: `${OLD_SITE}/product/ssld`, variation_ids: [] },
    ],
    company_locations: [{ id: 'loc-som', company_id: CO, label: 'Pet Supply Somerton', suburb: 'Somerton' }, { id: 'loc-oak', company_id: CO, label: 'Pet Supply Oakleigh', suburb: 'Oakleigh' }],
    contacts: [{ id: 'c-1', company_id: CO, name: 'Jeff Tester', phone: '+61491570157', email: null }],
    conversations: [{ id: 'cv-1', company_id: CO, contact_id: 'c-1', channel: 'sms', sms_number: '+61491570157' }],
    stock_waitlist: [], shopify_products: [], messages: [], team_members: [],
  }
}

const { NextRequest } = await import('next/server')
const { GET } = await import('../app/api/orders/products/route.ts')
const { POST: waitlistPOST } = await import('../app/api/waitlist/route.ts')
const auth = { authorization: 'Bearer owner-token', 'content-type': 'application/json' }
const get = async (qs, headers = auth) => { const res = await GET(new NextRequest(`https://app.colvy.com/api/orders/products?companyId=${CO}&${qs}`, { headers })); return { ...(await res.json()), http: res.status } }

console.log('The checklist picker (prefer=prexty)')
{
  fresh()
  const r = await get('q=sakura&prefer=prexty')
  ok(r.http === 200 && r.source === 'prexty' && r.products.length === 2, 'Prexty answers, not WooCommerce’s copy', r)
  ok(!JSON.stringify(r).includes(OLD_SITE), 'no old WooCommerce pictures or links')
  const tama = r.products.find(p => p.name === 'Tamasaba Sakura')
  ok(tama.id === 'prexty:101' && tama.type === 'simple' && !tama.has_variations && tama.sku === '8479' && tama.price === 49, 'a single product: Prexty id, SKU and price', tama)
  ok(tama.image === `${SHOP}/assets/images/product/TAMA/t.jpg` && tama.permalink === `${SHOP}/product/tamasaba-sakura`, 'Prexty’s picture and store page', tama)
  ok(tama.stock_status === 'outofstock' && tama.stock_quantity === 0 && tama.manage_stock === true, 'Prexty’s live stock', tama)
  const discus = r.products.find(p => p.name === 'Sakura Snakeskin Leopard Discus')
  ok(discus.id === 'prexty:p21' && discus.type === 'variable' && discus.has_variations && discus.price === 39, 'sizes: a variable product, priced from its cheapest size', discus)
  ok(discus.stock_status === 'instock' && discus.variations.length === 2, 'in stock when any size is, with its sizes', discus)
  ok(r.products.every(p => p.stores === undefined || p.stores === null), 'stock by store only when asked (stores=1)')

  const opts = await get('productId=prexty%3Ap21')
  ok(opts.variations?.length === 2 && opts.variations.map(v => v.id).join() === 'prexty:201,prexty:202', 'opening it lists its sizes (productId=prexty:p21)', opts)
  const [small, large] = opts.variations
  ok(small.attributes === 'Option: Small' && small.sku === 'SSLD-S' && small.price === 39 && small.stock_status === 'instock' && small.stock_quantity === 2, 'each size: its own SKU, price and stock', small)
  ok(large.stock_status === 'outofstock' && large.image.endsWith('/l.jpg') && large.prexty_product_id === 21 && large.prexty_variant_id === 202, 'and picture, with Prexty’s ids', large)

  const cat = await get('catalog=1&prefer=prexty')
  ok(cat.source === 'prexty' && Array.isArray(cat.products) && cat.products.length === 0 && prextyCalls.length === 2, 'catalogue: none to keep on the device, so the picker searches live (Prexty not asked)', { cat, calls: prextyCalls.length })
  const short = await get('q=s&prefer=prexty')
  ok(short.products.length === 0 && short.source === 'prexty' && prextyCalls.length === 2, 'one letter: nothing, without asking Prexty')
  ok(prextyCalls[0].search === 'sakura' && prextyCalls[0].paginate === '50', 'searches Prexty by the words typed, 50 options a page', prextyCalls[0])
  const svc = (await get('q=water%20test&prefer=prexty')).products[0]
  ok(svc.stock_status === 'instock' && svc.stock_quantity === null && svc.manage_stock === false && svc.image === null, 'a service: never runs out; Prexty’s “no image” isn’t a picture', svc)
}

console.log('The inbox and phone product search (flat=1, stores=1)')
{
  fresh()
  const r = await get('q=sakura&prefer=prexty&flat=1&stores=1')
  ok(r.products.length === 3 && r.products.every(p => !p.has_variations && p.type === 'simple'), 'each size its own row', r.products.map(p => p.name))
  const names = r.products.map(p => p.name)
  ok(names.includes('Sakura Snakeskin Leopard Discus – Small') && names.includes('Sakura Snakeskin Leopard Discus – Large') && names.includes('Tamasaba Sakura'), 'named with the size', names)
  const small = r.products.find(p => p.name.endsWith('Small'))
  ok(small.id === 'prexty:201' && small.price === 39 && small.stock_quantity === 2 && small.permalink === `${SHOP}/product/sakura-discus` && small.attributes === undefined, 'its own price, stock and the product’s page', small)
  ok(Array.isArray(small.stores) && small.stores.length === 2 && small.stores.find(s => /Somerton/.test(s.store))?.available === 2, 'and its stock at each store', small.stores)
  const grouped = await get('q=sakura&prefer=prexty&stores=1')
  const discus = grouped.products.find(p => p.has_variations)
  ok(Array.isArray(discus.stores) && discus.stores.reduce((n, s) => n + s.available, 0) === 2, 'grouped: a product’s stores add up its sizes', discus.stores)
}

console.log('When Prexty can’t answer')
{
  fresh()
  prextyDown = true
  const r = await get('q=sakura&prefer=prexty')
  ok(r.http === 200 && r.source === 'local' && r.products[0]?.id === 9001, 'Prexty down: WooCommerce’s copy answers, as before', r)
  ok((await get('productId=prexty%3Ap21')).variations?.length === 0, 'a Prexty product’s sizes: none rather than WooCommerce’s')
  fresh(false)
  const none = await get('q=sakura&prefer=prexty')
  ok(none.source === 'local' && none.products[0]?.id === 9001 && prextyCalls.length === 0, 'Prexty not connected: the store answers, Prexty not asked', none)
  fresh(true, false)
  const only = await get('q=sakura&prefer=prexty')
  ok(only.http === 200 && only.source === 'prexty' && only.products.length === 2, 'Prexty with no WooCommerce or Shopify: Prexty answers', only)
  ok((await get('q=&prefer=prexty')).http === 200, 'and a store check (q=) finds products to pick, not “no store”')
  prextyDown = true
  ok((await get('q=sakura&prefer=prexty')).http === 404, 'Prexty only, and down: no store, as before')
}

console.log('Create Order (no prefer) is unchanged')
{
  fresh()
  const r = await get('q=sakura')
  ok(r.source === 'local' && r.products[0]?.id === 9001 && prextyCalls.length === 0, 'WooCommerce’s product ids, Prexty not asked', r)
  const cat = await get('catalog=1')
  ok(cat.source === 'local' && cat.products.length === 1, 'and its catalogue', cat)
}

console.log('Only the business’s team')
{
  fresh()
  ok((await get('q=sakura&prefer=prexty', { 'content-type': 'application/json' })).http === 403, 'signed out: refused, Prexty not asked')
  ok(prextyCalls.length === 0, 'Prexty not asked')
}

console.log('The phone’s waitlist: a Prexty pick saved with Prexty’s ids')
{
  fresh()
  const add = async body => { const res = await waitlistPOST(new NextRequest('https://app.colvy.com/api/waitlist', { method: 'POST', headers: auth, body: JSON.stringify({ companyId: CO, contactId: 'c-1', ...body }) })); return res.json() }
  const opts = (await get('productId=prexty%3Ap21')).variations
  await add({ itemName: 'Sakura Snakeskin Leopard Discus - Large', prextyProductId: 21, prextyVariantId: opts[1].prexty_variant_id })
  const w = tables.stock_waitlist[0]
  ok(w?.prexty_product_id === 21 && w.prexty_variant_id === 202 && !w.woo_product_id, 'linked to the Prexty product and size, so its restock finds them', w)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
