// Runnable tests for customer details from Prexty: a customer added or changed
// there kept the same on their Colvy contact (lib/prexty-customer, events
// "customer.created" and "customer.updated" on app/api/webhooks/prexty).
//
//   npx tsx scripts/prexty-customer-details.test.mjs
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
  r = r.slice(0, limit ?? 1000)   // Supabase answers with 1,000 rows at most
  return answer(r)
}

let outside = []
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  const body = init.body ? JSON.parse(String(init.body)) : undefined
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, headers, body)
  outside.push(String(u))
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}

const CO = '11111111-1111-4111-8111-111111111111'
const OTHER = '33333333-3333-4333-8333-333333333333'
const fresh = (contacts = []) => {
  seq = 0; outside = []; fail = null
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest' }, { id: OTHER, name: 'Someone Else', slug: 'someoneelse' }],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', is_active: true }],
    contacts: contacts.map((c, i) => ({ id: `c${i + 1}`, company_id: CO, created_at: `2026-01-0${i + 1}T00:00:00Z`, ...c })),
    messages: [], conversations: [], consent_events: [], webhook_events: [],
  }
}
const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { status: res.status, ...(await res.json()) }
}
const ct = id => tables.contacts.find(c => c.id === id)
// As Prexty's CustomerDetails sends one.
const customer = (over = {}) => ({ id: 501, name: 'Alex Shopper', firstname: 'Alex', lastname: 'Shopper', email: 'alex@example.test', mobile: '0491 570 157', company_name: null, address: null, city: null, state: null, postcode: null, country_name: 'Australia', marketing: false, ...over })
const updated = (over, changed, previous = {}) => post({ event: 'customer.updated', customer: customer(over), changed, previous })

console.log('Changed in Prexty: the contact follows')
{
  fresh([{ name: 'Alex Shoper', email: 'alex@example.test', phone: '+61491570157', prexty_customer_id: 501, suburb: 'Oldtown' }])
  const r = await updated({ name: 'Alex Shopper' }, ['name'])
  ok(r.ok && r.contactId === 'c1' && ct('c1').name === 'Alex Shopper', 'a corrected name replaces the old one', ct('c1'))
  ok(ct('c1').phone === '+61491570157', 'the same mobile written another way is left', ct('c1').phone)

  const e = await updated({ email: 'alex.new@example.test' }, ['email'], { email: 'alex@example.test' })
  ok(e.contactId === 'c1' && ct('c1').email === 'alex.new@example.test' && tables.contacts.length === 1, 'a new email replaces the old one, on the same contact', ct('c1'))

  const m = await updated({ email: 'alex.new@example.test', mobile: '0491 570 158' }, ['mobile'], { mobile: '0491 570 157' })
  ok(m.contactId === 'c1' && ct('c1').phone === '0491 570 158', 'a new mobile too', ct('c1').phone)

  await updated({ email: 'alex.new@example.test', mobile: '0491 570 158', address: '12 Sample St, Unit 3', city: 'Somerton', state: 'VIC', postcode: '3062' }, ['address', 'city', 'postcode'])
  const a = ct('c1')
  ok(a.address === '12 Sample St, Unit 3' && a.city === 'Somerton' && a.suburb === 'Somerton' && a.state === 'VIC' && a.postcode === '3062' && a.country === 'Australia', 'the whole address moves', a)

  await updated({ email: 'alex.new@example.test', mobile: '0491 570 158', address: '1 New Rd', city: 'Wellington', postcode: '6011', country_name: 'New Zealand', company_name: 'Alex Pets' }, ['address', 'city', 'state', 'postcode', 'country_name', 'company_name'])
  const b = ct('c1')
  ok(b.state === null && b.country === 'New Zealand' && b.city === 'Wellington' && b.company_name === 'Alex Pets', 'no old state left over a new address; company kept too', b)
  ok(outside.length === 0 && tables.messages.length === 0, 'nobody is messaged', outside)
}

