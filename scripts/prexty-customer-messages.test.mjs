// Runnable tests for Prexty's order panel reading a customer's latest Colvy
// messages (lib/prexty-messages, event "customer.messages" on
// app/api/webhooks/prexty).
//
//   npx tsx scripts/prexty-customer-messages.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST). Made-up business
// and customers; numbers in ACMA's fiction ranges. Exits non-zero on failure.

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

let reads = []
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  const body = init.body ? JSON.parse(String(init.body)) : undefined
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) { if (method !== 'GET') reads.push(method + ' ' + u.pathname); return rest(u, method, headers, body) }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}

const CO = '11111111-1111-4111-8111-111111111111'
const OTHER = '33333333-3333-4333-8333-333333333333'
const at = m => new Date(Date.UTC(2026, 11, 16, 1, m)).toISOString()
const fresh = () => {
  seq = 0; reads = []
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest' }, { id: OTHER, name: 'Someone Else', slug: 'someoneelse' }],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', is_active: true }],
    contacts: [
      { id: 'c1', company_id: CO, name: 'Sam Example', email: 'sam@example.test', phone: '0491 570 156' },
      { id: 'c2', company_id: CO, name: 'Alex Phone', email: null, phone: '+61491570157' },
      { id: 'c9', company_id: OTHER, name: 'Sam Elsewhere', email: 'sam@example.test', phone: '0491 570 156' },
    ],
    conversations: [
      { id: 'v1', company_id: CO, contact_id: 'c1', channel: 'sms' },
      { id: 'v2', company_id: CO, contact_id: 'c1', channel: 'email' },
      { id: 'v3', company_id: CO, contact_id: 'c2', channel: 'whatsapp' },
      { id: 'v9', company_id: OTHER, contact_id: 'c9', channel: 'sms' },
    ],
    messages: [
      { id: 'm1', conversation_id: 'v1', sender_type: 'visitor', content: 'Is the 60cm tank in stock?', created_at: at(1) },
      { id: 'm2', conversation_id: 'v1', sender_type: 'agent', sender_name: 'Jo', content: 'Yes, two at Somerton.', created_at: at(2) },
      { id: 'm3', conversation_id: 'v1', sender_type: 'agent', sender_name: 'Jo', content: 'Customer is a regular, be nice', is_internal: true, created_at: at(3) },
      { id: 'm4', conversation_id: 'v1', sender_type: 'system', content: 'Order #R100 paid', created_at: at(4) },
      { id: 'm5', conversation_id: 'v2', sender_type: 'visitor', content: '<p>Thanks!<br>See you&nbsp;soon</p>\n\nOn Tue, 15 Dec Pet Supply wrote:\n> old text', created_at: at(5) },
      { id: 'm6', conversation_id: 'v2', sender_type: 'visitor', content: '', attachments: [{ url: 'x' }], created_at: at(6) },
      { id: 'm7', conversation_id: 'v3', sender_type: 'visitor', content: 'Phone only customer here', created_at: at(7) },
      { id: 'm9', conversation_id: 'v9', sender_type: 'visitor', content: 'Other workspace secret', created_at: at(9) },
    ],
  }
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const { plainText } = await import('../lib/prexty-messages.ts')
const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { status: res.status, ...(await res.json()) }
}

console.log('Latest messages by email')
{
  fresh()
  const r = await post({ event: 'customer.messages', email: 'SAM@example.test', phone: '0491570156' })
  ok(r.ok && r.found && r.name === 'Sam Example', 'finds the customer by email, ignoring case', r)
  const texts = r.messages.map(m => m.text)
  ok(JSON.stringify(texts) === JSON.stringify(['[Attachment]', 'Thanks! See you soon', 'Yes, two at Somerton.', 'Is the 60cm tank in stock?']), 'newest first; HTML and quoted reply stripped; attachment-only line labelled', texts)
  ok(!texts.some(t => /regular|Order #R100|Other workspace/.test(t)), 'no internal notes, system lines or other workspaces', texts)
  ok(r.messages[2].from === 'team' && r.messages[2].name === 'Jo' && r.messages[3].from === 'customer' && r.messages[1].channel === 'email', 'who said it, and on which channel', r.messages)
  ok(reads.length === 0, 'read-only: nothing written', reads)
}

console.log('Limit, phone fallback, unknown customer, auth')
{
  fresh()
  const two = await post({ event: 'customer.messages', email: 'sam@example.test', limit: 2 })
  ok(two.messages.length === 2, 'limit is kept', two.messages.length)
  const big = await post({ event: 'customer.messages', email: 'sam@example.test', limit: 500 })
  ok(big.messages.length === 4, 'limit is capped and never over-reads', big.messages.length)
  const phone = await post({ event: 'customer.messages', mobile: '0491 570 157' })
  ok(phone.found && phone.messages[0]?.text === 'Phone only customer here', 'found by the last 9 digits of the mobile', phone)
  const none = await post({ event: 'customer.messages', email: 'nobody@example.test' })
  ok(none.ok && none.found === false && none.messages.length === 0, 'unknown customer: found false, nothing created', none)
  ok(tables.contacts.length === 3 && reads.length === 0, 'no contact created', tables.contacts.length)
  const empty = await post({ event: 'customer.messages' })
  ok(empty.found === false, 'no email or mobile: nothing looked up', empty)
  const bad = await post({ event: 'customer.messages', email: 'sam@example.test' }, 'wrong-token')
  ok(bad.status === 401 && !bad.messages, 'unrecognised token refused', bad)
  const wild = await post({ event: 'customer.messages', email: '%@example.test' })
  ok(wild.found === false, 'a % in the email is not a wildcard', wild)
}

console.log('plainText')
{
  ok(plainText('a'.repeat(400)).length === 280, 'long text cut to 280', plainText('a'.repeat(400)).length)
  ok(plainText('', [1, 2]) === '[2 attachments]', 'several attachments')
  ok(plainText('<style>x{}</style>Hi <b>there</b>') === 'Hi there', 'tags and styles removed')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
