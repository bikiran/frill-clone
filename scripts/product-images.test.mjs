// Runnable tests for product photos by SKU (lib/product-images
// productImagesForSkus), used by the Out of Stock List: the business's own
// order lines, then its Shopify and WooCommerce products, then Prexty, then
// the live WooCommerce store; a photo that didn't load is never given again;
// placeholders and other businesses' rows are left out.
//
//   npx tsx scripts/product-images.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST), a fake Prexty and
// a fake WooCommerce store answer the rest. Made-up products and SKUs. Exits
// non-zero if any check fails.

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
const OTHER = '33333333-3333-4333-8333-333333333333'
let emails = []
const prextyAsked = []
const fresh = () => {
  seq = 0; sends = []; emails = []; failPost = null
  prextyAsked.length = 0
  tables = {
    order_items: [
      { id: 'i1', company_id: CO, sku: 'A1', image_url: 'https://old-woo.example/a1.jpg', created_at: '2026-11-01T00:00:00Z' },
      { id: 'i2', company_id: CO, sku: 'A1', image_url: 'https://cdn.shopify.example/a1-new.jpg', created_at: '2026-12-01T00:00:00Z' },
      { id: 'i3', company_id: OTHER, sku: 'Z9', image_url: 'https://other.example/z9.jpg', created_at: '2026-12-01T00:00:00Z' },
      { id: 'i4', company_id: CO, sku: 'P0', image_url: 'https://prexty.example/assets/images/default.png', created_at: '2026-12-01T00:00:00Z' },
    ],
    shopify_products: [
      { id: 's1', company_id: CO, sku: 'B1', skus: 'B1 B2', image: 'https://cdn.shopify.example/b.jpg' },
      { id: 's2', company_id: CO, sku: 'B22', skus: 'B22', image: 'https://cdn.shopify.example/b22.jpg' },
    ],
    woocommerce_products: [
      { id: 'w1', company_id: CO, sku: 'C1', image: 'https://shop.example/c1.jpg' },
      { id: 'w2', company_id: CO, sku: 'A1', image: 'https://shop.example/a1-woo.jpg' },
    ],
    prexty_integrations: [{ company_id: CO, api_key: 'key-test', base_url: 'https://prexty.example', is_active: true }],
  }
}

const { productImagesForSkus } = await import('../lib/product-images.ts')
const { forgetPrextyImages } = await import('../lib/prexty-images.ts')
const { createClient } = await import('@supabase/supabase-js')
const db = createClient('http://127.0.0.1:1', 'test-only', { auth: { persistSession: false } })
const prextyFetch = async (url) => {
  const u = new URL(String(url))
  const sku = u.searchParams.get('sku')
  prextyAsked.push(sku)
  const rows = sku === 'D1' ? [{ id: 1, sku: 'D1', image_url: 'https://prexty.example/img/d1.jpg' }] : []
  return new Response(JSON.stringify({ data: { products: { data: rows } } }), { status: 200, headers: { 'content-type': 'application/json' } })
}
const liveWoo = async (skus) => (skus.includes('E1') ? { E1: 'https://shop.example/e1-live.jpg' } : {})

console.log('A photo from wherever the business has one')
{
  fresh(); forgetPrextyImages()
  const got = await productImagesForSkus(db, CO, ['A1', 'B2', 'C1', 'D1', 'E1', 'Q1'], [], { woo: liveWoo, fetcher: prextyFetch })
  ok(got.A1 === 'https://cdn.shopify.example/a1-new.jpg', 'its own order lines first, the newest photo', got.A1)
  ok(got.B2 === 'https://cdn.shopify.example/b.jpg', 'a Shopify product, by any variant’s SKU', got.B2)
  ok(got.C1 === 'https://shop.example/c1.jpg', 'a WooCommerce product', got.C1)
  ok(got.D1 === 'https://prexty.example/img/d1.jpg', 'Prexty', got.D1)
  ok(got.E1 === 'https://shop.example/e1-live.jpg', 'the live WooCommerce store, last', got.E1)
  ok(!('Q1' in got), 'none anywhere: left out')
  ok(JSON.stringify(prextyAsked.sort()) === JSON.stringify(['D1', 'E1', 'Q1']), 'Prexty is only asked for what’s still missing', prextyAsked)
}

console.log('A photo that didn’t load')
{
  fresh(); forgetPrextyImages()
  const got = await productImagesForSkus(db, CO, ['A1'], ['https://cdn.shopify.example/a1-new.jpg', 'https://old-woo.example/a1.jpg'], { fetcher: prextyFetch })
  ok(got.A1 === 'https://shop.example/a1-woo.jpg', 'never given again: the next source’s photo instead', got.A1)
}

console.log('Not a photo, not this business')
{
  fresh(); forgetPrextyImages()
  const got = await productImagesForSkus(db, CO, ['P0', 'Z9', 'B'], [], { fetcher: prextyFetch })
  ok(!got.P0, 'a placeholder picture isn’t a photo', got)
  ok(!got.Z9, 'another business’s order lines are never used', got)
  ok(!got.B, 'a SKU only part of another (B in “B1 B2”) doesn’t match', got)
}

console.log('No Prexty, no WooCommerce store')
{
  fresh(); forgetPrextyImages()
  tables.prexty_integrations = []
  const got = await productImagesForSkus(db, CO, ['D1', 'B22'], [], { fetcher: prextyFetch })
  ok(!got.D1 && got.B22 === 'https://cdn.shopify.example/b22.jpg' && prextyAsked.length === 0, 'the sources it has still answer; Prexty isn’t asked', { got, prextyAsked })
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
