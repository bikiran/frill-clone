// Runnable tests for part refunds of Prexty online store orders in Colvy
// (lib/prexty-orders refundsOf, refundNote; event "online_order" on the
// Prexty webhook):
//
//   • a part refund: the board keeps what's been refunded and each refund (the
//     panels' "Partially refunded"), the order's history, a note in the
//     customer's conversation; the customer isn't messaged (as for WooCommerce
//     and Shopify); sent again, noted once
//   • then the rest: the "refunded" status and its message, as before
//   • items exchanged at a till: noted as an exchange
//   • a refund first heard of long after: history only; an older Prexty that
//     sends no refunds: nothing changes
//
//   npx tsx scripts/prexty-partial-refunds.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST) and the text and
// email routes, so nothing is sent. Made-up business, customer and order;
// numbers in ACMA's fiction ranges. Exits non-zero if any check fails.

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
const fresh = (automation = { enabled: true }) => {
  seq = 0; sends = []; emails = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER, order_chat_automation: automation }],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', is_active: true }],
    // The business's texting number (02 5550 1234).
    telnyx_integrations: [{ company_id: CO, api_key: 'test-key-not-real', phone_number: '+61255501234' }],
    contacts: [], conversations: [], messages: [], order_chat_events: [], notifications: [], orders: [], order_items: [], order_events: [],
    abandoned_carts: [], abandoned_cart_hits: [], company_locations: [], review_requests: [], scheduled_messages: [], short_links: [], team_members: [],
  }
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const { refundNote, refundsOf } = await import('../lib/prexty-orders.ts')
const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { ...(await res.json()), http: res.status }
}

const now = () => new Date().toISOString()
const refund = (key, amount, over = {}) => ({ key, at: now(), amount, exchange: false, till: false, items: [{ name: 'Fish', qty: 1 }], ...over })
const order = (over = {}) => ({
  event: 'online_order', id: '41', number: 'WEB-00041', status: 'processing', stage: null,
  prexty: { payment_state: 2, fulfilment_status: 2, payment_method: 1, ready: false, stage: 'awaiting_fulfilment', next_stages: ['processing', 'ready_for_delivery', 'dispatched', 'completed'] },
  currency: 'AUD', subtotal: 40, tax: 0, discount: 0, shipping_total: 0, total: 40, refunded_total: 0, refunds: [],
  created_at: new Date(Date.now() - 3 * 3600000).toISOString(), paid_at: now(),
  fulfilment: 'delivery', shipping_method: 'Delivery: Flat Rate Shipping', collection_outlet: null, tracking: null,
  customer: { id: '77', first_name: 'Alex', last_name: 'Shopper', email: 'alex@example.test', mobile: '0491 570 157' },
  address: { address_1: '1 Test St', address_2: '', city: 'Testville', state: 'VIC', postcode: '3999', country: 'Australia' },
  note: null, items: [{ product_id: 12, variant_id: 34, name: 'Fish', sku: 'FISH', qty: 2, price: 20, total: 40, image: null }],
  order_url: 'https://shop.petsupplytest.example/order/abc123', admin_url: 'https://prexty.example/pet-supply-test/storefront/orders/41',
  ...over,
})
const board = () => tables.orders.filter(o => o.sales_channel === 'prexty')[0]
const notes = () => tables.messages.filter(m => m.metadata?.prexty_refund)
const history = type => tables.order_events.filter(e => e.type === type)
const autoTexts = kind => tables.messages.filter(m => m.metadata?.order_automation === kind)
const later = () => { const t = new Date(Date.now() - 2 * 3600000).toISOString(); tables.messages.forEach(m => { m.created_at = t }) }
const R1 = 'WEB-00045', R2 = 'WEB-00046'

console.log('The note')
{
  const n = { number: 'WEB-00041', total: 40 }
  ok(refundNote(n, refund(R1, 20), 20) === '↩️ Order #WEB-00041: $20.00 refunded in Prexty (Fish ×1). $20.00 of $40.00 refunded so far.', 'a part refund', refundNote(n, refund(R1, 20), 20))
  ok(refundNote(n, refund(R1, 7.5, { items: [] }), 7.5) === '↩️ Order #WEB-00041: $7.50 refunded in Prexty. $7.50 of $40.00 refunded so far.', 'delivery only, no items')
  ok(refundNote(n, refund('T-101', 20, { exchange: true, till: true }), 0) === '🔄 Order #WEB-00041: Fish ×1 exchanged in store ($20.00).', 'an exchange at a till', refundNote(n, refund('T-101', 20, { exchange: true }), 0))
  ok(refundsOf({ refunds: [{ amount: 5 }, refund(R1, 20)] }).length === 1, 'a refund without its receipt number is left out')
}