console.log('Only what was changed is replaced')
{
  fresh([{ name: 'Lex (VIP)', email: 'alex@example.test', phone: '0491 570 159', address: '9 Typed Here St', city: 'Colvytown' }])
  const r = await updated({ company_name: 'Alex Pets', address: '1 Prexty St', city: 'Somerton' }, ['company_name'])
  const c = ct('c1')
  ok(r.contactId === 'c1' && c.name === 'Lex (VIP)' && c.phone === '0491 570 159' && c.address === '9 Typed Here St' && c.city === 'Colvytown', 'what the team typed here stays', c)
  ok(c.company_name === 'Alex Pets' && c.prexty_customer_id === 501, 'the change is made, and the contact linked', c)
  await updated({ name: null, firstname: null, lastname: null, email: null, address: null, city: null }, ['name', 'email', 'address', 'city'], { email: 'alex@example.test' })
  ok(ct('c1').name === 'Lex (VIP)' && ct('c1').email === 'alex@example.test' && ct('c1').address === '9 Typed Here St', 'a detail emptied in Prexty is not emptied here', ct('c1'))
  const none = await updated({ company_name: 'Alex Pets' }, ['company_name'])
  ok(none.ok && none.updated.length === 0, 'nothing to change: nothing written', none)
}

console.log('Added in Prexty')
{
  fresh([{ name: '0491570157', email: null, phone: '0491570157' }])
  const r = await post({ event: 'customer.created', customer: customer({ city: 'Somerton' }), changed: [], previous: {} })
  ok(r.contactId === 'c1' && r.created === false && ct('c1').name === 'Alex Shopper' && ct('c1').email === 'alex@example.test' && ct('c1').suburb === 'Somerton', 'a contact known by number only gets their name, email and suburb', ct('c1'))

  fresh()
  const n = await post({ event: 'customer.created', customer: customer({ address: '12 Sample St', city: 'Somerton', state: 'VIC', postcode: '3062' }), changed: [], previous: {} })
  const c = ct(n.contactId)
  ok(n.created && c.company_id === CO && c.name === 'Alex Shopper' && c.address === '12 Sample St' && c.city === 'Somerton' && c.source === 'prexty' && c.prexty_customer_id === 501, 'a new customer is a new contact, with their address', c)
  ok(c.subscribed_to_marketing === false && c.consent_basis === null && tables.consent_events.length === 0, 'not subscribed to offers unless they asked', c)
  const again = await post({ event: 'customer.created', customer: customer(), changed: [], previous: {} })
  ok(again.contactId === n.contactId && tables.contacts.length === 1, 'sent twice: still one contact', tables.contacts.length)

  fresh()
  const o = await post({ event: 'customer.created', customer: customer({ marketing: true }), changed: [], previous: {} })
  ok(ct(o.contactId).subscribed_to_marketing === true && ct(o.contactId).consent_basis === 'express' && tables.consent_events.length === 1, 'opted in to offers in Prexty: subscribed, and recorded', ct(o.contactId))

  fresh([{ name: 'Alex', email: 'alex@example.test', phone: null, subscribed_to_marketing: false, consent_basis: 'none' }])
  await updated({ marketing: true }, ['name'])
  ok(ct('c1').subscribed_to_marketing === false && ct('c1').consent_basis === 'none', 'an unsubscribed contact stays unsubscribed', ct('c1'))
}

