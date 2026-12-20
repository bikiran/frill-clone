// Runnable tests for Prexty register sales in Colvy (event "pos.sale" on the
// Prexty webhook, lib/prexty-sales): the sales Prexty used to copy into
// WooCommerce, now sent straight to Colvy.
//
//   • a sale with a customer: on the Orders board as an in-store sale under
//     its shop, the customer and their conversation, one In-store sale line,
//     one team alert, and nothing sent to the customer
//   • a walk-in: on the Orders board only
//   • texted at the counter first: still one line and one alert
//   • to be delivered, then delivered; refunded later
//   • a customer the team already talks to: their conversation, reopened
//     but not marked unread
//
//   npx tsx scripts/prexty-register-sales.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST) and the text route.
// Made-up business, customers and sales; numbers in ACMA's fiction ranges.
// Exits non-zero if any check fails.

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

const CO = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-222222222222'
let emails = []
const fresh = () => {
  seq = 0; sends = []; emails = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER, order_chat_automation: { enabled: true } }],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', is_active: true }],
    // The business's texting number (02 5550 1234).
    telnyx_integrations: [{ company_id: CO, api_key: 'test-key-not-real', phone_number: '+61255501234' }],
    contacts: [], conversations: [], messages: [], order_chat_events: [], notifications: [], orders: [], order_items: [], order_events: [],
    prexty_receipts: [], conversation_events: [], short_links: [], team_members: [], review_requests: [], scheduled_messages: [],
    company_locations: [
      { id: 'loc-somerton', company_id: CO, label: 'Pet Supply Somerton', suburb: 'Somerton' },
      { id: 'loc-oakleigh', company_id: CO, label: 'Pet Supply Oakleigh', suburb: 'Oakleigh' },
    ],
  }
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { ...(await res.json()), http: res.status }
}

// A register sale as Prexty sends it (App\Lib\Colvy\RegisterSales).
const sale = (over = {}) => ({
  event: 'pos.sale', id: '9051', invoice_no: 'R51621', status: 'completed',
  created_at: new Date().toISOString(), currency: 'AUD', subtotal: 54.45, tax: 5.45, discount: 0, total: 59.9,
  adjustments: [], payments: [{ method: 'Card', amount: 59.9 }],
  items: [{ name: 'Test Plant', qty: 2, price: 29.95, line_total: 59.9, sku: 'TP1' }],
  outlet_id: '3', outlet_name: 'Pet Supply Somerton',
  customer: { id: '77', name: 'Alex Shopper', mobile: '0491 570 157', email: 'alex@example.test' },
  admin_url: 'https://prexty.example/pet-supply-test/sale/9051',
  ...over,
})
const board = () => tables.orders.filter(o => o.sales_channel === 'pos')
const lines = () => tables.messages.filter(m => m.metadata?.prexty_order)
const alerts = () => tables.notifications
const customerMessages = () => tables.messages.filter(m => m.sender_type !== 'system')

console.log('A register sale with a customer')
{
  fresh()
  const r = await post(sale())
  ok(r.http === 200 && r.ok && r.handled && r.alerted === true, 'handled, with an alert', r)
  const b = board()[0]
  ok(board().length === 1 && b.pos_source === 'prexty' && b.pos_sale_id === 'R51621' && b.order_number === 'R51621' && b.external_order_id === '9051', 'on the Orders board as an in-store sale', b)
  ok(b.status === 'shipped' && b.payment_status === 'paid' && b.fulfilment_status === 'fulfilled' && b.total === 59.9 && b.store_location_id === 'loc-somerton', 'done at the counter, under its shop', b)
  ok(b.metadata?.prexty?.admin_url === 'https://prexty.example/pet-supply-test/sale/9051' && tables.order_items.length === 1 && tables.order_items[0].quantity === 2 && tables.order_items[0].total_price === 59.9, 'with its items and a link back to Prexty', { meta: b.metadata, items: tables.order_items })
  const c = tables.contacts[0]
  ok(tables.contacts.length === 1 && c.email === 'alex@example.test' && c.location_id === 'loc-somerton', 'the customer is added, under the shop they bought at', c)
  const conv = tables.conversations[0]
  ok(tables.conversations.length === 1 && conv.contact_id === c.id && conv.assigned_location_id === 'loc-somerton' && conv.sms_number === '+61491570157' && conv.sms_enabled === true, 'a conversation under the shop, that a text reply threads back into', conv)
  ok(b.contact_id === c.id && b.conversation_id === conv.id, 'the board row links the customer and the conversation', b)
  ok(conv.order_status === 'completed', 'the inbox shows it as a completed order, not a web enquiry', conv.order_status)
  ok(lines().length === 1 && /^In-store sale R51621 at Pet Supply Somerton · \$59\.90 AUD/.test(lines()[0].content), 'one In-store sale line in the thread', lines().map(m => m.content))
  ok(alerts().length === 1 && /In-store sale R51621 at Pet Supply Somerton from Alex Shopper — \$59\.90 AUD/.test(alerts()[0].message || ''), 'one In-store sale alert for the team', alerts())
  ok(sends.length === 0 && emails.length === 0 && customerMessages().length === 0, 'nothing sent to the customer', { sends, emails, msgs: customerMessages() })
  ok(tables.prexty_receipts.length === 1 && tables.prexty_receipts[0].contact_id === c.id, 'the receipt is kept, under the customer', tables.prexty_receipts)

  const again = await post(sale())
  ok(again.ok && again.alerted === false && board().length === 1 && lines().length === 1 && alerts().length === 1 && tables.conversations.length === 1, 'sent again: nothing twice', again)
}

