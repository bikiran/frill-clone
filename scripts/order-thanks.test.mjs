// Runnable tests for when a store order gets the "thanks for your order" text
// (lib/order-messages thanksTooLate, lib/order-alerts orderSeenBefore, used by
// lib/order-automation for Shopify and the WooCommerce webhook):
//
//   • a new order is thanked, once
//   • a refund is never thanked: a partial refund leaves an unshipped Shopify
//     order "processing", which looked like a new order (a customer was
//     texted "Thank you for your recent order… will begin processing" when
//     their refund went through)
//   • an order first seen long after it was placed (from before the store was
//     connected, edited or refunded now) isn't thanked
//   • an order seen on hold and paid later still is; refund and dispatch
//     messages are unchanged
//
//   npx tsx scripts/order-thanks.test.mjs
//
// Zero-dependency: a small fake database and stubbed text / email routes, so
// nothing is sent. Made-up customers and orders. Exits non-zero on failure.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const UNIQUE = { order_chat_events: ['company_id', 'order_id', 'status'] }
function fakeDb(tables) {
  let seq = 0
  const like = (pattern) => new RegExp('^' + String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i')
  const get = (r, k) => { const [col, key] = String(k).split('->>'); const v = key ? r[col]?.[key] : r[col]; return key && v != null ? String(v) : v }
  const from = (table) => {
    const q = { filters: [], op: 'select', patch: null, single: false, order: null, limit: null }
    const rows = () => (tables[table] ||= [])
    const match = r => q.filters.every(f => f(r))
    const run = async () => {
      if (q.op === 'update') { const hit = rows().filter(match); hit.forEach(r => Object.assign(r, q.patch)); return { data: q.single ? (hit[0] || null) : hit, error: null } }
      if (q.op === 'insert') {
        const list = (Array.isArray(q.patch) ? q.patch : [q.patch]).map(r => ({ id: r.id || `${table}-${++seq}`, created_at: new Date(Date.now() + seq).toISOString(), ...r }))
        const keys = UNIQUE[table]
        if (keys && list.some(n => rows().some(r => keys.every(k => String(r[k]) === String(n[k]))))) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
        rows().push(...list)
        return { data: q.single ? list[0] : list, error: null }
      }
      let r = rows().filter(match)
      if (q.order) { const [k, asc] = q.order; r = r.slice().sort((a, b) => (String(a[k] ?? '') < String(b[k] ?? '') ? -1 : String(a[k] ?? '') > String(b[k] ?? '') ? 1 : 0) * (asc ? 1 : -1)) }
      if (q.limit != null) r = r.slice(0, q.limit)
      return { data: q.single ? (r[0] || null) : r, error: null, count: r.length }
    }
    const chain = new Proxy({}, {
      get(_, prop) {
        switch (prop) {
          case 'then': return (res, rej) => run().then(res, rej)
          case 'eq': return (k, v) => { q.filters.push(r => String(get(r, k)) === String(v)); return chain }
          case 'neq': return (k, v) => { q.filters.push(r => String(get(r, k)) !== String(v)); return chain }
          case 'is': return (k, v) => { q.filters.push(r => v === null ? get(r, k) == null : get(r, k) === v); return chain }
          case 'match': return (o) => { q.filters.push(r => Object.entries(o).every(([k, v]) => String(r[k]) === String(v))); return chain }
          case 'in': return (k, vs) => { q.filters.push(r => vs.map(String).includes(String(get(r, k)))); return chain }
          case 'ilike': return (k, v) => { const re = like(v); q.filters.push(r => re.test(String(get(r, k) ?? ''))); return chain }
          case 'filter': return (k, op, v) => {
            const list = String(v).replace(/[()]/g, '').split(',')
            if (op === 'in') q.filters.push(r => list.includes(String(get(r, k) ?? '')))
            return chain
          }
          case 'gte': return (k, v) => { q.filters.push(r => String(get(r, k) ?? '') >= String(v)); return chain }   // the hourly limit
          case 'order': return (k, o) => { q.order = [k, o?.ascending !== false]; return chain }
          case 'limit': return (n) => { q.limit = n; return chain }
          case 'update': return (patch) => { q.op = 'update'; q.patch = patch; return chain }
          case 'insert': case 'upsert': return (patch) => { q.op = 'insert'; q.patch = patch; return chain }
          case 'maybeSingle': case 'single': return () => { q.single = true; return run() }
          default: return () => chain   // select, gte, lte, not, or…
        }
      },
    })
    return chain
  }
  return { from, rpc: async () => ({ data: null, error: null }), tables }
}

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-only'
let sends = []
let failEmail = false
globalThis.fetch = async (url, init) => {
  const u = String(url)
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  if (u.endsWith('/api/telnyx/sms/send')) { const b = JSON.parse(init?.body || '{}'); sends.push({ via: 'sms', text: b.text }); return json({ ok: true, id: 'SM1' }) }
  if (u.endsWith('/api/email/reply') && failEmail) return new Response(JSON.stringify({ error: 'mailbox unavailable' }), { status: 500, headers: { 'content-type': 'application/json' } })
  if (u.endsWith('/api/email/reply')) { const b = JSON.parse(init?.body || '{}'); sends.push({ via: 'email', text: b.content, subject: b.subject }); return json({ ok: true, id: 'em1' }) }
  return json(u.includes('/rest/v1/') ? [] : {})
}

const { thanksTooLate, THANKS_WINDOW_HOURS } = await import('../lib/order-messages.ts')
const { orderSeenBefore } = await import('../lib/order-alerts.ts')
const { runShopifyOrderAutomations } = await import('../lib/shopify-automation.ts')
const { readFileSync } = await import('node:fs')

const HOUR = 3_600_000
const ago = h => new Date(Date.now() - h * HOUR).toISOString()

console.log('The rule')
{
  const now = Date.now()
  const fresh = { status: 'processing', createdAt: ago(1), refundedTotal: 0 }
  ok(THANKS_WINDOW_HOURS === 48, 'a thank-you is news for 48 hours')
  ok(!thanksTooLate(fresh, { seenBefore: false, now }), 'a new order: thank them')
  ok(thanksTooLate({ ...fresh, refundedTotal: 12.5 }, { seenBefore: false, now }), 'money refunded on it: no thank-you')
  ok(thanksTooLate({ ...fresh, refundedTotal: -12.5 }, { seenBefore: true, now }), 'however the refund is signed, and even if seen before')
  ok(thanksTooLate({ ...fresh, createdAt: ago(5 * 24) }, { seenBefore: false, now }), 'first seen five days after it was placed: no thank-you')
  ok(!thanksTooLate({ ...fresh, createdAt: ago(5 * 24) }, { seenBefore: true, now }), 'seen before (on hold, paid days later): still thanked')
  ok(!thanksTooLate({ ...fresh, status: 'on-hold', createdAt: ago(47) }, { seenBefore: false, now }) && thanksTooLate({ ...fresh, status: 'on-hold', createdAt: ago(49) }, { seenBefore: false, now }), 'on hold too, either side of 48 hours')
  ok(!thanksTooLate({ ...fresh, createdAt: null }, { seenBefore: false, now }), 'no order date: as before')
  ok(['completed', 'refunded', 'cancelled', 'failed', 'pending'].every(st => !thanksTooLate({ status: st, createdAt: ago(500), refundedTotal: 50 }, { seenBefore: false, now })), 'only the thank-you: dispatch, refund and other messages are left alone')
}

console.log('Earlier statuses, not bookkeeping')
{
  const db = fakeDb({ order_chat_events: [
    { company_id: 'co-1', order_id: 77, status: 'announced' },
    { company_id: 'co-1', order_id: 77, status: 'thread:shopify' },
    { company_id: 'co-1', order_id: 77, status: 'processing' },
    { company_id: 'co-1', order_id: 88, status: 'on-hold' },
  ] })
  ok(!(await orderSeenBefore(db, 'co-1', 77, 'processing')), 'its own status and the “announced” and thread rows don’t count')
  ok(await orderSeenBefore(db, 'co-1', 88, 'processing'), 'on hold before: seen')
  ok(!(await orderSeenBefore(db, 'co-2', 88, 'processing')), 'another workspace’s rows don’t count')
  const broken = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ in: () => ({ limit: async () => ({ data: null, error: { message: 'down' } }) }) }) }) }) }) }
  ok(await orderSeenBefore(broken, 'co-1', 88, 'processing'), 'can’t tell: treated as seen, so a thank-you is never lost to a failed read')
}

