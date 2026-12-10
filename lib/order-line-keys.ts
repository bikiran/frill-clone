// Which thread lines are the same order, so a conversation shows each order
// once. Pure; used by the inbox thread (components/inbox/ThreadMessages) and
// by lib/order-line on the server.
//
// A store order has one line in its conversation, updated as its status
// changes ("In-store sale … · $2620.00", "Order #1205 — completed · $64.90").
// A thread can still hold it twice: two deliveries at once could both post it
// (lib/order-line now claims it once), and merging two conversations that each
// had the order brings both lines together. This hides the repeats.

/** Which store an order line's order is from: 'woo' (WooCommerce lines carry no channel), 'shopify' or 'prexty'. */
export function lineStore(md: any): string {
  const c = String(md?.channel || '').toLowerCase()
  return c === 'shopify' || c === 'prexty' ? c : 'woo'
}

/**
 * The order a thread line is for: `woo:<id>` / `shopify:<id>` / `prexty:<id>` (an online store order), or
 * `prexty-sale:<sale id>` (an in-store sale), or null for anything else.
 */
export function orderLineKey(m: any): string | null {
  if (!m || m.sender_type !== 'system') return null
  const md = m.metadata || {}
  if (md.order_event && md.order_id != null && String(md.order_id) !== '') return `${lineStore(md)}:${md.order_id}`
  if (md.prexty_order && md.prexty_order_id != null && String(md.prexty_order_id) !== '') return `prexty-sale:${md.prexty_order_id}`
  return null
}

/**
 * The ids of repeated order lines in a thread: every line after the first for
 * the same order. The first stays, where the order happened, and it is the one
 * later status changes update.
 */
export function repeatedOrderLines(messages: any[]): Set<string> {
  const seen = new Set<string>()
  const repeats = new Set<string>()
  for (const m of messages || []) {
    const k = orderLineKey(m)
    if (!k) continue
    if (seen.has(k)) repeats.add(String(m.id))
    else seen.add(k)
  }
  return repeats
}

// How far along an order is, so a late "processing" never overwrites
// "completed" (deliveries can land out of order). Refunds, cancellations and
// failures always apply.
const STAGE: Record<string, number> = { pending: 1, 'on-hold': 2, processing: 3, completed: 4 }

/** Should a line showing `current` change to show `next`? */
export function statusMovesOn(current: any, next: any): boolean {
  const a = STAGE[String(current || '').toLowerCase()], b = STAGE[String(next || '').toLowerCase()]
  return !(a && b && b < a)
}
