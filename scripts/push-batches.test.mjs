// Runnable tests for phone notifications reaching every phone of a big team
// (lib/expo-push.ts), through the real route (app/api/push/send). Expo's push
// service is stood in for, with its documented rules: at most 100 messages a
// request, all for one Expo project, or the whole request is refused.
//
//   npx tsx scripts/push-batches.test.mjs
//
// Zero-dependency. Made-up business, staff and phones; nothing leaves the
// machine. Exits non-zero on failure.

import { readFileSync, readdirSync, statSync } from 'node:fs'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-only'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'

// ── A small PostgREST stand-in ──────────────────────────────────────────────
let tables = {}, seq = 0, dbMs = 0, reads = []
const fail = null
const UNIQUE = {}, UNIQUE_FN = {}, DEFAULTS = {}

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
  reads.push(`${method} ${u.pathname.slice('/rest/v1/'.length)}`)
  await new Promise(r => setTimeout(r, dbMs))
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


// ── Expo ────────────────────────────────────────────────────────────────────
let requests = []          // how many messages each request had
let delivered = []         // tokens Expo accepted
let gone = new Set()       // phones with the app removed
let projectOf = () => '@test/colvy'
let trouble = () => null   // (request number, messages) → a status to answer with, or 'hang up'
let outside = []
function expo(messages) {
  const n = requests.push(messages.length)
  const J = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  const t = trouble(n, messages)
  if (t === 'hang up') throw new TypeError('fetch failed')
  if (t) return J({ errors: [{ code: t === 429 ? 'TOO_MANY_REQUESTS' : 'INTERNAL', message: 'no' }] }, t)
  if (messages.length > 100) return J({ errors: [{ code: 'PUSH_TOO_MANY_NOTIFICATIONS', message: 'You are trying to send more than 100 push notifications in one request.' }] }, 400)
  const by = {}
  for (const m of messages) (by[projectOf(m.to)] ||= []).push(m.to)
  if (Object.keys(by).length > 1) return J({ errors: [{ code: 'PUSH_TOO_MANY_EXPERIENCE_IDS', message: 'All push notification messages in the same request must be for the same project', details: by }] }, 400)
  return J({ data: messages.map(m => {
    if (gone.has(m.to)) return { status: 'error', message: `"${m.to}" is not a registered push notification recipient`, details: { error: 'DeviceNotRegistered' } }
    delivered.push(m.to)
    return { status: 'ok', id: crypto.randomUUID() }
  }) })
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, String(init.method || 'GET').toUpperCase(), new Headers(init.headers || {}), init.body ? JSON.parse(String(init.body)) : undefined)
  if (u.hostname === 'exp.host') return expo(JSON.parse(String(init.body)))
  outside.push(String(u))
  return new Response('{}', { headers: { 'content-type': 'application/json' } })
}
const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/push/send/route.ts')
const { sendExpoPush } = await import('../lib/expo-push.ts')
const { internalHeaders } = await import('../lib/internal-call.ts')
const { createClient } = await import('@supabase/supabase-js')
let logged = []
console.error = (...a) => logged.push(a)

const CO = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222'
const OWNER = 'aaaaaaaa-0000-4000-8000-000000000001', SAM = 'aaaaaaaa-0000-4000-8000-000000000002', VISITOR = 'aaaaaaaa-0000-4000-8000-000000000003'
const tok = i => `ExponentPushToken[test-${String(i).padStart(4, '0')}]`
const world = phones => {
  requests = []; delivered = []; gone = new Set(); outside = []; logged = []
  projectOf = () => '@test/colvy'; trouble = () => null
  tables = {
    companies: [{ id: CO, name: 'Reef Test Shop', owner_id: OWNER }],
    team_members: [{ id: 't1', company_id: CO, user_id: SAM, role: 'admin', status: 'active' }, { id: 't2', company_id: CO, user_id: VISITOR, role: 'viewer', status: 'active' }],
    push_tokens: Array.from({ length: phones }, (_, i) => ({ id: `p${i}`, company_id: CO, user_id: i % 2 ? SAM : OWNER, expo_token: tok(i), platform: i % 3 ? 'ios' : 'android' })),
  }
}
const push = async (body = {}) => {
  const r = await POST(new NextRequest('https://colvy.example.test/api/push/send', { method: 'POST', headers: internalHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ companyId: CO, title: 'Robin Test', body: 'Hi, are you open?', conversationId: null, ...body }) }))
  return { status: r.status, ...(await r.json()) }
}
const once = n => delivered.length === n && new Set(delivered).size === n

