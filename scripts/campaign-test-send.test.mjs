// Runnable tests for "Send a test" on an SMS campaign (POST
// /api/campaigns/test-send): it texts the message on the campaign page, saved
// or not. It used to read only the saved one, so a message just typed was
// refused ("Write a message before sending a test") or, worse, an older saved
// wording was texted while the page showed the new one.
//
//   npx tsx scripts/campaign-test-send.test.mjs
//
// Zero-dependency: stubs answer the database (PostgREST), Auth and the SMS
// route, so nothing is texted. Made-up business and people; numbers in ACMA's
// fiction ranges. Exits non-zero if any check fails.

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

let texts = []
const reply = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const headers = new Headers(init.headers || {})
  const body = init.body ? JSON.parse(String(init.body)) : undefined
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, String(init.method || 'GET').toUpperCase(), headers, body)
  if (u.hostname === '127.0.0.1' && u.pathname === '/auth/v1/user') return headers.get('authorization') === 'Bearer owner-token' ? reply({ id: OWNER, aud: 'authenticated', email: 'owner@example.test' }) : reply({ message: 'invalid JWT' }, 401)
  if (u.pathname === '/api/telnyx/sms/send') { texts.push(body); return reply({ ok: true }) }
  return reply({})
}

const CO = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-222222222222'
const CAMPAIGN = '44444444-4444-4444-8444-444444444444'
const [SAM, STOPPED] = ['0491570156', '0491570157']
const fresh = (campaign = {}) => {
  seq = 0; texts = []; fail = null
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER, plan: 'enterprise' }],
    campaigns: [{ id: CAMPAIGN, company_id: CO, name: 'New arrivals', channel: 'sms', status: 'draft', message: null, attachments: [], ...campaign }],
    contacts: [
      { id: 'c-sam', company_id: CO, name: 'Sam Tester', phone: '+61491570156' },
      { id: 'c-stop', company_id: CO, name: 'Pat Tester', phone: '+61491570157', unsubscribed_at: '2026-01-01T00:00:00Z' },
    ],
    team_members: [], messages: [], conversations: [], company_entitlements: [],
  }
}
const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/campaigns/test-send/route.ts')
const send = async (body, token = 'owner-token') => {
  const res = await POST(new NextRequest('https://app.colvy.com/api/campaigns/test-send', { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ companyId: CO, campaignId: CAMPAIGN, to: [SAM], ...body }) }))
  return { ...(await res.json()), http: res.status }
}

console.log('A message typed but not saved')
{
  fresh()
  const r = await send({ message: 'Hi {{first_name}}, new fish are here! {{short_link}}\n\nReply STOP to opt out', attachments: [{ kind: 'external', label: 'New fish', url: 'https://shop.example.test/fish' }] })
  ok(r.http === 200 && r.ok && texts.length === 1, 'is texted, not refused', r)
  ok(texts[0]?.text === '[TEST] Hi Sam, new fish are here! https://shop.example.test/fish\n\nReply STOP to opt out', 'as it reads on the page, with their name and the page’s link', texts[0])
  ok(tables.campaigns[0].message === null && tables.campaigns[0].attachments.length === 0, 'and the campaign itself isn’t changed', tables.campaigns[0])
}

console.log('A message changed since it was saved')
{
  fresh({ message: 'Old wording {{coupon_code}}', attachments: [{ kind: 'coupon', code: 'old5' }] })
  await send({ message: 'New wording {{coupon_code}}', attachments: [{ kind: 'coupon', code: 'new10' }] })
  ok(texts[0]?.text === '[TEST] New wording NEW10', 'the new wording and offer go, not the saved ones', texts[0])
  await send({ message: 'No offer now {{coupon_code}}', attachments: [] })
  ok(texts[1]?.text === '[TEST] No offer now SAMPLE', 'an offer taken off the page isn’t sent', texts[1])
}

console.log('Without the page’s message (a tab open from before this)')
{
  fresh({ message: 'Saved wording', attachments: null })
  await send({})
  ok(texts[0]?.text === '[TEST] Saved wording', 'the saved one goes', texts[0])
}

console.log('Nothing to send')
{
  fresh()
  const none = await send({})
  ok(none.http === 400 && /Write a message/.test(none.error) && !texts.length, 'no message anywhere: says to write one', none)
  fresh({ message: 'Saved wording' })
  const cleared = await send({ message: '   ' })
  ok(cleared.http === 400 && !texts.length, 'cleared on the page: the old saved one isn’t sent instead', cleared)
}

console.log('The checks still apply')
{
  fresh()
  const stop = await send({ to: [SAM, STOPPED], message: 'Hello' })
  ok(texts.length === 1 && stop.results.find(x => !x.ok)?.error.includes('STOP'), 'a number that replied STOP isn’t texted', stop)
  ok((await send({ message: 'Hello' }, null)).http === 403 && texts.length === 1, 'signed out: refused')
  ok((await send({ message: 'Hello', attachments: [null, 'x', 5] })).http === 200, 'odd attachments don’t break it')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
