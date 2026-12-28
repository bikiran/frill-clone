// Runnable tests for Colvy reading products from Prexty (lib/prexty-catalogue,
// app/api/prexty/products, lib/waitlist-add, lib/prexty-relink): once a
// business runs on Prexty, the waitlist picker, the agents' stock checks and
// add_to_waitlist use Prexty's live stock, prices and pictures, and waiting
// customers are linked to Prexty products so its restocks text them.
//
//   npx tsx scripts/prexty-catalogue.test.mjs
//
// Zero-dependency: stubs answer the database (PostgREST) and Prexty's API.
// Made-up business, products and customer; numbers in ACMA's fiction ranges.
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
const fresh = (connected = true) => {
  seq = 0; prextyCalls = []; prextyDown = false; oldPrexty = false
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER }],
    prexty_integrations: connected ? [{ company_id: CO, api_key: 'key-test', base_url: SHOP, is_active: true, webhook_token: 'tok' }] : [],
    company_locations: [{ id: 'loc-som', company_id: CO, label: 'Pet Supply Somerton', suburb: 'Somerton' }, { id: 'loc-oak', company_id: CO, label: 'Pet Supply Oakleigh', suburb: 'Oakleigh' }],
    contacts: [{ id: 'c-1', company_id: CO, name: 'Jeff Tester', phone: '+61491570157', email: null }],
    conversations: [{ id: 'cv-1', company_id: CO, contact_id: 'c-1', channel: 'sms', sms_number: '+61491570157' }],
    stock_waitlist: [], woocommerce_products: [], shopify_products: [], messages: [], team_members: [],
  }
}

const { NextRequest } = await import('next/server')
const { GET: productsGET } = await import('../app/api/prexty/products/route.ts')
const { POST: relinkPOST } = await import('../app/api/prexty/relink-waitlist/route.ts')
const { POST: waitlistPOST } = await import('../app/api/waitlist/route.ts')
const { prextyCheckStock } = await import('../lib/prexty-catalogue.ts')
const { resolveWaitlistProduct, addToWaitlist } = await import('../lib/waitlist-add.ts')
const { createClient } = await import('@supabase/supabase-js')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, 'test-only', { auth: { autoRefreshToken: false, persistSession: false } })
const auth = { authorization: 'Bearer owner-token', 'content-type': 'application/json' }
const picker = async q => { const res = await productsGET(new NextRequest(`https://app.colvy.com/api/prexty/products?companyId=${CO}&q=${encodeURIComponent(q)}`, { headers: auth })); return { ...(await res.json()), http: res.status } }
const money = n => `$${Number(n).toFixed(2)}`

console.log('The waitlist picker')
{
  fresh(false)
  ok((await picker('sakura')).connected === false, 'Prexty not connected: says so, so the other stores answer')
  fresh()
  const r = await picker('sakura')
  ok(r.connected && r.available && r.products.length === 2, 'Prexty’s products', r)
  const tama = r.products.find(p => p.name === 'Tamasaba Sakura')
  ok(tama.id === 'prexty:101' && tama.prexty_product_id === 11 && tama.prexty_variant_id === 101 && !tama.has_variations, 'a single product is one choice', tama)
  ok(tama.stock_status === 'outofstock' && tama.image.endsWith('/t.jpg') && tama.permalink === `${SHOP}/product/tamasaba-sakura`, 'out of stock, with Prexty’s picture and page', tama)
  ok(Array.isArray(tama.stores) && tama.stores.length === 2 && tama.stores.every(s => s.available === 0), 'and its stock at each store', tama.stores)
  const discus = r.products.find(p => p.name === 'Sakura Snakeskin Leopard Discus')
  ok(discus.has_variations && discus.id === 'prexty:p21' && discus.prexty_variant_id === null && discus.stock_status === 'instock', 'a product with sizes: in stock when any size is', discus)
  ok(discus.variations.length === 2 && discus.variations[0].prexty_variant_id === 201 && discus.variations[0].attributes === 'Option: Small' && discus.variations[0].stock_status === 'instock' && discus.variations[1].stock_status === 'outofstock', 'each size with its own stock', discus.variations)
  const svc = (await picker('water test')).products[0]
  ok(svc.stock_status === 'instock' && svc.image === null, 'not counted: never runs out; Prexty’s “no image” isn’t a picture', svc)
  prextyDown = true
  const down = await picker('sakura')
  ok(down.connected && down.available === false, 'Prexty down: says so, so the other stores answer', down)
}

