// Runnable tests for a bulk message from Prexty's Customers list: the customers
// listed there become a draft campaign's audience (lib/prexty-campaign, event
// "campaign.audience" on app/api/webhooks/prexty).
//
//   npx tsx scripts/prexty-campaign.test.mjs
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
    messages: [], conversations: [], consent_events: [], webhook_events: [], campaigns: [], email_suppressions: [], orders: [], prexty_receipts: [],
  }
}
const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { status: res.status, ...(await res.json()) }
}
const ct = id => tables.contacts.find(c => c.id === id)

const yes = { subscribed_to_marketing: true, consent_basis: 'express' }
const send = (customers, over = {}, t) => post({ event: 'campaign.audience', name: 'Bought Marine fish', channel: 'sms', by: 'Sam Staff', customers, ...over }, t)
const picked = () => tables.campaigns[0]?.audience_filter?.contactIds

console.log('A draft with the customers picked')
{
  fresh([
    { name: 'Alex Shopper', email: 'alex@example.test', phone: '0491 570 157', prexty_customer_id: 501, ...yes },
    { name: 'Billie', email: 'Billie@Example.test', phone: '+61491570158', ...yes },
    { name: 'Casey', email: null, phone: '0491570159', ...yes },
    { name: 'Not listed', email: 'other@example.test', phone: '0491570110', ...yes },
  ])
  const r = await send([
    [501, 'Alex Shopper', 'alex.moved@example.test', '0491 570 157', false],
    [502, 'Billie Buyer', 'billie@example.test', '0491 570 158', false],
    [503, 'Casey Client', null, '0491 570 159', false],
  ])
  const c = tables.campaigns[0]
  ok(r.status === 200 && r.ok && r.recipients === 3 && r.campaign.id === c.id, 'answers with the draft and how many it reaches', r)
  ok(r.campaign.url === `https://petsupplytest.colvy.com/admin/campaigns/${c.id}?step=3`, 'and where to write the message', r.campaign?.url)
  ok(c.status === 'draft' && c.channel === 'sms' && c.name === 'Bought Marine fish' && c.created_by === 'Sam Staff' && c.company_id === CO, 'a draft text, named as the list was filtered', c)
  ok(c.audience_type === 'manual' && c.audience_filter.type === 'manual' && picked().join() === 'c1,c2,c3', 'found by Prexty link, email, then mobile', picked())
  ok(c.audience_count === 3 && c.excluded_count === 0, 'with its counts saved')
  ok(tables.contacts.length === 4 && ct('c1').email === 'alex@example.test' && ct('c2').name === 'Billie', 'contacts are left as they are')
  ok(outside.length === 0 && tables.messages.length === 0, 'nobody is messaged', outside)
  const log = tables.webhook_events.map(e => JSON.stringify(e)).join()
  ok(log.includes('campaign.audience') && !/example\.test|0491|Shopper/.test(log), 'the log keeps counts only', log)
}

console.log('Consent stays Colvy’s')
{
  fresh([
    { name: 'Asked', email: 'a@example.test', phone: '0491570156', ...yes },
    { name: 'Stopped', email: 'b@example.test', phone: '0491570157', ...yes, unsubscribed_at: '2026-02-01T00:00:00Z' },
    { name: 'Never asked', email: 'c@example.test', phone: '0491570158', subscribed_to_marketing: false },
    { name: 'Blocked', email: 'd@example.test', phone: '0491570159', ...yes, is_blocked: true },
  ])
  const r = await send([[1, 'A', 'a@example.test', null, false], [2, 'B', 'b@example.test', null, true], [3, 'C', 'c@example.test', null, true], [4, 'D', 'd@example.test', null, true]])
  ok(r.recipients === 1 && r.excluded === 3 && tables.campaigns[0].excluded_count === 3, 'a yes in Prexty never undoes a no in Colvy', r)
  ok(ct('c2').unsubscribed_at && ct('c3').subscribed_to_marketing === false, 'and their choice is untouched')
}

console.log('Customers who aren’t in Colvy')
{
  fresh([])
  const r = await send([
    [601, 'Said Yes', 'yes@example.test', '0491 570 156', true],
    [602, 'Not Asked', 'no@example.test', '0491 570 157', false],
    [603, 'No Mobile', 'mail@example.test', null, true],
    [604, 'Landline', 'land@example.test', '03 5550 0123', true],
    [605, 'Same Mobile', null, '+61 491 570 158', 1],
    [606, 'Same Mobile Too', null, '0491570158', true],
  ])
  ok(r.recipients === 2 && r.added === 2 && r.left_out === 3 && tables.contacts.length === 2, 'only those who asked for offers and can be texted are added', r)
  const c = tables.contacts[0]
  ok(c.name === 'Said Yes' && c.prexty_customer_id === 601 && c.subscribed_to_marketing === true && c.consent_basis === 'express' && c.consent_source === 'opted in to marketing in Prexty', 'with their consent and where it came from', c)
  ok(tables.consent_events.length === 2 && tables.consent_events[0].action === 'subscribed', 'and it is on record')
  const again = await send([[601, 'Said Yes', 'yes@example.test', '0491 570 156', true]])
  ok(again.added === 0 && tables.contacts.length === 2, 'a second message adds nobody twice', again)

  fresh([])
  const mail = await send([[603, 'No Mobile', 'mail@example.test', null, true], [605, 'No Email', null, '0491570158', true]], { channel: 'email' })
  ok(mail.recipients === 1 && tables.contacts.length === 1 && tables.campaigns[0].channel === 'email' && tables.campaigns[0].quiet_hours === false, 'an email campaign adds those with an email', mail)
}

