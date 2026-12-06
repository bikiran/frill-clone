// Runnable tests for one conversation per new order (lib/order-thread-claim,
// used by the WooCommerce webhook and lib/order-automation for Shopify).
//
// A store sends a new order's "created" and "updated" events together. Each
// delivery used to look for the customer's conversation, find none yet, and
// make one: a new customer got two conversations, one with the "Thank you for
// your recent order" text and one empty ("No messages yet"). Now the first
// delivery claims the order and the other uses the conversation it settles on.
//
//   npx tsx scripts/order-thread.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST, with the unique
// index on order_chat_events) and the text route, and makes every request take
// a moment so two deliveries really do run side by side. Made-up customers and
// orders; nothing leaves this machine. Exits non-zero if any check fails.

import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:1'
delete process.env.WOO_WEBHOOK_VERIFY

// ── A small PostgREST stand-in ──────────────────────────────────────────────
let tables = {}
let seq = 0
let sends = []
const UNIQUE = { order_chat_events: ['company_id', 'order_id', 'status'] }
const tick = () => new Promise(r => setTimeout(r, 1))

const unquote = v => v.replace(/^"(.*)"$/, '$1')
const listOf = v => v.replace(/^\(|\)$/g, '').split(',').map(s => unquote(s.trim()))
const likeRe = p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*') + '$', 'i')
const field = (r, k) => {
  const [col, key] = k.split('->>')
  return key ? r[col]?.[key] : r[col]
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
  if (method === 'POST') {
    const list = (Array.isArray(body) ? body : [body]).map(r => ({ id: `${name}-${++seq}`, created_at: new Date().toISOString(), ...r }))
    const keys = UNIQUE[name]
    if (keys && list.some(n => rows.some(r => keys.every(k => String(r[k]) === String(n[k]))))) {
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

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  const body = init.body ? JSON.parse(String(init.body)) : undefined
  if (u.pathname.startsWith('/rest/v1/')) return rest(u, method, headers, body)
  const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
  if (u.pathname.endsWith('/sms/send')) { sends.push({ via: 'sms', text: body?.text || body?.message }); return json({ ok: true, id: 'SM1' }) }
  if (u.pathname.endsWith('/api/email/reply')) { sends.push({ via: 'email', text: body?.content }); return json({ ok: true, id: 'em1' }) }
  return json({})
}

const { claimOrderThread, recordOrderThread } = await import('../lib/order-thread-claim.ts')
const { createClient } = await import('@supabase/supabase-js')
const db = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { autoRefreshToken: false, persistSession: false } })

const CO = 'co-1', STORE = 'wi-1'
const fresh = (extra = {}) => {
  seq = 0; sends = []
  tables = {
    companies: [{ id: CO, name: 'Reef & Co', order_chat_automation: { enabled: true } }],
    woocommerce_integrations: [{ id: STORE, company_id: CO, store_url: 'https://shop.example.test' }],
    twilio_integrations: [{ company_id: CO, account_sid: 'ACtest', auth_token: 'test', phone_number: '+61480000001', sms_enabled: true }],
    contacts: [], conversations: [], messages: [], order_chat_events: [], scheduled_messages: [],
    ...extra,
  }
}
const convsOf = () => tables.conversations.filter(c => c.company_id === CO)
const threadRow = (orderId, status = 'thread') => tables.order_chat_events.find(e => e.order_id === orderId && e.status === status)

