// Runnable tests for saved "Message customers" templates
// (app/api/orders/message-templates, table order_message_templates, V446):
//
//   • save, list, update and delete, shared by the business's team
//   • a name used once per business (any case); name, message and count limits
//   • another business's templates: never listed, changed or deleted
//   • only the business's own team
//   • before V446 has run: an empty list, and saving says the update is needed
//
//   npx tsx scripts/order-message-templates.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST). Made-up business
// and messages. Exits non-zero if any check fails.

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
const MISSING = new Set()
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
  // A table whose migration hasn't run.
  if (MISSING.has(name)) return json({ code: 'PGRST205', details: null, hint: null, message: `Could not find the table 'public.${name}' in the schema cache` }, 404)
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
const OTHER_CO = '33333333-3333-4333-8333-333333333333'
let emails = []
const fresh = () => {
  seq = 0; failPost = null; MISSING.clear()
  tables = {
    companies: [{ id: CO, name: 'Reef Supply Test', owner_id: OWNER }, { id: OTHER_CO, name: 'Someone Else Test', owner_id: '44444444-4444-4444-8444-444444444444' }],
    team_members: [],
    order_message_templates: [{ id: 'theirs', company_id: OTHER_CO, title: 'Christmas delay', body: 'Not ours', created_at: '2026-12-01T00:00:00Z' }],
  }
}

const { NextRequest } = await import('next/server')
const route = await import('../app/api/orders/message-templates/route.ts')
const call = async (method, body, token = 'owner-token') => {
  const url = method === 'GET' ? `https://app.colvy.com/api/orders/message-templates?companyId=${body.companyId}` : 'https://app.colvy.com/api/orders/message-templates'
  const res = await route[method](new NextRequest(url, {
    method, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  }))
  return { ...(await res.json()), http: res.status }
}
const ours = () => tables.order_message_templates.filter(t => t.company_id === CO)

console.log('Saving and using')
{
  fresh()
  const empty = await call('GET', { companyId: CO })
  ok(empty.http === 200 && empty.ready === true && empty.templates.length === 0, 'none yet (another business’s not listed)', empty)
  const a = await call('POST', { companyId: CO, title: '  Christmas   delay ', body: "Hi {name}, your order #{order} will ship after Christmas. Sorry! {business}  ", senderName: 'Alex' })
  ok(a.http === 200 && a.template?.title === 'Christmas delay' && a.template?.body === "Hi {name}, your order #{order} will ship after Christmas. Sorry! {business}", 'saved, name and message tidied', a)
  ok(ours()[0]?.created_by === OWNER && ours()[0]?.created_by_name === 'Alex', 'who saved it is kept', ours()[0])
  ok(tables.order_message_templates.find(t => t.id === 'theirs').body === 'Not ours', 'the same name in another business is no clash, and theirs is untouched')
  await call('POST', { companyId: CO, title: 'Ready to collect', body: 'Hi {name}, #{order} is ready.' })
  const list = await call('GET', { companyId: CO })
  ok(list.templates.map(t => t.title).join('|') === 'Christmas delay|Ready to collect', 'listed in the order saved, only this business’s', list.templates)

  const dup = await call('POST', { companyId: CO, title: 'CHRISTMAS DELAY', body: 'x' })
  ok(dup.http === 409 && /already a template/.test(dup.error), 'the same name again (any case): refused', dup)
  ok((await call('POST', { companyId: CO, title: ' ', body: 'x' })).http === 400, 'no name: refused')
  ok((await call('POST', { companyId: CO, title: 'x'.repeat(61), body: 'x' })).http === 400, 'a name over 60 characters: refused')
  ok((await call('POST', { companyId: CO, title: 'Long', body: 'x'.repeat(5001) })).http === 400, 'a message over 5,000 characters: refused')
  ok((await call('POST', { companyId: CO, title: 'Empty', body: '  ' })).http === 400, 'no message: refused')
  ok(ours().length === 2, 'none of those saved')
}

console.log('Updating and deleting')
{
  fresh()
  const a = (await call('POST', { companyId: CO, title: 'Delay', body: 'Old words' })).template
  const b = (await call('POST', { companyId: CO, title: 'Ready', body: 'Ready words' })).template
  const u = await call('PATCH', { companyId: CO, id: a.id, body: 'New words' })
  ok(u.http === 200 && u.template?.body === 'New words' && u.template?.title === 'Delay', 'the message updated, the name kept', u)
  ok((await call('PATCH', { companyId: CO, id: a.id, title: 'ready' })).http === 409, 'renamed to another template’s name: refused')
  ok((await call('PATCH', { companyId: CO, id: 'theirs', body: 'Mine now' })).http === 404 && tables.order_message_templates.find(t => t.id === 'theirs').body === 'Not ours', 'another business’s: not found, not changed')
  await call('DELETE', { companyId: CO, id: 'theirs' })
  ok(tables.order_message_templates.some(t => t.id === 'theirs'), 'another business’s: not deleted')
  const d = await call('DELETE', { companyId: CO, id: b.id })
  ok(d.http === 200 && ours().map(t => t.id).join() === a.id, 'deleted', ours())
  ok((await call('PATCH', { companyId: CO, id: b.id, body: 'x' })).http === 404, 'updating a deleted one: it says so')
}

console.log('Who may, and how many')
{
  fresh()
  ok((await call('GET', { companyId: CO }, null)).http === 403, 'list, signed out: refused')
  ok((await call('POST', { companyId: CO, title: 'A', body: 'B' }, 'someone-else')).http === 403, 'save, not on the team: refused')
  tables.order_message_templates.push({ id: 'mine', company_id: CO, title: 'Mine', body: 'Mine' })
  ok((await call('PATCH', { companyId: CO, id: 'mine', body: 'x' }, 'someone-else')).http === 403 && (await call('DELETE', { companyId: CO, id: 'mine' }, null)).http === 403, 'update and delete, not on the team: refused')
  ok(tables.order_message_templates.find(t => t.id === 'mine').body === 'Mine', 'nothing changed')
  for (let i = 0; i < 49; i++) tables.order_message_templates.push({ id: `t${i}`, company_id: CO, title: `T${i}`, body: 'b' })
  const over = await call('POST', { companyId: CO, title: 'One more', body: 'b' })
  ok(over.http === 400 && /50 templates/.test(over.error), 'at 50: delete one first', over)
}

console.log('Before the database update (V446)')
{
  fresh()
  MISSING.add('order_message_templates')
  const g = await call('GET', { companyId: CO })
  ok(g.http === 200 && g.ready === false && g.templates.length === 0, 'the list is empty, the window carries on', g)
  const p = await call('POST', { companyId: CO, title: 'A', body: 'B' })
  ok(p.http === 503 && /COLVY_V446/.test(p.error), 'saving says which update is needed', p)
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
