// Runnable tests for Prexty's online store in Colvy (lib/prexty-store, the
// Prexty webhook's store events) and Send receipt on a Prexty sale line
// (app/api/orders/receipt with prextyOrderId):
//
//   • Send receipt: a Prexty sale line in a conversation opens its receipt,
//     for that conversation's customer, and texts it into that conversation
//   • cart.abandoned: the shopper's cart becomes an abandoned cart with its
//     conversation, once; the cart message (Order Automation) then texts it
//   • cart.recovered: the cart became an order, so no cart message goes out
//   • waitlist.join: "Notify me" puts the shopper on the waitlist, once
//   • stock.back: everyone waiting on that product is texted, within sending
//     hours, only when automatic back-in-stock messages are on
//
//   npx tsx scripts/prexty-store.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST), sign-in and the
// text route. Made-up business, shoppers and products; numbers in ACMA's
// fiction ranges. Exits non-zero if any check fails.

import { readFileSync } from 'node:fs'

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
  if (u.pathname.endsWith('/api/telnyx/sms/send')) {
    sends.push(body)
    const a = smsAnswer(body)
    return new Response(JSON.stringify(a), { status: a.optedOut ? 409 : 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}

const CO = '11111111-1111-4111-8111-111111111111'
const OTHER = '33333333-3333-4333-8333-333333333333'
const OWNER = '22222222-2222-4222-8222-222222222222'
let tz = 'Australia/Melbourne'
const fresh = (over = {}) => {
  seq = 0; sends = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  tables = {
    companies: [
      { id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', abn_acn: '12 345 678 901', owner_id: OWNER, waitlist_settings: { auto_notify: true, timezone: tz }, ...over },
      { id: OTHER, name: 'Someone Else', slug: 'someoneelse', owner_id: '44444444-4444-4444-8444-444444444444' },
    ],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', is_active: true }],
    // The business's texting number (02 5550 1234).
    telnyx_integrations: [{ company_id: CO, api_key: 'test-key-not-real', phone_number: '+61255501234' }],
    contacts: [], conversations: [], messages: [], order_chat_events: [], prexty_receipts: [], notifications: [],
    abandoned_carts: [], abandoned_cart_hits: [], stock_waitlist: [], short_links: [], team_members: [],
  }
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const { POST: receiptRoute } = await import('../app/api/orders/receipt/route.ts')
const { isWithinSendingHours } = await import('../lib/campaign-sender.ts')
const { createClient } = await import('@supabase/supabase-js')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, 'test-only', { auth: { autoRefreshToken: false, persistSession: false } })

const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { status: res.status, ...(await res.json()) }
}
const receipt = async (body, auth = 'owner-token') => {
  const res = await receiptRoute(new NextRequest('https://app.colvy.com/api/orders/receipt', { method: 'POST', body: JSON.stringify({ companyId: CO, ...body }), headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) } }))
  return { status: res.status, ...(await res.json()) }
}

// A zone where it is (or isn't) 9am–8pm right now, so the hours rule is tested at any time of day.
const zones = Array.from({ length: 25 }, (_, i) => i - 12).map(h => (h === 0 ? 'Etc/GMT' : `Etc/GMT${h > 0 ? '+' : '-'}${Math.abs(h)}`))
const dayZone = zones.find(z => isWithinSendingHours(new Date(), z) && isWithinSendingHours(new Date(Date.now() + 15 * 60000), z))
const nightZone = zones.find(z => !isWithinSendingHours(new Date(), z))