// ── The Shopify automation, as the webhook and the catch-up run it ─────────
const CO = 'co-1'
const order = (over = {}) => ({
  id: 'gid://shopify/Order/5700000001204', legacyResourceId: '5700000001204', name: '#1204',
  displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', cancelledAt: null,
  totalPriceSet: { shopMoney: { amount: '64.00' } }, totalRefundedSet: { shopMoney: { amount: '0.0' } }, currencyCode: 'AUD',
  email: 'sam@example.test', phone: null, sourceName: 'web',
  billingAddress: { firstName: 'Sam', lastName: 'Example' }, shippingAddress: { firstName: 'Sam', lastName: 'Example', address1: '1 Test St', city: 'Testville' },
  shippingLines: { nodes: [{ title: 'Standard shipping' }] }, customAttributes: [],
  processedAt: ago(1), fulfillments: [],
  ...over,
})
const world = (cfg = {}) => fakeDb({
  companies: [{ id: CO, name: 'Pet Supply Test', order_chat_automation: cfg }],
  contacts: [{ id: 'ct-1', company_id: CO, name: 'Sam Example', email: 'sam@example.test', phone: null }],
  orders: [{ id: 'ord-1', company_id: CO, sales_channel: 'shopify', external_order_id: '5700000001204', conversation_id: null }],
  conversations: [], messages: [], order_chat_events: [], google_reviews: [], scheduled_messages: [], order_events: [],
})
const go = async (db, o) => { sends = []; await runShopifyOrderAutomations(db, CO, o) }
const autos = db => db.tables.messages.filter(m => m.sender_type === 'agent' && m.metadata?.order_automation)
const lines = db => db.tables.messages.filter(m => m.sender_type === 'system' && m.metadata?.order_event)
// Move the last automated message back two hours, out of the hourly limit.
const age = db => { for (const m of autos(db)) m.created_at = ago(2) }