console.log('A walk-in')
{
  fresh()
  const r = await post(sale({ id: '9052', invoice_no: 'R51622', customer: { id: null, name: null, mobile: null, email: null } }))
  ok(r.ok && r.walkIn === true, 'handled as a walk-in', r)
  const b = board()[0]
  ok(board().length === 1 && b.pos_sale_id === 'R51622' && b.customer_name === 'Walk-in customer' && !b.contact_id && b.store_location_id === 'loc-somerton', 'on the Orders board, as WooCommerce’s copies were', b)
  ok(tables.contacts.length === 0 && tables.conversations.length === 0 && alerts().length === 0 && lines().length === 0, 'no customer, conversation or alert', { contacts: tables.contacts, alerts: alerts() })
}

console.log('Texted at the counter first, then the sale arrives')
{
  fresh()
  const t = await post({ ...sale(), event: 'receipt.text', text_receipt: { to: '0491 570 157' } })
  ok(t.sent === true && sends.length === 1 && alerts().length === 0, 'the receipt is texted, with no alert', { t, alerts: alerts() })
  const r = await post(sale())
  ok(r.ok && r.alerted === true && alerts().length === 1 && lines().length === 1 && board().length === 1, 'the sale still alerts the team once, on one line', { r, alerts: alerts(), lines: lines().map(m => m.content) })
  ok(sends.length === 1, 'and texts nothing more', sends)
}

console.log('A sale to be delivered, then delivered')
{
  fresh()
  await post(sale({ status: 'processing' }))
  ok(board()[0].status === 'awaiting_shipment' && board()[0].fulfilment_status === 'unfulfilled', 'waits on the board as still to go out', board()[0])
  const r = await post(sale({ status: 'completed' }))
  ok(board()[0].status === 'shipped' && board()[0].shipped_at, 'marked done once delivered', board()[0])
  ok(alerts().length === 1 && r.alerted === false, 'no second alert for the delivery', alerts())
  ok(sends.length === 0 && emails.length === 0 && customerMessages().length === 0, 'nothing sent to the customer', { sends, emails })
}

console.log('A sale refunded later')
{
  fresh()
  await post(sale())
  const r = await post(sale({ status: 'refunded' }))
  ok(r.alerted === true && alerts().length === 2 && /In-store sale R51621 refunded/.test(alerts()[1].message || ''), 'the team hears of the refund', alerts())
  ok(board()[0].status === 'refunded' && board()[0].payment_status === 'refunded', 'the board shows it refunded', board()[0])
  ok(lines().length === 1 && /refunded/.test(lines()[0].content), 'the thread’s line says refunded', lines().map(m => m.content))
  ok(tables.conversations[0].order_status === 'refunded', 'and the inbox shows it refunded', tables.conversations[0].order_status)
  await post(sale({ status: 'refunded' }))
  ok(alerts().length === 2, 'sent again: no second refund alert', alerts())
  ok(sends.length === 0 && emails.length === 0 && customerMessages().length === 0, 'nothing sent to the customer', { sends, emails })
}

const refundRow = (key, amount, over = {}) => ({ key, at: new Date().toISOString(), amount, exchange: false, till: true, items: [{ name: 'Test Plant', qty: 1 }], ...over })
const notes = () => tables.messages.filter(m => m.metadata?.prexty_refund)
const history = type => tables.order_events.filter(e => e.type === type)