// ── The claim itself ────────────────────────────────────────────────────────
console.log('Claiming an order')
{
  fresh()
  const d = db()
  const first = await claimOrderThread(d, CO, 7001, 'woocommerce')
  ok(first.mine === true, 'the first delivery has it', first)
  let naps = 0
  const second = await claimOrderThread(d, CO, 7001, 'woocommerce', {
    stepMs: 10, waitMs: 1000,
    sleep: async () => { if (++naps === 3) await recordOrderThread(d, CO, 7001, 'woocommerce', 'cv-first') },
  })
  ok(second.mine === false && second.conversationId === 'cv-first', 'the second waits, then gets the first one’s conversation', { second, naps })
  const later = await claimOrderThread(d, CO, 7001, 'woocommerce', { sleep: async () => { throw new Error('should not wait') } })
  ok(later.mine === false && later.conversationId === 'cv-first', 'a later event for the order gets it without waiting', later)
  await recordOrderThread(d, CO, 7001, 'woocommerce', 'cv-other')
  ok(threadRow(7001).conversation_id === 'cv-first', 'the conversation recorded first stays', threadRow(7001))

  const shop = await claimOrderThread(d, CO, 7001, 'shopify')
  ok(shop.mine === true && threadRow(7001, 'thread:shopify'), 'a Shopify order with the same number is its own claim', tables.order_chat_events)

  let waited = 0
  const stuck = await claimOrderThread(d, CO, 7001, 'shopify', { stepMs: 10, waitMs: 50, sleep: async ms => { waited += ms } })
  ok(stuck.mine === false && stuck.conversationId === null && waited === 50, 'if the first never records one, the wait ends', { stuck, waited })

  tables.order_chat_events.push({ id: 'old', company_id: CO, order_id: 7002, status: 'thread', conversation_id: null, created_at: new Date(Date.now() - 5 * 60_000).toISOString() })
  let napped = 0
  const old = await claimOrderThread(d, CO, 7002, 'woocommerce', { sleep: async () => { napped++ } })
  ok(old.mine === false && old.conversationId === null && napped === 0, 'a claim left minutes ago with no conversation isn’t waited on', { old, napped })

  const bad = await claimOrderThread(d, CO, 'not-a-number', 'woocommerce')
  ok(bad.mine === true && tables.order_chat_events.every(e => e.order_id !== null && !Number.isNaN(e.order_id)), 'no order number: carries on as before, nothing written')

  const broken = { from: () => ({ insert: async () => ({ error: { code: '42P01', message: 'relation "order_chat_events" does not exist' } }) }) }
  ok((await claimOrderThread(broken, CO, 7003, 'woocommerce')).mine === true, 'no table to claim in: carries on as before')
}

// ── WooCommerce: the real webhook, two deliveries at once ──────────────────
const { NextRequest } = await import('next/server')
const { wooIntegrationSecret } = await import('../lib/woo-webhook.ts')
const { POST } = await import('../app/api/webhooks/woocommerce/route.ts')

// Placed just now (GMT, as WooCommerce sends it): a "thanks for your order"
// only goes out for an order Colvy sees soon after it's placed.
const justNow = () => new Date().toISOString().slice(0, 19)
const wooOrder = (over = {}) => ({
  id: 9101, number: '1205', status: 'processing', total: '64.90', currency: 'AUD', date_created_gmt: justNow(),
  billing: { first_name: 'Dana', last_name: 'Harlow', email: 'dana.harlow@example.test', phone: '0400 555 101', address_1: '1 Test St', city: 'Testville', state: 'VIC', postcode: '3999', country: 'AU' },
  shipping_lines: [{ method_title: 'Flat rate' }],
  line_items: [{ id: 1, name: 'Test Plant', quantity: 1, total: '64.90', product_id: 501 }],
  payment_method: 'stripe', date_paid_gmt: justNow(), meta_data: [],
  ...over,
})
const deliver = async (order, topic) => {
  const raw = JSON.stringify(order)
  const sig = createHmac('sha256', wooIntegrationSecret(STORE)).update(raw, 'utf8').digest('base64')
  const res = await POST(new NextRequest(`http://127.0.0.1:1/api/webhooks/woocommerce?company=${CO}&integration=${STORE}`, {
    method: 'POST', body: raw,
    headers: { 'content-type': 'application/json', 'x-wc-webhook-topic': topic, 'x-wc-webhook-resource': 'order', 'x-wc-webhook-signature': sig, 'x-wc-webhook-source': 'https://shop.example.test/' },
  }))
  return res.status
}
const thankYous = convId => [
  ...tables.messages.filter(m => m.conversation_id === convId && /Thank you for your recent order/.test(m.content || '')),
  ...tables.scheduled_messages.filter(m => /Thank you for your recent order/.test(m.message || m.content || '')),
]

