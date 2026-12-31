// Runnable tests for "Mark completed" on Prexty online store orders
// (app/api/orders/status, lib/prexty-order-actions, lib/prexty-order-stage):
//
//   • which orders show the button: Prexty's next steps include "completed"
//     (a pay-in-store order only once its payment is recorded)
//   • Colvy asks Prexty to complete it (POST /api/v1/orders/{id}/stage), the
//     board shows it straight away, a note goes in the conversation, and the
//     customer hears once, from the webhook that follows
//   • "Notify customer" unticked: Prexty sends no email and Colvy holds its
//     own message for that order
//   • Prexty's refusals come back in its words; nothing is left held
//   • register sales, other statuses and other businesses are left alone
//
//   npx tsx scripts/prexty-order-complete.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST), the text route and
// a fake Prexty. Made-up business, customer and order; numbers in ACMA's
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


// A fake Prexty: each stage call, and its answer.
let prextyCalls = []
const completedAnswer = body => ({ status: 200, json: { success: true, order: { id: '41', number: 'WEB-00041', stage: body.stage, label: body.stage === 'completed' ? 'Completed' : 'Processing', fulfilment: 'collection', paid: true, next_stages: body.stage === 'completed' ? [] : ['completed'] } } })
let prextyAnswer = completedAnswer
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
  if (u.hostname === 'prexty.example') {
    prextyCalls.push({ path: u.pathname, method, key: headers.get('x-prexty'), body })
    const a = prextyAnswer(body, u)
    return new Response(a.text ?? JSON.stringify(a.json), { status: a.status, headers: { 'content-type': a.text ? 'text/html' : 'application/json' } })
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}

const CO = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-222222222222'
let emails = []
const fresh = (automation = { enabled: true }) => {
  seq = 0; sends = []; emails = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  prextyCalls = []; prextyAnswer = completedAnswer
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER, order_chat_automation: automation }],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', base_url: 'https://prexty.example', is_active: true }],
    // The business's texting number (02 5550 1234).
    telnyx_integrations: [{ company_id: CO, api_key: 'test-key-not-real', phone_number: '+61255501234' }],
    contacts: [], conversations: [], messages: [], order_chat_events: [], notifications: [], orders: [], order_items: [], order_events: [],
    abandoned_carts: [], abandoned_cart_hits: [], company_locations: [{ id: 'loc-somerton', company_id: CO, label: 'Roxy Somerton', suburb: 'Somerton' }],
    review_requests: [], scheduled_messages: [], short_links: [], team_members: [],
  }
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const { POST: STATUS } = await import('../app/api/orders/status/route.ts')
const { PREXTY_CLAIM_BASE } = await import('../lib/order-automation.ts')
const { prextyCanComplete, prextyAwaitsPayment } = await import('../lib/prexty-order-stage.ts')

const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { ...(await res.json()), http: res.status }
}
const markCompleted = async (body, token = 'owner-token') => {
  const res = await STATUS(new NextRequest('https://app.colvy.com/api/orders/status', { method: 'POST', body: JSON.stringify({ companyId: CO, status: 'completed', ...body }), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } }))
  return { ...(await res.json()), http: res.status }
}

// Prexty's stage call, as a pay-in-store collection order answers it.
const collectNext = ['processing', 'ready_for_collection', 'completed']
const order = (over = {}) => ({
  event: 'online_order', id: '41', number: 'WEB-00041', status: 'processing', stage: null,
  prexty: { payment_state: 2, fulfilment_status: 2, payment_method: 2, ready: false, stage: 'awaiting_fulfilment', next_stages: collectNext },
  currency: 'AUD', subtotal: 54.45, tax: 5.45, discount: 0, shipping_total: 0, total: 59.9, refunded_total: 0,
  created_at: new Date().toISOString(), paid_at: new Date().toISOString(),
  fulfilment: 'collection', shipping_method: 'Click & Collect - Somerton', collection_outlet: 'Somerton', tracking: null,
  customer: { id: '77', first_name: 'Alex', last_name: 'Shopper', email: 'alex@example.test', mobile: '0491 570 157' },
  address: null, note: null,
  items: [{ product_id: 12, variant_id: 34, name: 'Test Plant', sku: 'TP1', qty: 2, price: 29.95, total: 59.9, image: null }],
  order_url: 'https://shop.petsupplytest.example/order/abc123', admin_url: 'https://prexty.example/pet-supply-test/storefront/orders/41',
  ...over,
})
// What Prexty sends next, once the order is completed there.
const collected = () => order({ status: 'completed', stage: 'collected', prexty: { payment_state: 2, fulfilment_status: 7, payment_method: 2, ready: false, stage: 'completed', next_stages: [] } })
const board = () => tables.orders.filter(o => o.sales_channel === 'prexty')
const autoTexts = kind => tables.messages.filter(m => m.metadata?.order_automation === kind)
const notes = () => tables.messages.filter(m => m.sender_type === 'system' && /in Prexty/.test(m.content || ''))
const later = () => { const t = new Date(Date.now() - 2 * 3600000).toISOString(); tables.messages.forEach(m => { m.created_at = t }) }
const holds = () => tables.order_chat_events.filter(e => String(e.status).startsWith('quiet:')).map(e => `${e.order_id}:${e.status}`).sort()

