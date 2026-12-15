// Order status messages sent to store customers (shared by the WooCommerce and
// Shopify automations and the Order automation settings page, so they all
// agree on what's sent).
//
// Placeholders: {name} first name, {full_name}, #{order}, {business},
// {amount} (refund), {total}, {tracking} (the tracking link, where the store
// has one: Shopify).
//
// "Completed" means different things depending on how the order was fulfilled,
// so it has three messages: shipped (tracking already sent), shipped with no
// tracking sent yet, and picked up (click & collect). In-store POS sales never
// get a message.
//
// Two step messages come from stores that report where an order is beyond
// WooCommerce's words (Prexty's online store, `stage` on its order event):
// ready_for_collection (a click & collect order is ready to pick up) and
// delivered (a delivery order is marked delivered). {store} is the store the
// customer collects from (the business name where there isn't one).

export const DEFAULT_ORDER_MESSAGES: Record<string, string> = {
  processing: 'Hi {name},\n\nThank you for your recent order #{order}. We\'ve got it and will begin processing. You can reply to this message with any questions.\n\n- {business}',
  failed: 'Hi {name}, we noticed there was an issue with the payment on your order #{order}. Do you need any help?',
  cancelled: 'Hi {name}, your order #{order} was cancelled. Can we help you with anything?',
  refunded: 'Your order #{order} has been refunded. The refund of {amount} has been processed and should appear shortly.',
  completed: 'Hi {name}, your order #{order} has been dispatched. Thanks for choosing {business}!',
  completed_no_tracking: "Hi {name}, your order #{order} has been dispatched. We'll send tracking details soon. Thanks for choosing {business}!",
  completed_pickup: 'Hi {name}, thanks for collecting your order #{order}. We hope you love it!\n\n- {business}',
  // Tracking the store added after "We'll send tracking details soon" went out.
  tracking_update: "Hi {name}, here's the tracking for your order #{order}:\n{tracking}\n\n- {business}",
  'on-hold': 'Hi {name}, your order #{order} is on hold while we confirm a few details. We\'ll be in touch shortly — reply here anytime.',
  ready_for_collection: 'Hi {name}, your order #{order} is ready to collect from {store}. Please bring your order number with you.\n\n- {business}',
  delivered: 'Hi {name}, your order #{order} has been delivered. We hope you love it! Reply here if anything isn\'t right.\n\n- {business}',
}

/** Step messages (a store's `stage`) Colvy sends, once per order each. */
export const STAGE_MESSAGE_KEYS = ['ready_for_collection', 'delivered'] as const
export type OrderStage = 'ready_for_collection' | 'out_for_delivery' | 'delivered' | 'collected'

// The earlier default templates (no {name} / #{order}). A saved config that
// still holds one of these was never really customised — it just captured the
// old default — so we treat it as unset and use the current default instead,
// so existing workspaces get the order number + name without re-saving.
const LEGACY_DEFAULTS = new Set<string>([
  'Thank you for placing an order with {business}. We have received it. If you have any questions, feel free to reply here.',
  'We noticed there was an issue with your recent order payment. Do you need any help?',
  'Your recent order was cancelled. Can we help you with anything?',
  'Your order has been refunded. The refund of {amount} has been processed and should appear shortly.',
  'Your order has been completed. Thank you for choosing {business}!',
  "Your order is on hold while we confirm a few details. We'll be in touch shortly — feel free to reply here.",
  // The previous one-line "thanks for your order" default.
  "Hi {name}, thanks for your order #{order} with {business} — we've received it and will begin processing. Reply here anytime with any questions.",
  // The single "is complete" message, from before Completed was split by how
  // the order was fulfilled (customers read "complete" as "delivered").
  'Hi {name}, your order #{order} is complete. Thank you for choosing {business}!',
].map(s => normaliseTemplate(s)))

// Compare templates loosely: the business name typed out counts as {business},
// a sign-off line that's just the business name ("Roxy Aquarium" or
// "- Roxy Aquarium") is ignored, and spacing doesn't matter. A saved message
// that is an old default plus a sign-off was never really customised, so it
// still gets the current, personalised default.
export function normaliseTemplate(t: string, businessName?: string): string {
  let s = String(t || '')
  if (businessName && businessName.trim().length > 1) s = s.split(businessName.trim()).join('{business}')
  s = s.replace(/\n\s*[-–—]?\s*\{business\}\.?\s*$/i, '')
  return s.replace(/\s+/g, ' ').trim()
}

