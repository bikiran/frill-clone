// Runnable tests for payment links that were paid but stayed "Awaiting
// payment" (lib/payment-links, the Stripe webhook, the thank-you page, the
// /pay/<id> link and app/api/stripe/chat-payment/mark-paid):
//
//   • a link gets a new Stripe checkout when the last one expired, and only
//     the newest was on file: a customer who paid on an earlier one was never
//     matched. Now it's found (by the payment's id, or for older links by
//     conversation and amount), never counted twice, and confirmed as usual
//   • the webhook and thank-you page find the payment the same way
//   • a pending card can be checked with Stripe now, or marked as paid by hand
//     (paid another way): PAID, a team note, the audit log, no customer message
//
//   npx tsx scripts/payment-link-paid.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST), sign-in and the
// text route, and a stand-in plays Stripe. Made-up business, customer and
// payments; numbers in ACMA's fiction ranges. Exits non-zero if any check fails.

import { readFileSync } from 'node:fs'
import https from 'node:https'

// Nothing here may reach Stripe: its SDK makes its own HTTPS requests (not
// fetch), so they're stopped at the socket and counted.
let stripeCalls = 0
const realRequest = https.request
https.request = function (opts, ...rest) {
  const host = typeof opts === 'string' ? new URL(opts).hostname : String(opts?.hostname || opts?.host || '')
  if (/(^|\.)stripe\.com$/.test(host)) { stripeCalls++; throw new Error('Stripe is not called from tests') }
  return realRequest.call(this, opts, ...rest)
}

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
const CONV = '55555555-5555-4555-8555-555555555555'
const MSG = '66666666-6666-4666-8666-666666666666'
const PAY = '77777777-7777-4777-8777-777777777777'
process.env.STRIPE_SECRET_KEY = 'sk_test_made_up'

// The link was made 30 hours ago: within the 2 days in which the customer is
// still texted when the payment is found. A fixed date stopped that once passed.
const MADE = new Date(Math.floor((Date.now() - 30 * 3600_000) / 60_000) * 60_000).toISOString()
const at = iso => Math.floor(Date.parse(iso) / 1000)
const fresh = () => {
  seq = 0; sends = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', owner_id: OWNER }],
    team_members: [{ company_id: CO, user_id: '88888888-8888-4888-8888-888888888888', role: 'viewer', status: 'active' }],
    contacts: [{ id: '99999999-9999-4999-8999-999999999999', company_id: CO, name: 'Sam Example', phone: '+61491570156' }],
    conversations: [{ id: CONV, company_id: CO, contact_id: '99999999-9999-4999-8999-999999999999', channel: 'sms', sms_number: '+61491570156' }],
    messages: [{ id: MSG, conversation_id: CONV, company_id: CO, sender_type: 'agent', message_type: 'payment', content: 'Payment request: $2620.00 AUD',
      message_payload: { amount_cents: 262000, currency: 'aud', description: 'Sam Example', status: 'pending', checkout_url: 'https://petsupplytest.colvy.com/l/abc1234' } }],
    chat_payments: [{ id: PAY, company_id: CO, conversation_id: CONV, message_id: MSG, amount_cents: 262000, currency: 'aud', description: 'Sam Example',
      status: 'pending', stripe_session_id: 'cs_second', checkout_url: 'https://petsupplytest.colvy.com/l/abc1234', created_at: MADE }],
    conversation_events: [], short_links: [], link_conversions: [], activity_logs: [], notifications: [],
  }
}

// A stand-in for Stripe: the checkouts on the business's account.
let sessions = [], listed = 0
const session = (o) => ({ object: 'checkout.session', status: 'complete', payment_status: 'paid', amount_total: 262000, payment_intent: { id: `pi_${o.id}`, latest_charge: { created: at(MADE) + 120, receipt_url: `https://pay.stripe.example/receipts/${o.id}`, payment_method_details: { card: { brand: 'visa', last4: '4242' } } } }, metadata: { kind: 'chat_payment', companyId: CO, conversationId: CONV }, ...o })
const fakeStripe = () => ({
  checkout: { sessions: {
    retrieve: async (id) => { const x = sessions.find(y => y.id === id); if (!x) throw new Error(`No such checkout.session: '${id}'`); return x },
    list: async (p) => { listed++; return { data: sessions.filter(x => (!p?.status || x.status === p.status) && (!p?.created?.gte || x.created >= p.created.gte)) } },
  } },
})