console.log('WooCommerce: "created" and "updated" for a new customer, at the same moment')
{
  fresh()
  const statuses = await Promise.all([deliver(wooOrder(), 'order.created'), deliver(wooOrder(), 'order.updated')])
  ok(statuses.every(s => s === 200), 'both deliveries answered', statuses)
  const convs = convsOf()
  ok(convs.length === 1, 'one conversation, not two', convs.map(c => ({ id: c.id, subject: c.subject })))
  ok(tables.contacts.filter(c => c.company_id === CO).length === 1, 'one contact', tables.contacts.map(c => c.id))
  const cv = convs[0]
  ok(cv?.sms_number && cv?.contact_id === tables.contacts[0]?.id, 'it is the customer’s, set up to text', cv)
  ok(thankYous(cv?.id).length === 1, 'with the one “Thank you for your recent order” message', tables.messages.map(m => m.content))
  ok(threadRow(9101)?.conversation_id === cv?.id, 'the order records its conversation', threadRow(9101))

  const t0 = Date.now()
  await deliver(wooOrder({ status: 'completed' }), 'order.updated')
  const done = tables.order_chat_events.find(e => e.order_id === 9101 && e.status === 'completed')
  ok(convsOf().length === 1 && done?.conversation_id === cv.id && tables.messages.some(m => m.conversation_id === cv.id && m.metadata?.status === 'completed'), 'a later status lands in the same conversation', { convs: convsOf().map(c => c.id), done })
  ok(Date.now() - t0 < 2000, 'without waiting', Date.now() - t0)
}

console.log('WooCommerce: "pending" then "processing" at once')
{
  fresh()
  await Promise.all([deliver(wooOrder({ status: 'pending', date_paid: null }), 'order.created'), deliver(wooOrder(), 'order.updated')])
  ok(convsOf().length === 1 && tables.contacts.length === 1, 'still one conversation and one contact', convsOf().map(c => c.id))
  ok(thankYous(convsOf()[0]?.id).length === 1, 'and the thank-you once')
}

console.log('WooCommerce: a customer who already has a conversation')
{
  fresh({
    contacts: [{ id: 'ct-dana', company_id: CO, name: 'Dana Harlow', email: 'dana.harlow@example.test', phone: '+61400555101' }],
    conversations: [{ id: 'cv-old', company_id: CO, contact_id: 'ct-dana', channel: 'sms', status: 'open', subject: 'Dana Harlow', sms_number: '+61400555101', last_message_at: '2026-11-01T00:00:00Z' }],
  })
  await Promise.all([deliver(wooOrder(), 'order.created'), deliver(wooOrder(), 'order.updated')])
  ok(convsOf().length === 1 && convsOf()[0].id === 'cv-old', 'the order goes into it, as before', convsOf().map(c => c.id))
  ok(thankYous('cv-old').length === 1, 'with the thank-you once')
}

// ── One line per order ──────────────────────────────────────────────────────
// A Prexty in-store sale reaches WooCommerce already paid and completed, so
// WooCommerce sends "processing" and "completed" a second apart. Each looked
// for the order's line and posted one if it found none; the line is now
// claimed once (lib/order-line). Repeats already in threads (from that, or
// from merging two conversations that each had the order) are left out of
// the thread (lib/order-line-keys).
const orderLines = convId => tables.messages.filter(m => m.conversation_id === convId && m.metadata?.order_event)
const inStore = (over = {}) => wooOrder({
  id: 9301, number: '132863', total: '2620.00', payment_method: 'prexty_pos',
  meta_data: [{ key: '_prexty_source', value: 'pos' }, { key: '_prexty_sale_id', value: 'R51621' }, { key: '_prexty_outlet', value: 'Somerton' }],
  ...over,
})