/** A saved message that is really just an old default (maybe with a sign-off). */
export function isStaleOrderMessage(saved: string, businessName?: string | null): boolean {
  return LEGACY_DEFAULTS.has(normaliseTemplate(saved, businessName || undefined))
}

/** How long after an order is placed a "thanks for your order" is still news. */
export const THANKS_WINDOW_HOURS = 48

/**
 * Is it too late for the "thanks for your order" text (processing, on hold)?
 * It's for an order that has just been placed. Not when:
 *   • money has been refunded on it: a partial refund leaves an unshipped
 *     Shopify order "processing", so the refund looked like a new order and
 *     the customer was thanked for it; or
 *   • Colvy is seeing the order for the first time long after it was placed
 *     (an order from before the store was connected, edited or refunded now).
 * An order Colvy has already seen (on hold, then paid) can still be thanked.
 */
export function thanksTooLate(
  o: { status: string; createdAt?: string | null; refundedTotal?: number | null },
  opts: { seenBefore: boolean; now?: number },
): boolean {
  if (o.status !== 'processing' && o.status !== 'on-hold') return false
  if (Math.abs(Number(o.refundedTotal) || 0) > 0) return true
  if (opts.seenBefore) return false
  const placed = Date.parse(String(o.createdAt || ''))
  return Number.isFinite(placed) && (opts.now ?? Date.now()) - placed > THANKS_WINDOW_HOURS * 3_600_000
}

export type CompletedKey = 'completed' | 'completed_no_tracking' | 'completed_pickup'

/** A shipping method that means the customer collects the order themselves. */
export function isPickupMethod(method: string | null | undefined, methodId?: string | null): boolean {
  return /pickup|collect/i.test(String(method || '')) || /pickup/i.test(String(methodId || ''))
}

/** Which Completed message fits how the order was fulfilled. */
export function completedKey(o: { pickup: boolean; trackingSent: boolean }): CompletedKey {
  if (o.pickup) return 'completed_pickup'
  return o.trackingSent ? 'completed' : 'completed_no_tracking'
}

export type Parcel = { carrier: string | null; number: string | null; url: string | null }

/** The tracking as text: each parcel's link, or its number (and carrier) where there's no link. */
export function trackingText(parcels: Parcel[] | null | undefined): string {
  return (parcels || [])
    .map(p => p.url || [p.number, p.carrier ? `(${p.carrier})` : ''].filter(Boolean).join(' '))
    .filter(Boolean).join('\n')
}

/**
 * A shipped order's message with its tracking: in place of {tracking} if the
 * business put it in their wording, otherwise on its own paragraph at the end
 * ("Track your parcel: <link>"). Plain keyboard characters only, so it can't
 * turn a text into the costlier Unicode kind.
 */
export function withTracking(body: string, parcels: Parcel[] | null | undefined): string {
  const text = trackingText(parcels)
  if (/\{tracking\}/.test(body)) return body.replace(/\{tracking\}/g, text)
  if (!text) return body
  const list = (parcels || []).filter(p => p.url || p.number)
  const head = list.length > 1 ? 'Track your parcels:\n' : list[0]?.url ? 'Track your parcel: ' : 'Tracking number: '
  return `${body.trimEnd()}\n\n${head}${text}`
}

/**
 * The Completed message with the Google review reminder added after it (Order
 * automation → "Google review reminder"), as ONE message: it is delivered with
 * the Completed message, in the same text or email. It used to be a second
 * row in the thread that was never sent to anyone. Plain keyboard characters
 * only, so the reminder can't turn a text into the costlier Unicode kind.
 */
export function withReviewLine(body: string, reviewUrl: string | null | undefined): string {
  const url = String(reviewUrl || '').trim()
  if (!url) return body
  return `${body.trimEnd()}\n\nWe'd love your feedback - leave us a Google review here: ${url}`
}

/**
 * Is the separate Review requests feature switched on for this business? It
 * sends its own review ask after a completed order, so the reminder line is
 * left off the Completed message then. Unreadable counts as on: better one
 * ask than two.
 */
export async function reviewRequestsOn(db: any, companyId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('companies').select('review_request_settings').eq('id', companyId).maybeSingle()
    if (error) return true
    return !!data?.review_request_settings?.enabled
  } catch { return true }
}

/**
 * Saved messages, with the newer Completed variants following an older saved
 * "Completed" where that's what the business meant: their own wording keeps
 * going to shipped orders without tracking (as it did before the split), and a
 * Completed message switched off (blank) keeps every Completed message off.
 * Pass the saved map with stale defaults already dropped.
 */