const { reconcilePayments, findPaidSession, pendingPaymentForSession } = await import('../lib/payment-links.ts')
const { NextRequest } = await import('next/server')
const { POST: markPaid } = await import('../app/api/stripe/chat-payment/mark-paid/route.ts')
const { createClient } = await import('@supabase/supabase-js')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, 'test-only', { auth: { autoRefreshToken: false, persistSession: false } })
const pay = () => tables.chat_payments.find(p => p.id === PAY)
const card = () => tables.messages.find(m => m.id === MSG)
const reconcile = (o = {}) => reconcilePayments(db, [{ ...pay() }], { stripeFor: fakeStripe, ...o })

console.log('Paid on an earlier checkout of the link')
{
  // The customer paid on the first checkout; opening the link again later made
  // a second one, which is the one on file. Before: never matched.
  fresh(); listed = 0
  sessions = [
    session({ id: 'cs_first', created: at(MADE) + 5, metadata: { kind: 'chat_payment', companyId: CO, conversationId: CONV, paymentId: PAY } }),
    session({ id: 'cs_second', created: at(MADE) + 26 * 3600, status: 'open', payment_status: 'unpaid', payment_intent: null }),
  ]
  const r = await reconcile()
  ok(r.updated === 1 && r.results[0].status === 'paid', 'found and confirmed', r)
  ok(pay().status === 'paid' && pay().stripe_session_id === 'cs_first' && pay().stripe_payment_intent === 'pi_cs_first', 'the payment points at the checkout that was paid', pay())
  ok(card().message_payload.status === 'paid' && card().message_payload.card_last4 === '4242', 'the card turns PAID, with the card used', card().message_payload)
  ok(tables.messages.some(m => m.metadata?.payment_confirmed && /Payment received — \$2620\.00 AUD/.test(m.content)), '“Payment received” in the thread')
  ok(sends.length === 1 && /has been received/.test(sends[0].text), 'the customer is told, as for any payment', sends)
}

console.log('Links made before payment ids (matched by conversation and amount)')
{
  fresh()
  sessions = [
    session({ id: 'cs_first', created: at(MADE) + 5 }),
    session({ id: 'cs_second', created: at(MADE) + 26 * 3600, status: 'expired', payment_status: 'unpaid', payment_intent: null }),
  ]
  const r = await reconcile()
  ok(r.updated === 1 && pay().stripe_session_id === 'cs_first', 'found', r)

  // The same checkout is never counted for two payments.
  fresh()
  tables.chat_payments.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', company_id: CO, conversation_id: CONV, amount_cents: 262000, status: 'paid', stripe_session_id: 'cs_first', created_at: MADE })
  const twice = await reconcile()
  ok(twice.updated === 0 && pay().status === 'pending', 'already counted for another payment: not used again', twice)

  // Another amount, another conversation, or another payment's id: not this one.
  fresh()
  sessions = [
    session({ id: 'cs_a', created: at(MADE) + 5, amount_total: 99900 }),
    session({ id: 'cs_b', created: at(MADE) + 5, metadata: { kind: 'chat_payment', companyId: CO, conversationId: 'another' } }),
    session({ id: 'cs_c', created: at(MADE) + 5, metadata: { kind: 'chat_payment', companyId: CO, conversationId: CONV, paymentId: 'someone-else' } }),
    session({ id: 'cs_d', created: at(MADE) - 3 * 86400 }),
    session({ id: 'cs_second', created: at(MADE) + 26 * 3600, status: 'expired', payment_status: 'unpaid', payment_intent: null }),
  ]
  ok((await reconcile()).updated === 0 && pay().status === 'pending', 'other amounts, conversations, payments or older checkouts: not matched')
}

console.log('Nothing to find')
{
  // The checkout on file is the first one and still open: Colvy doesn't search on every poll.
  fresh(); listed = 0
  sessions = [session({ id: 'cs_second', created: at(MADE) + 2, status: 'open', payment_status: 'unpaid', payment_intent: null })]
  const r = await reconcile()
  ok(r.updated === 0 && r.results[0].status === 'unpaid' && listed === 0, 'still open and unpaid: says so, without a search', { r, listed })
  // Asked by hand: it searches either way.
  await reconcile({ searchAlways: true })
  ok(listed === 1 && pay().status === 'pending', 'Check with Stripe looks through the other checkouts too', listed)
  ok(r.results[0].message_id === MSG, 'the answer names the card it is for', r.results[0])
}

