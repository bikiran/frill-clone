// Runnable tests for Pixcast photos in "Send from gallery" (lib/pixcast,
// app/api/pixcast/photos) and connecting Pixcast under Integrations.
//
//   npx tsx scripts/pixcast-photos.test.mjs
//
// Zero-dependency: stubs answer the database (PostgREST), Auth, storage and
// Pixcast. Made-up businesses, keys and photos. Exits non-zero on failure.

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

const CO = '11111111-1111-4111-8111-111111111111', OTHER = '33333333-3333-4333-8333-333333333333'
const OWNER = '22222222-2222-4222-8222-222222222222'
const KEY = 'pxc_' + 'k'.repeat(43), PREXTY_KEY = 'pxc_' + 'p'.repeat(43), REVOKED = 'pxc_' + 'r'.repeat(43)
const id = n => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`
const photo = (n, name) => ({ id: id(n), name, url: `https://media.pixcast.io/org/${n}.jpg`, mime_type: 'image/jpeg', width: 1600, height: 1067, created_at: `2026-12-2${n}T04:00:00+00:00` })
const LIBRARY = [photo(3, 'Betta (edited)'), photo(2, 'Neon tetra (edited)'), photo(1, 'Pine cabinet (edited)')]
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
let asked = [], stored = [], files = {}, pixcastDown = false
const reply = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  if (u.hostname === '127.0.0.1') {
    if (u.pathname.startsWith('/rest/v1/')) return rest(u, method, headers, init.body ? JSON.parse(String(init.body)) : undefined)
    if (u.pathname === '/auth/v1/user') return headers.get('authorization') === 'Bearer owner-token' ? reply({ id: OWNER, aud: 'authenticated', email: 'owner@example.test' }) : reply({ message: 'invalid JWT' }, 401)
    if (u.pathname === '/storage/v1/bucket') return reply([{ id: 'media-gallery', name: 'media-gallery' }])
    if (u.pathname.startsWith('/storage/v1/object/')) { stored.push(u.pathname.slice('/storage/v1/object/'.length)); return reply({ Key: 'x', Id: 'y' }) }
  }
  asked.push({ url: String(u), auth: headers.get('authorization'), redirect: init.redirect })
  if (u.hostname === 'www.pixcast.io') {
    if (pixcastDown) throw new TypeError('fetch failed')
    const app = { [`Bearer ${KEY}`]: 'colvy', [`Bearer ${PREXTY_KEY}`]: 'prexty' }[headers.get('authorization')]
    if (!app) return reply({ error: 'Missing, wrong or revoked API key.' }, 401)
    if (u.pathname === '/api/v1/workspace') return reply({ workspace: { name: 'Pet Supply Test' }, app })
    if (app !== 'colvy') return reply({ error: 'This key can’t be used here.' }, 403)
    const limit = Number(u.searchParams.get('limit')), before = u.searchParams.get('before'), s = (u.searchParams.get('search') || '').toLowerCase()
    const all = LIBRARY.filter(p => p.name.toLowerCase().includes(s) && (!before || p.created_at < before))
    return reply({ photos: [...all.slice(0, limit), ...(s ? [] : [{ ...photo(9, 'Elsewhere'), url: 'https://evil.example/x.jpg' }])], next_before: all.length > limit ? all[limit - 1].created_at : null })
  }
  if (u.hostname === 'media.pixcast.io') { const f = files[u.pathname]; return f ? (f instanceof Response ? f.clone() : new Response(f)) : new Response('gone', { status: 404 }) }
  return new Response('?', { status: 599 })
}
const fresh = (cfg = { api_key: KEY }, enabled = true) => {
  seq = 0; fail = null; asked = []; stored = []; pixcastDown = false
  files = { '/org/1.jpg': JPEG, '/org/2.jpg': JPEG }
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER }, { id: OTHER, name: 'Someone Else', slug: 'other', owner_id: id(99) }],
    integration_configs: cfg ? [{ id: 'i1', company_id: CO, integration_id: 'pixcast', config: cfg, enabled, events: [] }] : [], team_members: [], activity_logs: [],
  }
}
const { NextRequest } = await import('next/server')
const photos = await import('../app/api/pixcast/photos/route.ts')
const configs = await import('../app/api/integrations/configs/route.ts')
const P = await import('../lib/pixcast.ts')
const hdr = t => ({ 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) })
const out = async res => ({ http: res.status, ...(await res.json()) })
const get = async (qs = '', co = CO, t = 'owner-token') => out(await photos.GET(new NextRequest(`https://app.colvy.com/api/pixcast/photos?companyId=${co}${qs}`, { headers: hdr(t) })))
const attach = async (list, co = CO, t = 'owner-token') => out(await photos.POST(new NextRequest('https://app.colvy.com/api/pixcast/photos', { method: 'POST', headers: hdr(t), body: JSON.stringify({ companyId: co, photos: list }) })))
const save = async (config, enabled = true) => out(await configs.POST(new NextRequest('https://app.colvy.com/api/integrations/configs', { method: 'POST', headers: hdr('owner-token'), body: JSON.stringify({ companyId: CO, integrationId: 'pixcast', config, enabled, events: ['order.created'] }) })))