console.log('Adding from the picker')
{
  fresh()
  const add = async body => { const res = await waitlistPOST(new NextRequest('https://app.colvy.com/api/waitlist', { method: 'POST', headers: auth, body: JSON.stringify({ companyId: CO, contactId: 'c-1', ...body }) })); return res.json() }
  await add({ itemName: 'Sakura Snakeskin Leopard Discus - Large', prextyProductId: 21, prextyVariantId: 202 })
  await add({ itemName: 'Tamasaba Sakura', prextyProductId: 11, prextyVariantId: 101 })
  await add({ itemName: 'Sakura Snakeskin Leopard Discus', prextyProductId: 21, prextyVariantId: null })
  const [a, b, c] = tables.stock_waitlist
  ok(a.prexty_product_id === 21 && a.prexty_variant_id === 202 && b.prexty_variant_id === 101 && c.prexty_product_id === 21 && c.prexty_variant_id === null, 'linked to the Prexty product and size (or any size), so Prexty’s restocks find them', tables.stock_waitlist)
}

console.log('The agents’ stock check')
{
  fresh()
  const r = await prextyCheckStock(db, { companyId: CO }, tables.prexty_integrations[0], 'sakura', { money })
  const tama = r.products.find(p => p.name === 'Tamasaba Sakura')
  ok(tama.productId === 'prexty:101' && tama.stockStatus === 'outofstock' && tama.price === '$49.00' && tama.link === `${SHOP}/product/tamasaba-sakura`, 'a product, with the productId add_to_waitlist takes', tama)
  const discus = r.products.find(p => p.hasVariations)
  ok(discus.productId === 'prexty:p21' && discus.options.length === 2 && discus.options[0].productId === 'prexty:201' && discus.options[0].stockStatus === 'instock', 'sizes, each with its own productId and stock', discus)
  ok(r.storeStock && r.storeStock.stores.length === 2 && discus.options[0].stores.find(s => /Somerton/.test(s.store)).available === 2, 'stock at each store', { storeStock: r.storeStock, stores: discus.options[0].stores })
  prextyDown = true
  ok(await prextyCheckStock(db, { companyId: CO }, tables.prexty_integrations[0], 'sakura', { money }) === null, 'Prexty down: null, so WooCommerce or Shopify answers')
}

console.log('add_to_waitlist (agents and Colvy AI)')
{
  fresh()
  const byKey = await resolveWaitlistProduct(db, CO, { productId: 'prexty:101', name: 'Tamasaba Sakura' })
  ok(byKey.ok && byKey.product.source === 'prexty' && byKey.product.prextyVariantId === 101 && byKey.product.prextyProductId === 11 && byKey.product.stockStatus === 'outofstock', 'by the productId check_stock gave', byKey)
  const sizes = await resolveWaitlistProduct(db, CO, { productId: 'prexty:p21', name: 'Sakura discus' })
  ok(!sizes.ok && sizes.reason === 'needs_variation' && sizes.options.map(o => o.productId).join() === 'prexty:201,prexty:202', 'a product with sizes: asks which', sizes)
  const byName = await resolveWaitlistProduct(db, CO, { name: 'Sakura Snakeskin Leopard Discus – Large' })
  ok(byName.ok && byName.product.prextyVariantId === 202, 'by the exact name of a size', byName)
  const wrong = await resolveWaitlistProduct(db, CO, { productId: 'prexty:101', name: 'neon tetra' })
  ok(!wrong.ok && wrong.reason === 'mismatch', 'an id that names something else: asks', wrong)
  const r = await addToWaitlist(db, { companyId: CO, product: byKey.product, contactId: 'c-1', conversationId: 'cv-1', source: 'ai_agent', addedBy: 'Kai' })
  ok(r.ok && r.added && tables.stock_waitlist[0].prexty_variant_id === 101 && tables.stock_waitlist[0].prexty_product_id === 11, 'added, linked to Prexty', tables.stock_waitlist)
  const again = await addToWaitlist(db, { companyId: CO, product: byKey.product, contactId: 'c-1', conversationId: 'cv-1', source: 'ai_agent', addedBy: 'Kai' })
  ok(again.ok && !again.added && tables.stock_waitlist.length === 1, 'asked again: already waiting', again)
  prextyDown = true
  const fallback = await resolveWaitlistProduct(db, CO, { name: 'Tamasaba Sakura' })
  ok(!fallback.ok && fallback.reason === 'no_match', 'Prexty down: the other catalogues answer (none here)', fallback)
}