console.log('Blanks filled, shared mobiles, several contacts')
{
  fresh([
    { name: 'Dana', email: 'dana@example.test', phone: null, ...yes },
    { name: 'Eli', email: null, phone: '0491570157', prexty_customer_id: 900, ...yes },
    { name: 'Fran on chat', email: null, phone: null, prexty_customer_id: 703, ...yes },
    { name: 'Fran', email: 'fran@example.test', phone: '0491570158', prexty_customer_id: 703, ...yes },
  ])
  const r = await send([[701, 'Dana', 'dana@example.test', '0491 570 156', false], [702, 'Housemate', null, '0491 570 157', true], [703, 'Fran', 'fran@example.test', '0491 570 158', false]])
  ok(ct('c1').phone === '0491 570 156' && ct('c1').prexty_customer_id === 701, 'a mobile Colvy didn’t have is filled in', ct('c1'))
  ok(!picked().includes('c2') && r.left_out === 1, 'someone else’s contact isn’t used for a shared mobile', picked())
  ok(ct('c3').phone === null && r.recipients === 2, 'a person with two contacts is texted once', r)
}

console.log('Nobody to send to')
{
  fresh([{ name: 'Off', email: 'off@example.test', phone: '0491570156', subscribed_to_marketing: false }])
  const none = await send([[1, 'Off', 'off@example.test', null, true]])
  ok(none.ok && none.campaign === null && /can be texted/.test(none.error) && !tables.campaigns.length, 'no empty draft is left behind', none)
  const strangers = await send([[2, 'New', 'new@example.test', null, false]])
  ok(strangers.campaign === null && /yes to offers/.test(strangers.error) && tables.contacts.length === 1, 'and nobody is added', strangers)
  ok((await send([[3, 'Blank', '', '', true]])).error && (await send([])).error && (await send('x')).error, 'nor for an empty list')
  const many = await send(Array.from({ length: 20001 }, (_, i) => [i, 'x', null, null, false]))
  ok(many.campaign === null && /20,000/.test(many.error), 'over 20,000 is refused', many)
}

console.log('A big list, and trouble')
{
  fresh(Array.from({ length: 2600 }, (_, i) => ({ id: `k${String(i).padStart(5, '0')}`, name: `C${i}`, email: `c${i}@example.test`, phone: null, ...yes })))
  const r = await send(Array.from({ length: 2600 }, (_, i) => [i + 1, `C${i}`, `c${i}@example.test`, null, true]), { channel: 'email' })
  ok(r.recipients === 2600 && r.added === 0 && tables.contacts.length === 2600, 'every page of contacts is read', r)

  let pages = 0
  fail = (m, t) => (m === 'GET' && t === 'contacts' && ++pages === 2 ? { code: 'X', message: 'timeout' } : null)
  const broke = await send([[2500, 'C2499', 'c2499@example.test', null, true]], { channel: 'email' })
  ok(broke.status === 200 && broke.campaign === null && broke.error && tables.contacts.length === 2600 && tables.campaigns.length === 1, 'a page that can’t be read adds nobody and makes no draft', broke)

  fresh([])
  fail = (m, t, b) => (m === 'POST' && t === 'contacts' && b.some(x => 'consent_source' in x) ? { code: 'PGRST204', message: "Could not find the 'consent_source' column of 'contacts' in the schema cache" } : null)
  const older = await send([[1, 'Yes', 'yes@example.test', '0491570156', true]])
  ok(older.added === 1 && older.recipients === 1, 'an older database still works', older)
}

console.log('Only its own business')
{
  fresh([{ name: 'Theirs', email: 'alex@example.test', phone: '0491570157', company_id: OTHER, prexty_customer_id: 501, ...yes }])
  const r = await send([[501, 'Alex', 'alex@example.test', '0491570157', false]])
  ok(r.campaign === null && ct('c1').company_id === OTHER, 'another business’s contact is never picked', r)
  ok((await send([[501, 'Alex', 'alex@example.test', null, true]], {}, 'wrong')).status === 401, 'an unknown connection is refused')
}

console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