console.log('Connecting')
{
  fresh(null)
  const r = await save({ api_key: KEY })
  const row = tables.integration_configs[0]
  ok(r.http === 200 && row?.enabled && row.config.api_key === KEY, 'a working Colvy key is saved and on', r)
  ok(!JSON.stringify(r).includes(KEY) && r.secrets.api_key === '••••kkkk', 'the key isn’t sent back to the browser', r)
  ok(row.events.length === 0, 'and no events are sent to it', row.events)
  fresh(null)
  const wrong = await save({ api_key: PREXTY_KEY })
  ok(wrong.http === 400 && /made for Prexty/.test(wrong.error) && !tables.integration_configs.length, 'Prexty’s key: says so, not saved', wrong)
  const bad = await save({ api_key: REVOKED })
  ok(bad.http === 400 && /didn’t accept the key/.test(bad.error) && !tables.integration_configs.length, 'a revoked key: says so, not saved', bad)
  asked = []
  ok((await save({ api_key: 'sk_live_something_else' })).http === 400 && !asked.length, 'another kind of key isn’t sent to Pixcast')
  fresh()
  ok((await save({}, false)).http === 200 && !tables.integration_configs[0].enabled, 'it can be switched off, key kept')
}

console.log('Browsing')
{
  fresh()
  const c = await get('&check=1')
  ok(c.connected === true && !asked.length, 'the switch shows when connected, without asking Pixcast', c)
  const r = await get()
  ok(r.photos.length === 3 && r.photos[0].name === 'Betta (edited)' && r.photos.every(p => p.url.startsWith('https://media.pixcast.io/')), 'its photos, newest first; one hosted elsewhere is left out', r)
  ok(asked[0].auth === `Bearer ${KEY}` && asked[0].redirect === 'manual' && !JSON.stringify(r).includes('pxc_'), 'the key goes to Pixcast only, never to the browser', asked)
  ok((await get('&q=neon')).photos.map(p => p.name).join() === 'Neon tetra (edited)', 'search')
  const page = await P.listPixcastPhotos(KEY, { limit: 2 })
  const rest2 = await get(`&before=${encodeURIComponent(page.nextBefore)}`)
  ok(page.nextBefore && rest2.photos.map(p => p.name).join() === 'Pine cabinet (edited)' && rest2.nextBefore === null, 'show more', rest2)
  pixcastDown = true
  const down = await get()
  ok(down.http === 502 && /couldn’t reach Pixcast/.test(down.error), 'Pixcast down: says so', down)
  fresh({ api_key: REVOKED })
  ok(/paste it under Integrations/.test((await get()).error), 'key revoked since: says how to fix it')
}

console.log('Attaching')
{
  fresh()
  const r = await attach([LIBRARY[2], LIBRARY[1]])
  ok(r.http === 200 && r.items.length === 2 && r.items.every(i => i.kind === 'image' && i.url.startsWith('http://127.0.0.1:1/storage/v1/object/public/media-gallery/')), 'copied into Colvy, not linked to Pixcast', r)
  ok(stored[0] === `media-gallery/${CO}/pixcast/${id(1)}.jpg` && r.items[0].title === 'Pine cabinet (edited)', 'kept under the business, once per photo', stored)
  const gone = await attach([LIBRARY[2], LIBRARY[0]])
  ok(gone.http === 404 && /deleted in Pixcast/.test(gone.error) && !gone.items, 'one deleted since: says so, nothing half-attached', gone)
}

console.log('Only photos from Pixcast')
{
  fresh()
  for (const [url, why] of [['https://evil.example/org/1.jpg', 'another site'], ['http://media.pixcast.io/org/1.jpg', 'not https'], ['https://media.pixcast.io.evil.example/1.jpg', 'a look-alike address'], ['https://media.pixcast.io:8443/org/1.jpg', 'another port'], ['http://169.254.169.254/latest/meta-data', 'an internal address']]) {
    const r = await attach([{ ...LIBRARY[2], url }])
    ok(r.http === 400 && !asked.length && !stored.length, `${why}: refused, not fetched`, r)
  }
  ok((await attach([{ ...LIBRARY[2], id: '../../x' }])).http === 400 && !stored.length, 'an id that isn’t one: refused')
  files['/org/1.jpg'] = new TextEncoder().encode('<html><script>1</script></html>')
  ok((await attach([LIBRARY[2]])).http === 415 && !stored.length, 'a file that isn’t a photo, whatever it’s called: refused')
  files['/org/1.jpg'] = new Response(new Uint8Array(16 * 1024 * 1024))
  ok((await attach([LIBRARY[2]])).http === 413 && !stored.length, 'over 15 MB: refused')
  ok((await attach(Array(11).fill(LIBRARY[1]))).http === 400, 'more than 10 at once: refused')
}

console.log('Who can')
{
  fresh()
  ok((await get('', CO, null)).http === 403 && (await attach([LIBRARY[2]], CO, null)).http === 403, 'signed out: refused')
  ok((await get('', OTHER)).http === 403 && (await attach([LIBRARY[2]], OTHER)).http === 403 && !asked.length, 'another business: refused')
  fresh({ api_key: KEY }, false)
  ok((await get('&check=1')).connected === false && (await get()).photos.length === 0 && (await attach([LIBRARY[2]])).http === 409 && !asked.length, 'switched off: no switch, nothing asked')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