console.log('WooCommerce: an in-store sale’s "processing" and "completed" at the same moment')
{
  // A customer who already has a conversation, so both deliveries run side by side.
  fresh({
    contacts: [{ id: 'ct-dana', company_id: CO, name: 'Dana Harlow', email: 'dana.harlow@example.test', phone: '+61400555101' }],
    conversations: [{ id: 'cv-old', company_id: CO, contact_id: 'ct-dana', channel: 'sms', status: 'open', subject: 'Dana Harlow', sms_number: '+61400555101', last_message_at: '2026-11-01T00:00:00Z' }],
  })
  await Promise.all([deliver(inStore(), 'order.created'), deliver(inStore({ status: 'completed' }), 'order.updated')])
  const cv = convsOf()[0]
  const lines = orderLines(cv?.id)
  ok(convsOf().length === 1 && cv.id === 'cv-old' && lines.length === 1, 'the sale shows once', lines.map(m => m.content))
  ok(/In-store sale R51621/.test(lines[0]?.content || '') && lines[0]?.metadata?.status === 'completed', 'as the completed in-store sale', lines[0])
  ok(tables.order_chat_events.filter(e => e.order_id === 9301 && String(e.status).startsWith('line:')).length === 1, 'one claim for its line')
}

console.log('WooCommerce: statuses that arrive out of order')
{
  fresh()
  await deliver(wooOrder({ status: 'completed' }), 'order.updated')
  await deliver(wooOrder(), 'order.created')
  const lines = orderLines(convsOf()[0]?.id)
  ok(lines.length === 1 && lines[0].metadata?.status === 'completed', 'a late “processing” doesn’t roll the line back', lines.map(m => m.metadata?.status))
  await deliver(wooOrder({ status: 'refunded' }), 'order.updated')
  ok(orderLines(convsOf()[0]?.id)[0]?.metadata?.status === 'refunded', 'a refund after completion still shows', orderLines(convsOf()[0]?.id).map(m => m.metadata?.status))
}

console.log('Threads that already show an order twice')
{
  const { repeatedOrderLines, orderLineKey, statusMovesOn } = await import('../lib/order-line-keys.ts')
  const thread = [
    { id: 'm1', sender_type: 'agent', content: 'Payment request' },
    { id: 'm2', sender_type: 'system', metadata: { order_event: true, order_id: 132863, status: 'completed' } },
    { id: 'm3', sender_type: 'system', metadata: { order_event: true, order_id: '132863', status: 'processing' } },
    { id: 'm4', sender_type: 'system', metadata: { order_event: true, order_id: 777, channel: 'shopify' } },
    { id: 'm5', sender_type: 'system', metadata: { order_event: true, order_id: 777 } },
    { id: 'm6', sender_type: 'system', metadata: { prexty_order: true, prexty_order_id: 'R1' } },
    { id: 'm7', sender_type: 'system', metadata: { prexty_order: true, prexty_order_id: 'R1' } },
    { id: 'm8', sender_type: 'visitor', metadata: { order_event: true, order_id: 132863 } },
  ]
  const repeats = repeatedOrderLines(thread)
  ok(repeats.has('m3') && !repeats.has('m2'), 'the repeat is left out, the first line stays', [...repeats])
  ok(!repeats.has('m4') && !repeats.has('m5'), 'a Shopify and a WooCommerce order with the same number are different orders', [...repeats])
  ok(repeats.has('m7') && !repeats.has('m6'), 'Prexty sale lines too', [...repeats])
  ok(!repeats.has('m1') && !repeats.has('m8') && orderLineKey(thread[0]) === null, 'nothing else is touched', [...repeats])
  ok(statusMovesOn('processing', 'completed') && !statusMovesOn('completed', 'processing') && statusMovesOn('completed', 'refunded') && statusMovesOn(null, 'pending'), 'which status changes a line shows')
  const view = readFileSync(new URL('../components/inbox/ThreadMessages.tsx', import.meta.url), 'utf8')
  ok(/repeatedOrderLines\(messages\)/.test(view), 'the inbox thread leaves repeats out')
}