console.log('The right contact')
{
  // More contacts than the database answers with at once (1,000).
  fresh()
  for (let i = 0; i < 1200; i++) tables.contacts.push({ id: `n${i}`, company_id: CO, name: `P${i}`, email: `p${i}@example.test`, phone: `0355500${String(i).padStart(4, '0')}` })
  tables.contacts.push({ id: 'far', company_id: CO, name: 'Alex', email: null, phone: '+61 491 570 157' })
  const r = await updated({ email: null }, ['name'])
  ok(r.contactId === 'far' && ct('far').name === 'Alex Shopper', 'found by mobile however it is written, past the first 1,000 contacts', r)

  fresh([
    { name: 'Alex Shoper', email: 'alex@example.test', prexty_customer_id: 501 },
    { name: 'Alex Shoper', email: null, phone: '0491570157', prexty_customer_id: 501 },
  ])
  await updated({}, ['name'])
  ok(tables.contacts.every(c => c.name === 'Alex Shopper') && tables.contacts.length === 2, 'both their email and their text contact are renamed', tables.contacts)

  fresh([
    { name: 'Alex Shopper', email: 'old@example.test', prexty_customer_id: 501 },
    { name: 'Web chat', email: 'alex@example.test' },
  ])
  await updated({}, ['email'], { email: 'old@example.test' })
  ok(ct('c1').email === 'alex@example.test' && ct('c2').name === 'Web chat', 'the linked contact is changed, not another with the new email', tables.contacts)
  ok(ct('c1').identity_group_id && ct('c1').identity_group_id === ct('c2').identity_group_id, 'and the two are shown as one person', tables.contacts)

  fresh([{ name: 'Robin Shopper', email: 'robin@example.test', phone: '0491 570 157', prexty_customer_id: 400 }])
  const s = await updated({}, ['name'])
  ok(ct('c1').name === 'Robin Shopper' && ct('c1').prexty_customer_id === 400 && s.created && tables.contacts.length === 2, 'a mobile shared with another Prexty customer does not rename them', tables.contacts)
  const noEmail = await updated({ id: 502, email: null, name: 'Third Person' }, ['name'])
  ok(noEmail.contactId !== 'c1' && ct('c1').name === 'Robin Shopper', 'nor without an email', noEmail)

  fresh()
  tables.contacts.push({ id: 'x1', company_id: OTHER, name: 'Elsewhere', email: 'alex@example.test', phone: '0491570157', prexty_customer_id: 501 })
  const w = await updated({}, ['name'])
  ok(ct('x1').name === 'Elsewhere' && w.created && ct(w.contactId).company_id === CO, 'another workspace is never touched', tables.contacts)

  fresh([{ name: 'Percent', email: 'a@example.test' }])
  const wild = await updated({ email: '%@example.test', mobile: null }, ['name'])
  ok(ct('c1').name === 'Percent' && wild.contactId !== 'c1', 'a % in the email is not a wildcard', wild)
}

console.log('Older Prexty, errors and access')
{
  fresh([{ name: 'Alex Typed', email: 'alex@example.test', phone: null }])
  const r = await post({ event: 'customer.updated', customer: customer({ city: 'Somerton' }) })
  ok(r.ok && ct('c1').name === 'Alex Typed' && ct('c1').phone === '0491 570 157' && ct('c1').suburb === 'Somerton', 'without a list of changes only blanks are filled', ct('c1'))

  const none = await post({ event: 'customer.updated', customer: customer({ email: null, mobile: null }), changed: ['name'] })
  ok(none.status === 200 && none.handled === false, 'no email or mobile: nothing to match on', none)

  fresh([{ name: 'Alex', email: 'alex@example.test' }])
  fail = (m, t) => (m === 'PATCH' && t === 'contacts' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null)
  const down = await updated({}, ['name'])
  ok(down.status === 503 && down.ok === false, 'could not be saved: Prexty is asked to send it again', down)
  fail = null
  const later = await updated({}, ['name'])
  ok(later.status === 200 && ct('c1').name === 'Alex Shopper', 'and it is saved then', ct('c1'))

  fresh([{ name: 'Alex', email: 'alex@example.test' }])
  fail = (m, t, b) => (m === 'PATCH' && t === 'contacts' && b && 'suburb' in b ? { code: 'PGRST204', message: "Could not find the 'suburb' column of 'contacts' in the schema cache" } : null)
  const old = await updated({ city: 'Somerton' }, ['name', 'city'])
  ok(old.status === 200 && ct('c1').name === 'Alex Shopper' && ct('c1').city === 'Somerton', 'a column the database lacks does not lose the rest', ct('c1'))
  fail = null

  const bad = await post({ event: 'customer.updated', customer: customer({ name: 'Nope' }), changed: ['name'] }, 'wrong-token')
  ok(bad.status === 401 && ct('c1').name === 'Alex Shopper', 'unrecognised token refused', bad)
  const logged = JSON.stringify(tables.webhook_events)
  ok(!/example\.test|570|Alex/.test(logged), 'the delivery log holds no personal details', logged)
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1) }
console.log('\nAll passed')
process.exit(0)