console.log('A big team')
world(131)
{
  const r = await push()
  ok(once(131) && r.sent === 131 && r.submitted === 131 && !r.failed, '131 phones: every one gets it, once', { requests, r })
  ok(requests.length === 2 && Math.max(...requests) <= 100, 'in requests Expo accepts', requests)
  ok(logged.length === 0, 'and nothing is logged as failed', logged)
}
for (const [n, want] of [[1, 1], [100, 1], [101, 2], [200, 2], [731, 8]]) { world(n); await push(); ok(once(n) && requests.length === want, `${n} phone${n > 1 ? 's' : ''}: ${want} request${want > 1 ? 's' : ''}`, requests) }

console.log('Who gets it is unchanged')
world(131)
{
  tables.push_tokens.push({ id: 'v', company_id: CO, user_id: VISITOR, expo_token: tok(9001), platform: 'ios' }, { id: 'o', company_id: OTHER, user_id: OWNER, expo_token: tok(9002), platform: 'ios' })
  await push({ excludeUserId: SAM })
  ok(once(66) && !delivered.includes(tok(9001)) && !delivered.includes(tok(9002)) && !delivered.includes(tok(1)), 'not the sender, a board visitor or another business', delivered.length)
  const r = new NextRequest('https://colvy.example.test/api/push/send', { method: 'POST', body: JSON.stringify({ companyId: CO, body: 'x' }) })
  ok([401, 403].includes((await POST(r)).status), 'and a stranger still can’t send any')
}

console.log('Phones with the app removed')
world(131)
{
  tables.push_tokens.push({ id: 'same', company_id: OTHER, user_id: OWNER, expo_token: tok(500), platform: 'ios' })
  gone = new Set([tok(3), tok(104), tok(130)])
  const r = await push()
  ok(r.sent === 128 && r.failed === 3 && r.failures.DeviceNotRegistered === 3, 'are counted', r)
  ok(tables.push_tokens.length === 129 && ![3, 104, 130].some(i => tables.push_tokens.some(t => t.expo_token === tok(i))), 'and forgotten: just those, from either batch', tables.push_tokens.length)
  delivered = []; requests = []
  const again = await push()
  ok(once(128) && !again.failed, 'so the next one goes only to phones that are there', again)
}

console.log('When Expo has trouble')
const db = createClient('http://127.0.0.1:1', 'test-only')
const many = n => Array.from({ length: n }, (_, i) => ({ to: tok(i), body: 'x' }))
world(0)
{
  trouble = n => (n === 1 ? 503 : null)
  let r = await sendExpoPush(db, many(131), [5, 5])
  ok(once(131) && r.sent === 131 && requests.length === 3, 'a brief outage: that batch is tried again, and nobody gets it twice', requests)
  world(0); trouble = (_, m) => (m.length === 31 ? 400 : null)
  r = await sendExpoPush(db, many(131), [5, 5])
  ok(once(100) && r.sent === 100 && r.failures.INTERNAL === 31 && requests.length === 2, 'one batch refused: the rest still go, and it isn’t sent again', r)
  world(0); trouble = () => 429
  r = await sendExpoPush(db, many(10), [5, 5])
  ok(r.sent === 0 && r.failures.TOO_MANY_REQUESTS === 10 && requests.length === 3, 'still down after three goes: given up on, with the reason', r)
  for (const t of ['hang up', 504]) {
    world(0); trouble = () => t
    r = await sendExpoPush(db, many(10), [5, 5])
    ok(r.sent === 0 && Object.values(r.failures)[0] === 10 && requests.length === 1, `${t === 504 ? 'a timeout' : 'no answer'}: not sent again, as it may have got there`, r)
  }
}

console.log('Phones from two builds of the app')
world(131)
{
  projectOf = t => (Number(t.slice(-5, -1)) % 10 === 0 ? '@test/old-colvy' : '@test/colvy')
  const r = await push()
  ok(once(131) && r.sent === 131, 'each build’s phones get their own request, and everyone gets it', { requests, r })
}

console.log('The log')
world(131)
{
  trouble = () => 400
  await push()
  ok(logged.length === 1 && logged[0][1].failures.INTERNAL === 131 && !/Robin|open\?|ExponentPushToken/.test(JSON.stringify(logged)), 'says why, and nothing about the message or the phones', logged)
}
{
  const files = d => readdirSync(d).flatMap(f => (statSync(`${d}/${f}`).isDirectory() ? files(`${d}/${f}`) : /\.tsx?$/.test(f) ? [`${d}/${f}`] : []))
  const direct = ['app', 'lib'].flatMap(files).filter(f => /exp\.host/.test(readFileSync(f, 'utf8')))
  ok(direct.length === 1 && direct[0] === 'lib/expo-push.ts', 'everything that notifies phones goes through here', direct)
  ok(outside.length === 0, 'nothing else was contacted', outside)
}

console.log(failures ? `\n${failures} failed` : '\nall passed')
process.exit(failures ? 1 : 0)