export function withCompletedFallbacks(saved: Record<string, string>): Record<string, string> {
  const out = { ...saved }
  if (typeof saved.completed === 'string') {
    if (out.completed_no_tracking === undefined) out.completed_no_tracking = saved.completed
    if (out.completed_pickup === undefined && !saved.completed.trim()) out.completed_pickup = ''
  }
  return out
}

/**
 * Has the customer already been sent tracking for this order? True when staff
 * sent it from the order (a "tracking sent" event), or a tracking message went
 * into one of the customer's conversations since the order was placed.
 */
/**
 * Did Colvy's own tracking message for this order reach the customer? Sent
 * from the Orders page or the inbox's Send tracking, it already says "Your
 * order 1354 has been dispatched" with the tracking, so the store's Completed
 * message after it would tell them twice: it's skipped instead.
 *
 * Reached means sent, or a text held for sending hours; not one that failed.
 * Evidence: the order's own "tracking_sent" event (the Orders page), or a
 * tracking message in the customer's conversations since the order was placed
 * that names this order (or no order at all, as the inbox's can).
 */
export async function trackingMessageReached(db: any, companyId: string, o: { channel: string; externalId: string; number: string; createdAt?: string | null; conversationIds: string[] }): Promise<boolean> {
  const since = o.createdAt && !Number.isNaN(Date.parse(o.createdAt))
    ? new Date(o.createdAt).toISOString()
    : new Date(Date.now() - 60 * 86400000).toISOString()
  const fromOrder = (async () => {
    const { data: row } = await db.from('orders').select('id')
      .eq('company_id', companyId).eq('sales_channel', o.channel).eq('external_order_id', String(o.externalId)).maybeSingle()
    if (!row?.id) return false
    const { data } = await db.from('order_events').select('detail').eq('order_id', row.id).eq('type', 'tracking_sent').limit(10)
    return (data || []).some((e: any) => !/^Tracking saved, but not sent/i.test(String(e?.detail || '')))
  })().catch(() => false)
  const fromChat = (async () => {
    const ids = o.conversationIds.filter(Boolean)
    if (!ids.length) return false
    const { data } = await db.from('messages').select('content, metadata')
      .in('conversation_id', ids).eq('metadata->>tracking', 'true').gte('created_at', since).limit(20)
    const num = String(o.number || '').replace(/^#/, '').trim()
    const escaped = num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // "order 1354", "order #1354", "Order #WEB-00041": this order, not 13540 or WEB-000410.
    const thisOrder = num ? new RegExp('order\\s*#?\\s*' + escaped + '(?![\\w-])', 'i') : null
    return (data || []).some((m: any) => {
      const meta = m?.metadata || {}
      // The store's own dispatch message carries its tracking too: that's this message, not Colvy's.
      if (meta.order_automation || meta.delivery_failed) return false
      const text = String(m?.content || '')
      return (thisOrder ? thisOrder.test(text) : false) || !/order\s*#?\s*[\w-]*\d/i.test(text)
    })
  })().catch(() => false)
  const [a, b] = await Promise.all([fromOrder, fromChat])
  return a || b
}

export async function trackingAlreadySent(db: any, companyId: string, o: { channel: string; externalId: string; createdAt?: string | null; conversationIds: string[] }): Promise<boolean> {
  const since = o.createdAt && !Number.isNaN(Date.parse(o.createdAt))
    ? new Date(o.createdAt).toISOString()
    : new Date(Date.now() - 60 * 86400000).toISOString()
  const fromOrder = (async () => {
    const { data: row } = await db.from('orders').select('id')
      .eq('company_id', companyId).eq('sales_channel', o.channel).eq('external_order_id', String(o.externalId)).maybeSingle()
    if (!row?.id) return false
    const { data } = await db.from('order_events').select('id').eq('order_id', row.id).eq('type', 'tracking_sent').limit(1)
    return !!data?.length
  })().catch(() => false)
  const fromChat = (async () => {
    const ids = o.conversationIds.filter(Boolean)
    if (!ids.length) return false
    const { data } = await db.from('messages').select('id')
      .in('conversation_id', ids).eq('metadata->>tracking', 'true').gte('created_at', since).limit(1)
    return !!data?.length
  })().catch(() => false)
  const [a, b] = await Promise.all([fromOrder, fromChat])
  return a || b
}
