// Order → chat automation for any store, taking a normalised order.
//
// A step-for-step port of the WooCommerce webhook's runOrderChatAutomation
// (app/api/webhooks/woocommerce/route.ts), which stays as it is for now: this
// module serves Shopify first, and WooCommerce can move onto it once it has
// proven itself. What a store must supply is behind three hooks — finding the
// conversation an earlier event for this order used, deciding whether a
// negative status is spurious, and recording the conversation + attribution
// on the order. Everything else (contact + conversation, the order badge, link
// attribution, the once-per-status system line and team alert, the customer
// message with its throttle and suppressions, the Google review line, delivery,
// and the review request on completion) is shared.

import { liveConversation } from '@/lib/same-customer'
import { upsertOrderLine } from '@/lib/order-line'
import { deliverAutomatedMessage } from '@/lib/channel-fallback'
import { linkContactIdentity, linkedContacts } from '@/lib/identity'
import { attributeOrderToLinks } from '@/lib/link-attribution'
import { notifyCompany, pushInboundMessage } from '@/lib/notify'
import { claimEvent, claimOrderAnnouncement, orderAlertVerb, orderSeenBefore } from '@/lib/order-alerts'
import { DEFAULT_ORDER_MESSAGES, STAGE_MESSAGE_KEYS, type OrderStage, isStaleOrderMessage, thanksTooLate, withCompletedFallbacks, isPickupMethod, completedKey, trackingAlreadySent, trackingMessageReached, withReviewLine, reviewRequestsOn, withTracking, type Parcel } from '@/lib/order-messages'
import { findCustomerGoogleReview } from '@/lib/review-match'
import { logEnquiryReopened } from '@/lib/conversation-timeline'
import { customerNoticeHeld } from '@/lib/order-notify'
import { claimOrderThread, recordOrderThread, claimedConversation } from '@/lib/order-thread-claim'

// WooCommerce's status words — the vocabulary the inbox badge, the message
// templates and the settings page all use. Each store maps into it.
export type OrderStatusWord = 'pending' | 'processing' | 'on-hold' | 'completed' | 'cancelled' | 'refunded' | 'failed'

export type NormalOrder = {
  channel: 'woocommerce' | 'shopify' | 'prexty'
  externalId: string            // the store's numeric order id, as text
  number: string                // what the customer sees, e.g. 1042
  status: OrderStatusWord
  total: number
  currency: string
  refundedTotal?: number | null
  email: string | null
  phone: string | null
  firstName: string
  lastName: string
  address: { address_1?: string; address_2?: string; city?: string; state?: string; postcode?: string; country?: string } | null
  isPos: boolean                // an in-store sale: never message the customer
  shippingMethod?: string | null // e.g. "Flat rate", "Click & Collect - Somerton"
  createdAt: string | null
  chatConversationId?: string | null   // set when the order was created from a Colvy chat
  tracking?: Parcel[] | null           // the store's tracking for its shipments, newest first (Shopify)
  // Where the order is beyond WooCommerce's words (Prexty: ready for collection,
  // out for delivery, delivered, collected), and the store it's collected from.
  stage?: OrderStage | null
  storeName?: string | null
}

export type OrderAutomationHooks = {
  // The conversation a previous event for this same order was filed under.
  priorConversationId: (db: any, companyId: string, o: NormalOrder) => Promise<string | null>
  // Is this cancelled/failed status really an order that's alive? Returns the
  // live status word if so (the badge shows that instead, and no "cancelled"
  // message goes out).
  spuriousNegative?: (db: any, companyId: string, o: NormalOrder) => Promise<OrderStatusWord | null>
  // Record which conversation the order belongs to and how Colvy contributed.
  persist: (db: any, companyId: string, o: NormalOrder, r: { conversationId: string | null; contactId: string | null; attribution: string | null; badgeStatus: string }) => Promise<void>
}

const NEGATIVE_RACE_STATUSES = ['cancelled', 'failed']
const THANKYOU = ['processing', 'on-hold', 'completed']
const money = (n: any) => `$${(Number(n) || 0).toFixed(2)}`

