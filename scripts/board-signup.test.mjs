// Runnable tests for joining a business's board after signing up on it
// (lib/board-join, POST /api/auth/join-board). Signing up on acme.colvy.com
// makes you one of Acme's board members; confirming the email used to drop
// you on the business owner's setup instead ("Finishing your workspace
// setup"), never added to the board.
//
//   npx tsx scripts/board-signup.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST) and Supabase Auth.
// Made-up businesses and people. Exits non-zero if any check fails.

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
// SQL LIKE: % any run, _ any one character, a backslash makes the next one literal.
const likeRe = p => { let r = ''; for (let i = 0; i < p.length; i++) { const c = p[i]; if (c === '\\' && i + 1 < p.length) { r += p[++i].replace(/[.+?^${}()|[\]\\*]/g, '\\$&'); continue } r += c === '%' || c === '*' ? '.*' : c === '_' ? '.' : c.replace(/[.+?^${}()|[\]\\]/g, '\\$&') } return new RegExp('^' + r + '$', 'i') }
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

// ── Supabase Auth: who each token is ───────────────────────────────────────
const A = 'aaaaaaaa-0000-4000-8000-00000000000a'
const B = 'bbbbbbbb-0000-4000-8000-00000000000b'
const OWNER = '11111111-0000-4000-8000-000000000001'
const user = (n, email, meta = {}) => ({ id: `${n}`.padStart(8, '0') + '-0000-4000-8000-000000000000', aud: 'authenticated', email, user_metadata: meta })
const USERS = {
  'tok-new': user(2, 'new@example.test', { pending_company_id: A }),
  'tok-none': user(3, 'nobody@example.test'),
  'tok-staff': user(4, 'staff@example.test', { pending_company_id: A }),
  'tok-owner': { ...user(1, 'owner@example.test', { pending_company_id: A }), id: OWNER },
  'tok-joxe': user(5, 'joxe@example.test', { pending_company_id: A }),
  'tok-joe': user(6, 'JO_E@example.test', { pending_company_id: A }),
  'tok-other': user(7, 'other@example.test', { pending_company_id: A }),
  'tok-bad': user(8, 'bad@example.test', { pending_company_id: 'not-a-board' }),
  'tok-gone': user(9, 'gone@example.test', { pending_company_id: 'cccccccc-0000-4000-8000-00000000000c' }),
}
const harnessFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  if (u.hostname === '127.0.0.1' && u.pathname === '/auth/v1/user') {
    const tok = (new Headers(init.headers || {}).get('authorization') || '').replace(/^Bearer\s+/i, '')
    const who = USERS[tok]
    return new Response(JSON.stringify(who || { message: 'invalid JWT' }), { status: who ? 200 : 401, headers: { 'content-type': 'application/json' } })
  }
  return harnessFetch(url, init)
}

const fresh = () => {
  seq = 0
  tables = {
    companies: [
      { id: A, slug: 'acme-board', name: 'Acme Test', owner_id: OWNER },
      { id: B, slug: 'other-board', name: 'Other Test', owner_id: '99999999-0000-4000-8000-000000000009' },
    ],
    team_members: [
      { id: 'tm-staff', company_id: A, user_id: USERS['tok-staff'].id, email: 'staff@example.test', role: 'agent', status: 'active' },
      { id: 'tm-invite', company_id: A, user_id: null, email: 'jo_e@example.test', role: 'agent', status: 'invited' },
      { id: 'tm-other', company_id: B, user_id: USERS['tok-other'].id, email: 'other@example.test', role: 'viewer', status: 'active' },
    ],
  }
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/auth/join-board/route.ts')
const { pendingBoardId, joinBoard } = await import('../lib/board-join.ts')
const join = async tok => { const res = await POST(new NextRequest('https://colvy.com/api/auth/join-board', { method: 'POST', headers: tok ? { authorization: `Bearer ${tok}` } : {} })); return { ...(await res.json()), http: res.status } }
const rows = (co, uid) => tables.team_members.filter(r => r.company_id === co && r.user_id === uid)

console.log('The board noted at sign-up')
{
  ok(pendingBoardId(USERS['tok-new']) === A, 'read from the account')
  ok(pendingBoardId(USERS['tok-none']) === null && pendingBoardId(USERS['tok-bad']) === null && pendingBoardId(null) === null, 'none, or not a board id: none')
}

console.log('Confirming a board sign-up')
{
  fresh()
  ok((await join(null)).http === 401, 'signed out: refused')
  const none = await join('tok-none')
  ok(none.http === 404 && tables.team_members.length === 3, 'no board noted: nothing to join, nothing added', none)
  const r = await join('tok-new')
  ok(r.http === 200 && r.slug === 'acme-board' && r.name === 'Acme Test' && r.companyId === A, 'answers the board’s address and name, to open it', r)
  const [m] = rows(A, USERS['tok-new'].id)
  ok(m?.role === 'viewer' && m.status === 'active' && m.email === 'new@example.test', 'one of its board members (viewer), not staff', m)
  await join('tok-new')
  ok(rows(A, USERS['tok-new'].id).length === 1, 'confirming twice: still one membership')
}

console.log('People already in the business stay as they are')
{
  fresh()
  const s = await join('tok-staff')
  ok(s.http === 200 && rows(A, USERS['tok-staff'].id).length === 1 && rows(A, USERS['tok-staff'].id)[0].role === 'agent', 'a teammate keeps their role', tables.team_members)
  const o = await join('tok-owner')
  ok(o.http === 200 && o.slug === 'acme-board' && rows(A, OWNER).length === 0, 'the owner: their board, no membership added')
  const j = await join('tok-joe')
  const invite = tables.team_members.find(r => r.id === 'tm-invite')
  ok(j.http === 200 && rows(A, USERS['tok-joe'].id).length === 0 && invite.user_id === null && invite.status === 'invited', 'invited by email (any case): the invite is left for them to accept', invite)
  await join('tok-joxe')
  ok(rows(A, USERS['tok-joxe'].id)[0]?.role === 'viewer' && tables.team_members.find(r => r.id === 'tm-invite').user_id === null, 'a look-alike email (joxe for jo_e) isn’t taken for the invite', tables.team_members)
  await join('tok-other')
  ok(rows(A, USERS['tok-other'].id)[0]?.role === 'viewer' && rows(B, USERS['tok-other'].id).length === 1, 'being on another business’s board doesn’t count')
}

console.log('No such board')
{
  fresh()
  ok((await join('tok-bad')).http === 404, 'not a board id: 404')
  ok((await join('tok-gone')).http === 404 && tables.team_members.length === 3, 'a board that’s gone: 404, nothing added')
  ok(await joinBoard(null, { id: '' }, A) === null, 'no account: nothing')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
