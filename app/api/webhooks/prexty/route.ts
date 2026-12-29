import { liveConversation } from '@/lib/same-customer'
import { NextRequest, NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { notifyCompany, pushInboundMessage } from '@/lib/notify'
import { logWebhookEvent } from '@/lib/webhook-log'
import { prextyCustomer } from '@/lib/prexty-customer'
import { emitIntegrationEvent } from '@/lib/integration-events'
import { outletRouting, locationForOutlet, locationName } from '@/lib/prexty-outlets'
import { recordPrextyReceipt } from '@/lib/pos-copies'
import { claimEvent } from '@/lib/order-alerts'
import { textReceipt } from '@/lib/receipt-text'
import { phoneKey, toE164 } from '@/lib/phone'
import { prextyCartAbandoned, prextyCartRecovered, prextyWaitlistJoin, prextyStockBack } from '@/lib/prexty-store'
import { prextyOnlineOrder } from '@/lib/prexty-orders'
import { upsertRegisterSale, saleWord, saleAlertTitle, registerRefundNotes } from '@/lib/prexty-sales'
import type { PrextyRefund } from '@/lib/prexty-orders'
import { logEnquiryReopened } from '@/lib/conversation-timeline'
import { prextyCustomerMessages } from '@/lib/prexty-messages'
import { prextyMemberCode } from '@/lib/prexty-member'
import { prextyQuoteText } from '@/lib/prexty-quote'
import { prextyLoyaltyText } from '@/lib/prexty-loyalty'
import { prextyLineExtras } from '@/lib/prexty-lines'
import { prextyCampaign } from '@/lib/prexty-campaign'

export const dynamic = 'force-dynamic'
// A bulk message can bring thousands of customers.
export const maxDuration = 120

// Work that need not hold up the answer to Prexty: after the response where Next allows it, else
// started without waiting (a direct call in a test has no request to run it after).
function runLater(job: () => Promise<unknown>) {
  const safe = () => job().catch((e: any) => console.error('[prexty] later', e?.message || e))
  try { after(safe) } catch { void safe() }
}

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

// Inbound Prexty POS order webhook → Colvy conversation, mirroring the
// WooCommerce order pipeline. Prexty POSTs each order (created / status change)
// to the per-company callback URL:
//   https://<host>/api/webhooks/prexty?t=<webhook_token>
// Auth: the `t` token maps to a company; as a fallback the X-Prexty API key
// (the same key used to call Prexty) is accepted. Payloads are read tolerantly
// because Prexty's exact webhook shape isn't fixed yet — every field Colvy needs
// (order id/number, status, total, outlet, customer email/phone) is picked from
// the common carriers.
//
// Customer details (events "customer.created" and "customer.updated",
// lib/prexty-customer): the contact's name, email, phone, company and address
// follow what is changed in Prexty.
//
// Text quote (event "quote.text", lib/prexty-quote): the customer is texted
// Prexty's signed link to an open quote. Not kept as a receipt or a sale.
//
// Loyalty texts (event "loyalty.text", lib/prexty-loyalty): birthday bonus and
// points expiring soon, worded by Prexty from the business's template.
//
// Bulk message (event "campaign.audience", lib/prexty-campaign): the customers
// listed in Prexty become a draft campaign's audience. Nothing is sent.
//
// Text receipt (event "receipt.text"): the register's Text receipt button sends
// the sale with { text_receipt: { to: <mobile> } }. The sale is kept as usual,
// and the customer is texted a private link to their receipt (lib/receipt-text,
// the same text as Send receipt), into their conversation. The answer says
// whether it went: { ok: true, sent, receipt, error? }. No team alert for it:
// the person who tapped the button is at the counter.
//
// Prexty's online store also sends abandoned carts and back-in-stock sign-ups
// and restocks here (STORE_EVENTS below, lib/prexty-store).

// Online store events: cart.abandoned, cart.recovered, waitlist.join and
// stock.back (lib/prexty-store), and online_order, an online store order paid,
// dispatched or collected, cancelled or refunded (lib/prexty-orders). Each
// answers 200 with what Colvy did.
const STORE_EVENTS: Record<string, (db: any, companyId: string, body: any) => Promise<any>> = {
  'online_order': prextyOnlineOrder,
  'cart.abandoned': prextyCartAbandoned,
  'cart.recovered': prextyCartRecovered,
  'waitlist.join': prextyWaitlistJoin,
  'stock.back': prextyStockBack,
}

function pick(obj: any, ...keys: string[]) {
  for (const k of keys) {
    const v = k.split('.').reduce((o: any, p) => (o == null ? o : o[p]), obj)
    if (v != null && v !== '') return v
  }
  return null
}
const digits = (s: any) => String(s || '').replace(/\D/g, '')
const num = (v: any): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

// Every delivery from a recognised store gets a 200 with ok: true, even when
// there was nothing for Colvy to do with it (handled: false, and why) or Colvy
// hit an error (logged). Prexty may read "ok: false" as a failed delivery and
// send the sale again, and each retry can copy the sale into WooCommerce once
// more. Only an unrecognised token or key is refused (401), and a customer's
// details that couldn't be saved are asked for again (503, handleCustomerEvent).
const money = (n: any) => `$${(Number(n) || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

async function resolveCompany(db: any, req: NextRequest): Promise<{ companyId: string; base: string } | null> {
  const token = new URL(req.url).searchParams.get('t') || req.headers.get('x-colvy-token') || ''
  if (token) {
    const { data } = await db.from('prexty_integrations')
      .select('company_id, is_active').eq('webhook_token', token).maybeSingle()
    if (data?.company_id && data.is_active !== false) return { companyId: data.company_id, base: 'token' }
  }
  // Fallback: match the X-Prexty key (or ?key=) against a stored api_key.
  const key = req.headers.get('x-prexty') || new URL(req.url).searchParams.get('key') || ''
  if (key) {
    const { data } = await db.from('prexty_integrations')
      .select('company_id, is_active').eq('api_key', key).maybeSingle()
    if (data?.company_id && data.is_active !== false) return { companyId: data.company_id, base: 'key' }
  }
  return null
}

// customer.created / customer.updated → the Colvy contact (lib/prexty-customer).
// Unlike a sale, sending one of these again can't copy anything, so when the
// contact couldn't be saved Prexty is told (503) and tries again later.
async function handleCustomerEvent(db: any, companyId: string, body: any) {
  const id = Number(pick(body, 'customer.id', 'data.id', 'id')) || null
  const changed = Array.isArray(body?.changed) ? body.changed : null
  try {
    const done = await prextyCustomer(db, companyId, body)
    await logWebhookEvent({ source: 'prexty', eventType: 'customer', companyId, payload: { prextyId: id, changed } })
    return NextResponse.json(done)
  } catch (e: any) {
    console.error('[prexty customer]', e?.message || e)
    await logWebhookEvent({ source: 'prexty', eventType: 'customer', companyId, status: 'error', error: e?.message, payload: { prextyId: id, changed } })
    return NextResponse.json({ ok: false, handled: false, reason: 'Could not save the contact just now' }, { status: 503 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const db = admin()
    const raw = await req.text()
    let body: any = {}
    try { body = raw ? JSON.parse(raw) : {} } catch { body = {} }

    // Connection test / ping — answer 200 without needing an order.
    const evt = String(pick(body, 'event', 'event_type', 'type', 'action') || '').toLowerCase()
    if (body?.ping || body?.test || evt === 'ping' || evt === 'test' || evt.includes('verify')) {
      return NextResponse.json({ ok: true, pong: true })
    }

    const who = await resolveCompany(db, req)
    if (!who) return NextResponse.json({ ok: false, reason: 'Unrecognised Prexty webhook token/key' }, { status: 401 })
    const companyId = who.companyId

    // Prexty's order panel reading the customer's latest messages
    // (lib/prexty-messages). Read-only, so not logged as a delivery.
    if (evt === 'customer.messages') {
      return NextResponse.json(await prextyCustomerMessages(db, companyId, body))
    }

    // Prexty's member sign-up: text the 6-digit code (lib/prexty-member). The
    // code itself is never logged.
    if (evt === 'member.code') {
      await logWebhookEvent({ source: 'prexty', eventType: evt, companyId, payload: { to: phoneKey(String(body?.to || '')) ? `…${phoneKey(String(body?.to || '')).slice(-3)}` : null } })
      return NextResponse.json(await prextyMemberCode(db, companyId, body, { origin: new URL(req.url).origin }))
    }

    // Prexty's Text quote button: text the customer a link to an open quote
    // (lib/prexty-quote). A quote is not a sale, so it is handled here, before
    // the sale parsing below: no receipt is kept and the Orders board never
    // sees it. Only the quote number and the last digits of the mobile are logged.
    if (evt === 'quote.text') {
      const to = phoneKey(String(body?.text_quote?.to || ''))
      await logWebhookEvent({ source: 'prexty', eventType: evt, companyId, payload: { quote: body?.quote_no ?? body?.id ?? null, to: to ? `…${to.slice(-3)}` : null } })
      return NextResponse.json(await prextyQuoteText(db, companyId, body, { origin: new URL(req.url).origin }))
    }

    // Prexty's loyalty texts: the birthday bonus and points about to expire
    // (lib/prexty-loyalty). Prexty writes the wording; Colvy only sends it. Only
    // the kind and the last digits of the mobile are logged.
    if (evt === 'loyalty.text') {
      const to = phoneKey(String(body?.text_loyalty?.to || ''))
      await logWebhookEvent({ source: 'prexty', eventType: evt, companyId, payload: { kind: body?.kind ?? null, to: to ? `…${to.slice(-3)}` : null } })
      return NextResponse.json(await prextyLoyaltyText(db, companyId, body, { origin: new URL(req.url).origin }))
    }

    // Prexty's Message button on its Customers list: a draft campaign for the
    // customers listed (lib/prexty-campaign). Only counts are logged.
    if (evt === 'campaign.audience') {
      const payload = { channel: body?.channel ?? null, customers: Array.isArray(body?.customers) ? body.customers.length : 0 }
      try {
        const done = await prextyCampaign(db, companyId, body)
        await logWebhookEvent({ source: 'prexty', eventType: evt, companyId, payload: { ...payload, campaign: done.campaign?.id ?? null, recipients: done.recipients ?? 0 } })
        return NextResponse.json(done)
      } catch (e: any) {
        console.error('[prexty campaign]', e?.message || e)
        await logWebhookEvent({ source: 'prexty', eventType: evt, companyId, status: 'error', error: e?.message, payload })
        return NextResponse.json({ ok: true, campaign: null, error: 'Colvy couldn’t make the draft just now. Try again.' })
      }
    }

    // Customer created/updated in Prexty → upsert a Colvy contact (no order).
    if (evt.includes('customer') && !evt.includes('order')) {
      return await handleCustomerEvent(db, companyId, body)
    }

    // Prexty's online store: abandoned carts and back-in-stock (lib/prexty-store).
    const storeEvent = Object.prototype.hasOwnProperty.call(STORE_EVENTS, evt) ? STORE_EVENTS[evt] : null
    if (storeEvent) {
      await logWebhookEvent({ source: 'prexty', eventType: evt, companyId, payload: { cart: body?.cart?.id ?? null, product: body?.product?.id ?? null, order: evt === 'online_order' ? (body?.number ?? body?.id ?? null) : null, status: evt === 'online_order' ? (body?.status ?? null) : null, items: Array.isArray(body?.items) ? body.items.length : null } })
      return NextResponse.json(await storeEvent(db, companyId, body))
    }

    // ── Parse the order (tolerant) ───────────────────────────────────────────
    const orderId = pick(body, 'id', 'order_id', 'orderId', 'data.id', 'order.id', 'data.order_id', 'invoice_id')
    const orderNo = pick(body, 'order_number', 'number', 'invoice_no', 'reference', 'data.order_number', 'order.order_number') || orderId
    // A register sale Prexty sends by itself, each one it used to copy into
    // WooCommerce (lib/prexty-sales): on the Orders board, and for a customer
    // with an email or mobile their conversation's line and one team alert.
    // The customer is never messaged.
    const isSale = evt === 'pos.sale'
    const rawStatus = String(pick(body, 'status', 'order_status', 'payment_status', 'state', 'data.status') || 'completed').toLowerCase()
    const status = isSale ? saleWord(rawStatus) : rawStatus
    const total = pick(body, 'total', 'grand_total', 'amount', 'total_amount', 'payable', 'data.total', 'order.total')
    const currency = pick(body, 'currency', 'currency_code', 'data.currency')
    const outletId = pick(body, 'outlet_id', 'outletId', 'store_id', 'location_id', 'branch_id', 'data.outlet_id')
    const outletName = pick(body, 'outlet', 'outlet_name', 'store', 'store_name', 'location', 'location_name', 'branch', 'data.outlet_name')
    const createdAt = pick(body, 'created_at', 'date', 'order_date', 'placed_at', 'data.created_at')

    const cust = body?.customer || body?.buyer || body?.client || body
    const email = (pick(cust, 'email', 'emailAddress', 'customer_email') || pick(body, 'email', 'customer_email') || '').toString().toLowerCase() || null
    let phone = pick(cust, 'mobile', 'phone', 'phoneNumber', 'customer_phone') || pick(body, 'mobile', 'phone', 'customer_phone') || null
    const custName = pick(cust, 'name', 'fullName', 'customer_name')
      || [pick(cust, 'firstname', 'first_name'), pick(cust, 'lastname', 'last_name')].filter(Boolean).join(' ')
      || null
    const prextyCustomerId = pick(cust, 'id', 'customer_id') || pick(body, 'customer_id')

    const itemsRaw: any[] = body?.items || body?.line_items || body?.products || body?.cart || []
    const items = (Array.isArray(itemsRaw) ? itemsRaw : []).map((it: any) => ({
      name: pick(it, 'name', 'product_name', 'title') || 'Item',
      qty: Number(pick(it, 'qty', 'quantity', 'count')) || 1,
      price: Number(pick(it, 'price', 'unit_price', 'total', 'amount')) || 0,
      total: num(pick(it, 'line_total', 'total', 'subtotal')),
      sku: pick(it, 'sku', 'code', 'product_code', 'barcode'),
      // Options, unit, price before a reduction, a bundle's parts (lib/prexty-lines).
      ...prextyLineExtras(it),
    }))
    // What the receipt shows beyond its lines (lib/portal/receipts 'pos').
    const pays: any[] = Array.isArray(body?.payments) ? body.payments : []
    const detail = {
      subtotal: num(pick(body, 'subtotal', 'sub_total')),
      tax: num(pick(body, 'tax', 'total_tax', 'gst', 'vat')),
      discount: num(pick(body, 'discount', 'total_discount', 'discount_amount')),
      adjustments: (Array.isArray(body?.adjustments) ? body.adjustments : [])
        .map((a: any) => ({ label: String(pick(a, 'label', 'name') || 'Adjustment').slice(0, 60), amount: Number(pick(a, 'amount', 'total')) || 0 }))
        .filter((a: any) => a.amount),
      payments: pays.map((p: any) => ({ method: String(pick(p, 'method', 'name', 'payment_type', 'type') || '').slice(0, 40), amount: num(pick(p, 'amount', 'total')) }))
        .filter((p: any) => p.method),
      customer_name: custName,
      // An open lay-by (Prexty audit §527): paid so far and the balance, for the receipt page and the text.
      ...(body?.lay_by && typeof body.lay_by === 'object'
        ? { lay_by: { paid: num(pick(body.lay_by, 'paid')), balance_due: num(pick(body.lay_by, 'balance_due', 'balance')) } }
        : {}),
    }

    // Text receipt: the mobile the customer gave at the counter.
    const isReceiptText = evt === 'receipt.text' || !!body?.text_receipt
    const textTo = isReceiptText ? String(pick(body, 'text_receipt.to', 'text_receipt.mobile') || phone || '').trim() : ''
    const textE164 = textTo ? toE164(textTo) : ''
    if (isReceiptText && !/^\+614\d{8}$/.test(textE164)) {
      return NextResponse.json({ ok: true, sent: false, error: 'Enter the customer’s Australian mobile number (04…).' })
    }

    if (isReceiptText && phoneKey(phone) !== phoneKey(textE164)) phone = textE164
    await logWebhookEvent({ source: 'prexty', eventType: evt || 'order', companyId, payload: { orderId, orderNo, status, total, outletId, email, phone } })

    // The shop the sale was rung up at, as a Colvy location (lib/prexty-outlets):
    // matched by outlet name, or by id when the outlet map pins one.
    let shopLoc: string | null = null
    let shopName: string | null = null
    try {
      const r = await outletRouting(db, companyId)
      shopLoc = locationForOutlet(outletName, r.locations, r.map) || locationForOutlet(outletId, r.locations, r.map)
      shopName = locationName(shopLoc, r.locations)
    } catch { /* unplaced, as before */ }

    // Keep the receipt, walk-ins included, so its WooCommerce copy can be
    // matched back to it when Prexty's tag is missing (lib/pos-copies).
    let receiptId: string | null = null
    if (orderId || orderNo) {
      receiptId = await recordPrextyReceipt(db, companyId, { orderId, orderNo, status, total, currency, items, outletId, outletName, locationId: shopLoc, createdAt, walkIn: !email && !phone, detail })
    }
    if (isReceiptText && !receiptId) {
      return NextResponse.json({ ok: true, sent: false, error: 'The sale needs its id or receipt number to be texted.' })
    }

    if (!orderId && !email && !phone) {
      return NextResponse.json({ ok: true, handled: false, reason: 'Nothing to attach: the sale has no id and no customer details' })
    }

    // The sale as the Orders board keeps it (lib/prexty-sales), and the refunds and exchanges new to it.
    const boardRefunds: { newRefunds?: PrextyRefund[] } = {}
    const boardSale = (contactId: string | null, conversationId: string | null) => upsertRegisterSale(db, companyId, {
      saleId: String(orderId || orderNo), saleNo: String(orderNo || orderId), word: saleWord(status),
      total: num(total), currency: currency ? String(currency) : null, createdAt: createdAt ? String(createdAt) : null,
      locationId: shopLoc, outlet: shopName || outletName || null, contactId, conversationId,
      name: custName, email, phone: phone ? String(phone) : null, items,
    }, body, boardRefunds).catch(() => null)

    // A walk-in: on the Orders board, as WooCommerce's copy was, but no
    // customer to file it under and no alert.
    if (isSale && !email && !phone) {
      const boardId = await boardSale(null, null)
      return NextResponse.json({ ok: true, handled: true, walkIn: true, order: orderNo, board: boardId })
    }

    // ── Find-or-create the contact (email, else phone) ───────────────────────
    let contact: any = null
    if (email) {
      const { data } = await db.from('contacts').select('*').eq('company_id', companyId).ilike('email', email).limit(1)
      contact = data?.[0] || null
    }
    if (!contact && phone) {
      const d9 = digits(phone).slice(-9)
      if (d9) {
        const { data } = await db.from('contacts').select('*').eq('company_id', companyId).limit(1000)
        contact = (data || []).find((c: any) => c.phone && digits(c.phone).slice(-9) === d9) || null
      }
    }
    if (!contact) {
      const { data: created } = await db.from('contacts').insert({
        company_id: companyId, name: custName || email || phone || 'Prexty customer',
        email: email || null, phone: phone || null,
        prexty_customer_id: prextyCustomerId ? Number(prextyCustomerId) || null : null,
      }).select().maybeSingle()
      contact = created
    } else if (prextyCustomerId && !contact.prexty_customer_id) {
      db.from('contacts').update({ prexty_customer_id: Number(prextyCustomerId) || null }).eq('id', contact.id).then(() => {}, () => {})
    }
    // A customer nobody has placed yet belongs to the shop they buy at, as WooCommerce's in-store copies had it.
    if (isSale && shopLoc && contact?.id && !contact.location_id) {
      try { await db.from('contacts').update({ location_id: shopLoc }).eq('id', contact.id).is('location_id', null) } catch {}
    }

    // ── Compose the order line ───────────────────────────────────────────────
    const outletLabel = shopName || outletName || (outletId != null ? `Outlet ${outletId}` : null)
    const totalStr = total != null ? `${money(total)}${currency ? ` ${currency}` : ''}` : null
    // "In-store sale R51621 at Roxy Aquarium Somerton · $2,620.00", as the
    // WooCommerce copies read; a refund or cancellation says so.
    const content = isSale
      ? [`In-store sale ${orderNo}${outletLabel ? ` at ${outletLabel}` : ''}`, status === 'refunded' || status === 'cancelled' ? status : '', totalStr || ''].filter(Boolean).join(' · ')
      : [
        `🧾 POS order #${orderNo} — ${status}`,
        totalStr ? `· ${totalStr}` : '',
        outletLabel ? `at ${outletLabel}` : '',
      ].filter(Boolean).join(' ')
    const itemLine = items.length ? items.map(i => `${i.qty}× ${i.name}${i.variation ? ` (${i.variation})` : ''}`).join(', ') : null
    // A register sale's chat line stays on one line, as WooCommerce's copies read;
    // its items are kept in the line's metadata and listed on the order.
    const lineText = itemLine && !isSale ? `${content}\n${itemLine}` : content

    // ── Thread into the contact's most recent conversation, else create one ──
    let conv: any = null
    if (contact?.id) {
      const { data: recent } = await db.from('conversations').select('*')
        .eq('company_id', companyId).eq('contact_id', contact.id)
        .order('last_message_at', { ascending: false }).limit(1)
      conv = await liveConversation(db, companyId, recent?.[0] || null)
    }
    const isNewConv = !conv
    // Their mobile on the thread, so a text reply lands back in it.
    const convPhone = phone ? (toE164(String(phone)) || null) : null
    if (!conv) {
      const { data: newConv } = await db.from('conversations').insert({
        company_id: companyId, channel: 'prexty',
        subject: custName || 'Prexty POS order',
        contact_id: contact?.id || null, status: 'open',
        is_unread: true, unread_count: 1,
        last_message: content.slice(0, 200), last_message_at: new Date().toISOString(),
        // The inbox reads the sale's status off the thread ("Order completed"), as for WooCommerce's copies.
        ...(isSale ? { order_status: status } : {}),
        ...(isSale && convPhone ? { sms_number: convPhone, sms_enabled: true } : {}),
        ...(shopLoc ? { assigned_location_id: shopLoc, assigned_auto: true } : {}),
      }).select().maybeSingle()
      conv = newConv
    } else if (shopLoc && !conv.assigned_location_id && !conv.location_id) {
      // A thread nobody has placed yet goes under the sale's shop.
      try { await db.from('conversations').update({ assigned_location_id: shopLoc, assigned_auto: true }).eq('id', conv.id) } catch {}
    }
    if (!conv) return NextResponse.json({ ok: true, handled: false, reason: 'Kept the sale, but could not open a conversation for it' })

    // Text receipt: sent now, beside the sale's line and the Orders board below, so the till waits for
    // the text only and not for Colvy's bookkeeping too (each of those steps is a database round trip).
    const textNow = isReceiptText && receiptId ? (async () => {
      // The receipt belongs to this customer (their account can show it too).
      if (contact?.id) { try { await db.from('prexty_receipts').update({ contact_id: contact.id }).eq('id', receiptId).eq('company_id', companyId) } catch {} }
      // A double tap sends it once; tapping again a couple of minutes later resends.
      const fresh = await claimEvent(db, companyId, 0, `receipt_text:${receiptId}:${saleWord(status)}:${phoneKey(textE164)}:${Math.floor(Date.now() / 120_000)}`)
      if (!fresh) return { ok: true, sent: true, deduped: true, receipt: orderNo, conversationId: conv.id }
      const { data: company } = await db.from('companies').select('*').eq('id', companyId).maybeSingle()
      const t = await textReceipt(db, { company, key: `pos:${receiptId}`, to: textE164, name: custName || contact?.name || null, conversationId: conv.id, origin: new URL(req.url).origin })
      return t.ok
        ? { ok: true, sent: true, receipt: t.number, conversationId: conv.id }
        : { ok: true, sent: false, optedOut: !!(t as any).optedOut, error: (t as any).error, conversationId: conv.id }
    })().catch((e: any) => ({ ok: true, sent: false, error: e?.message || 'The text didn’t send.', conversationId: conv.id })) : null

    // ── Idempotency: one line per (order), updated in place on status change ─
    // Looked for in all of the business's conversations, not only the one
    // this delivery landed in: the customer may have started another since
    // (a text, a call), and the receipt texted at the counter can sit in a
    // different thread. Seen live: one register sale with two lines.
    const findPrior = async () => {
      const { data } = await db.from('messages')
        .select('id, metadata, conversation_id').eq('company_id', companyId)
        .eq('sender_type', 'system').eq('metadata->>prexty_order_id', String(orderId))
        .order('created_at', { ascending: true }).limit(20)
      return (data || []).find((m: any) => m.metadata?.prexty_order) || null
    }
    let prior: any = await findPrior()
    // Two deliveries at once (Prexty's "processing" and "completed" can be
    // sent together): the first claims the line, the other waits for it.
    // A text receipt doesn't wait: the delivery that claimed the line posts it.
    const saleKey = Number(orderId)
    let lineClaimedElsewhere = false
    if (!prior && Number.isSafeInteger(saleKey) && saleKey > 0
      && !(await claimEvent(db, companyId, saleKey, 'prexty_sale_line', { conversation_id: conv.id }))) {
      lineClaimedElsewhere = true
      for (let waited = 0; !prior && !isReceiptText && waited < 5000; waited += 250) {
        await new Promise(r => setTimeout(r, 250))
        prior = await findPrior()
      }
    }

    const meta = { prexty_order: true, prexty_order_id: orderId, order_number: orderNo, status, outlet_id: outletId ?? null, outlet: outletLabel, location_id: shopLoc, items, created_at: createdAt || null }
    let isNew = false
    let changed = false
    if (prior) {
      if (prior.metadata?.status !== status) {
        changed = true
        await db.from('messages').update({ content: lineText, metadata: meta }).eq('id', prior.id)
      }
    } else if (isReceiptText && lineClaimedElsewhere) {
      // The other delivery is posting this sale's line; posting it here too would make two.
    } else {
      isNew = true
      await db.from('messages').insert({
        conversation_id: conv.id, company_id: companyId, sender_type: 'system',
        content: lineText,
        metadata: meta,
      })
    }

    // One sale, one alert: the receipt is claimed the same way its WooCommerce
    // copy claims it (lib/order-alerts), so whichever arrives first announces
    // the sale and the other stays quiet. A status change still alerts.
    // A register sale claims it whether or not its line is new: texting the
    // receipt can post the line first, and that alerts nobody.
    const claimSale = () => orderNo ? claimEvent(db, companyId, 0, `announced_pos:${String(orderNo).trim().slice(0, 80)}`) : Promise.resolve(isNew)
    const firstAlert = isSale ? await claimSale() : false
    const saleAlert = isSale ? saleAlertTitle({ first: firstAlert, word: changed ? saleWord(status) : 'completed', saleNo: String(orderNo), shop: outletLabel }) : null
    const announce = isSale ? !!saleAlert
      : !isReceiptText && (changed || (isNew && (!orderNo || await claimEvent(db, companyId, 0, `announced_pos:${String(orderNo).trim().slice(0, 80)}`))))
    const buyer = custName || contact?.name || email || phone || 'a customer'

    if (isSale && (isNew || changed)) {
      // As WooCommerce's in-store copies did: the thread shows the sale, and
      // a closed one reopens for it, but it isn't marked unread; the alert
      // is what tells the team.
      const reopen = isNew && !isNewConv && ['closed', 'resolved'].includes(String(conv.status || ''))
      if (reopen) { try { await logEnquiryReopened(db, { conversationId: conv.id, companyId, prevStatus: conv.status, actorName: buyer, via: 'order' }) } catch {} }
      await db.from('conversations').update({
        last_message: content.slice(0, 200), last_message_at: new Date().toISOString(),
        ...(reopen ? { status: 'open' } : {}),
        order_status: status,
        ...(convPhone && !conv.sms_number ? { sms_number: convPhone, sms_enabled: true } : {}),
      }).eq('id', conv.id)
    }
    if (isSale && saleAlert) {
      try { await notifyCompany({ db, companyId, type: 'order', message: `${saleAlert} from ${buyer}${totalStr ? ` — ${totalStr}` : ''}`, actorName: buyer, conversationId: conv.id }) } catch {}
      try { await pushInboundMessage({ companyId, conversationId: conv.id, title: saleAlert, body: `${buyer}${totalStr ? ` — ${totalStr}` : ''}`, route: `/conversation/${conv.id}` }) } catch {}
    }

    if (!isSale && (isNew || changed)) {
      await db.from('conversations').update({
        last_message: content.slice(0, 200), last_message_at: new Date().toISOString(),
        is_unread: true, status: 'open', unread_count: (conv.unread_count || 0) + 1,
      }).eq('id', conv.id)

      if (announce) try {
        await notifyCompany({
          db, companyId, type: 'order',
          message: `Prexty POS order #${orderNo} from ${custName || email || phone || 'a customer'} — ${totalStr || status}`,
          actorName: custName || 'Prexty POS', conversationId: conv.id,
        })
      } catch {}
      if (announce) try {
        await pushInboundMessage({
          companyId, conversationId: conv.id,
          title: `Prexty order #${orderNo}`,
          body: `${status}${totalStr ? ` · ${totalStr}` : ''}${outletLabel ? ` at ${outletLabel}` : ''}`,
        })
      } catch {}
      emitIntegrationEvent(companyId, isNew ? 'order.created' : 'order.status_changed', {
        title: isNew ? `New Prexty order #${orderNo}${totalStr ? ` · ${totalStr}` : ''} · ${custName || email || phone || 'a customer'}` : `Prexty order #${orderNo} is now ${status}`,
        summary: itemLine,
        path: `/admin/inbox?conversation=${conv.id}`,
        customer: { name: custName || null, email, phone },
        fields: { Total: totalStr, Status: status, Outlet: outletLabel, Source: 'Prexty POS' },
        data: { order: { channel: 'prexty', id: orderId, number: orderNo, status, total: total != null ? Number(total) : null, currency: currency || null, outlet: outletLabel, items, created_at: createdAt || null } },
        dedupeKey: `prexty:${orderId}:${status}`,
      }, { db })
    }
    if (isSale && (isNew || changed)) {
      emitIntegrationEvent(companyId, isNew ? 'order.created' : 'order.status_changed', {
        title: isNew ? `In-store sale ${orderNo}${totalStr ? ` · ${totalStr}` : ''} · ${buyer}` : `In-store sale ${orderNo} is now ${status}`,
        summary: itemLine,
        path: `/admin/inbox?conversation=${conv.id}`,
        customer: { name: custName || null, email, phone },
        fields: { Total: totalStr, Status: status, Outlet: outletLabel, Source: 'Prexty POS' },
        data: { order: { channel: 'pos', id: orderId, number: orderNo, status, total: total != null ? Number(total) : null, currency: currency || null, outlet: outletLabel, items, created_at: createdAt || null } },
        dedupeKey: `prexty:${orderId}:${status}`,
      }, { db })
    }

    // The register sale on the Orders board, and its receipt under the customer.
    let boardId: string | null = null
    if (isSale) {
      const keepOnBoard = async () => {
        boardId = await boardSale(contact?.id || null, conv.id)
        if (contact?.id && receiptId && !textNow) { try { await db.from('prexty_receipts').update({ contact_id: contact.id }).eq('id', receiptId).eq('company_id', companyId) } catch {} }
        // A part refund or an exchange at the register: a note where the sale's line is.
        try {
          await registerRefundNotes(db, companyId, { convId: prior?.conversation_id || conv.id, saleNo: String(orderNo || orderId), total: num(total), word: saleWord(status), body, fresh: boardRefunds.newRefunds || [] })
        } catch (e: any) { console.error('[prexty] refund notes', e?.message || e) }
      }
      // A text receipt answers once the text is sent; the board catches up just after.
      if (textNow) runLater(keepOnBoard)
      else await keepOnBoard()
    }

    db.from('prexty_integrations').update({ last_synced_at: new Date().toISOString() }).eq('company_id', companyId).then(() => {}, () => {})

    if (textNow) return NextResponse.json(await textNow)

    return NextResponse.json({ ok: true, conversationId: conv.id, order: orderNo, deduped: !isNew && !changed, ...(isSale ? { handled: true, board: boardId, alerted: !!saleAlert } : {}) })
  } catch (e: any) {
    console.error('[prexty webhook]', e)
    await logWebhookEvent({ source: 'prexty', status: 'error', error: e?.message })
    // Received, and the error is logged: still a 200 with ok: true, so Prexty
    // doesn't send (and copy into WooCommerce) the same sale again.
    return NextResponse.json({ ok: true, handled: false, error: e?.message || 'error' })
  }
}

// Prexty (and manual testing) may verify the endpoint with a GET. When a token
// or key is supplied, report whether it actually maps to a connected company —
// so opening the webhook URL in a browser is a real auth check, not just a
// liveness ping. Only a boolean is revealed (never company data), and only to
// someone who already supplied a credential.
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const provided = url.searchParams.get('t') || url.searchParams.get('key')
    || req.headers.get('x-prexty') || req.headers.get('x-colvy-token')
  if (!provided) {
    return NextResponse.json({ ok: true, service: 'Colvy Prexty POS order webhook' })
  }
  try {
    const who = await resolveCompany(admin(), req)
    return NextResponse.json({
      ok: true,
      service: 'Colvy Prexty POS order webhook',
      authenticated: !!who,
      via: who?.base || null,          // 'token' or 'key' — how it matched
      message: who
        ? 'Token recognised — this URL is ready to receive Prexty orders.'
        : 'Token not recognised. Use the exact webhook URL from the Prexty integration page (the ?t= token), or send the X-Prexty key.',
    })
  } catch {
    return NextResponse.json({
      ok: true, service: 'Colvy Prexty POS order webhook',
      authenticated: false, message: 'Could not verify the token right now.',
    })
  }
}