// The number order_chat_events (its once-per-status claims, the announcement,
// the line) knows an order by. WooCommerce and Shopify use the order's own id,
// as they always have; their ids don't overlap. Prexty's online store numbers
// its orders from 1, which a WooCommerce order in the same workspace may have
// used, so its claims sit in a range of their own.
export const PREXTY_CLAIM_BASE = 9_000_000_000_000_000
export const orderClaimId = (o: Pick<NormalOrder, 'channel' | 'externalId'>): number =>
  o.channel === 'prexty' ? PREXTY_CLAIM_BASE + Number(o.externalId) : Number(o.externalId)

// A key for tables that store one row per order (review_requests): plain for
// WooCommerce as it always was, channel-prefixed otherwise so two stores in one
// workspace can never collide.
export const orderKey = (o: NormalOrder) => o.channel === 'woocommerce' ? o.externalId : `${o.channel}:${o.externalId}`

export async function runOrderAutomation(db: any, companyId: string, o: NormalOrder, hooks: OrderAutomationHooks) {
  const { data: company } = await db.from('companies').select('name, order_chat_automation').eq('id', companyId).maybeSingle()
  const cfg = company?.order_chat_automation || {}
  const status = o.status

  // Saved overrides: blank = "don't send for this status"; an old default
  // falls back to the current default.
  const savedMsgs: Record<string, string> = {}
  for (const [k, v] of Object.entries(cfg.messages || {})) {
    const val = String(v ?? '').trim()
    if (!val) savedMsgs[k] = ''
    else if (!isStaleOrderMessage(val, company?.name)) savedMsgs[k] = val as string
  }
  const messages: Record<string, string> = { ...DEFAULT_ORDER_MESSAGES, ...withCompletedFallbacks(savedMsgs) }
  let template = messages[status]

  const email = o.email
  const phone = o.phone
  if (!email && !phone) return

  let negativeButActuallyLive = false
  let resolvedLiveStatus: string | null = null
  if (NEGATIVE_RACE_STATUSES.includes(status) && hooks.spuriousNegative) {
    const live = await hooks.spuriousNegative(db, companyId, o).catch(() => null)
    if (live) { negativeButActuallyLive = true; resolvedLiveStatus = live }
  }
  const badgeStatus = negativeButActuallyLive ? (resolvedLiveStatus || 'processing') : status
  const dupeKey = { company_id: companyId, order_id: orderClaimId(o), status }

  // A store sends a new order's first events together. Only the first delivery
  // finds or makes the customer and their conversation; the other waits for
  // the conversation it settles on (lib/order-thread-claim), so a new customer
  // gets one conversation, not a second empty one.
  const thread = await claimOrderThread(db, companyId, o.externalId, o.channel)
  const claimedConvId = thread.conversationId

  // ── Contact: email, then normalised phone; create or backfill blanks ──────
  let contact: any = null
  if (email) {
    const { data } = await db.from('contacts').select('*').eq('company_id', companyId).ilike('email', email).limit(1)
    contact = data?.[0] || null
  }
  if (!contact && phone) {
    const norm = (p: string) => (p || '').replace(/\D/g, '').slice(-9)
    const target = norm(phone)
    const { data: candidates } = await db.from('contacts').select('*')
      .eq('company_id', companyId).ilike('phone', `%${target}`).limit(50)
    contact = (candidates || []).find((c: any) => norm(c.phone) === target) || null
  }
  const b = o.address || {}
  const billingName = `${o.firstName || ''} ${o.lastName || ''}`.trim()
  const addressLine = [b.address_1, b.address_2].filter(Boolean).join(', ') || null
  if (!contact) {
    const { data: created } = await db.from('contacts').insert({
      company_id: companyId, name: billingName || email, email: email || null, phone: phone || null,
      address: addressLine, city: b.city || null, state: b.state || null, postcode: b.postcode || null, country: b.country || null,
    }).select().maybeSingle()
    contact = created
  } else {
    const patch: any = {}
    if (billingName && (!contact.name || contact.name === contact.email)) patch.name = billingName
    if (phone && !contact.phone) patch.phone = phone
    if (addressLine && !contact.address) {
      patch.address = addressLine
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
  if (contact?.id) {
    await linkContactIdentity(db, companyId, contact.id, { email, phone, channel: o.channel })
  }

  // ── Conversation: this order's thread, else the customer's latest ─────────
  let conv: any = null
  const orderSubject = `Order #${o.number}`
  const priorConvId = await hooks.priorConversationId(db, companyId, o).catch(() => null)
  if (priorConvId) {
    const { data: pc } = await db.from('conversations').select('*').eq('id', priorConvId).maybeSingle()
    conv = pc || null
  }
  if (!conv && claimedConvId) conv = await claimedConversation(db, companyId, claimedConvId)
  if (!conv && o.chatConversationId) {
    const { data: cc } = await db.from('conversations').select('*').eq('id', o.chatConversationId).eq('company_id', companyId).maybeSingle()
    conv = cc || null
  }
  if (!conv && contact?.id) {
    const { data: byOrder } = await db.from('conversations').select('*')
      .eq('company_id', companyId).eq('subject', orderSubject).limit(1)
    conv = byOrder?.[0] || null
    if (!conv) {
      let groupIds: string[] = [contact.id]
      try {
        const linked = await linkedContacts(db, contact.id)
        if (linked.length) groupIds = Array.from(new Set([contact.id, ...linked.map((c: any) => c.id)]))
      } catch {}
      const { data } = await db.from('conversations').select('*').eq('company_id', companyId).in('contact_id', groupIds).order('last_message_at', { ascending: false }).limit(1)
      conv = data?.[0] || null
    }
  }
  conv = await liveConversation(db, companyId, conv)
  const businessName = company?.name || 'us'
  const displayName = contact?.name || o.firstName || 'there'
  const firstName = (() => {
    const pick = String(o.firstName || contact?.name || '').trim()
    if (!pick || /@|^\+?[\d\s()-]+$/.test(pick)) return 'there'
    const first = pick.split(/\s+/)[0]
    return first.charAt(0).toUpperCase() + first.slice(1)
  })()
  const convSubject = contact?.name || billingName || orderSubject
  const isNewConv = !conv
  const convPhone = phone || contact?.phone || null
  if (!conv) {
    const { data: newConv } = await db.from('conversations').insert({
      company_id: companyId, channel: 'chat', subject: convSubject,
      contact_id: contact?.id || null, status: 'open', is_unread: true, unread_count: 1,
      last_message: '', last_message_at: new Date().toISOString(),
      order_status: badgeStatus || null,
      sms_number: convPhone,
      sms_enabled: !!convPhone,
    }).select().maybeSingle()
    conv = newConv
  } else if (contact?.id && !conv.contact_id) {
    await db.from('conversations').update({ contact_id: contact.id, subject: conv.subject?.startsWith('Order #') ? convSubject : conv.subject }).eq('id', conv.id)
    conv.contact_id = contact.id
  }
  if (conv?.id) await recordOrderThread(db, companyId, o.externalId, o.channel, conv.id)
  if (conv && convPhone && !conv.sms_number) {
    try {
      await db.from('conversations').update({ sms_number: convPhone, sms_enabled: true }).eq('id', conv.id)
      conv.sms_number = convPhone
    } catch {}
  }
  if (!conv) return

  // A new order reopens a closed enquiry — only on the first event we see for it.
  if (!isNewConv && !priorConvId && !claimedConvId && ['closed', 'resolved'].includes(String(conv.status || ''))) {
    try {
      await logEnquiryReopened(db, { conversationId: conv.id, companyId, prevStatus: conv.status, actorName: contact?.name || billingName || null, via: 'order' })
      await db.from('conversations').update({ status: 'open' }).eq('id', conv.id)
      conv.status = 'open'
    } catch {}
  }

  // The inbox badge reads conversations.order_status.
  try { await db.from('conversations').update({ order_status: badgeStatus || null }).eq('id', conv.id) } catch {}
  // Credit the order to a link the customer clicked shortly before.
  try {
    const paid = ['processing', 'completed'].includes(String(badgeStatus || ''))
    await attributeOrderToLinks({
      companyId, contactId: contact?.id || null, orderId: o.externalId, orderNumber: o.number,
      total: o.total, currency: o.currency, stage: paid ? 'paid' : 'created', orderDate: o.createdAt,
    } as any)
  } catch {}

  // ── Once per (order, status): the thread line + team alert ────────────────
  // Claimed up front, so two deliveries a second apart can't both post it
  // (the unique index lets one through; see the WooCommerce webhook).
  // Whether an earlier status of this order was handled, read before this
  // event records its own (the thank-you rule below).
  const earlierStatus = status === 'processing' || status === 'on-hold'
    ? await orderSeenBefore(db, companyId, dupeKey.order_id, status) : true
  const { data: seenBefore } = await db.from('order_chat_events').select('id').match(dupeKey).maybeSingle()
  let seenEvent: any = seenBefore
  if (!seenEvent && !(await claimEvent(db, companyId, dupeKey.order_id, status, { conversation_id: conv.id }))) seenEvent = { id: 'claimed' }
  if (!seenEvent) {
    const line = `Order #${o.number} — ${badgeStatus || 'received'} · ${money(o.total)}`
    // One line per order, updated as its status changes (lib/order-line).
    const { hadLine } = await upsertOrderLine(db, {
      companyId, conversationId: conv.id, orderId: o.externalId, claimId: dupeKey.order_id, content: line,
      metadata: { order_event: true, order_id: o.externalId, status: badgeStatus, channel: o.channel, ...(o.number ? { order_number: o.number } : {}) },
    })
    // One "New order" per order; after that only a real change alerts
    // ("Order completed", "Order refunded"…), not pending → paid again.
    const firstAlert = await claimOrderAnnouncement(db, companyId, dupeKey.order_id)
    const said = orderAlertVerb({ firstAlert, hadOrderLine: hadLine, status: firstAlert ? status : (badgeStatus || status), isPos: false })
    const orderVerb = said === 'Online order' ? 'New order' : said
    if (orderVerb) try { await notifyCompany({ db, companyId, type: 'order', message: `${orderVerb} #${o.number} from ${displayName} — ${money(o.total)}`, actorName: displayName, conversationId: conv.id }) } catch {}
    if (orderVerb) try {
      await pushInboundMessage({ companyId, conversationId: conv.id, title: `${orderVerb} #${o.number}`, body: `${displayName} — ${money(o.total)}`, route: `/conversation/${conv.id}` })
    } catch {}
  }

  // ── The customer message ──────────────────────────────────────────────────
  // Completed: shipped (tracking sent or not yet) or picked up.
  let sendTracking = false
  let deliveredInsteadOfCompleted = false
  if (status === 'completed' && !seenEvent && !o.isPos) {
    let convIds: string[] = [conv.id]
    if (contact?.id) {
      try {
        const { data: cvs } = await db.from('conversations').select('id').eq('company_id', companyId).eq('contact_id', contact.id).limit(50)
        convIds = Array.from(new Set([conv.id, ...(cvs || []).map((c: any) => c.id)]))
      } catch {}
    }
    const pickup = isPickupMethod(o.shippingMethod)
    const trackingSent = pickup ? false : await trackingAlreadySent(db, companyId, { channel: o.channel, externalId: o.externalId, createdAt: o.createdAt, conversationIds: convIds })
    // The store has the tracking (Shopify keeps it on each shipment): the
    // dispatch message carries the link, instead of "We'll send tracking
    // details soon".
    sendTracking = !pickup && !trackingSent && !!o.tracking?.length
    template = messages[completedKey({ pickup, trackingSent: trackingSent || sendTracking })]
    // Colvy's own tracking message already told them it's been dispatched:
    // no second "has been dispatched" message.
    if (trackingSent && await trackingMessageReached(db, companyId, { channel: o.channel, externalId: o.externalId, number: o.number, createdAt: o.createdAt, conversationIds: convIds })) {
      template = ''; sendTracking = false
    }
    // Marked delivered without being dispatched first: the "Delivered" step
    // message below goes instead of "dispatched" (one text, not two).
    if (!pickup && o.stage === 'delivered') { template = ''; deliveredInsteadOfCompleted = true }
  }
  const isNewOrderStatus = THANKYOU.includes(status)
  let shouldSend = !seenEvent && !!template && (cfg.enabled || isNewOrderStatus)
  if (shouldSend && o.isPos) shouldSend = false   // bought in person — no SMS
  // A refund, or an old order first seen now, isn't a new order to thank them for.
  if (shouldSend && thanksTooLate({ status, createdAt: o.createdAt, refundedTotal: o.refundedTotal }, { seenBefore: earlierStatus })) shouldSend = false
  // At most one message per bucket per contact per hour (paid SMS).
  if (shouldSend) {
    try {
      const bucket = THANKYOU.includes(status) ? THANKYOU : [status]
      const since = new Date(Date.now() - 60 * 60000).toISOString()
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
    } catch {}
  }
  if (shouldSend && negativeButActuallyLive) shouldSend = false
  // Never "your order was cancelled" while the customer holds another live order
  // (from any store — the operational orders table has them all).
  if (shouldSend && NEGATIVE_RACE_STATUSES.includes(status)) {
    try {
      const tail = String(phone || contact?.phone || '').replace(/\D/g, '').slice(-9)
      const mail = String(email || contact?.email || '').trim().toLowerCase()
      const since = new Date(Date.now() - 24 * 60 * 60000).toISOString()
      const or = [mail ? `customer_email.eq.${mail}` : '', tail.length >= 8 ? `customer_phone_norm.eq.${tail}` : ''].filter(Boolean).join(',')
      if (or) {
        const { data } = await db.from('orders').select('id, external_order_id')
          .eq('company_id', companyId).or(or).eq('payment_status', 'paid').neq('status', 'cancelled')
          .gte('order_date', since).neq('external_order_id', o.externalId).limit(1)
        if (data?.length) shouldSend = false
      }
    } catch {}
  }

  // "Notify customer" unticked on the change in Colvy that caused this.
  const heldByTeam = await customerNoticeHeld(db, companyId, dupeKey.order_id, status)
  if (shouldSend && heldByTeam) shouldSend = false

  // Into the thread, then to the customer (text or email, as the business set).
  const sendToCustomer = async (body: string, kind: string, withLink: boolean) => {
    const { data: autoMsg } = await db.from('messages').insert({
      conversation_id: conv.id, company_id: companyId,
      sender_type: 'agent', sender_name: businessName, content: body,
      message_type: 'text', is_read: true,
      metadata: { auto: true, order_automation: kind, order_id: o.externalId, ...(withLink ? { tracking: true } : {}) },
    }).select('id').maybeSingle()
    await db.from('conversations').update({ last_message: body, last_message_at: new Date().toISOString() }).eq('id', conv.id)
    try {
      const delivery = await deliverAutomatedMessage({
        companyId, conversationId: conv.id, text: body,
        phone: phone || contact?.phone || null, email,
        // The shared rule (lib/channel-choice), or the page's SMS/email setting.
        preferChannel: 'auto',
        channelSetting: cfg.channel === 'sms' || cfg.channel === 'email' ? cfg.channel : 'auto',
        threadMessageId: autoMsg?.id || null,
        newCustomerDefault: 'email', sendingHours: true,
        senderName: businessName, subject: kind === 'tracking_update' ? `Tracking for your order #${o.number}` : `Update on your order #${o.number}`,
        origin: process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com',
        force: !!(cfg.also_sms || cfg.also_email), db,
      })
      // 'sms' / 'email' only when it went, or a text is held for sending hours.
      const held = !delivery.sent && !!delivery.deferredUntil
      if (autoMsg?.id && (delivery.sent || held) && (delivery.channel === 'sms' || delivery.channel === 'email')) {
        try { await db.from('messages').update({ delivery_channel: delivery.channel }).eq('id', autoMsg.id) } catch {}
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
    } catch (e) { console.error('[order automation] delivery failed', e) }
  }

  if (shouldSend) {
    const refundedAmount = o.refundedTotal ? money(Math.abs(o.refundedTotal)) : money(o.total)
    let body = template
      .replace(/\{business\}/g, businessName)
      .replace(/\{name\}/g, firstName)
      .replace(/\{full_name\}/g, billingName || displayName)
      .replace(/\{order\}/g, String(o.number))
      .replace(/\{amount\}/g, refundedAmount)
      .replace(/\{total\}/g, money(o.total))
    body = withTracking(body, sendTracking ? o.tracking : [])
    // The Google review reminder is part of the Completed message (one row, one
    // send), unless this customer has already left a Google review.
    // Not when Review requests are switched on too: that sends its own ask a
    // day later, and the customer would be asked twice for one order.
    if (status === 'completed' && cfg.review_url && !(await reviewRequestsOn(db, companyId)) && !(await findCustomerGoogleReview(db, companyId, contact?.id)).reviewed) {
      body = withReviewLine(body, cfg.review_url)
    }
    await sendToCustomer(body, status, sendTracking)
  }

  // ── Tracking that arrives after the dispatch message ──────────────────────
  // "We'll send tracking details soon" went out, and now the store has it (a
  // later update to the order): send it, once. Only where that message really
  // reached the customer (it goes out whether or not the other order messages
  // are on, like the thank-you).
  if (status === 'completed' && seenEvent && !o.isPos && o.tracking?.length && !heldByTeam && !isPickupMethod(o.shippingMethod)) {
    try {
      const promised = await sentWithoutTracking(db, companyId, conv.id, contact?.id || null, o.externalId)
      const already = promised ? await trackingAlreadySent(db, companyId, { channel: o.channel, externalId: o.externalId, createdAt: o.createdAt, conversationIds: promised.convIds }) : true
      const template = String(messages.tracking_update || '').trim()
      if (promised && !already && template && await claimEvent(db, companyId, dupeKey.order_id, 'tracking')) {
        const body = withTracking(template
          .replace(/\{business\}/g, businessName)
          .replace(/\{name\}/g, firstName)
          .replace(/\{full_name\}/g, billingName || displayName)
          .replace(/\{order\}/g, String(o.number))
          .replace(/\{total\}/g, money(o.total)), o.tracking)
        await sendToCustomer(body, 'tracking_update', true)
      }
    } catch (e) { console.error('[order automation] tracking update failed', e) }
  }

  // ── Step messages: ready for collection, delivered ────────────────────────
  // Once per (order, step), from stores that send a stage (Prexty). Like the
  // other status messages they need the automation on; "Notify customer"
  // unticked, STOP and sending hours apply as usual.
  const stage = o.stage && (STAGE_MESSAGE_KEYS as readonly string[]).includes(o.stage) ? o.stage : null
  const stageAllowed = stage === 'ready_for_collection' ? ['processing', 'on-hold', 'completed'].includes(status) : status === 'completed'
  if (stage && stageAllowed && cfg.enabled && !o.isPos && !heldByTeam && !negativeButActuallyLive) {
    try {
      const tpl = String(messages[stage] || '').trim()
      if (tpl && await claimEvent(db, companyId, dupeKey.order_id, `stage:${stage}`, { conversation_id: conv.id })) {
        let body = tpl
          .replace(/\{business\}/g, businessName)
          .replace(/\{store\}/g, String(o.storeName || '').trim() || businessName)
          .replace(/\{name\}/g, firstName)
          .replace(/\{full_name\}/g, billingName || displayName)
          .replace(/\{order\}/g, String(o.number))
          .replace(/\{total\}/g, money(o.total))
          .replace(/\{amount\}/g, money(o.total))
          .replace(/\{tracking\}/g, '')
        // The review reminder rides on the message that ends the order: here
        // when "Delivered" went instead of the Completed message.
        if (deliveredInsteadOfCompleted && cfg.review_url && !(await reviewRequestsOn(db, companyId)) && !(await findCustomerGoogleReview(db, companyId, contact?.id)).reviewed) {
          body = withReviewLine(body, cfg.review_url)
        }
        await sendToCustomer(body, stage, false)
      }
    } catch (e) { console.error('[order automation] step message failed', e) }
  }

  // ── Attribution: what Colvy can defend ────────────────────────────────────
  try {
    let attribution: string | null = null
    if (contact?.id) {
      const { data: cart } = await db.from('abandoned_carts')
        .select('id').eq('company_id', companyId).eq('status', 'recovered')
        .or(`email.ilike.${email || 'x@x'},phone.eq.${phone || 'x'}`).limit(1)
      if (cart?.length) attribution = 'cart_recovered'
    }
    if (!attribution && o.chatConversationId) attribution = 'chat_order'
    // A real conversation before the order — not Colvy's own automatic messages
    // (the thank-you above is an agent message too), and not chat after it.
    if (!attribution && conv?.id) {
      let q = db.from('messages').select('id, metadata').eq('conversation_id', conv.id).in('sender_type', ['visitor', 'agent'])
      if (o.createdAt) q = q.lte('created_at', o.createdAt)
      const { data: realMsgs } = await q.limit(50)
      if ((realMsgs || []).some((m: any) => !m.metadata?.auto)) attribution = 'chat_assisted'
    }
    await hooks.persist(db, companyId, o, { conversationId: conv?.id || null, contactId: contact?.id || null, attribution, badgeStatus })
  } catch (e) { console.error('[order automation] attribution failed', e) }

  // ── Review request on completion (its own toggle; never for POS, nor when
  // the team completed it with "Notify customer" unticked) ──────────────────
  if (status === 'completed' && !o.isPos && !heldByTeam) {
    try {
      const { data: co } = await db.from('companies').select('review_request_settings').eq('id', companyId).maybeSingle()
      const rr = co?.review_request_settings || {}
      if (rr.enabled) {
        const delayHours = Number(rr.delay_hours ?? 24)
        const key = orderKey(o)
        const { data: seen } = await db.from('review_requests').select('id').eq('company_id', companyId).eq('order_id', key).maybeSingle()
        if (!seen) {
          const { error: rrErr } = await db.from('review_requests').insert({
            company_id: companyId, conversation_id: conv.id, contact_id: contact?.id || null,
            order_id: key, send_after: new Date(Date.now() + delayHours * 3600 * 1000).toISOString(), status: 'pending',
          })
          if (rrErr && rrErr.code !== '23505') throw rrErr
        }
      }
    } catch (e) { console.error('[order automation] review request failed', e) }
  }
}

/**
 * Did this order's dispatch message go out saying tracking would follow? The
 * automated Completed message for it, in the customer's conversations, sent
 * without a tracking link. Returns the conversations looked in.
 */
async function sentWithoutTracking(db: any, companyId: string, convId: string, contactId: string | null, externalId: string): Promise<{ convIds: string[] } | null> {
  let convIds: string[] = [convId]
  if (contactId) {
    try {
      const { data: cvs } = await db.from('conversations').select('id').eq('company_id', companyId).eq('contact_id', contactId).limit(50)
      convIds = Array.from(new Set([convId, ...(cvs || []).map((c: any) => c.id)]))
    } catch {}
  }
  const { data } = await db.from('messages').select('id, metadata')
    .in('conversation_id', convIds).eq('metadata->>order_automation', 'completed').eq('metadata->>order_id', String(externalId)).limit(5)
  const sent = (data || []).filter((m: any) => !m.metadata?.tracking && !m.metadata?.delivery_failed)
  return sent.length ? { convIds } : null
}