console.log('The webhook and thank-you page, told which checkout was paid')
{
  fresh()
  const s1 = session({ id: 'cs_first', created: at(MADE) + 5, metadata: { kind: 'chat_payment', companyId: CO, conversationId: CONV, paymentId: PAY } })
  const p1 = await pendingPaymentForSession(db, CO, s1)
  ok(p1?.id === PAY && pay().stripe_session_id === 'cs_first', 'by the payment’s id, and pointed at that checkout', pay())
  fresh()
  const legacy = await pendingPaymentForSession(db, CO, session({ id: 'cs_first', created: at(MADE) + 5 }))
  ok(legacy?.id === PAY, 'an older link: by conversation and amount', legacy)
  fresh()
  ok(await pendingPaymentForSession(db, OTHER, s1) === null, 'another business’s checkout: nothing')
  ok(await pendingPaymentForSession(db, CO, session({ id: 'cs_x', amount_total: 100 })) === null, 'another amount: nothing')
  const hook = readFileSync(new URL('../app/api/stripe/webhook/route.ts', import.meta.url), 'utf8')
  ok(/pendingPaymentForSession\(supabase, String\(meta\.companyId\), session\)/.test(hook), 'the Stripe webhook falls back to it')
  const summary = readFileSync(new URL('../app/api/pay/summary/route.ts', import.meta.url), 'utf8')
  ok(/pendingPaymentForSession\(db, companyId, session\)/.test(summary), 'and so does the thank-you page')
  const link = readFileSync(new URL('../app/pay/[id]/route.ts', import.meta.url), 'utf8')
  ok(/reconcilePayments\(db, \[pay\]\)[\s\S]*pay\/success[\s\S]*createChatCheckoutSession[\s\S]*paymentId: pay\.id/.test(link), 'the link checks for an earlier payment before making a new checkout, and tags the new one')
  const checkout = readFileSync(new URL('../lib/chat-checkout.ts', import.meta.url), 'utf8')
  ok(/paymentId: opts\.paymentId/.test(checkout) && /colvyPaymentId: opts\.paymentId/.test(checkout), 'every pay-link checkout carries its payment’s id')
}

const call = async (body, auth = 'owner-token') => {
  const res = await markPaid(new NextRequest('https://app.colvy.com/api/stripe/chat-payment/mark-paid', { method: 'POST', body: JSON.stringify({ companyId: CO, messageId: MSG, ...body }), headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) } }))
  return { ...(await res.json()), http: res.status }
}

console.log('Mark as paid (paid another way)')
{
  fresh()
  const r = await call({ action: 'mark_paid' })
  ok(r.http === 200 && r.status === 'paid' && pay().status === 'paid', 'the payment is paid', { r, pay: pay() })
  ok(card().message_payload.status === 'paid' && card().message_payload.marked_paid === true, 'the card says PAID, marked by hand', card().message_payload)
  ok(tables.messages.some(m => m.is_internal && /Marked as paid by hand/.test(m.content)), 'a team-only note says so')
  ok(sends.length === 0, 'the customer isn’t messaged', sends)
  ok(tables.activity_logs.some(a => a.activity_type === 'payment_marked_paid'), 'it’s in the audit log', tables.activity_logs)
  const again = await call({ action: 'mark_paid' })
  ok(again.http === 200 && /already paid/.test(again.message) && tables.messages.filter(m => m.is_internal).length === 1, 'twice: once', again)

  fresh()
  ok((await call({ action: 'mark_paid' }, null)).http === 403 && pay().status === 'pending', 'signed out: refused')
  ok((await call({ action: 'mark_paid', messageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' })).http === 404, 'a card that isn’t a payment: not found')
}

console.log('Check with Stripe')
{
  // No Stripe key here, so nothing leaves the test: the answer says why it couldn't check.
  delete process.env.STRIPE_SECRET_KEY
  fresh()
  const r = await call({ action: 'check' })
  ok(r.http === 200 && r.status === 'error' && /Couldn’t check with Stripe/.test(r.message) && pay().status === 'pending', 'says plainly why it couldn’t check (no Stripe key in the test)', r)
  const thread = readFileSync(new URL('../components/inbox/ThreadMessages.tsx', import.meta.url), 'utf8')
  ok(/Check with Stripe/.test(thread) && /Mark as paid/.test(thread) && /\/api\/stripe\/chat-payment\/mark-paid/.test(thread), 'the pending card offers both')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
