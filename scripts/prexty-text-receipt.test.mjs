// Runnable tests for Prexty's Text receipt (app/api/webhooks/prexty event
// "receipt.text", lib/receipt-text, the 'pos' receipt in lib/portal/receipts,
// lib/pos-copies recordPrextyReceipt):
//
//   • the register's Text receipt button sends the sale and the mobile the
//     customer gave; Colvy keeps the sale, finds or adds the customer, and
//     texts them a private link to their receipt, into their conversation
//   • the link opens the receipt: lines, GST (a tax invoice with an ABN),
//     discount, how it was paid, the shop; and nothing else
//   • a double tap texts once; an opted-out customer, a landline or an unknown
//     token is answered plainly; no team alert for it; before V444 it still works
//   • a plain sale from Prexty is unchanged: no text
//
//   npx tsx scripts/prexty-text-receipt.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST) and the text route.
// Made-up business, customer and sale; numbers in ACMA's fiction ranges.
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
    const list = (Array.isArray(body) ? body : [body]).map(r => ({ id: (++seq, crypto.randomUUID()), created_at: new Date().toISOString(), ...r }))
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

let smsAnswer = () => ({ ok: true, id: 'SM1' })
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  const body = init.body ? JSON.parse(String(init.body)) : undefined
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, headers, body)
  if (u.pathname.endsWith('/api/telnyx/sms/send')) {
    sends.push(body)
    const a = smsAnswer(body)
    return new Response(JSON.stringify(a), { status: a.optedOut ? 409 : 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}

const CO = '11111111-1111-4111-8111-111111111111'
const fresh = () => {
  seq = 0; sends = []; failPost = null; smsAnswer = () => ({ ok: true, id: 'SM1' })
  tables = {
    companies: [{ id: CO, name: 'Pet Supply Test', slug: 'petsupplytest', abn_acn: '12 345 678 901', owner_id: '22222222-2222-4222-8222-222222222222' }],
    prexty_integrations: [{ company_id: CO, webhook_token: 'tok-test', api_key: 'key-test', is_active: true }],
    contacts: [], conversations: [], messages: [], order_chat_events: [], prexty_receipts: [], notifications: [],
  }
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/webhooks/prexty/route.ts')
const { GET: viewReceipt } = await import('../app/api/receipt/route.ts')
const { receiptToken } = await import('../lib/portal/receipt-link.ts')

const sale = (over = {}) => ({
  event: 'receipt.text',
  id: 90210, invoice_no: 'R50806', status: 'completed', currency: 'AUD',
  created_at: '2026-12-05T10:14:00+11:00',
  subtotal: 59, tax: 5.9, discount: 5, total: 59.9,
  outlet_id: 2, outlet_name: 'Somerton',
  payments: [{ method: 'Card', amount: 59.9 }],
  items: [
    { name: 'Test Plant', qty: 1, price: 40, line_total: 44, sku: 'TP1' },
    { name: 'Plant Food', qty: 2, price: 9.5, line_total: 20.9, sku: 'PF2' },
  ],
  customer: { id: 77, name: 'Sam Example', mobile: null, email: null },
  text_receipt: { to: '0491 570 156' },
  ...over,
})
const post = async (body, t = 'tok-test') => {
  const res = await POST(new NextRequest(`https://app.colvy.com/api/webhooks/prexty?t=${t}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { status: res.status, ...(await res.json()) }
}

console.log('Text receipt')
{
  fresh()
  const r = await post(sale())
  ok(r.status === 200 && r.ok && r.sent === true && r.receipt === 'R50806', 'sent', r)
  ok(sends.length === 1 && sends[0].to === '+61491570156', 'to the mobile the customer gave', sends)
  ok(/^Hi Sam, here's your tax invoice R50806 from Pet Supply Test \(\$59\.90\): https?:\/\/\S+$/.test(sends[0]?.text || ''), 'the same wording as Send receipt, a tax invoice with the ABN', sends[0]?.text)
  const rec = tables.prexty_receipts[0]
  ok(rec && rec.sale_no === 'R50806' && rec.detail?.tax === 5.9 && rec.detail?.discount === 5 && rec.detail?.payments?.[0]?.method === 'Card', 'the sale is kept, with GST, discount and payment', rec)
  const contact = tables.contacts[0]
  ok(contact && contact.name === 'Sam Example' && /491570156$/.test(contact.phone || '') && rec.contact_id === contact.id, 'the customer is added, and the receipt is theirs', { contact, rec })
  const conv = tables.conversations[0]
  ok(conv && sends[0].conversationId === conv.id && conv.contact_id === contact.id, 'texted into their conversation', { conv, send: sends[0] })
  ok(tables.messages.some(m => m.metadata?.prexty_order && /R50806/.test(m.content)), 'the sale shows in the thread')
  ok(tables.notifications.length === 0, 'no team alert: the person who tapped it is at the counter', tables.notifications)

  const token = receiptToken(CO, `pos:${rec.id}`)
  const res = await viewReceipt(new NextRequest(`https://petsupplytest.colvy.com/api/receipt?t=${encodeURIComponent(token)}`))
  const v = await res.json()
  const R = v.receipt
  ok(res.status === 200 && R?.title === 'Tax invoice' && R.number === 'R50806' && R.totalCents === 5990 && R.gstCents === 590, 'the link opens it: a tax invoice for $59.90 with $5.90 GST', v)
  ok(R?.lines?.length === 2 && R.lines[0].cents === 4400 && R.lines[1].qty === 2 && R.lines[1].cents === 2090, 'its lines', R?.lines)
  ok(R?.adjustments?.[0]?.label === 'Discount' && R.adjustments[0].cents === -500 && R.paymentMethod === 'Card' && R.where === 'In store at Somerton' && R.status === 'paid', 'discount, payment, shop, paid', R)
  const forged = receiptToken(CO, `pos:${rec.id}`).replace(/.$/, c => (c === 'A' ? 'B' : 'A'))
  ok((await viewReceipt(new NextRequest(`https://x.colvy.com/api/receipt?t=${encodeURIComponent(forged)}`))).status === 404, 'a changed link opens nothing')

  const again = await post(sale())
  ok(again.sent === true && again.deduped === true && sends.length === 1, 'a double tap texts once', again)
  ok(tables.prexty_receipts.length === 1 && tables.contacts.length === 1 && tables.conversations.length === 1, 'one sale, one customer, one conversation')
}

console.log('An open lay-by')
{
  fresh()
  const r = await post(sale({ id: 90211, invoice_no: 'L1', status: 'lay_by', payments: [{ method: 'Card', amount: 20 }], lay_by: { paid: 20, balance_due: 39.9 } }))
  ok(r.status === 200 && r.sent === true, 'sent', r)
  ok(/^Hi Sam, here's your lay-by receipt L1 from Pet Supply Test \(\$20\.00 paid, \$39\.90 to go\): https?:\/\/\S+$/.test(sends[0]?.text || ''), 'the text says what is paid and what is left', sends[0]?.text)
  const rec = tables.prexty_receipts[0]
  ok(rec?.status === 'lay_by' && rec.detail?.lay_by?.paid === 20 && rec.detail?.lay_by?.balance_due === 39.9, 'kept as a lay-by with its figures', rec)
  const board = (tables.orders || []).find(o => o.pos_sale_id === 'L1')
  ok(!board || (board.status === 'on_hold' && board.payment_status === 'pending'), 'on the Orders board as on hold, not paid', board)
  const token = receiptToken(CO, `pos:${rec.id}`)
  const R = (await (await viewReceipt(new NextRequest(`https://petsupplytest.colvy.com/api/receipt?t=${encodeURIComponent(token)}`))).json()).receipt
  ok(R?.status === 'layby' && R.statusLabel === 'Lay-by' && R.totalCents === 5990 && R.paidCents === 2000 && R.balanceCents === 3990, 'the receipt shows Lay-by, $20.00 paid, $39.90 due', R)

  // Paid off and texted again: the same sale, now a plain paid receipt.
  const done = await post(sale({ id: 90211, invoice_no: 'L1', status: 'completed', payments: [{ method: 'Card', amount: 59.9 }], lay_by: null }))
  ok(done.sent === true && tables.prexty_receipts.length === 1 && tables.prexty_receipts[0].status === 'completed', 'paid off: the same receipt, now completed', tables.prexty_receipts)
  const R2 = (await (await viewReceipt(new NextRequest(`https://petsupplytest.colvy.com/api/receipt?t=${encodeURIComponent(token)}`))).json()).receipt
  ok(R2?.status === 'paid' && R2.balanceCents == null, 'and it reads Paid, with no balance', R2)
  ok(/here's your tax invoice L1/.test(sends[sends.length - 1]?.text || ''), 'texted as a normal receipt', sends[sends.length - 1]?.text)
}

console.log('Texted straight after the sale')
{
  // The sale's own delivery is still posting its line in Colvy when the till asks for the text:
  // the text goes now, and the line is left to that delivery (no wait, no second line).
  fresh()
  tables.order_chat_events = [...(tables.order_chat_events || []), { id: 'claim-1', company_id: CO, order_id: 90210, status: 'prexty_sale_line' }]
  const t0 = Date.now()
  const r = await post(sale())
  const took = Date.now() - t0
  ok(r.sent === true && sends.length === 1, 'sent', r)
  ok(took < 1500, 'without waiting for the other delivery (it used to wait up to 5 s)', took)
  ok(!tables.messages.some(m => m.metadata?.prexty_order), 'no second line for the sale: the other delivery posts it', tables.messages.length)
}

console.log('Answered plainly')
{
  fresh()
  smsAnswer = () => ({ error: 'opted out', optedOut: true })
  const out = await post(sale())
  ok(out.ok && out.sent === false && out.optedOut === true && /opted out/.test(out.error), 'an opted-out customer', out)

  fresh()
  const land = await post(sale({ text_receipt: { to: '03 5550 1234' } }))
  ok(land.sent === false && /mobile/.test(land.error) && sends.length === 0 && tables.prexty_receipts.length === 0, 'a landline: asks for a mobile, nothing kept or sent', land)

  fresh()
  const none = await post(sale({ id: null, invoice_no: null }))
  ok(none.sent === false && sends.length === 0, 'a sale with no id or number', none)

  fresh()
  const bad = await post(sale(), 'not-a-token')
  ok(bad.status === 401 && sends.length === 0, 'an unknown token', bad)
}

console.log('Before migration V444')
{
  fresh()
  failPost = (name, body) => name === 'prexty_receipts' && ('detail' in body || 'contact_id' in body) ? { code: 'PGRST204', message: "Could not find the 'detail' column of 'prexty_receipts' in the schema cache" } : null
  const r = await post(sale())
  ok(r.sent === true && sends.length === 1 && tables.prexty_receipts.length === 1, 'still texted: the sale is kept without the new columns', r)
}

console.log('A plain sale from Prexty')
{
  fresh()
  const { text_receipt, ...plain } = sale({ event: 'order.created', customer: { id: 77, name: 'Sam Example', mobile: '0491570156' } })
  const r = await post(plain)
  ok(r.ok && !('sent' in r) && sends.length === 0, 'no text', r)
  ok(tables.prexty_receipts.length === 1 && tables.messages.some(m => m.metadata?.prexty_order), 'kept and shown, as before')
  ok(tables.notifications.length > 0, 'and the team is alerted, as before (so “no team alert” above is a real difference)', tables.notifications.length)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