console.log('A Prexty not updated yet')
{
  fresh()
  oldPrexty = true
  const r = await picker('tamasaba')
  ok(r.products.length === 1 && r.products[0].name === 'Tamasaba Sakura', 'its whole catalogue comes back, but only what was searched for is shown', r.products.map(p => p.name))
  const byKey = await resolveWaitlistProduct(db, CO, { productId: 'prexty:202', name: 'Discus' })
  ok(byKey.ok && byKey.product.prextyVariantId === 202, 'an option by id is that option, not the first product', byKey)
}

console.log('Linking waiting customers to Prexty')
{
  fresh()
  const old = (id, item, woo) => ({ id, company_id: CO, status: 'waiting', item_name: item, woo_product_id: woo, item_image: 'https://old-woo.example/wp-content/x.jpg', created_at: `2026-11-0${id.slice(-1)}T00:00:00Z` })
  tables.woocommerce_products.push({ company_id: CO, woo_product_id: 900, sku: '8479' }, { company_id: CO, woo_product_id: 901, sku: 'SSLD' })
  tables.stock_waitlist.push(
    old('w-1', 'Tamasaba Sakura', 900),                            // by SKU, one option
    old('w-2', 'Sakura Snakeskin Leopard Discus - Large', 901),    // by product code, its size by name
    old('w-3', 'Sakura Snakeskin Leopard Discus', 901),            // by product code, any size
    old('w-4', 'Water Test Service', null),                        // typed, exactly a product's name
    old('w-5', 'sakura', null),                                    // typed, not exactly any product
    { ...old('w-6', 'Tamasaba Sakura', 900), prexty_product_id: 11, prexty_variant_id: 101 },   // linked already
    { ...old('w-7', 'Tamasaba Sakura', 900), status: 'notified' }, // already told
  )
  const res = await relinkPOST(new NextRequest('https://app.colvy.com/api/prexty/relink-waitlist', { method: 'POST', headers: auth, body: JSON.stringify({ companyId: CO }) }))
  const r = await res.json()
  const get = id => tables.stock_waitlist.find(e => e.id === id)
  ok(r.ok && r.linked === 4 && r.unmatched.length === 1 && r.unmatched[0].item === 'sakura' && r.remaining === 0, 'linked four, one couldn’t be matched', r)
  ok(get('w-1').prexty_product_id === 11 && get('w-1').prexty_variant_id === 101, 'by SKU', get('w-1'))
  ok(get('w-2').prexty_product_id === 21 && get('w-2').prexty_variant_id === 202, 'by product code, to the size it named', get('w-2'))
  ok(get('w-3').prexty_product_id === 21 && get('w-3').prexty_variant_id === null, 'by product code, any size', get('w-3'))
  ok(get('w-4').prexty_variant_id === 301, 'by exact name', get('w-4'))
  ok(get('w-1').item_image.endsWith('/t.jpg') && get('w-1').item_url === `${SHOP}/product/tamasaba-sakura`, 'with Prexty’s picture and page instead of the old store’s', get('w-1'))
  ok(get('w-5').prexty_product_id == null && get('w-7').prexty_product_id == null, 'a loose name and someone already told are left alone')
  ok(tables.messages.length === 0, 'nobody is messaged')
}

// The phone AI's word list comes from Prexty when it's connected.
{
  fresh()
  tables.agent_policies = []; tables.woocommerce_integrations = []
  const { prextyNames } = await import('../lib/prexty-catalogue.ts')
  const names = await prextyNames({ company_id: CO, api_key: 'key-test', base_url: SHOP })
  ok(Array.isArray(names) && names.includes('Water Test Service') && new Set(names).size === names.length, 'Prexty product names, each once', names)
  ok(prextyCalls[0]?.paginate === '100' && prextyCalls[0]?.page === '1', 'asked a page of 100', prextyCalls[0])
  prextyDown = true
  ok(await prextyNames({ company_id: CO, api_key: 'key-test', base_url: SHOP }) === null, 'null when Prexty is down (falls back)')
  prextyDown = false
  const { refreshPhoneCatalog } = await import('../lib/phone-catalog.ts')
  const cat = await refreshPhoneCatalog(db, CO, { force: true })
  ok(cat?.names?.includes('Water Test Service'), 'phone word list filled from Prexty', cat)
  ok(cat?.places?.includes('Oakleigh'), 'store suburbs kept', cat?.places)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