console.log('A new order')
{
  const db = world()
  await go(db, order())
  ok(autos(db).length === 1 && /Thank you for your recent order #1204/.test(autos(db)[0].content) && sends.length === 1, 'thanked, once', autos(db).map(m => m.content))
  age(db)
  await go(db, order({ displayFinancialStatus: 'PARTIALLY_REFUNDED', totalRefundedSet: { shopMoney: { amount: '12.00' } } }))
  ok(autos(db).length === 1 && sends.length === 0, 'a partial refund later sends nothing more', sends)
}

console.log('The refund that was thanked (an order Colvy hadn’t messaged)')
{
  const db = world()
  await go(db, order({ processedAt: ago(4 * 24), displayFinancialStatus: 'PARTIALLY_REFUNDED', totalRefundedSet: { shopMoney: { amount: '12.00' } } }))
  ok(autos(db).length === 0 && sends.length === 0, 'no “thank you for your recent order”', autos(db).map(m => m.content))
  ok(lines(db).length === 1 && /Order #1204/.test(lines(db)[0].content), 'the order still shows in the thread', lines(db).map(m => m.content))

  const sameDay = world()
  await go(sameDay, order({ processedAt: ago(2), displayFinancialStatus: 'PARTIALLY_REFUNDED', totalRefundedSet: { shopMoney: { amount: '12.00' } } }))
  ok(autos(sameDay).length === 0, 'not even on the day it was placed: a refund isn’t a new order')
}

console.log('Old orders first seen now')
{
  const db = world()
  await go(db, order({ processedAt: ago(10 * 24) }))
  ok(autos(db).length === 0 && sends.length === 0, 'an order from before the store was connected, edited now: no thank-you')

  const onHold = world()
  await go(onHold, order({ displayFinancialStatus: 'PENDING' }))
  ok(autos(onHold).length === 1 && /on hold/.test(autos(onHold)[0].content), 'on hold (awaiting payment): told so', autos(onHold).map(m => m.content))
  age(onHold)
  await go(onHold, order({ processedAt: ago(3 * 24) }))
  ok(autos(onHold).length === 2 && /Thank you for your recent order/.test(autos(onHold)[1].content), 'paid three days later: still thanked, as before', autos(onHold).map(m => m.content))
}

console.log('Other messages are unchanged')
{
  const refunded = world({ enabled: true })
  await go(refunded, order({ processedAt: ago(6 * 24), displayFinancialStatus: 'REFUNDED', totalRefundedSet: { shopMoney: { amount: '64.00' } } }))
  ok(autos(refunded).length === 1 && /has been refunded\. The refund of \$64\.00/.test(autos(refunded)[0].content), 'a full refund, with refund messages on: the refund message', autos(refunded).map(m => m.content))

  const shipped = world()
  await go(shipped, order({ processedAt: ago(6 * 24), displayFulfillmentStatus: 'FULFILLED' }))
  ok(autos(shipped).length === 1 && /dispatched/.test(autos(shipped)[0].content), 'shipped: the dispatch message, as before', autos(shipped).map(m => m.content))
}

console.log('WooCommerce follows the same rule')
{
  const src = readFileSync(new URL('../app/api/webhooks/woocommerce/route.ts', import.meta.url), 'utf8')
  const seen = src.indexOf('orderSeenBefore(db, companyId'), claim = src.indexOf("await db.from('order_chat_events').select('id').match(dupeKey)")
  ok(seen > 0 && claim > seen, 'earlier statuses read before this event’s claim')
  ok(/thanksTooLate\(\{\s*status, createdAt: wooDateToISO\(order\),\s*refundedTotal: \(order\.refunds/.test(src), 'with the order’s date and its refunds')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
