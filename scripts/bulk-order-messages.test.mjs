// Runnable tests for "Message customers" on the Orders page
// (POST /api/orders/message, lib/order-bulk-message):
//
//   • one message per customer: two orders of one customer are named together
//     ("#1150 and #1164"), {name}, {total}, {business} filled in
//   • the preview says who is texted, who is emailed and who can't be reached
//     (no mobile or email, replied STOP), and sends nothing
//   • the send: texts and emails go out, each lands in the customer's
//     conversation (a new one when they have none) with a line in each
//     order's history; nobody it couldn't reach gets a thread or a line
//   • the same batch again sends nobody a second copy; one that failed is
//     tried again and its thread row brought up to date
//   • at night a text is held for 9am (and the thread gets the order's number),
//     a customer with an email is emailed instead
//   • {items}: what each customer is waiting on, from the Out of Stock List
//   • a long message (up to 5,000 characters): too long for a text (1,600), so
//     customers with an email get it by email, the rest can't be reached
//   • only the business's own staff, only its own orders, at most 200
//
//   npx tsx scripts/bulk-order-messages.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST), the text route and
// the email route. Made-up business, customers and orders; numbers in ACMA's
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
    return new Response(JSON.stringify(a), { status: a.optedOut ? 409 : a.ok === false ? 502 : 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}

const CO = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-222222222222'
const OTHER_CO = '33333333-3333-4333-8333-333333333333'
let emails = []

// A time zone where it is now `hour` o'clock, so sending hours come out the same whenever this runs.
const zoneAt = hour => {
  let off = hour - new Date().getUTCHours()
  if (off < -12) off += 24
  if (off > 14) off -= 24
  return off === 0 ? 'Etc/GMT' : off > 0 ? `Etc/GMT-${off}` : `Etc/GMT+${-off}`
}

const fresh = (hour = 12) => {
  seq = 0; sends = []; emails = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  tables = {
    companies: [
      { id: CO, name: 'Reef Supply Test', owner_id: OWNER, booking_settings: { timezone: zoneAt(hour) } },
      { id: OTHER_CO, name: 'Someone Else Test', owner_id: '44444444-4444-4444-8444-444444444444' },
    ],
    // The business's texting number (02 5550 1234).
    telnyx_integrations: [{ company_id: CO, api_key: 'test-key-not-real', phone_number: '+61255501234' }],
    contacts: [
      { id: 'ct-jo', company_id: CO, name: 'Jo Citizen', phone: '+61491570156' },
      { id: 'ct-sam', company_id: CO, name: 'Sam Example', phone: '+61491570157', email: 'sam@example.test' },
      { id: 'ct-lee', company_id: CO, name: 'Lee Stopped', phone: '+61491570158', unsubscribed_at: '2026-11-01T00:00:00Z' },
    ],
    conversations: [
      { id: 'conv-jo', company_id: CO, contact_id: 'ct-jo', channel: 'sms', sms_number: '+61491570156', status: 'open', last_message_at: '2026-12-01T00:00:00Z' },
    ],
    messages: [], order_events: [], scheduled_messages: [], team_members: [], notifications: [],
    orders: [
      { id: 'o1', company_id: CO, order_number: '1150', customer_name: 'Jo Citizen', customer_phone: '0491 570 156', contact_id: 'ct-jo', conversation_id: 'conv-jo', total: 40, status: 'processing' },
      { id: 'o2', company_id: CO, order_number: '1164', customer_name: 'Jo Citizen', customer_phone: '0491 570 156', contact_id: 'ct-jo', conversation_id: null, total: 25.5, status: 'processing' },
      { id: 'o3', company_id: CO, order_number: '1170', customer_name: 'Sam Example', customer_email: 'Sam@Example.test', customer_phone: '0491 570 157', contact_id: 'ct-sam', conversation_id: null, total: 12, status: 'completed' },
      { id: 'o4', company_id: CO, order_number: '1180', customer_name: 'Walk-in', contact_id: null, conversation_id: null, total: 9, status: 'completed' },
      { id: 'o5', company_id: CO, order_number: '1190', customer_name: 'Lee Stopped', customer_phone: '0491 570 158', contact_id: 'ct-lee', conversation_id: null, total: 30, status: 'processing' },
      { id: 'ox', company_id: OTHER_CO, order_number: '9001', customer_name: 'Not Ours', customer_phone: '0491 570 159', total: 5, status: 'processing' },
    ],
  }
}

const { groupOrders, renderBulkText } = await import('../lib/order-bulk-message.ts')
const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/orders/message/route.ts')
const call = async (body, token = 'owner-token') => {
  const res = await POST(new NextRequest('https://app.colvy.com/api/orders/message', {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  }))
  return { ...(await res.json()), http: res.status }
}
const ALL = ['o1', 'o2', 'o3', 'o4', 'o5', 'ox']
const TEXT = 'Hi {name}, your order #{order} ({total}) is running late. Sorry! {business}'
const byName = (list, n) => list.find(r => r.name === n)

console.log('Writing the message')
{
  const o = (id, over = {}) => ({ id, order_number: id, customer_name: null, customer_email: null, customer_phone: null, contact_id: null, conversation_id: null, total: 10, currency: 'AUD', status: 'processing', tracking_number: null, ...over })
  const g = groupOrders([
    o('a', { order_number: '#1150', customer_name: 'Jo Citizen', contact_id: 'c1', total: 40 }),
    o('b', { order_number: '1164', contact_id: 'c1', total: 25.5, tracking_number: 'TRK1' }),
    o('c', { customer_email: 'Sam@Example.test' }), o('d', { customer_email: 'sam@example.test' }),
    o('e', { customer_phone: '0491 570 156' }), o('f', { customer_phone: '+61491570156' }),
    o('g', { customer_name: 'Walk-in Customer' }), o('h'),
  ])
  ok(g.length === 5, 'one per customer: by contact, by email (any case), by mobile (any format); none merged without one', g.map(x => x.orders.map(y => y.id).join('+')))
  const jo = g[0]
  ok(renderBulkText(TEXT, jo, 'Reef Supply Test') === 'Hi Jo, your order #1150 and #1164 ($65.50) is running late. Sorry! Reef Supply Test', 'both orders named once, first name, the two totals added, the business', renderBulkText(TEXT, jo, 'Reef Supply Test'))
  ok(renderBulkText('{order} / {full_name} / {tracking} / {status}', jo, 'X') === '1150 and 1164 / Jo Citizen / TRK1 / processing', '{order} without the #, {full_name}, {tracking}, {status}', renderBulkText('{order} / {full_name} / {tracking} / {status}', jo, 'X'))
  const walkIn = g.find(x => x.orders[0].id === 'g')
  ok(renderBulkText('Hi {name}, {full_name}', walkIn, 'X') === 'Hi there, there', 'a walk-in is "there", not "Walk-in"', renderBulkText('Hi {name}, {full_name}', walkIn, 'X'))
  const three = groupOrders([o('1', { contact_id: 'z' }), o('2', { contact_id: 'z' }), o('3', { contact_id: 'z' })])[0]
  ok(renderBulkText('#{order}', three, 'X') === '#1, #2 and #3', 'three orders: "#1, #2 and #3"', renderBulkText('#{order}', three, 'X'))
}

console.log('The preview')
{
  fresh()
  const r = await call({ companyId: CO, orderIds: ALL, text: TEXT, channel: 'auto', preview: true })
  ok(r.http === 200, 'answers', r)
  ok(r.counts?.customers === 4 && r.counts?.orders === 5, "4 customers for the business's 5 orders (the other business's order left out)", r.counts)
  ok(r.counts?.sms === 1 && r.counts?.email === 1 && r.counts?.skipped === 2, '1 by text, 1 by email, 2 can’t be reached', r.counts)
  const jo = byName(r.recipients || [], 'Jo Citizen'), sam = byName(r.recipients || [], 'Sam Example')
  ok(jo?.channel === 'sms' && jo?.text === 'Hi Jo, your order #1150 and #1164 ($65.50) is running late. Sorry! Reef Supply Test', 'Jo (mobile only): one text naming both orders', jo)
  ok(sam?.channel === 'email', 'Sam (mobile and email, never messaged): by email, as order updates go', sam)
  ok(byName(r.recipients || [], 'Walk-in')?.channel === 'none', 'the walk-in with no details: can’t be reached', byName(r.recipients || [], 'Walk-in'))
  ok(byName(r.recipients || [], 'Lee Stopped')?.channel === 'none', 'Lee replied STOP and has no email: can’t be reached', byName(r.recipients || [], 'Lee Stopped'))
  ok(r.segments === 1, 'the SMS parts it would use', r.segments)
  ok(!sends.length && !emails.length && !tables.messages.length && !tables.order_events.length && tables.conversations.length === 1, 'nothing sent, nothing written')

  const textOnly = await call({ companyId: CO, orderIds: ['o3'], text: TEXT, channel: 'sms', preview: true })
  ok(textOnly.recipients?.[0]?.channel === 'sms', '"Text where possible": Sam is texted', textOnly.recipients)
}

console.log('Who may, and how much')
{
  fresh()
  ok((await call({ companyId: CO, orderIds: ['o1'], text: TEXT, preview: true }, null)).http === 403, 'signed out: refused')
  ok((await call({ companyId: CO, orderIds: ['o1'], text: TEXT, preview: true }, 'someone-else')).http === 403, 'someone who isn’t on the team: refused')
  ok((await call({ companyId: CO, orderIds: Array.from({ length: 201 }, (_, i) => `id${i}`), text: TEXT, preview: true })).http === 400, 'more than 200 orders: refused')
  ok((await call({ companyId: CO, orderIds: ['o1'], text: '   ' })).http === 400, 'no message: refused')
  ok((await call({ companyId: CO, orderIds: ['o1'], text: 'x'.repeat(5001), preview: true })).http === 400, 'over 5,000 characters: refused')
  ok((await call({ companyId: CO, orderIds: ['o1'], text: TEXT })).http === 400, 'a send without a batch id: refused')
  ok(!sends.length && !emails.length && !tables.messages.length, 'nothing sent by any of them')
}

console.log('Sending')
{
  fresh()
  const r = await call({ companyId: CO, orderIds: ALL, text: TEXT, channel: 'auto', batchId: 'batch-0001-test', senderName: 'Alex' })
  ok(r.http === 200, 'answers', r)
  const res = r.results || []
  ok(byName(res, 'Jo Citizen')?.status === 'sent' && byName(res, 'Jo Citizen')?.channel === 'sms', 'Jo: texted', byName(res, 'Jo Citizen'))
  ok(byName(res, 'Sam Example')?.status === 'sent' && byName(res, 'Sam Example')?.channel === 'email', 'Sam: emailed', byName(res, 'Sam Example'))
  ok(byName(res, 'Walk-in')?.status === 'skipped' && byName(res, 'Lee Stopped')?.status === 'skipped', 'the walk-in and Lee: skipped, with why', res.filter(x => x.status === 'skipped'))
  ok(!res.some(x => (x.orderNumbers || []).includes('9001')), 'the other business’s order: not touched')

  ok(sends.length === 1 && sends[0].to === '0491 570 156' && /#1150 and #1164/.test(sends[0].text) && sends[0].skipChatMessage === true, 'one text to Jo, both orders in it', sends)
  ok(emails.length === 1 && emails[0].to === 'sam@example.test' && emails[0].subject === 'About your order 1170' && /Hi Sam/.test(emails[0].content), 'one email to Sam, with the order in the subject', emails)

  const joMsgs = tables.messages.filter(m => m.conversation_id === 'conv-jo')
  ok(joMsgs.length === 1 && joMsgs[0].delivery_channel === 'sms' && joMsgs[0].sender_name === 'Alex' && joMsgs[0].metadata?.bulk_batch === 'batch-0001-test', 'in Jo’s conversation, from Alex, as a text', joMsgs)
  ok(tables.orders.find(o => o.id === 'o2').conversation_id === 'conv-jo', 'Jo’s other order now points at that conversation')
  const samConv = tables.conversations.find(c => c.contact_id === 'ct-sam')
  ok(samConv && tables.orders.find(o => o.id === 'o3').conversation_id === samConv.id && tables.messages.some(m => m.conversation_id === samConv.id && m.delivery_channel === 'email'), 'Sam had no conversation: one is opened, linked to the order, with the email in it', samConv)
  ok(!tables.conversations.some(c => c.contact_id === 'ct-lee') && tables.conversations.length === 2, 'no conversation opened for anyone it couldn’t reach', tables.conversations.map(c => c.contact_id))
  const ev = tables.order_events
  ok(ev.length === 3 && ['o1', 'o2', 'o3'].every(id => ev.some(e => e.order_id === id && e.type === 'message_sent')) && ev.every(e => e.actor_name === 'Alex'), 'a line in the history of each order messaged, and only those', ev.map(e => e.order_id))
  ok(/^Message sent to the customer by text: “Hi Jo/.test(ev.find(e => e.order_id === 'o1')?.detail || ''), 'it says how and what', ev.find(e => e.order_id === 'o1')?.detail)

  const again = await call({ companyId: CO, orderIds: ALL, text: TEXT, channel: 'auto', batchId: 'batch-0001-test', senderName: 'Alex' })
  ok((again.results || []).filter(x => x.status === 'already').length === 2 && sends.length === 1 && emails.length === 1 && tables.messages.length === 2, 'Send pressed again: “already sent”, nobody gets a second copy', again.results)
}

console.log('A text that failed, tried again')
{
  fresh()
  smsAnswer = () => ({ ok: false, error: 'Carrier rejected the text.' })
  const r = await call({ companyId: CO, orderIds: ['o1', 'o2'], text: TEXT, batchId: 'batch-0002-test' })
  const jo = r.results?.[0]
  ok(jo?.status === 'failed' && /Carrier rejected/.test(jo?.error || ''), 'it says it wasn’t sent, and why', jo)
  ok(tables.messages.length === 1 && tables.messages[0].metadata?.delivery_failed === true, 'the thread shows it as not delivered', tables.messages)
  ok(/^Message not sent to the customer/.test(tables.order_events[0]?.detail || ''), 'the order’s history says not sent', tables.order_events[0]?.detail)

  smsAnswer = () => ({ ok: true, id: 'SM2' })
  const retry = await call({ companyId: CO, orderIds: ['o1', 'o2'], text: TEXT, batchId: 'batch-0002-test' })
  ok(retry.results?.[0]?.status === 'sent' && sends.length === 2, 'Try again: it goes this time', retry.results)
  ok(tables.messages.length === 1 && !tables.messages[0].metadata?.delivery_failed && tables.messages[0].delivery_channel === 'sms', 'the same thread row, now delivered (not a second copy)', tables.messages)
}

console.log('What they’re waiting on ({items})')
{
  fresh()
  tables.order_stock_alerts = [
    { id: 'a1', company_id: CO, order_id: 'o1', product_name: 'Fluval 307 Canister Filter', quantity: 1, status: 'pending' },
    { id: 'a2', company_id: CO, order_id: 'o1', product_name: 'API Stress Coat 500ml', quantity: 1, status: 'resolved' },
    { id: 'a3', company_id: CO, order_id: 'o2', product_name: 'Seachem Prime 250ml', quantity: 2, status: 'resolved' },
    { id: 'a4', company_id: CO, order_id: 'o2', product_name: 'Seachem Prime 250ml', quantity: 1, status: 'resolved' },
    { id: 'a5', company_id: OTHER_CO, order_id: 'o3', product_name: 'Someone else’s item', quantity: 1, status: 'pending' },
  ]
  const T = "Hi {name}, sorry, we're waiting on stock for {items} from your order #{order}. {business}"
  const p = await call({ companyId: CO, orderIds: ['o1', 'o2', 'o3'], text: T, preview: true })
  const jo = byName(p.recipients || [], 'Jo Citizen'), sam = byName(p.recipients || [], 'Sam Example')
  ok(jo?.text === "Hi Jo, sorry, we're waiting on stock for Fluval 307 Canister Filter and 3 x Seachem Prime 250ml from your order #1150 and #1164. Reef Supply Test",
    'Jo: the open line on #1150 (not the resolved one), and #1164’s lines (all resolved) added up', jo?.text)
  ok(/waiting on stock for your items from/.test(sam?.text || ''), 'Sam: nothing flagged (another business’s flag ignored), so “your items”', sam?.text)
  const o = (id, over = {}) => ({ id, order_number: id, customer_name: 'Kim', contact_id: 'k', total: 1, status: 'processing', ...over })
  const g = groupOrders([o('9')])[0]
  ok(renderBulkText('{items}', { ...g, items: ['A', '2 x B', 'C'] }, 'X') === 'A, 2 x B and C', 'listed as “A, 2 x B and C”')
}

console.log('A long message')
{
  fresh()
  const LONG = `Hi {name}, about your order #{order}. ${'We have had a delay with our supplier this week. '.repeat(34)}{business}`
  ok(LONG.length > 1600 && LONG.length < 5000, 'between one text (1,600) and the limit (5,000)', LONG.length)
  const p = await call({ companyId: CO, orderIds: ['o1', 'o2', 'o3'], text: LONG, channel: 'sms', preview: true })
  ok(p.http === 200, 'accepted', p)
  const jo = byName(p.recipients || [], 'Jo Citizen'), sam = byName(p.recipients || [], 'Sam Example')
  ok(sam?.channel === 'email' && /Too long for a text/.test(sam?.reason || ''), 'Sam (“Text where possible”, but has an email): by email, and it says why', sam)
  ok(jo?.channel === 'none' && /no email/.test(jo?.reason || ''), 'Jo (mobile only): can’t be reached, and it says why', jo)
  ok(p.counts?.sms === 0 && p.segments === 0, 'no texts, so no SMS parts', p.counts)

  const r = await call({ companyId: CO, orderIds: ['o1', 'o2', 'o3'], text: LONG, channel: 'sms', batchId: 'batch-0004-test' })
  ok(byName(r.results || [], 'Sam Example')?.status === 'sent' && byName(r.results || [], 'Sam Example')?.channel === 'email', 'Sam: emailed', r.results)
  ok(byName(r.results || [], 'Jo Citizen')?.status === 'skipped', 'Jo: skipped, nothing written to the thread', r.results)
  ok(!sends.length && emails.length === 1 && emails[0].content.length > 1600, 'no text tried; the whole message in the email', { sends: sends.length, emails: emails.length })
  ok(!tables.messages.some(m => m.conversation_id === 'conv-jo') && tables.order_events.every(e => e.order_id === 'o3'), 'only Sam’s order has a line in its history')
}

console.log('At night')
{
  fresh(2)
  tables.conversations[0].sms_number = null
  const r = await call({ companyId: CO, orderIds: ['o1', 'o2', 'o3'], text: TEXT, batchId: 'batch-0003-test' })
  const jo = byName(r.results || [], 'Jo Citizen'), sam = byName(r.results || [], 'Sam Example')
  ok(jo?.status === 'held' && !!jo?.heldUntil && !sends.length, 'Jo (mobile only): no text at 2am, held for the morning', jo)
  const q = tables.scheduled_messages
  ok(q.length === 1 && q[0].conversation_id === 'conv-jo' && q[0].channel === 'sms_auto' && /#1150 and #1164/.test(q[0].message), 'queued on Jo’s conversation', q)
  ok(tables.conversations[0].sms_number === '0491 570 156', 'the thread had no number: it takes the order’s, so the morning text has somewhere to go', tables.conversations[0].sms_number)
  ok(tables.messages.find(m => m.conversation_id === 'conv-jo')?.metadata?.deferred_until === jo?.heldUntil, 'the thread shows when it goes')
  ok(sam?.status === 'sent' && sam?.channel === 'email' && emails.length === 1, 'Sam has an email: emailed now instead', sam)
  ok(/held until sending hours/.test(tables.order_events.find(e => e.order_id === 'o1')?.detail || ''), 'Jo’s order history says held', tables.order_events.find(e => e.order_id === 'o1')?.detail)
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
process.exit(failures ? 1 : 0)
