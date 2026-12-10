// Runnable tests for Prexty product pictures in Colvy (lib/prexty-images and
// GET /api/prexty/product-images): order items whose pictures were on the old
// WooCommerce site get Prexty's picture for their SKU.
//
//   • what counts as a product picture (not Prexty's "no image" or a colour tile)
//   • one lookup per SKU with the business's key, remembered; Prexty down
//   • the route: only for the team, never the key, says when Prexty isn't connected
//
//   npx tsx scripts/prexty-product-images.test.mjs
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

// Prexty's products API, made up: SKU → its row.
const CATALOGUE = {
  MP40MQD: { sku: 'MP40MQD', name: 'Vortech MP40 (Mobius) Quiet Drive', image_url: 'https://shop.petsupplytest.example/assets/images/product/MP40/mp40.jpg' },
  NOPIC: { sku: 'NOPIC', name: 'No picture', image_url: 'https://shop.petsupplytest.example/assets/images/default.png' },
  SWATCH: { sku: 'SWATCH', name: 'Colour tile', image_url: 'data:image/svg+xml;base64,PHN2Zy8+' },
}
let prextyCalls = []
let prextyDown = false
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  if (u.hostname === 'shop.petsupplytest.example' && u.pathname === '/api/v1/products') {
    const headers = new Headers(init.headers || {})
    prextyCalls.push({ sku: u.searchParams.get('sku'), key: headers.get('x-prexty') })
    if (prextyDown) return new Response('down', { status: 503 })
    const row = CATALOGUE[u.searchParams.get('sku')]
    return new Response(JSON.stringify({ remark: 'product', status: 'success', data: { products: { data: row ? [row] : [], total: row ? 1 : 0 } } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return realFetch(url, init)
}

let emails = []
const CO = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-222222222222'
const fresh = (integ = { company_id: CO, api_key: 'key-test', base_url: 'https://shop.petsupplytest.example', is_active: true }) => {
  seq = 0; prextyCalls = []; prextyDown = false
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', owner_id: OWNER }],
    team_members: [], company_members: [],
    prexty_integrations: integ ? [integ] : [],
  }
}

const { isPlaceholderImage, pickImage, prextyImagesBySku, forgetPrextyImages } = await import('../lib/prexty-images.ts')
const { NextRequest } = await import('next/server')
const { GET } = await import('../app/api/prexty/product-images/route.ts')
const get = async (qs, token = 'owner-token') => {
  const res = await GET(new NextRequest(`https://app.colvy.com/api/prexty/product-images?${qs}`, { headers: { authorization: `Bearer ${token}` } }))
  return { ...(await res.json()), http: res.status }
}

console.log('What counts as a product picture')
{
  ok(!isPlaceholderImage('https://shop.petsupplytest.example/assets/images/product/MP40/mp40.jpg'), 'a product photo')
  ok(isPlaceholderImage('https://shop.petsupplytest.example/assets/images/default.png'), 'Prexty’s “no image” is not one')
  ok(isPlaceholderImage('https://shop.petsupplytest.example/placeholder-image/300x300'), 'nor its sized placeholder')
  ok(isPlaceholderImage('data:image/svg+xml;base64,PHN2Zy8+') && isPlaceholderImage('') && isPlaceholderImage(null), 'nor a colour tile or nothing')
  const two = { data: { products: { data: [{ sku: 'A1', image_url: 'https://x.example/a.jpg' }, { sku: 'a1-b', image_url: 'https://x.example/b.jpg' }] } } }
  ok(pickImage(two, 'a1') === 'https://x.example/a.jpg', 'the product with exactly that SKU, whatever the case')
  ok(pickImage(two, 'ZZ') === null, 'several, none exactly it: none')
  ok(pickImage({ data: { products: { data: [{ sku: 'P-1', image_url: 'https://x.example/p.jpg' }] } } }, 'P1') === 'https://x.example/p.jpg', 'the only product Prexty found')
}

console.log('Looking up pictures by SKU')
{
  fresh(); forgetPrextyImages()
  const integ = tables.prexty_integrations[0]
  const found = await prextyImagesBySku(integ, ['MP40MQD', 'NOPIC', 'SWATCH', 'GONE', 'MP40MQD', ' ', null])
  ok(JSON.stringify(found) === JSON.stringify({ MP40MQD: 'https://shop.petsupplytest.example/assets/images/product/MP40/mp40.jpg' }), 'the photo for the product that has one; placeholders and unknown SKUs left out', found)
  ok(prextyCalls.length === 4 && prextyCalls.every(c => c.key === 'key-test'), 'one lookup per SKU, with the business’s key', prextyCalls)
  await prextyImagesBySku(integ, ['MP40MQD', 'NOPIC', 'GONE'])
  ok(prextyCalls.length === 4, 'asked again: remembered, Prexty isn’t asked twice', prextyCalls.length)

  forgetPrextyImages(); prextyCalls = []; prextyDown = true
  const none = await prextyImagesBySku(integ, ['MP40MQD'])
  ok(Object.keys(none).length === 0 && prextyCalls.length === 1, 'Prexty down: nothing, and no error')
  prextyDown = false
  const back = await prextyImagesBySku(integ, ['MP40MQD'])
  ok(back.MP40MQD && prextyCalls.length === 2, 'a failed lookup isn’t remembered: tried again', prextyCalls.length)

  forgetPrextyImages(); prextyCalls = []
  const many = Array.from({ length: 60 }, (_, i) => `SKU${i}`)
  await prextyImagesBySku(integ, many)
  ok(prextyCalls.length === 40, 'at most 40 SKUs at a time', prextyCalls.length)
}

console.log('The route')
{
  fresh(); forgetPrextyImages()
  const r = await get(`companyId=${CO}&skus=MP40MQD,NOPIC`)
  ok(r.http === 200 && r.connected === true && r.images.MP40MQD && !('NOPIC' in r.images), 'answers the pictures it found', r)
  ok(!JSON.stringify(r).includes('key-test'), 'never the API key')
  const stranger = await get(`companyId=${CO}&skus=MP40MQD`, 'nobody')
  ok(stranger.http === 403 || stranger.http === 401, 'only for the business’s team', stranger)
  fresh(null)
  const off = await get(`companyId=${CO}&skus=MP40MQD`)
  ok(off.http === 200 && off.connected === false && prextyCalls.length === 0, 'Prexty not connected: says so, asks nothing', off)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