console.log('Which orders show Mark completed')
{
  ok(prextyCanComplete(collectNext, 'awaiting_fulfilment', 'processing'), 'Prexty says it can be completed')
  ok(!prextyCanComplete(['processing', 'ready_for_collection'], 'awaiting_fulfilment', 'processing'), 'not before a pay-in-store order’s payment is recorded')
  ok(prextyAwaitsPayment(['processing', 'ready_for_collection'], 'awaiting_fulfilment') && !prextyAwaitsPayment(collectNext, 'awaiting_fulfilment'), '…and the panel says why')
  ok(!prextyCanComplete([], 'completed', 'completed') && !prextyAwaitsPayment([], 'completed'), 'not once it’s completed')
  ok(!prextyAwaitsPayment([], 'cancelled'), 'nothing for a cancelled order')
  ok(prextyCanComplete(null, null, 'processing') && !prextyCanComplete(null, null, 'completed') && !prextyCanComplete(null, null, 'cancelled'), 'from a Prexty that doesn’t send its stages: Colvy’s own status')
}

console.log('Mark completed, notifying the customer')
{
  fresh()
  await post(order())
  const b0 = board()[0]
  ok(b0.metadata?.prexty?.stage === 'awaiting_fulfilment' && JSON.stringify(b0.metadata?.prexty?.next_stages) === JSON.stringify(collectNext), 'the board keeps Prexty’s stage and next steps', b0.metadata)
  later()
  const conv = tables.conversations[0]
  const r = await markCompleted({ orderId: 'prexty-41', conversationId: conv.id, notifyCustomer: true })
  ok(r.http === 200 && r.ok && r.channel === 'prexty' && r.stage === 'completed' && r.status === 'completed' && r.notified === true, 'done', r)
  const call = prextyCalls[0]
  ok(prextyCalls.length === 1 && call.path === '/api/v1/orders/41/stage' && call.key === 'key-test' && call.body.stage === 'completed' && call.body.notify === 1, 'Prexty was asked to complete order 41, emailing the customer', prextyCalls)
  const b = board()[0]
  ok(b.metadata.prexty.stage === 'completed' && b.metadata.prexty.next_stages.length === 0 && b.metadata.prexty.admin_url && !prextyCanComplete(b.metadata.prexty.next_stages, b.metadata.prexty.stage, b.status), 'the board knows it’s completed in Prexty: the button goes', b.metadata)
  ok(notes().length === 1 && notes()[0].content === '🛒 Order #WEB-00041 completed in Prexty.' && notes()[0].conversation_id === conv.id, 'a note in the conversation', notes().map(n => n.content))
  ok(holds().length === 0, 'nothing held')

  // Prexty's webhook follows: the customer hears from Colvy, once.
  await post(collected())
  const done = autoTexts('completed')
  ok(done.length === 1 && /thanks for collecting your order #WEB-00041/.test(done[0].content), 'the pickup thank-you goes out from the webhook', done.map(d => d.content))
  ok(board().length === 1 && board()[0].status === 'shipped' && board()[0].fulfilment_status === 'fulfilled' && board()[0].metadata.prexty.admin_url, 'the webhook moves the board on, as for any change in Prexty', board()[0])

  const again = await markCompleted({ orderId: 'prexty-41', conversationId: conv.id })
  ok(again.http === 200 && notes().length === 1, 'pressed twice: no second note', { again, n: notes().length })
}

console.log('Mark completed, without notifying the customer')
{
  fresh()
  await post(order())
  later()
  const conv = tables.conversations[0]
  const r = await markCompleted({ orderId: 'prexty-41', conversationId: conv.id, notifyCustomer: false })
  ok(r.http === 200 && r.notified === false && prextyCalls[0]?.body.notify === 0, 'Prexty is asked not to email the customer', { r, calls: prextyCalls })
  const id = PREXTY_CLAIM_BASE + 41
  ok(JSON.stringify(holds()) === JSON.stringify([`${id}:quiet:completed`, `${id}:quiet:processing`]), 'Colvy holds its own message for this Prexty order', holds())
  ok(notes()[0]?.content === '🛒 Order #WEB-00041 completed in Prexty. Customer not notified.', 'the note says so', notes().map(n => n.content))
  const before = sends.length + emails.length
  await post(collected())
  ok(autoTexts('completed').length === 0 && autoTexts('collected').length === 0 && sends.length + emails.length === before, 'the webhook that follows messages no one', { texts: tables.messages.filter(m => m.metadata?.order_automation).map(m => m.metadata.order_automation), sent: sends.length + emails.length - before })
}

console.log('Prexty says no')
{
  fresh()
  await post(order())
  prextyAnswer = () => ({ status: 422, json: { success: false, message: 'Record the payment before completing this order.', order: { id: '41', number: 'WEB-00041', stage: 'awaiting_fulfilment', label: 'Awaiting Fulfilment', fulfilment: 'collection', paid: false, next_stages: ['processing', 'ready_for_collection'] } } })
  const r = await markCompleted({ orderId: 'prexty-41', notifyCustomer: false })
  ok(r.http === 422 && r.error === 'Record the payment before completing this order.', 'its reason comes back', r)
  ok(board()[0].status === 'click_and_collect' && holds().length === 0, 'nothing changed, nothing left held', { b: board()[0].status, holds: holds() })

  prextyAnswer = () => ({ status: 404, text: '<html>Not Found</html>' })
  const old = await markCompleted({ orderId: 'prexty-41' })
  ok(old.http === 501 && /Prexty needs updating/.test(old.error), 'a Prexty without this call: update it first', old)

  prextyAnswer = () => ({ status: 403, json: { success: false, message: 'The subscription plan does not include API access.' } })
  const plan = await markCompleted({ orderId: 'prexty-41' })
  ok(plan.http === 403 && plan.error === 'The subscription plan does not include API access.', 'no API access on the plan: Prexty’s words', plan)

  prextyAnswer = () => { throw new TypeError('fetch failed') }
  const down = await markCompleted({ orderId: 'prexty-41' })
  ok(down.http === 502 && /Couldn't reach Prexty/.test(down.error), 'Prexty down: try again', down)
}

console.log('Which orders it applies to')
{
  fresh()
  await post(order())
  const row = board()[0]
  const byRow = await markCompleted({ orderId: row.id })
  ok(byRow.http === 200 && prextyCalls.length === 1 && prextyCalls[0].path === '/api/v1/orders/41/stage', 'the Orders board row works too', byRow)

  const cancel = await markCompleted({ orderId: 'prexty-41', status: 'cancelled' })
  ok(cancel.http === 400 && /Cancel or refund them in Prexty/.test(cancel.error) && prextyCalls.length === 1, 'cancelling stays in Prexty', cancel)

  const pos = await markCompleted({ orderId: 'pos-51621' })
  ok(pos.http === 404 && prextyCalls.length === 1, 'a register sale isn’t sent to Prexty', pos)

  const stranger = await markCompleted({ orderId: 'prexty-41' }, 'someone-else')
  ok(stranger.http === 403 && prextyCalls.length === 1, 'someone outside the business: refused', stranger)

  tables.prexty_integrations = []
  const off = await markCompleted({ orderId: 'prexty-41' })
  ok(off.http === 404 && /isn’t connected/.test(off.error), 'Prexty disconnected', off)
}

console.log('Moving it on from the Orders page')
{
  fresh()
  await post(order())
  const row = { label: 'Being packed', packer: null, held: false, gift: null, part: null, pay: 'Pay in store', due: 59.9,
    next: { label: 'Ready to collect', ask: 'Is WEB-00041 ready to collect?', stage: 'ready_for_collection', url: null }, till: 'https://prexty.example/pos?sale_id=9', exchange: null,
    outlets: [{ name: 'Somerton', colour: 1, bring: false, verb: 'Collect at', items: [{ name: 'Test Plant', note: null, qty: 2, image: null }] }] }
  prextyAnswer = body => ({ status: 200, json: { success: true, order: { id: '41', number: 'WEB-00041', stage: body.stage, label: 'Being packed', fulfilment: 'collection', paid: false, next_stages: ['ready_for_collection'], board: row } } })
  const r = await markCompleted({ orderId: 'prexty-41', status: 'processing', stage: 'processing', actorName: 'Jo Tester' })
  ok(r.http === 200 && prextyCalls[0]?.body?.stage === 'processing' && r.stage === 'processing', 'started packing, in Prexty', { r, prextyCalls })
  ok(r.prexty?.board?.next?.stage === 'ready_for_collection' && r.prexty.packed_by === 'Jo' && r.prexty.board.outlets[0].loc === 'loc-somerton', 'the page gets its new row back', r.prexty)
  const kept = board()[0].metadata.prexty
  ok(kept.board?.label === 'Being packed' && kept.packed_by === 'Jo' && kept.admin_url, 'and it’s saved, with what was there', kept)
  // Prexty's own update follows; it can't say who started it.
  await post({ ...order({ prexty: { payment_state: 1, stage: 'processing', next_stages: ['ready_for_collection'] } }), board: row, quiet: true })
  ok(board()[0].metadata.prexty.packed_by === 'Jo', 'who is packing it stays', board()[0].metadata.prexty.packed_by)
  await post({ ...order({ prexty: { payment_state: 1, stage: 'processing', next_stages: ['ready_for_collection'] } }), board: { ...row, packer: 'Sam' }, quiet: true })
  ok(board()[0].metadata.prexty.packed_by === null && board()[0].metadata.prexty.board.packer === 'Sam', 'until someone in Prexty takes over', board()[0].metadata.prexty)

  // The tracking number typed when it's sent goes to Prexty with it.
  await markCompleted({ orderId: 'prexty-41', status: 'processing', stage: 'dispatched', trackingNote: 'TEST123456', notifyCustomer: false })
  const sent = prextyCalls.at(-1)?.body
  ok(sent?.stage === 'dispatched' && sent.tracking_note === 'TEST123456' && sent.notify === 0, 'sent: the tracking number, and no notice when unticked', sent)
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