// ── Shopify (lib/order-automation), two deliveries at once ─────────────────
const { runOrderAutomation } = await import('../lib/order-automation.ts')
const shopOrder = (over = {}) => ({
  channel: 'shopify', externalId: '5700000001001', number: '1042', status: 'processing', total: 89.5, currency: 'AUD',
  email: 'sam.reed@example.test', phone: '+61400555202', firstName: 'Sam', lastName: 'Reed', address: null, isPos: false,
  shippingMethod: 'Flat rate', createdAt: new Date().toISOString(), ...over,
})
const hooks = { priorConversationId: async () => null, persist: async () => {} }

console.log('Shopify: create and update for a new customer, at the same moment')
{
  fresh()
  await Promise.all([runOrderAutomation(db(), CO, shopOrder(), hooks), runOrderAutomation(db(), CO, shopOrder(), hooks)])
  const convs = convsOf()
  ok(convs.length === 1, 'one conversation, not two', convs.map(c => c.id))
  ok(tables.contacts.length === 1, 'one contact', tables.contacts.map(c => c.id))
  ok(thankYous(convs[0]?.id).length === 1, 'with the thank-you once')
  ok(threadRow(5700000001001, 'thread:shopify')?.conversation_id === convs[0]?.id, 'the order records its conversation', tables.order_chat_events)
}

// ── Shopify, through its own entry point (what the webhook's orders/create
// and orders/updated both run), with an order as Shopify returns it ─────────
const { runShopifyOrderAutomations } = await import('../lib/shopify-automation.ts')
const shopifyOrder = (over = {}) => ({
  id: 'gid://shopify/Order/5700000002002', legacyResourceId: '5700000002002', name: '#1043',
  displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'UNFULFILLED', cancelledAt: null,
  totalPriceSet: { shopMoney: { amount: '42.00' } }, totalRefundedSet: { shopMoney: { amount: '0.0' } }, currencyCode: 'AUD',
  email: 'drew.hollis@example.test', phone: null, sourceName: 'web',
  billingAddress: { firstName: 'Drew', lastName: 'Hollis', phone: '+61400555303', address1: '2 Test Rd', city: 'Testville', provinceCode: 'VIC', zip: '3999', countryCodeV2: 'AU' },
  shippingAddress: { firstName: 'Drew', lastName: 'Hollis', phone: '+61400555303', address1: '2 Test Rd', city: 'Testville', provinceCode: 'VIC', zip: '3999', countryCodeV2: 'AU' },
  shippingLines: { nodes: [{ title: 'Standard' }] }, customAttributes: [], processedAt: new Date().toISOString(),
  ...over,
})

console.log('Shopify webhook path: orders/create and orders/updated for a new customer, at the same moment')
{
  // The webhook saves the order (upsertShopifyOrder) before its automations run.
  fresh({ orders: [{ id: 'ord-1', company_id: CO, sales_channel: 'shopify', external_order_id: '5700000002002', conversation_id: null }] })
  await Promise.all([runShopifyOrderAutomations(db(), CO, shopifyOrder()), runShopifyOrderAutomations(db(), CO, shopifyOrder())])
  const convs = convsOf()
  ok(convs.length === 1, 'one conversation, not two', convs.map(c => ({ id: c.id, subject: c.subject })))
  ok(tables.contacts.length === 1, 'one contact', tables.contacts.map(c => c.id))
  ok(convs[0]?.sms_number === '+61400555303' && convs[0]?.sms_enabled, 'set up to text the customer', convs[0])
  ok(thankYous(convs[0]?.id).length === 1, 'with the one thank-you')
  ok(tables.orders[0].conversation_id === convs[0]?.id, 'the order points at it')

  await runShopifyOrderAutomations(db(), CO, shopifyOrder({ displayFulfillmentStatus: 'FULFILLED' }))
  ok(convsOf().length === 1 && tables.order_chat_events.some(e => e.status === 'completed' && e.conversation_id === convs[0]?.id), 'fulfilled later: the same conversation', tables.order_chat_events)
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
