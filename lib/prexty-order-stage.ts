// Can Colvy mark this Prexty online order completed? (Client-safe: no server
// imports.) Prexty sends where the order is and the stages it can move to next
// (lib/prexty-orders keeps them on the Orders board row as metadata.prexty);
// "completed" isn't one until a pay-in-store order's payment is recorded.
// Orders from a Prexty that doesn't send them fall back to Colvy's own status.

const ENDED = ['completed', 'cancelled', 'refunded', 'failed', 'shipped', 'delivered']

export function prextyCanComplete(nextStages: unknown, stage: unknown, status: unknown): boolean {
  if (Array.isArray(nextStages)) return nextStages.includes('completed')
  if (stage === 'completed' || stage === 'cancelled') return false
  return !ENDED.includes(String(status || '').toLowerCase())
}

/** Waiting for its payment before it can be completed (shown instead of the button). */
export function prextyAwaitsPayment(nextStages: unknown, stage: unknown): boolean {
  return Array.isArray(nextStages) && !nextStages.includes('completed')
    && ['awaiting_fulfilment', 'processing', 'ready_for_collection', 'ready_for_delivery', 'dispatched'].includes(String(stage || ''))
}

// Prexty's own stage words, as its order pages name them. Prexty sends the
// order's status in WooCommerce's words, where "completed" also covers an
// order that's only been dispatched, so the inbox card names the stage instead.
const STAGE_LABEL: Record<string, string> = {
  pending_payment: 'Pending payment',
  awaiting_fulfilment: 'Processing',
  processing: 'Processing',
  ready_for_collection: 'Ready for collection',
  ready_for_delivery: 'Ready for delivery',
  dispatched: 'Dispatched',
  completed: 'Completed',
}

/**
 * The pill for a Prexty online order: its stage ("Dispatched", "Ready for
 * collection"…), or null to keep Colvy's own status word (cancelled, refunded,
 * failed, or an order from a Prexty that doesn't send its stage).
 */
export function prextyStageLabel(stage: unknown, status: unknown): string | null {
  if (['cancelled', 'refunded', 'failed'].includes(String(status || '').toLowerCase())) return null
  return STAGE_LABEL[String(stage || '')] || null
}