console.log('Send receipt on a Prexty sale line')
{
  fresh()
  await post({ event: 'order.created', id: 90210, invoice_no: 'R50806', status: 'completed', total: 59.9, currency: 'AUD', outlet_name: 'Somerton',
    items: [{ name: 'Test Plant', qty: 1, price: 59.9 }], customer: { id: 77, name: 'Sam Example', mobile: '0491 570 156' } })
  const conv = tables.conversations[0]
  const line = tables.messages.find(m => m.metadata?.prexty_order)
  ok(conv && line && String(line.metadata.prexty_order_id) === '90210', 'the sale line names the sale', line)

  const prep = await receipt({ prextyOrderId: '90210', conversationId: conv.id, action: 'prepare' })
  const rec = tables.prexty_receipts[0]
  ok(prep.status === 200 && prep.key === `pos:${rec.id}` && /\/receipt\//.test(prep.url || '') && prep.receipt?.number === 'R50806', 'opens that sale’s receipt', prep)
  const digits = v => String(v || '').replace(/\D/g, '')
  ok(/491570156$/.test(digits(prep.to?.phone)) && prep.to?.name === 'Sam Example', 'for its customer', prep.to)

  const sent = await receipt({ prextyOrderId: '90210', conversationId: conv.id, action: 'send', channel: 'sms', to: '0491 570 156' })
  ok(sent.status === 200 && sends.length === 1 && sends[0].conversationId === conv.id && /R50806/.test(sends[0].text), 'texted into that conversation', { sent, sends })

  // An older sale Colvy kept before it knew whose it was.
  rec.contact_id = null
  const old = await receipt({ prextyOrderId: '90210', conversationId: conv.id, action: 'prepare' })
  ok(old.status === 200 && /491570156$/.test(digits(old.to?.phone)), 'an older sale: for the conversation’s customer', old.to)

  const theirs = { id: crypto.randomUUID(), company_id: OTHER, contact_id: null }
  tables.conversations.push(theirs)
  const cross = await receipt({ prextyOrderId: '90210', conversationId: theirs.id, action: 'prepare' })
  ok(cross.status === 200 && !cross.to?.phone, 'another business’s conversation is ignored', cross.to)

  ok((await receipt({ prextyOrderId: '11', action: 'prepare' })).status === 404, 'a sale Colvy doesn’t hold: no receipt')
  ok((await receipt({ prextyOrderId: '90210', action: 'prepare' }, null)).status === 403, 'signed out: refused')

  const thread = readFileSync(new URL('../components/inbox/ThreadMessages.tsx', import.meta.url), 'utf8')
  ok(/sm\.prexty_order_id/.test(thread) && /prextyOrderId: posReceipt, conversationId: selected\?\.id/.test(thread) && /Send receipt/.test(thread), 'the thread offers Send receipt on a Prexty sale line')
}

const cart = (over = {}) => ({
  event: 'cart.abandoned',
  cart: {
    id: 'c-55', url: 'https://shop.petsupplytest.example/checkout?cart=c-55', currency: 'AUD', subtotal: 50, total: 55,
    items: [
      { product_id: 12, variant_id: 34, name: 'Test Plant', sku: 'TP1', qty: 1, price: 40, image: 'https://shop.petsupplytest.example/img/tp1.jpg' },
      { product_id: 13, variant_id: 35, name: 'Plant Food', qty: 2, price: 5 },
    ],
  },
  customer: { name: 'Alex Shopper', email: 'alex@example.test', mobile: '0491 570 157' },
  ...over,
})

console.log('Abandoned cart')
{
  fresh({ order_chat_automation: { cart_recovery: { enabled: true, delay_minutes: 30, enabled_at: '2026-01-01T00:00:00Z', timezone: dayZone } } })
  const r = await post(cart())
  const c = tables.abandoned_carts[0]
  ok(r.status === 200 && r.ok && r.handled && r.isNew, 'saved', r)
  ok(c && c.external_id === 'prexty:c-55' && c.status === 'abandoned' && c.phone === '+61491570157' && c.email === 'alex@example.test' && c.total === 55 && c.cart_url === 'https://shop.petsupplytest.example/checkout?cart=c-55', 'as an abandoned cart: who, total and the link back', c)
  ok(c?.items?.length === 2 && c.items[0].name === 'Test Plant' && c.items[0].variation_id === 34 && c.items[1].quantity === 2, 'with its items', c?.items)
  const conv = tables.conversations.find(x => x.id === c?.conversation_id)
  ok(conv && conv.subject === 'Abandoned cart' && tables.messages.filter(m => m.metadata?.abandoned_cart).length === 1, 'in a conversation, with the cart in it', conv)
  ok(tables.notifications.length === 1, 'the team is told, as for any store', tables.notifications.length)

  const again = await post(cart())
  ok(again.handled && again.isNew === false && tables.abandoned_carts.length === 1 && tables.messages.filter(m => m.metadata?.abandoned_cart).length === 1 && tables.notifications.length === 1, 'sent again: one cart, one message, one alert', again)

  // The cart message (Order Automation), once the cart has sat for its delay.
  c.updated_at = new Date(Date.now() - 45 * 60000).toISOString()
  const { runCartRecovery } = await import('../lib/cart-recovery.ts')
  const run = await runCartRecovery(db, { origin: 'https://colvy.com' })
  ok(run.sent === 1 && sends.length === 1 && sends[0].to === '+61491570157' && /Hi Alex, you left Test Plant and 1 more item in your cart at Pet Supply Test/.test(sends[0].text), 'the cart message texts them', { run, sends })
  ok(/https?:\/\/\S+/.test(sends[0]?.text || ''), 'with a link back to their cart', sends[0]?.text)
  const twice = await runCartRecovery(db, { origin: 'https://colvy.com' })
  ok(twice.sent === 0 && sends.length === 1, 'once', twice)
}

console.log('Cart recovered')
{
  fresh({ order_chat_automation: { cart_recovery: { enabled: true, delay_minutes: 30, enabled_at: '2026-01-01T00:00:00Z', timezone: dayZone } } })
  await post(cart())
  const c = tables.abandoned_carts[0]
  const r = await post({ event: 'cart.recovered', cart: { id: 'c-55' }, order: { id: 501, number: 'W1001', total: 55 }, customer: { email: 'alex@example.test' } })
  ok(r.handled && c.status === 'recovered' && c.recovered_order_id === 'W1001', 'the cart is marked bought', { r, c })
  ok(tables.messages.some(m => m.metadata?.cart_recovered && /order #W1001 placed \(\$55\.00\)/.test(m.content)), 'and the thread says so')
  ok(tables.conversations.find(x => x.id === c.conversation_id)?.cart_status === 'recovered', 'the conversation reads recovered')

  c.updated_at = new Date(Date.now() - 45 * 60000).toISOString()
  const { runCartRecovery } = await import('../lib/cart-recovery.ts')
  const run = await runCartRecovery(db, { origin: 'https://colvy.com' })
  ok(run.sent === 0 && sends.length === 0, 'no cart message for it', run)

  const reopen = await post(cart())
  ok(reopen.handled === false && c.status === 'recovered', 'the same cart sent again stays bought', reopen)
  const twice = await post({ event: 'cart.recovered', cart: { id: 'c-55' }, order: { id: 501, number: 'W1001' } })
  ok(twice.handled === false && tables.messages.filter(m => m.metadata?.cart_recovered).length === 1, 'recovered twice: said once', twice)
}

console.log('Carts Colvy can’t use')
{
  fresh()
  const anon = await post(cart({ customer: { name: 'No Details' } }))
  ok(anon.ok && anon.handled === false && tables.abandoned_carts.length === 0, 'no email or mobile: nothing saved', anon)
  const noId = await post(cart({ cart: { items: [] } }))
  ok(noId.handled === false && tables.abandoned_carts.length === 0, 'no cart id: nothing saved', noId)
  const bad = await post(cart(), 'not-a-token')
  ok(bad.status === 401 && tables.abandoned_carts.length === 0, 'an unknown token: refused', bad)
  const unknown = await post({ event: 'cart.recovered', cart: { id: 'nope' } })
  ok(unknown.ok && unknown.handled === false, 'recovering a cart Colvy never saw', unknown)
  const proto = await post({ event: 'constructor' })
  ok(proto.status === 200 && !('supabaseUrl' in proto) && !('rest' in proto), 'an event named like a built-in isn’t run as a store event', proto)
}

const join = (over = {}) => ({
  event: 'waitlist.join',
  product: { id: 12, variant_id: 34, name: 'Test Plant - Large', url: 'https://shop.petsupplytest.example/product/test-plant', image: 'https://shop.petsupplytest.example/img/tp1.jpg' },
  customer: { name: 'Jo Waiting', mobile: '0491 570 158' },
  ...over,
})
// The waitlist's one-open-entry-per-person-per-item index (V445).
UNIQUE_FN.stock_waitlist = (r, n) => r.company_id === n.company_id && ['waiting', 'queued'].includes(r.status || 'waiting')
  && String(r.contact_id || r.phone || r.email) === String(n.contact_id || n.phone || n.email)
  && String(r.prexty_variant_id ?? `p${r.prexty_product_id}`) === String(n.prexty_variant_id ?? `p${n.prexty_product_id}`)
  && (n.prexty_product_id != null || String(r.item_name).toLowerCase() === String(n.item_name).toLowerCase())

console.log('Back in stock: joining')
{
  tz = dayZone; fresh()
  const r = await post(join())
  const w = tables.stock_waitlist[0]
  ok(r.ok && r.joined && r.via === 'sms', 'joined', r)
  ok(w && w.prexty_product_id === 12 && w.prexty_variant_id === 34 && w.item_name === 'Test Plant - Large' && w.phone === '+61491570158' && w.item_url === 'https://shop.petsupplytest.example/product/test-plant' && w.source === 'website', 'on the waitlist for that size, with the link back', w)
  const twice = await post(join())
  ok(twice.joined && twice.duplicate && tables.stock_waitlist.length === 1, 'joining twice: once', twice)
  const email = await post(join({ customer: { email: 'pat@example.test' } }))
  ok(email.joined && email.via === 'email', 'by email', email)
  const bad = await post(join({ customer: { mobile: '12' } }))
  ok(bad.joined === false && /mobile/.test(bad.error), 'a number that isn’t one: said plainly', bad)
  const none = await post(join({ customer: {} }))
  ok(none.joined === false && /mobile number or email/.test(none.error), 'no details: said plainly', none)
  const noProduct = await post(join({ product: { name: 'Mystery' } }))
  ok(noProduct.joined === false, 'no product id: not joined', noProduct)
}

console.log('Back in stock: before migration V445')
{
  fresh()
  failPost = (name, body) => name === 'stock_waitlist' && 'prexty_product_id' in body ? { code: 'PGRST204', message: "Could not find the 'prexty_product_id' column of 'stock_waitlist' in the schema cache" } : null
  const r = await post(join())
  ok(r.joined && tables.stock_waitlist.length === 1 && tables.stock_waitlist[0].item_name === 'Test Plant - Large' && !('prexty_product_id' in tables.stock_waitlist[0]), 'kept by name, so it can still be notified from Waitlists', r)
}

console.log('Back in stock: restocked')
{
  tz = dayZone; fresh()
  await post(join())                                                         // this size
  await post(join({ product: { id: 12, name: 'Test Plant' }, customer: { name: 'Any Size', mobile: '0491 570 159' } })) // any size
  await post(join({ product: { id: 99, variant_id: 98, name: 'Other Thing' }, customer: { mobile: '0491 570 160' } }))  // something else
  const r = await post({ event: 'stock.back', items: [{ product_id: 12, variant_id: 34, name: 'Test Plant - Large' }] })
  ok(r.ok && r.handled && r.sent === 2 && sends.length === 2, 'everyone waiting on it is texted', { r, sends })
  ok(sends.some(s => s.to === '+61491570158' && /Test Plant - Large is back in stock at Pet Supply Test/.test(s.text)), 'with the waitlist message', sends)
  ok(!sends.some(s => s.to === '+61491570160') && tables.stock_waitlist.find(w => w.prexty_product_id === 99)?.status === 'waiting', 'nobody waiting on something else', tables.stock_waitlist)
  const again = await post({ event: 'stock.back', items: [{ product_id: 12, variant_id: 34 }] })
  ok(again.sent === 0 && sends.length === 2, 'restocked again: not texted twice', again)

  tz = nightZone; fresh()
  await post(join())
  const night = await post({ event: 'stock.back', items: [{ product_id: 12, variant_id: 34 }] })
  ok(night.queued === 1 && sends.length === 0 && tables.stock_waitlist[0].status === 'queued', 'outside 9am–8pm: held for the morning', night)

  tz = dayZone; fresh({ waitlist_settings: { auto_notify: false, timezone: dayZone } })
  await post(join())
  const off = await post({ event: 'stock.back', items: [{ product_id: 12, variant_id: 34 }] })
  ok(off.handled === false && sends.length === 0 && tables.stock_waitlist[0].status === 'waiting', 'automatic messages off: nobody texted', off)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