console.log('Refunded at the register: part, then the rest')
{
  fresh()
  await post(sale({ refunded_total: 0, refunds: [] }))
  const r1 = refundRow('R51700', 29.95)
  const r = await post(sale({ refunded_total: 29.95, refunds: [r1] }))
  ok(r.ok && r.alerted === false && alerts().length === 1, 'a part refund: no second team alert', { r, alerts: alerts().map(a => a.message) })
  const b = board()[0]
  ok(b.status === 'shipped' && b.payment_status === 'paid' && b.metadata.prexty.refunded === 29.95 && b.metadata.prexty.refunds.length === 1 && b.metadata.prexty.refunds[0].key === 'R51700' && b.metadata.prexty.admin_url && b.metadata.prexty.in_store, 'the board: still done at the counter, $29.95 refunded (the card shows “Partially refunded”)', { status: b.status, meta: b.metadata })
  ok(history('refunded').length === 1 && history('refunded')[0].detail === 'Refunded $29.95 at the register · Test Plant ×1 · R51700' && history('refunded')[0].order_id === b.id, 'in the sale’s history', tables.order_events)
  const conv = tables.conversations[0]
  ok(notes().length === 1 && notes()[0].conversation_id === conv.id && notes()[0].sender_type === 'system' && notes()[0].content === '↩️ In-store sale R51621: $29.95 refunded at the register (Test Plant ×1). $29.95 of $59.90 refunded so far.', 'a note in the customer’s conversation', notes().map(m => m.content))
  ok(lines().length === 1 && !/refunded/.test(lines()[0].content), 'the sale’s line stays as it was', lines().map(m => m.content))
  ok(sends.length === 0 && emails.length === 0 && customerMessages().length === 0, 'nothing sent to the customer', { sends, emails })

  await post(sale({ refunded_total: 29.95, refunds: [r1] }))
  ok(notes().length === 1 && history('refunded').length === 1, 'sent again: once')

  const r2 = await post(sale({ status: 'refunded', refunded_total: 59.9, refunds: [r1, refundRow('R51701', 29.95)] }))
  ok(r2.alerted === true && alerts().length === 2 && /In-store sale R51621 refunded/.test(alerts()[1].message || ''), 'all of it: the team hears it’s refunded', alerts().map(a => a.message))
  ok(board()[0].status === 'refunded' && board()[0].metadata.prexty.refunded === 59.9 && lines()[0].content.includes('refunded'), 'the board and the line say refunded', { b: board()[0].status, line: lines()[0].content })
  ok(history('refunded').length === 2 && notes().length === 1, 'the last refund in the history, without a second note', { h: history('refunded').map(e => e.detail), n: notes().length })
  ok(sends.length === 0 && emails.length === 0 && customerMessages().length === 0, 'still nothing sent to the customer')
}

console.log('Exchanged at the register')
{
  fresh()
  await post(sale())
  const r = await post(sale({ refunded_total: 0, refunds: [refundRow('R51702', 29.95, { exchange: true })] }))
  ok(r.alerted === false && notes().length === 1 && notes()[0].content === '🔄 In-store sale R51621: Test Plant ×1 exchanged at the register ($29.95).', 'noted as an exchange, no alert', { r, notes: notes().map(m => m.content) })
  ok(history('exchanged').length === 1 && history('exchanged')[0].detail === 'Exchanged at the register · Test Plant ×1 · R51702' && board()[0].metadata.prexty.refunded === 0, 'in the history as an exchange; nothing refunded', { h: tables.order_events, meta: board()[0].metadata })
}

console.log('A walk-in sale refunded')
{
  fresh()
  const walkIn = { id: '9052', invoice_no: 'R51622', customer: { id: null, name: null, mobile: null, email: null } }
  await post(sale(walkIn))
  await post(sale({ ...walkIn, refunded_total: 29.95, refunds: [refundRow('R51703', 29.95)] }))
  ok(board()[0].metadata.prexty.refunded === 29.95 && history('refunded').length === 1 && notes().length === 0 && tables.conversations.length === 0, 'on the board and in its history; no conversation to note it in', { meta: board()[0].metadata, h: history('refunded').length })
}

console.log('A sale from a Prexty that doesn’t send refunds')
{
  fresh()
  await post(sale({ refunded_total: 29.95, refunds: [refundRow('R51704', 29.95)] }))
  await post(sale())
  ok(board()[0].metadata.prexty.refunds.length === 1 && board()[0].metadata.prexty.refunded === 29.95 && history('refunded').length === 1, 'what the board knew stays', board()[0].metadata)
}