console.log('A part refund')
{
  fresh()
  await post(order())
  later()
  const before = sends.length + emails.length
  const r = await post(order({ refunded_total: 20, refunds: [refund(R1, 20)] }))
  ok(r.http === 200 && r.handled && r.status === 'processing', 'handled, still a live order', r)
  const b = board()
  ok(b.metadata.prexty.refunded === 20 && b.metadata.prexty.refunds.length === 1 && b.metadata.prexty.refunds[0].key === R1 && b.status === 'awaiting_shipment' && b.payment_status === 'paid', 'the board: $20 refunded, still paid and awaiting shipment (the panels show “Partially refunded −$20.00”)', { status: b.status, pay: b.payment_status, meta: b.metadata.prexty })
  ok(history('refunded').length === 1 && history('refunded')[0].detail === `Refunded $20.00 in Prexty · Fish ×1 · ${R1}` && history('refunded')[0].order_id === b.id, 'in the order’s history', tables.order_events)
  const conv = tables.conversations[0]
  ok(notes().length === 1 && notes()[0].conversation_id === conv.id && notes()[0].sender_type === 'system' && notes()[0].content === '↩️ Order #WEB-00041: $20.00 refunded in Prexty (Fish ×1). $20.00 of $40.00 refunded so far.', 'a note in the customer’s conversation', notes().map(m => m.content))
  ok(sends.length + emails.length === before && autoTexts('processing').length === 1, 'the customer isn’t messaged, nor thanked again', { sent: sends.length + emails.length - before })

  await post(order({ refunded_total: 20, refunds: [refund(R1, 20)] }))
  ok(notes().length === 1 && history('refunded').length === 1, 'sent again: noted once')
}

console.log('Then the rest')
{
  fresh()
  await post(order())
  later()
  await post(order({ refunded_total: 20, refunds: [refund(R1, 20)] }))
  later()
  await post(order({ status: 'refunded', refunded_total: 40, refunds: [refund(R1, 20), refund(R2, 20)], prexty: { payment_state: 5, fulfilment_status: 2 } }))
  const b = board()
  ok(b.status === 'refunded' && b.payment_status === 'refunded' && b.metadata.prexty.refunded === 40, 'the board: refunded', { status: b.status, meta: b.metadata.prexty })
  ok(history('refunded').length === 2 && history('refunded')[1].detail.includes(R2), 'both refunds in the history', history('refunded').map(e => e.detail))
  ok(notes().length === 1, 'no part-refund note for the last one…')
  const msg = autoTexts('refunded')
  ok(msg.length === 1 && /\$40\.00/.test(msg[0].content), '…the refunded message says it, for the whole $40.00, as before', msg.map(m => m.content))
}

console.log('Items exchanged at a till')
{
  fresh()
  await post(order())
  later()
  const before = sends.length + emails.length
  await post(order({ refunded_total: 20, refunds: [refund('T-101', 20, { exchange: true, till: true })] }))
  ok(notes().length === 1 && notes()[0].content === '🔄 Order #WEB-00041: Fish ×1 exchanged in store ($20.00).', 'noted as an exchange, not a refund', notes().map(m => m.content))
  ok(history('exchanged').length === 1 && history('refunded').length === 0, 'in the history as an exchange', tables.order_events.map(e => e.type))
  ok(sends.length + emails.length === before, 'nothing sent to the customer')
}

console.log('A refund Colvy first hears of long after')
{
  fresh()
  await post(order({ refunded_total: 20, refunds: [refund(R1, 20, { at: new Date(Date.now() - 10 * 86400000).toISOString() })] }))
  ok(history('refunded').length === 1 && notes().length === 0, 'in the history, no note in the conversation', { h: history('refunded').length, n: notes().length })
}

console.log('A Prexty that doesn’t send refunds yet')
{
  fresh()
  const old = order(); delete old.refunds
  await post(old)
  later()
  await post(old)
  ok(board().metadata.prexty.refunded === 0 && board().metadata.prexty.refunds.length === 0 && notes().length === 0 && history('refunded').length === 0, 'nothing changes')
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
