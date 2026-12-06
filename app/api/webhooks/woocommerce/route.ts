import { posSaleInfo, posColumns, missingPosColumns, withoutPosColumns, orderDetail } from '@/lib/prexty-pos'
import { customerNoticeHeld } from '@/lib/order-notify'
import { wooWebhookTrust } from '@/lib/woo-webhook'
import { NextRequest, NextResponse } from 'next/server'
import { deliverAutomatedMessage } from '@/lib/channel-fallback'
import { linkContactIdentity, linkedContacts } from '@/lib/identity'
import { createClient } from '@supabase/supabase-js'
import { attributeOrderToLinks } from '@/lib/link-attribution'
import { WebhookService } from '@/lib/webhook-service'
import { notifyCompany, pushInboundMessage } from '@/lib/notify'
import { logWebhookEvent } from '@/lib/webhook-log'
import { upsertWooOrder } from '@/lib/orders-sync'
import { claimEvent, claimOrderAnnouncement, inStoreLabel, orderAlertVerb, orderSeenBefore, wooPushIcon } from '@/lib/order-alerts'
import { wooDateToISO } from '@/lib/orders'
import { DEFAULT_ORDER_MESSAGES, isStaleOrderMessage, thanksTooLate, withCompletedFallbacks, isPickupMethod, completedKey, trackingAlreadySent, withReviewLine, reviewRequestsOn } from '@/lib/order-messages'
import { findCustomerGoogleReview } from '@/lib/review-match'
import { logEnquiryReopened } from '@/lib/conversation-timeline'
import { notifyWaitlist, resolveWaitlistSettings } from '@/lib/waitlist'
import { recoverAbandonedCarts } from '@/lib/abandoned-carts'
import { readStoreJson } from '@/lib/store-response'
import { forgetWooOrders } from '@/lib/woocommerce-service'
import { outletRouting, locationForOutlet, locationName } from '@/lib/prexty-outlets'
import { findTaggedCopies, matchPosCopy, matchColumns, matchDetail } from '@/lib/pos-copies'
import { claimOrderThread, recordOrderThread, claimedConversation } from '@/lib/order-thread-claim'
import { customerConversationIds, findOrderLine, waitForOrderLine } from '@/lib/order-lines'

// order_chat_events key that lets one delivery post an order's chat line.
const ORDER_LINE_CLAIM = 'chat_line'

// A product changed in WooCommerce. Keep the synced catalogue's stock current,
// and when it's back IN stock, text everyone on its back-in-stock waitlist
// (held until the morning if it lands outside sending hours).
async function handleProductStock(db: any, companyId: string, p: any) {
  const id = Number(p?.id)
  if (!id) return
  const stockStatus = String(p.stock_status || '').toLowerCase()
  const qty = p.stock_quantity === null || p.stock_quantity === undefined ? null : Number(p.stock_quantity)
  try {
    await db.from('woocommerce_products').update({ stock_status: stockStatus || null, stock_quantity: qty })
      .eq('company_id', companyId).eq('woo_product_id', id)
  } catch {}
  const inStock = stockStatus === 'instock' && (qty === null || qty > 0)
  if (!inStock) return
  const { data: co } = await db.from('companies').select('waitlist_settings').eq('id', companyId).maybeSingle()
  if (!resolveWaitlistSettings(co?.waitlist_settings).auto_notify) return
  // A variation coming back counts for the parent product people subscribed to.
  const ids = [id, Number(p.parent_id) || null].filter(Boolean) as number[]
  const r = await notifyWaitlist(db, { companyId, wooProductIds: ids, respectHours: true })
  if (r.sent || r.queued || r.failed) console.log('[waitlist] product back in stock', { companyId, product: id, ...r })
}

// Customer-facing messages that are actively BAD to send on an order that is
// actually alive/paid: "your order was cancelled" / "your payment failed". A
// WooCommerce order can transiently pass through cancelled/failed (a BNPL
// redirect like Afterpay flipping pending → cancelled → processing, an
// out-of-order or retried webhook delivery), and firing the negative SMS then
// tells a paying customer their order died. Refunded is excluded — it's a real
// terminal event on an already-paid order and should still send.
const NEGATIVE_RACE_STATUSES = ['cancelled', 'failed']
// A live/paid order should never receive a cancellation/failure message.
const LIVE_STATUSES = ['processing', 'completed', 'on-hold', 'pending']
// Orders that actually went through. 'pending' is deliberately absent: an
// abandoned pending order is not a reason to stay quiet about a real one.
const PAID_STATUSES = ['processing', 'completed', 'on-hold']

// Does the order payload itself show it was paid? A cancelled/failed order that
// carries a payment date or transaction id is really a paid order mislabelled
// by an out-of-order webhook — never message it as cancelled.
function orderLooksPaid(order: any): boolean {
  const paidStamp = order?.date_paid || order?.date_paid_gmt
  const txn = order?.transaction_id
  return !!(String(paidStamp || '').trim() || String(txn || '').trim())
}


// Re-fetch the order's CURRENT status from WooCommerce so we don't act on a
// stale/out-of-order webhook. Returns the live status string (lowercased), or
// null if we can't reach the store (no creds / network) — callers decide how to
// treat "unknown".
async function fetchLiveWooStatus(db: any, companyId: string, orderId: any): Promise<string | null> {
  try {
    if (!orderId) return null
    const { data: integ } = await db.from('woocommerce_integrations')
      .select('store_url, consumer_key, consumer_secret')
      .eq('company_id', companyId).eq('is_active', true)
      .order('created_at', { ascending: true }).limit(1)
    const wc = integ?.[0]
    if (!wc?.store_url || !wc?.consumer_key || !wc?.consumer_secret) return null
    const auth = Buffer.from(`${wc.consumer_key}:${wc.consumer_secret}`).toString('base64')
    const res = await fetch(`${wc.store_url}/wp-json/wc/v3/orders/${orderId}`, {
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    })
    if (!res.ok) return null
    const live = await readStoreJson(res, { provider: 'woocommerce', store: wc.store_url })
    return String(live?.status || '').toLowerCase() || null
  } catch { return null }
}

// A product delivery: Woo names the resource in a header; a product payload
// has stock_status + type but no line_items.
function isProductPayload(wcResource: string, topic: string, data: any): boolean {
  return wcResource === 'product' || topic.startsWith('product.')
    || (!data?.line_items && data?.stock_status !== undefined && data?.type !== undefined)
}