console.log('A customer the team already talks to')
{
  fresh()
  tables.contacts.push({ id: 'c-1', company_id: CO, name: 'Alex Shopper', email: 'alex@example.test', phone: '+61491570157', location_id: 'loc-oakleigh' })
  tables.conversations.push({ id: 'cv-1', company_id: CO, contact_id: 'c-1', channel: 'sms', status: 'closed', is_unread: false, unread_count: 0, sms_number: '+61491570157', last_message_at: '2026-11-01T00:00:00.000Z' })
  await post(sale())
  const conv = tables.conversations[0]
  ok(tables.conversations.length === 1 && lines()[0].conversation_id === 'cv-1', 'the sale goes into their conversation', tables.conversations)
  ok(conv.status === 'open' && conv.is_unread === false && conv.unread_count === 0, 'a closed conversation reopens for it, but isn’t marked unread', conv)
  ok(conv.order_status === 'completed', 'and shows the completed sale', conv.order_status)
  ok(tables.contacts[0].location_id === 'loc-oakleigh', 'a customer already under a shop stays there', tables.contacts[0])
  ok(board()[0].store_location_id === 'loc-somerton', 'the sale itself is filed under the shop it was rung up at', board()[0])
}

console.log('One line, whatever conversation the customer is in now')
{
  fresh()
  await post(sale({ status: 'processing' }))
  ok(lines().length === 1 && !lines()[0].content.includes('\n') && !/Test Plant/.test(lines()[0].content), 'the line is one line, without the items', lines().map(m => m.content))
  ok(Array.isArray(lines()[0].metadata?.items) && lines()[0].metadata.items[0]?.name === 'Test Plant', 'the items are kept with the line', lines()[0].metadata)
  // The customer texts in later: a newer conversation of theirs.
  const first = tables.conversations[0]
  tables.conversations.push({ id: 'cv-new', company_id: CO, contact_id: first.contact_id, channel: 'sms', status: 'open', is_unread: false, unread_count: 0, last_message_at: new Date(Date.now() + 60000).toISOString() })
  await post(sale({ status: 'completed' }))
  ok(lines().length === 1 && lines()[0].conversation_id === first.id && lines()[0].metadata.status === 'completed', 'delivered: the same line updates, not a second line in the new conversation', lines().map(m => [m.conversation_id, m.metadata?.status]))
  await post(sale({ status: 'refunded' }))
  ok(lines().length === 1 && /refunded/.test(lines()[0].content), 'refunded: still that one line', lines().map(m => m.content))
}

console.log('Two deliveries at once')
{
  fresh()
  await Promise.all([post(sale({ status: 'processing' })), post(sale({ status: 'completed' }))])
  ok(lines().length === 1, 'one line', lines().map(m => [m.conversation_id, m.metadata?.status]))
}

console.log('What each line is')
{
  fresh()
  await post(sale({ items: [
    { name: 'Turtle Dock', qty: 1, price: 50, line_total: 50, sku: 'TD2021', options: 'Size: 20cm x 21cm', unit: null, original_price: null, bundle: null },
    { name: 'NG10 River Sand Substrate (1KG)', qty: 1, price: 20, line_total: 20, sku: '1201044', options: null, unit: '5 kg', original_price: 25, bundle: null },
    { name: 'Turtle Starter Kit', qty: 1, price: 49, line_total: 49, sku: 'KIT1', bundle: [{ name: 'API Turtle Fix', sku: '317163442043', options: null, qty: 2 }] },
  ], total: 119 }))
  const rows = tables.order_items
  ok(rows.length === 3 && rows[0].metadata?.variation === 'Size: 20cm x 21cm', 'the dock’s size, as its variation', rows[0]?.metadata)
  ok(rows[1].metadata?.variation === 'Unit: 5 kg' && rows[1].metadata?.original_price === 25 && rows[1].sku === '1201044', 'the sand: its unit, its was-price, the bag’s SKU', rows[1])
  ok(rows[2].metadata?.bundle?.[0]?.qty === 2 && rows[2].metadata?.bundle?.[0]?.name === 'API Turtle Fix', 'the kit: what’s in it', rows[2]?.metadata)
  const note = tables.messages.find(m => m.metadata?.prexty_order)
  ok(note?.metadata?.items?.[0]?.variation === 'Size: 20cm x 21cm' && note.metadata.items[2].bundle?.length === 1, 'the sale’s line in the conversation keeps them with its items', note?.metadata?.items)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