// The store's own copy of the order or product an UNSIGNED delivery names
// (lib/woo-webhook: only while WOO_WEBHOOK_VERIFY isn't 'enforce'). Anyone can
// post an unsigned delivery, so its payload is never used: a made-up order
// would otherwise text and email whoever it names, from this business. null
// when the store has no such record (or can't be asked); 'no-key' when the
// business saved no API key to ask with.
async function liveWooResource(db: any, companyId: string, integrationId: string | null, kind: 'order' | 'product', data: any): Promise<any | null | 'no-key'> {
  try {
    let q = db.from('woocommerce_integrations').select('store_url, consumer_key, consumer_secret').eq('company_id', companyId)
    q = integrationId ? q.eq('id', integrationId) : q.eq('is_active', true).order('created_at', { ascending: true })
    const { data: rows } = await q.limit(1)
    const wc = rows?.[0]
    if (!wc?.store_url || !wc?.consumer_key || !wc?.consumer_secret) return 'no-key'
    const id = Number(data?.id)
    if (!Number.isInteger(id) || id <= 0) return null
    const parent = Number(data?.parent_id)
    const variation = kind === 'product' && Number.isInteger(parent) && parent > 0
    const path = kind === 'order' ? `orders/${id}` : variation ? `products/${parent}/variations/${id}` : `products/${id}`
    const auth = Buffer.from(`${wc.consumer_key}:${wc.consumer_secret}`).toString('base64')
    const res = await fetch(`${wc.store_url}/wp-json/wc/v3/${path}`, { headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' } })
    if (!res.ok) return null
    const live = await readStoreJson(res, { provider: 'woocommerce', store: wc.store_url })
    if (!live || typeof live !== 'object' || Number(live.id) !== id) return null
    // A variation's own record may not name its product; the path it was found under does.
    return variation ? { ...live, parent_id: live.parent_id || parent } : live
  } catch { return null }
}

// Find-or-create a contact + conversation for an order's customer, then post a
// status-appropriate message. De-duplicated per (order, status).
async function runOrderChatAutomation(db: any, companyId: string, order: any) {
  const { data: company } = await db.from('companies').select('name, order_chat_automation').eq('id', companyId).maybeSingle()
  const cfg = company?.order_chat_automation || {}

  const status = (order.status || '').toLowerCase()
  // Merge saved overrides. A message cleared to blank means "don't send for
  // this status" (as the settings page says). One that's just an old default
  // falls back to the current default with {name}/#{order}.
  const savedMsgs: Record<string, string> = {}
  for (const [k, v] of Object.entries(cfg.messages || {})) {
    const val = String(v ?? '').trim()
    if (!val) savedMsgs[k] = ''
    else if (!isStaleOrderMessage(val, company?.name)) savedMsgs[k] = val as string
  }
  const messages: Record<string, string> = { ...DEFAULT_ORDER_MESSAGES, ...withCompletedFallbacks(savedMsgs) }
  let template = messages[status]

  const email = order.billing?.email
  const phone = order.billing?.phone
  if (!email && !phone) return

  // Is this negative status (cancelled / failed) actually a spurious one on an
  // order that is really alive/paid? A BNPL redirect (Afterpay) or an
  // out-of-order / retried webhook can deliver a "cancelled" event for an order
  // that is processing/paid. We resolve this ONCE and reuse it both to avoid
  // downgrading the conversation's order badge to "Cancelled" and to suppress
  // the "Your order was cancelled" customer message. Refunded is deliberately
  // excluded — it's a real terminal event on a paid order.
  let negativeButActuallyLive = false
  let resolvedLiveStatus: string | null = null
  if (NEGATIVE_RACE_STATUSES.includes(status)) {
    if (orderLooksPaid(order)) {
      negativeButActuallyLive = true
      resolvedLiveStatus = 'processing'   // paid → in progress (accurate enough for the badge)
    } else {
      const liveStatus = await fetchLiveWooStatus(db, companyId, order.id)
      if (liveStatus && liveStatus !== status && LIVE_STATUSES.includes(liveStatus)) {
        negativeButActuallyLive = true
        resolvedLiveStatus = liveStatus
      }
    }
    if (negativeButActuallyLive) {
      console.log('[Order automation] ignoring spurious negative status', { order: order.number || order.id, webhookStatus: status, liveStatus: resolvedLiveStatus })
    }
  }
  // The status the badge/records should reflect — never a spurious negative one.
  const badgeStatus = negativeButActuallyLive ? (resolvedLiveStatus || 'processing') : status

  // De-dup: only one automation message per (order, status). A separate key
  // tracks whether we've already created the conversation for this order.
  const dupeKey = { company_id: companyId, order_id: order.id, status }

  // WooCommerce sends a new order's "created" and "updated" together. Only the
  // first delivery finds or makes the customer and their conversation; the
  // other waits for the conversation it settles on and uses that, so a new
  // customer gets one conversation (and one contact), not a second empty one.
  const thread = await claimOrderThread(db, companyId, order.id, 'woocommerce')
  const claimedConvId = thread.conversationId

  // Find-or-create contact by email (fallback phone).
  let contact: any = null
  if (email) {
    const { data } = await db.from('contacts').select('*').eq('company_id', companyId).ilike('email', email).limit(1)
    contact = data?.[0] || null
  }
  if (!contact && phone) {
    // Match by NORMALISED phone (last 9 digits) — SMS contacts may store the
    // number as 0468…, +61468…, or 61468… while the order billing uses another
    // format. An exact match missed these, so the order spawned a NEW contact
    // and the existing SMS thread never got the "Order Placed" badge.
    const norm = (p: string) => (p || '').replace(/\D/g, '').slice(-9)
    const target = norm(phone)
    // Narrow server-side first (suffix match), then confirm in JS. This avoids
    // pulling the whole contacts table.
    const { data: candidates } = await db.from('contacts').select('*')
      .eq('company_id', companyId).ilike('phone', `%${target}`).limit(50)
    contact = (candidates || []).find((c: any) => norm(c.phone) === target) || null
  }
  if (!contact) {
    const name = `${order.billing?.first_name || ''} ${order.billing?.last_name || ''}`.trim() || email
    const b = order.billing || {}
    const address = [b.address_1, b.address_2].filter(Boolean).join(', ') || null
    const { data: created } = await db.from('contacts').insert({
      company_id: companyId, name, email: email || null, phone: phone || null,
      address, city: b.city || null, state: b.state || null, postcode: b.postcode || null, country: b.country || null,
    }).select().maybeSingle()
    contact = created
  } else {
    // Existing contact (e.g. created via chat/SMS/website before ordering) —
    // backfill whatever the order's billing can fill that's currently blank:
    // name, phone AND address. Previously only the address was backfilled, so an
    // email-only contact kept "Add name / Add phone" empty even though the order
    // had both. Only fill blanks — never overwrite what the team has set. A name
    // that's just the email (our own fallback) counts as blank.
    const b = order.billing || {}
    const billingName = `${b.first_name || ''} ${b.last_name || ''}`.trim()
    const address = [b.address_1, b.address_2].filter(Boolean).join(', ') || null
    const patch: any = {}
    if (billingName && (!contact.name || contact.name === contact.email)) patch.name = billingName
    if (b.phone && !contact.phone) patch.phone = b.phone
    if (address && !contact.address) {
      patch.address = address
      patch.city = b.city || contact.city || null
      patch.state = b.state || contact.state || null
      patch.postcode = b.postcode || contact.postcode || null
      patch.country = b.country || contact.country || null
    }
    if (Object.keys(patch).length) {
      await db.from('contacts').update(patch).eq('id', contact.id)
      Object.assign(contact, patch)
    }
  }

  // Link this order's customer to any existing contact from other channels
  // (live chat, SMS, Messenger, IG) by shared email/phone.
  if (contact?.id) {
    await linkContactIdentity(db, companyId, contact.id, { email, phone, channel: 'woocommerce' })
  }

  // Find-or-create an open conversation for THIS ORDER. Match on the order's
  // subject first (so an order.updated refreshes the right thread), then fall
  // back to the contact's most recent conversation.
  let conv: any = null
  const orderSubject = `Order #${order.number || order.id}`
  // First, the most reliable link: a prior webhook for this same order already
  // recorded which conversation it used. This survives the contact not being
  // linked on the first (pending) call, which was spawning a second thread when
  // the order moved pending → processing.
  const { data: priorOrder } = await db.from('woocommerce_orders')
    .select('conversation_id').eq('company_id', companyId).eq('woo_order_id', order.id)
    .not('conversation_id', 'is', null).maybeSingle()
  if (priorOrder?.conversation_id) {
    const { data: pc } = await db.from('conversations').select('*')
      .eq('id', priorOrder.conversation_id).maybeSingle()
    conv = pc || null
  }
  // The conversation the first delivery for this order settled on.
  if (!conv && claimedConvId) conv = await claimedConversation(db, companyId, claimedConvId)
  if (!conv && contact?.id) {
    const { data: byOrder } = await db.from('conversations').select('*')
      .eq('company_id', companyId).eq('subject', orderSubject).limit(1)
    conv = byOrder?.[0] || null
    if (!conv) {
      // Reuse the customer's most recent thread — searched across their WHOLE
      // identity group, not just this contact row. linkContactIdentity (above)
      // has already grouped an email-only duplicate and a phone-only duplicate
      // under one identity_group_id using the order's email AND phone; without
      // this the order would open a SECOND thread on the other duplicate contact
      // (e.g. a customer who called — a phone contact — then ordered with their
      // email got two inbox rows). Falls back to just this contact.
      let groupIds: string[] = [contact.id]
      try {
        const linked = await linkedContacts(db, contact.id)
        if (linked.length) groupIds = Array.from(new Set([contact.id, ...linked.map((c: any) => c.id)]))
      } catch {}
      const { data } = await db.from('conversations').select('*').eq('company_id', companyId).in('contact_id', groupIds).order('last_message_at', { ascending: false }).limit(1)
      conv = data?.[0] || null
    }
  }
  const businessName = company?.name || 'us'
  const billingName = `${order.billing?.first_name || ''} ${order.billing?.last_name || ''}`.trim()
  const displayName = contact?.name || order.billing?.first_name || 'there'
  // "Hi Cassandra", not "Hi Cassandra Scofield" (or an email address when
  // that's all the contact has).
  const firstName = (() => {
    const pick = String(order.billing?.first_name || contact?.name || '').trim()
    if (!pick || /@|^\+?[\d\s()-]+$/.test(pick)) return 'there'
    const first = pick.split(/\s+/)[0]
    return first.charAt(0).toUpperCase() + first.slice(1)
  })()
  const convSubject = contact?.name || billingName || `Order #${order.number || order.id}`
  const isNewConv = !conv
  // In-store POS sale (pushed to WooCommerce by Prexty)? It belongs to the shop
  // it was rung up at: the Prexty outlet maps to a Colvy location
  // (lib/prexty-outlets), so the thread files under Somerton or Oakleigh rather
  // than "Website".
  const tagged = posSaleInfo(order)
  // Not tagged, but from Prexty all the same? On a store with Prexty connected,
  // an order that didn't come through the website checkout (and wasn't made in
  // Colvy) is Prexty's: matched to its receipt, to an identical order a few
  // minutes earlier, or known by how Prexty creates orders (lib/pos-copies). It
  // is an in-store sale, never an "Online order", and the customer gets no
  // online-order message.
  const untagged = tagged.isPos ? null : await matchPosCopy(db, companyId, order)
  const pos = untagged?.inStore ? { isPos: true, saleId: untagged.saleId || '', outlet: untagged.outlet || '' } : tagged
  // Prexty sometimes sends one sale to WooCommerce more than once: the same
  // receipt on an earlier order makes this one a copy (lib/pos-copies). A copy
  // posts no second "In-store sale" line in the chat and no second alert; the
  // Orders board flags it ("Copy of #…") so it can be cancelled in WooCommerce.
  const posCopy = untagged?.copyOf ? untagged
    : tagged.isPos && tagged.saleId ? (await findTaggedCopies(db, companyId, [order])).get(Number(order.id)) || null : null
  let posLoc: string | null = untagged?.inStore ? untagged.locationId : null
  let posShop: string | null = pos.outlet || null
  if (pos.isPos && (pos.outlet || posLoc)) {
    try {
      const r = await outletRouting(db, companyId)
      if (!posLoc && pos.outlet) posLoc = locationForOutlet(pos.outlet, r.locations, r.map)
      posShop = locationName(posLoc, r.locations) || pos.outlet || null
    } catch { /* unplaced, as before */ }
  }
  // The customer's mobile, so an SMS reply threads back into THIS conversation
  // instead of opening a separate "+61…" chat. Without it the inbound webhook
  // had nothing to match on.
  const convPhone = phone || contact?.phone || null
  if (!conv) {
    const { data: newConv } = await db.from('conversations').insert({
      company_id: companyId, channel: 'chat', subject: convSubject,
      contact_id: contact?.id || null, status: 'open', is_unread: true, unread_count: 1,
      last_message: '', last_message_at: new Date().toISOString(),
      order_status: badgeStatus || null,
      sms_number: convPhone,
      sms_enabled: !!convPhone,
      ...(posLoc ? { assigned_location_id: posLoc, assigned_auto: true } : {}),
    }).select().maybeSingle()
    conv = newConv
  } else if (contact?.id && !conv.contact_id) {
    // Link the contact to an existing conversation that was created without one
    // (e.g. an order thread that showed "Visitor" / "No contact linked").
    await db.from('conversations').update({ contact_id: contact.id, subject: conv.subject?.startsWith('Order #') ? convSubject : conv.subject }).eq('id', conv.id)
    conv.contact_id = contact.id
  }
  // Tell any delivery waiting on this order which conversation it is.
  if (conv?.id) await recordOrderThread(db, companyId, order.id, 'woocommerce', conv.id)

  // Backfill the number on older order threads that predate this, so their
  // replies thread correctly too.
  if (conv && convPhone && !conv.sms_number) {
    try {
      await db.from('conversations')
        .update({ sms_number: convPhone, sms_enabled: true }).eq('id', conv.id)
      conv.sms_number = convPhone
    } catch { /* not fatal */ }
  }
  if (!conv) return

  // An existing thread nobody has placed yet goes under the sale's shop too;
  // one already in a location stays there. Same for the customer's record.
  if (posLoc && !conv.assigned_location_id && !conv.location_id) {
    try {
      await db.from('conversations').update({ assigned_location_id: posLoc, assigned_auto: true }).eq('id', conv.id)
      conv.assigned_location_id = posLoc
    } catch { /* not fatal */ }
  }
  if (posLoc && contact?.id) {
    try { await db.from('contacts').update({ location_id: posLoc }).eq('id', contact.id).is('location_id', null) } catch {}
  }

  // A new order from the customer reopens a closed enquiry — placing an order is
  // fresh activity, so the thread shouldn't stay buried in Closed. Only on the
  // FIRST webhook we see for this order (no conversation recorded against it yet),
  // so a later status update (pending → processing) doesn't re-open a thread the
  // team deliberately closed afterwards. Matches how an inbound message/call
  // reopens the enquiry.
  if (!isNewConv && !priorOrder?.conversation_id && !claimedConvId && ['closed', 'resolved'].includes(String(conv.status || ''))) {
    try {
      await logEnquiryReopened(db, { conversationId: conv.id, companyId, prevStatus: conv.status, actorName: contact?.name || billingName || null, via: 'order' })
      await db.from('conversations').update({ status: 'open' }).eq('id', conv.id)
      conv.status = 'open'
    } catch { /* not fatal */ }
  }

  // Keep the conversation's order status current. The inbox badge was reading
  // only the subject ("Order #…") and so labelled EVERY order conversation
  // "ORDER PLACED" — including failed payments, which is the opposite of what
  // happened. The badge now reads this column.
  try {
    await db.from('conversations').update({ order_status: badgeStatus || null }).eq('id', conv.id)

  // Credit this order to any link the customer clicked shortly before ordering,
  // so Link Reports can show revenue influenced. Best-effort — never blocks the
  // order being processed.
  try {
    const paid = ['processing', 'completed'].includes(String(badgeStatus || '').toLowerCase())
    await attributeOrderToLinks({
      companyId,
      contactId: contact?.id || null,
      orderId: order.id,
      orderNumber: order.number,
      total: order.total,
      currency: order.currency,
      stage: paid ? 'paid' : 'created',
      orderDate: order.date_created || null,
    })
  } catch {}
  } catch {}

  // Post a system event for the order once per (order, status) so a brand-new
  // order is visible in the thread even with automation off.
  // Claimed up front: WooCommerce often delivers order.created and
  // order.updated within a second of each other, and both used to get past a
  // "seen it?" check here (the marker was only written at the end), so the
  // thread line, the bell row and the customer's message could go out twice.
  // The unique index (V134, V424) lets exactly one delivery through.
  // Whether an earlier status of this order was handled, read before this
  // event records its own (the thank-you rule below).
  const earlierStatus = status === 'processing' || status === 'on-hold'
    ? await orderSeenBefore(db, companyId, Number(order.id), status) : true
  const { data: seenBefore } = await db.from('order_chat_events').select('id').match(dupeKey).maybeSingle()
  let seenEvent: any = seenBefore
  if (!seenEvent && !(await claimEvent(db, companyId, Number(order.id), status, { conversation_id: conv.id }))) seenEvent = { id: 'claimed' }
  if (!seenEvent && !posCopy) {
    // If an order message already exists for this order (from an earlier
    // status), UPDATE it in place so the thread shows the current status
    // instead of leaving a stale "pending" line behind. Then also post the
    // transition, so the history is visible.
    //
    // One line per order (lib/order-lines): it is looked for in every
    // conversation of the customer, not only this one, and the first delivery
    // to claim it posts it; one arriving at the same time waits for that line
    // and updates it. Seen live: one order with three "In-store sale" lines.
    let lineContactIds: string[] = contact?.id ? [contact.id] : []
    if (contact?.id) {
      try { lineContactIds = Array.from(new Set([contact.id, ...(await linkedContacts(db, contact.id)).map((c: any) => c.id)])) } catch {}
    }
    const lineConvIds = await customerConversationIds(db, companyId, lineContactIds, conv.id)
    let priorOrderMsg: any = await findOrderLine(db, companyId, order.id, lineConvIds)
    let mayPostLine = !!priorOrderMsg || await claimEvent(db, companyId, Number(order.id), ORDER_LINE_CLAIM, { conversation_id: conv.id })
    if (!mayPostLine) {
      priorOrderMsg = await waitForOrderLine(db, companyId, order.id, lineConvIds)
      mayPostLine = !!priorOrderMsg
    }
    // An in-store sale names its receipt and shop: "In-store sale R49971 at
    // Roxy Aquarium Somerton · Order #125043 · $31.84".
    const orderLine = pos.isPos
      ? `In-store sale${pos.saleId ? ` ${pos.saleId}` : ''}${posShop ? ` at ${posShop}` : ''} · Order #${order.number || order.id} · $${order.total}`
      : `Order #${order.number || order.id} — ${badgeStatus || 'received'} · $${order.total}`
    const posMeta = pos.isPos ? { pos: 'prexty', pos_sale_id: pos.saleId || null, pos_outlet: pos.outlet || null, location_id: posLoc, shop: posShop } : {}
    if (priorOrderMsg) {
      await db.from('messages').update({
        content: orderLine,
        metadata: { ...(priorOrderMsg.metadata || {}), status: badgeStatus, ...posMeta },
      }).eq('id', priorOrderMsg.id)
    } else if (mayPostLine) {
      await db.from('messages').insert({
        conversation_id: conv.id, company_id: companyId, sender_type: 'system',
        content: orderLine,
        metadata: { order_event: true, order_id: order.id, status: badgeStatus, ...posMeta },
      })
    }
    // Title the alert by what actually happened, so an in-store sale, a
    // website order and a fulfilment read differently at a glance: "In-store
    // sale R50270 at Roxy Aquarium Somerton", "Online order" (with the
    // WooCommerce logo as the picture) or "Order completed".
    // One alert per new order: the scheduled sync or the Orders board may have
    // seen it first (this webhook often arrives a minute late) and announced
    // it already, and an in-store receipt Prexty pushed twice is one sale.
    // After that, only a real change alerts again ("Order completed",
    // "Order refunded"…); pending → processing used to say "Online order"
    // a second time, in the bell and on the phones.
    const firstAlert = await claimOrderAnnouncement(db, companyId, order.id, pos.isPos ? pos.saleId : null)
    // badgeStatus: never a spurious negative (Afterpay's pending → cancelled → processing).
    const orderVerb = orderAlertVerb({ firstAlert, hadOrderLine: !!priorOrderMsg, status: firstAlert ? status : badgeStatus, isPos: pos.isPos, inStore: inStoreLabel(pos, posShop) })
    // notifyCompany writes the in-app bell row and pushInboundMessage the
    // phones' alert: the same one alert, both or neither. Mirroring the order
    // onto the Orders board below stays quiet.
    if (orderVerb) try { await notifyCompany({ db, companyId, type: 'order', message: `${orderVerb} #${order.number || order.id} from ${displayName} — $${order.total}`, actorName: displayName, conversationId: conv.id }) } catch {}
    if (orderVerb) try {
      await pushInboundMessage({
        companyId,
        conversationId: conv.id,
        title: `${orderVerb} #${order.number || order.id}`,
        body: `${displayName} — $${order.total}`,
        route: `/conversation/${conv.id}`,
        ...(pos.isPos ? {} : { icon: wooPushIcon() }),
      })
    } catch {}
  }

  // In-store POS sale (pushed to WooCommerce by Prexty)? Never send the customer
  // an automated order SMS/email — they bought in person, and the nightly bulk
  // upload of the day's sales would otherwise text every one of them. The order
  // is still recorded below; only the customer-facing message is suppressed.

  // Completed: shipped (tracking sent or not yet) or picked up.
  if (status === 'completed' && !seenEvent && !pos.isPos) {
    let convIds: string[] = [conv.id]
    if (contact?.id) {
      try {
        const { data: cvs } = await db.from('conversations').select('id').eq('company_id', companyId).eq('contact_id', contact.id).limit(50)
        convIds = Array.from(new Set([conv.id, ...(cvs || []).map((c: any) => c.id)]))
      } catch {}
    }
    const line = (order.shipping_lines || [])[0] || {}
    const pickup = isPickupMethod(line.method_title, line.method_id)
    const trackingSent = pickup ? false : await trackingAlreadySent(db, companyId, {
      channel: 'woocommerce', externalId: String(order.id),
      createdAt: wooDateToISO(order),
      conversationIds: convIds,
    })
    template = messages[completedKey({ pickup, trackingSent })]
  }

  // The automation message sends when enabled. For a brand-new order we ALWAYS
  // greet the customer (a thank-you), because an order with no acknowledgement
  // in the chat is worse than none at all — the customer is looking at a widget
  // that says nothing about the order they just placed.
  const isNewOrderStatus = ['processing', 'on-hold', 'completed'].includes(status)
  let shouldSend = !seenEvent && template && (cfg.enabled || isNewOrderStatus)
  if (shouldSend && pos.isPos) {
    shouldSend = false
    console.log('[Order automation] suppressed customer message — POS sale', {
      order: order.number || order.id, saleId: pos.saleId, outlet: pos.outlet,
    })
  }
  // A refund, or an old order first seen now, isn't a new order to thank them for.
  if (shouldSend && thanksTooLate({
    status, createdAt: wooDateToISO(order),
    refundedTotal: (order.refunds || []).reduce((t: number, r: any) => t + Math.abs(parseFloat(r?.total) || 0), 0),
  }, { seenBefore: earlierStatus })) shouldSend = false

  // Rate-limit the customer-facing automation text — each message is a paid
  // SMS. The per-(order,status) dedupe above stops the SAME order re-messaging,
  // but when several DIFFERENT orders for the same customer change status at
  // once (a batch of cancellations, or someone placing 10 orders in a few
  // minutes), each one fired its own SMS and flooded the customer.
  //
  // We throttle by BUCKET, not exact status: the positive "thank you" family
  // (processing / on-hold / completed) shares one bucket, so a burst of new or
  // completed orders sends a single thank-you rather than one per order — even
  // if the statuses are mixed. Cancelled/refunded/failed each throttle on their
  // own. At most one message per bucket per contact in a 60-minute window. The
  // order itself is untouched, and the per-order status pills still post
  // individually so the history stays complete.
  if (shouldSend) {
    try {
      const THANKYOU = ['processing', 'on-hold', 'completed']
      const bucket = THANKYOU.includes(status) ? THANKYOU : [status]
      const since = new Date(Date.now() - 60 * 60000).toISOString()
      // Scope to all of this contact's threads (orders can split across threads),
      // falling back to the current conversation when there's no contact.
      let convIds: string[] = [conv.id]
      if (contact?.id) {
        const { data: cvs } = await db.from('conversations').select('id').eq('company_id', companyId).eq('contact_id', contact.id).limit(50)
        const ids = (cvs || []).map((c: any) => c.id)
        if (ids.length) convIds = Array.from(new Set([...ids, conv.id]))
      }
      const { data: recentAuto } = await db.from('messages').select('id')
        .in('conversation_id', convIds)
        .filter('metadata->>order_automation', 'in', `(${bucket.join(',')})`)
        .gte('created_at', since).limit(1)
      if (recentAuto && recentAuto.length) shouldSend = false
    } catch { /* if the throttle check fails, fall through and send */ }
  }

  // Never tell a paying customer their order was cancelled: if this negative
  // status turned out to be spurious (see negativeButActuallyLive above), don't
  // send the "Your recent order was cancelled / payment failed" message.
  if (shouldSend && negativeButActuallyLive) {
    shouldSend = false
    console.log('[Order automation] suppressed negative message — order is live/paid', { order: order.number || order.id, status })
  }

  // Nor when the customer has a DIFFERENT order that went through.
  //
  // The check above only asks whether THIS order is really cancelled. It often
  // is: a payment retry, Afterpay especially, leaves a trail of genuinely
  // cancelled orders beside the one that succeeded. Telling someone "your
  // recent order was cancelled" while they are holding a live order reads as
  // though the good one died, and produced exactly the "Why was this
  // cancelled?" reply that prompted this.
  //
  // A failed lookup never blocks the message — it falls through and sends, the
  // way it always did.
  if (shouldSend && NEGATIVE_RACE_STATUSES.includes(status)) {
    try {
      const tail = String(phone || contact?.phone || '').replace(/\D/g, '').slice(-9)
      const mail = String(email || contact?.email || '').trim().toLowerCase()
      const since = new Date(Date.now() - 24 * 60 * 60000).toISOString()
      const liveOrder = async (column: string, value: string) => {
        const { data } = await db.from('woocommerce_orders')
          .select('woo_order_id, status')
          .eq('company_id', companyId).eq(column, value)
          .in('status', PAID_STATUSES).gte('order_date', since)
          .neq('woo_order_id', order.id).limit(1)
        return (data || [])[0] || null
      }
      const live = (tail ? await liveOrder('billing_phone_norm', tail) : null)
        || (mail ? await liveOrder('customer_email', mail) : null)
      if (live) {
        shouldSend = false
        console.log('[Order automation] suppressed negative message — the customer has a live order', {
          cancelled: order.number || order.id, live: live.woo_order_id, liveStatus: live.status,
        })
      }
    } catch { /* never let this lookup decide anything by failing */ }
  }

  // "Notify customer" was unticked on the change in Colvy that caused this
  // (lib/order-notify): the team asked for no message about it.
  const heldByTeam = await customerNoticeHeld(db, companyId, Number(order.id), status, order.meta_data)
  if (shouldSend && heldByTeam) {
    shouldSend = false
    console.log('[Order automation] suppressed customer message — "Notify customer" unticked', { order: order.number || order.id, status })
  }

  if (shouldSend) {
  const refundedAmount = order.refunds?.length ? `$${Math.abs(order.refunds.reduce((s: number, r: any) => s + (parseFloat(r.total) || 0), 0)).toFixed(2)}` : `$${order.total}`
  let body = template
    .replace(/\{business\}/g, businessName)
    .replace(/\{name\}/g, firstName)
    .replace(/\{full_name\}/g, billingName || displayName)
    .replace(/\{order\}/g, String(order.number || order.id))
    .replace(/\{amount\}/g, refundedAmount)
    .replace(/\{total\}/g, `$${order.total}`)
    // The tracking link comes from Shopify; a WooCommerce order has none to fill in.
    .replace(/[ \t]*\{tracking\}/g, '')

  // Completed orders can include a Google review reminder, unless this customer
  // has already left a Google review. It is part of the Completed message (one
  // row, one send): as a second thread row it was never sent to anyone.
  // Not when Review requests are switched on too: that sends its own ask a day
  // later, and the customer would be asked twice for one order.
  if (status === 'completed' && cfg.review_url && !(await reviewRequestsOn(db, companyId)) && !(await findCustomerGoogleReview(db, companyId, contact?.id)).reviewed) {
    body = withReviewLine(body, cfg.review_url)
  }

  const { data: autoMsg } = await db.from('messages').insert({
    conversation_id: conv.id, company_id: companyId,
    sender_type: 'agent', sender_name: businessName, content: body,
    message_type: 'text', is_read: true,
    metadata: { auto: true, order_automation: status, order_id: order.id },
  }).select('id').maybeSingle()

  // Bump the thread to the top with the latest line, but do NOT mark it unread —
  // this is a message WE sent, so it's already read (it was counting against the
  // agent's unread badge before).
  await db.from('conversations').update({ last_message: body, last_message_at: new Date().toISOString() }).eq('id', conv.id)

  // Optional direct notification: SMS and/or email (only with the automation msg).
  const origin = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
  // Deliver where the customer will actually see it.
  //
  // A thread message is only "delivered" if they're sitting on the site with
  // the widget open. If they've closed the tab, it goes to SMS (then email) so
  // the confirmation actually reaches them. When the business has explicitly
  // ticked "also send by SMS/email", it's sent regardless — they want the
  // customer to have a copy either way.
  // Delivery rule:
  //   - On live chat right now → the thread message is enough.
  //   - Not on live chat → SMS (then email) so it actually reaches them,
  //     whether or not "also send" was ticked. An order confirmation the
  //     customer never sees is the failure we're avoiding.
  //   - "Also send" ticked → send the copy even if they ARE on live chat.
  const forceCopy = !!(cfg.also_sms || cfg.also_email)
  try {
    const delivery = await deliverAutomatedMessage({
      companyId,
      conversationId: conv.id,
      text: body,
      // Always give it the phone — the helper only uses it when the customer
      // isn't watching live chat (or when forced). Previously this was nulled
      // unless "also send SMS" was on, so anyone off live chat got nothing.
      // Fall back to the linked contact's stored mobile if the order's billing
      // phone is blank, so an SMS-only customer still gets reached.
      phone: phone || contact?.phone || null,
      email,
      // One rule for every automated message (lib/channel-choice): the channel
      // the customer last used; else SMS when they have a mobile, haven't
      // opted out and the business can text; else email. The Order Automation
      // page can pin it to SMS or email (cfg.channel).
      preferChannel: 'auto',
      channelSetting: cfg.channel === 'sms' || cfg.channel === 'email' ? cfg.channel : 'auto',
      threadMessageId: autoMsg?.id || null,
      // Never messaged us: order messages go by email when we have it (#122).
      newCustomerDefault: 'email',
      sendingHours: true,
      senderName: businessName,
      subject: `Update on your order #${order.number || order.id}`,
      origin,
      force: forceCopy,
      db,
    })
    console.log('[Order automation] delivery', {
      order: order.number || order.id,
      status,
      onLiveChat: delivery.onLiveChat,
      via: delivery.channel,
      sent: delivery.sent,
    })

    // Tag the thread message with the channel it actually went out on. The row
    // defaults to 'chat', so without this an order update sent by SMS still
    // showed "Live Chat" in the timeline — confusing when the whole
    // conversation has been over SMS. Only when it went, or a text is held
    // for sending hours.
    const held = !delivery.sent && !!delivery.deferredUntil
    if (autoMsg?.id && (delivery.sent || held) && (delivery.channel === 'sms' || delivery.channel === 'email')) {
      try {
        await db.from('messages')
          .update({ delivery_channel: delivery.channel })
          .eq('id', autoMsg.id)
      } catch {}
    }
    // Held, or nothing went and they aren't on the chat to see it: say so on
    // the row. Merged, so order_automation (the hourly limit above) stays.
    const flags = held ? { deferred_until: delivery.deferredUntil }
      : !delivery.sent && !delivery.onLiveChat ? { delivery_failed: true, delivery_error: delivery.error || null } : null
    if (autoMsg?.id && flags) {
      try {
        const { data: row } = await db.from('messages').select('metadata').eq('id', autoMsg.id).maybeSingle()
        if (row) await db.from('messages').update({ metadata: { ...(row.metadata || {}), ...flags } }).eq('id', autoMsg.id)
      } catch {}
    }
  } catch (e) {
    console.error('[Order automation] delivery failed', e)
  }
  } // end automation-message block

  // ── Record the order with its chat attribution ────────────────────────────
  // This makes "sales converted through chat" a real revenue figure. We only
  // attribute what we can defend:
  //   cart_recovered → this customer had a cart Colvy captured, now converted
  //   chat_order     → the order was created by an agent from the chat
  //   chat_assisted  → the customer had a real conversation before ordering
  try {
    let attribution: string | null = null

    // Recovered cart? (the bridge marks carts recovered on checkout)
    if (contact?.id) {
      const { data: cart } = await db.from('abandoned_carts')
        .select('id').eq('company_id', companyId).eq('status', 'recovered')
        .or(`email.ilike.${email || 'x@x'},phone.eq.${phone || 'x'}`)
        .limit(1)
      if (cart?.length) attribution = 'cart_recovered'
    }
    // Created from chat by an agent?
    if (!attribution && order.meta_data?.some?.((m: any) => m.key === '_colvy_conversation_id')) {
      attribution = 'chat_order'
    }
    // Otherwise, did the customer actually converse (not just system events)?
    if (!attribution && conv?.id) {
      const { data: realMsgs } = await db.from('messages')
        .select('id').eq('conversation_id', conv.id)
        .in('sender_type', ['visitor', 'agent']).limit(1)
      if (realMsgs?.length) attribution = 'chat_assisted'
    }

    const orderRow: any = {
      company_id: companyId,
      woo_order_id: order.id,
      customer_email: email || null,
      // Use the resolved status so a spurious "cancelled" (BNPL race /
      // out-of-order webhook) on a paid order isn't mirrored to the Orders
      // board and sales records as cancelled.
      status: badgeStatus,
      total: parseFloat(order.total) || 0,
      shipping_total: parseFloat(order.shipping_total || '0') || 0,
      currency: order.currency || 'AUD',
      // Never fabricate now() — a missing/parse-failed date used to make orders
      // look 1-minute-old. Leave it null; a WooCommerce Sync backfills the real
      // date from the REST API.
      order_date: wooDateToISO(order) || null,
      line_items: order.line_items || [],
      billing: order.billing || {},
      // The column exists and only the bulk sync was filling it, so an order
      // this webhook created could not be matched back to its customer by phone
      // until the next sync ran. customer_email is already set above.
      billing_phone_norm: String(order.billing?.phone || '').replace(/\D/g, '').slice(-9) || null,
      conversation_id: conv?.id || null,
      attribution,
      attributed_at: attribution ? new Date().toISOString() : null,
      // A Prexty in-store sale (V407), so the apps can badge it.
      ...(untagged?.inStore ? matchColumns(untagged) : posColumns(order)),
      // …and the shop it was matched to (V410).
      ...(pos.isPos ? { pos_location_id: posLoc } : {}),
      // The full invoice detail (V408), so the order sheet doesn't lose it.
      // …and, for a second copy of one in-store sale, the order it copies.
      detail: { ...orderDetail(order), ...(untagged ? matchDetail(untagged) : posCopy ? matchDetail(posCopy) : {}) },
    }
    const { data: existingOrder } = await db.from('woocommerce_orders')
      .select('id').eq('company_id', companyId).eq('woo_order_id', order.id).maybeSingle()
    let sourceRowId = existingOrder?.id || null
    if (existingOrder?.id) {
      const { error } = await db.from('woocommerce_orders').update(orderRow).eq('id', existingOrder.id)
      // A database from before V407/V410: write it without the missing columns.
      if (error && missingPosColumns(error)) {
        const retry = await db.from('woocommerce_orders').update(withoutPosColumns(orderRow, error)).eq('id', existingOrder.id)
        if (retry.error && missingPosColumns(retry.error)) await db.from('woocommerce_orders').update(withoutPosColumns(orderRow)).eq('id', existingOrder.id)
      }
    } else {
      let { data: insOrder, error } = await db.from('woocommerce_orders').insert(orderRow).select('id').maybeSingle()
      if (error && missingPosColumns(error)) {
        ;({ data: insOrder, error } = await db.from('woocommerce_orders').insert(withoutPosColumns(orderRow, error)).select('id').maybeSingle())
        if (error && missingPosColumns(error)) ({ data: insOrder } = await db.from('woocommerce_orders').insert(withoutPosColumns(orderRow)).select('id').maybeSingle())
      }
      sourceRowId = insOrder?.id || null
    }
    // Mirror into the operational Orders board so a new/updated order shows up
    // there immediately (and live, via realtime) — no manual sync needed.
    // Quiet: this delivery's thread alert above is the order's push.
    try { await upsertWooOrder(db, companyId, { ...orderRow, id: sourceRowId, customer_note: order.customer_note || null, shipping_method: order.shipping_lines?.[0]?.method_title || null }, contact?.id || null, { quiet: true }) } catch (e) { console.error('[orders mirror] failed', e) }
  } catch (e) { console.error('[order attribution] failed', e) }

  // ── Auto review request on completion ─────────────────────────────────────
  // Independent of the order-chat automation toggle: if the business turned on
  // review requests, schedule one (optionally delayed) for a completed order.
  // Skipped for POS sales — the same reason we don't SMS them an order update —
  // and when the team completed it with "Notify customer" unticked.
  if (status === 'completed' && !pos.isPos && !heldByTeam) {
    try {
      const { data: co } = await db.from('companies').select('review_request_settings').eq('id', companyId).maybeSingle()
      const rr = co?.review_request_settings || {}
      if (rr.enabled) {
        const delayHours = Number(rr.delay_hours ?? 24)
        const sendAfter = new Date(Date.now() + delayHours * 3600 * 1000).toISOString()
        // One request per order. The fast-path check handles the common case;
        // the unique index (company_id, order_id) is the real guard against a
        // duplicate "completed" webhook racing this select-then-insert, so
        // swallow a conflict here rather than creating a second request.
        const { data: seen } = await db.from('review_requests')
          .select('id').eq('company_id', companyId).eq('order_id', String(order.id)).maybeSingle()
        if (!seen) {
          const { error: rrErr } = await db.from('review_requests').insert({
            company_id: companyId,
            conversation_id: conv.id,
            contact_id: contact?.id || null,
            order_id: String(order.id),
            send_after: sendAfter,
            status: 'pending',
          })
          if (rrErr && rrErr.code !== '23505') throw rrErr   // 23505 = unique_violation, expected on a duplicate webhook
        }
      }
    } catch (e) { console.error('[review request] schedule failed', e) }
  }

}

/**
 * POST /api/webhooks/woocommerce
 * Receive real-time events from WooCommerce
 * Automatically syncs customer and order data, and (optionally) starts a chat
 * with a status-appropriate message.
 */
// WooCommerce sends a GET/ping-style request when you first save a webhook and
// for health checks. Respond 200 so setup succeeds instead of showing an error.
export async function GET(req: NextRequest) {
  return NextResponse.json({ ok: true, service: 'colvy-woocommerce-webhook' })
}

export async function POST(req: NextRequest) {
  try {
    const payload = await req.text()
    const deliveryId = req.headers.get('x-wc-webhook-delivery-id') || ''

    // WooCommerce's initial webhook save sends a ping with an empty or minimal
    // body (e.g. {"webhook_id":123}). Parsing that as an order used to throw and
    // return 500 — which WooCommerce reports as "Delivery URL returned 500".
    // Treat a ping / empty body as a successful handshake.
    const topic = req.headers.get('x-wc-webhook-topic') || ''
    if (!payload || !payload.trim()) {
      return NextResponse.json({ ok: true, ping: true })
    }
    let data: any
    try {
      data = JSON.parse(payload)
    } catch {
      // Non-JSON body (e.g. a raw ping) — acknowledge and move on.
      return NextResponse.json({ ok: true, ping: true })
    }
    if (data.webhook_id && !data.id && !data.line_items) {
      // This is the setup ping, not a real resource event.
      return NextResponse.json({ ok: true, ping: true, webhook_id: data.webhook_id })
    }

    // Company ID: prefer the header, fall back to a ?company= query param since
    // WooCommerce's webhook UI can't add custom headers but can add a URL param.
    const companyId = req.headers.get('x-company-id') || req.nextUrl.searchParams.get('company')
    if (!companyId) {
      return NextResponse.json({ error: 'Missing company ID (header x-company-id or ?company=)' }, { status: 400 })
    }

    // Only WooCommerce, signed for this business (see lib/woo-webhook.ts), and
    // a store id in the URL must be this business's own.
    const wcResource = (req.headers.get('x-wc-webhook-resource') || '').toLowerCase()
    {
      const vdb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY || '', { auth: { autoRefreshToken: false, persistSession: false } }) as any
      const trust = await wooWebhookTrust(req, payload, vdb, companyId)
      if (trust === 'refused') return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
      const integ = req.nextUrl.searchParams.get('integration')
      if (integ) {
        const { data: own } = await vdb.from('woocommerce_integrations').select('company_id').eq('id', integ).maybeSingle()
        if (!own || own.company_id !== companyId) return NextResponse.json({ error: 'Store does not belong to this business' }, { status: 400 })
      }
      // Unsigned: swap the payload for the store's own copy (liveWooResource).
      // A store with no API key saved carries on as before until its webhooks
      // are re-registered or WOO_WEBHOOK_VERIFY=enforce is set.
      if (trust === 'unverified') {
        const kind = isProductPayload(wcResource, topic, data) ? 'product' : (data.resource === 'order' || data.line_items) ? 'order' : null
        if (kind) {
          const live = await liveWooResource(vdb, companyId, integ, kind, data)
          if (live === null) {
            logWebhookEvent({ source: 'woocommerce', eventType: topic || kind, companyId, status: 'rejected', error: `Unsigned delivery: the store has no such ${kind}` })
            return NextResponse.json({ ok: true, ignored: `unsigned delivery, and the store has no such ${kind}` })
          }
          if (live !== 'no-key') data = live
        }
      }
    }

    const resource = data.resource || (data.line_items ? 'order' : undefined)
    const resourceId = data.id

    // The store changed something: cached order look-ups for it are stale now.
    if (topic.startsWith('order.')) forgetWooOrders(req.headers.get('x-wc-webhook-source'))

    // Record the event for the Super Admin webhook explorer (best-effort).
    logWebhookEvent({ source: 'woocommerce', eventType: topic || resource || 'order', companyId, payload: data })

    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
      // Never 500 the webhook for a config issue — acknowledge and log.
      console.error('[Webhook] SUPABASE_SERVICE_ROLE_KEY missing')
      return NextResponse.json({ ok: true, warning: 'not fully configured' })
    }

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || '',
      process.env.SUPABASE_SERVICE_ROLE_KEY || ''
    )

    // Keep the existing customer/order data sync.
    try {
      const webhookService = new WebhookService(supabase)
      await webhookService.processWebhook(companyId, { resource, id: resourceId, action: 'updated', ...data })
    } catch (e) { console.error('[Webhook] sync error', e) }

    // Product updated (stock changed) → back-in-stock waitlists. Woo sends the
    // resource in a header; a product payload has stock_status + type but no
    // line_items.
    const isProductEvent = isProductPayload(wcResource, topic, data)
    if (isProductEvent) {
      try { await handleProductStock(supabase, companyId, data) }
      catch (e) { console.error('[Webhook] waitlist stock handling error', e) }
      return NextResponse.json({ success: true, message: 'Product processed', deliveryId })
    }

    // Order-triggered chat automation — the payload for order topics IS the order.
    if ((resource === 'order' || data.line_items) && data.status) {
      // Diagnostic breadcrumb so ?diag=1 can confirm order webhooks are arriving.
      try {
        await supabase.from('abandoned_cart_hits').insert({
          company_id: companyId, had_email: !!data.billing?.email, had_phone: !!data.billing?.phone,
          item_count: Array.isArray(data.line_items) ? data.line_items.length : 0,
          raw_keys: `ORDER_WEBHOOK status=${data.status} id=${data.id}`,
        })
      } catch {}
      // Cart recovery FIRST and independently — it must not be skippable by
      // anything the chat automation does (or fails to do).
      try { await recoverAbandonedCarts(supabase, companyId, data) }
      catch (e) { console.error('[Webhook] cart recovery error', e) }
      try { await runOrderChatAutomation(supabase, companyId, data) }
      catch (e) { console.error('[Webhook] order chat automation error', e) }
    }

    return NextResponse.json({ success: true, message: 'Webhook processed', deliveryId })
  } catch (error: any) {
    console.error('[Webhook] Error:', error)
    await logWebhookEvent({ source: 'woocommerce', status: 'error', error: error?.message })
    // Return 200 so WooCommerce doesn't disable the webhook after repeated 500s.
    // The error is logged for debugging; the event is effectively dropped.
    return NextResponse.json({ ok: false, error: error.message || 'Webhook processing failed' })
  }
}
