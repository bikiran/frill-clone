// One delivery per order sets up its customer and conversation.
//
// A store sends an order's first events within milliseconds of each other
// (WooCommerce "created" and "updated", Shopify's create and update). Each
// delivery looked for the customer's conversation, found none yet, and made
// one, so a new customer got two conversations (and could get two contacts):
// one with the "Thank you for your order" text, the other empty. The text
// itself was only sent once (order_chat_events claims it), but that claim
// comes after the conversation is chosen.
//
// Now the first delivery claims the order before any of that (a 'thread' row
// in order_chat_events: its unique index lets one insert through) and records
// the conversation it settles on. Another delivery waits for that, briefly,
// and uses the same conversation. A later event for the order (paid,
// completed) finds it at once. If the first delivery never records one (it
// failed), the wait ends and the later one carries on as before.

import { followMerged } from '@/lib/same-customer'

// mine: this delivery sets the order up. Otherwise conversationId is the one
// the first delivery settled on (null if it never said).
export type ThreadClaim = { mine: boolean; conversationId: string | null }

const keyFor = (channel: string) => (channel === 'woocommerce' ? 'thread' : `thread:${channel}`)
const MINE: ThreadClaim = { mine: true, conversationId: null }
const sleepFor = (ms: number) => new Promise(r => setTimeout(r, ms))
// A claim this old with no conversation is from a delivery that failed: don't wait on it.
const ABANDONED_MS = 60_000

const orderIdOf = (orderId: unknown) => {
  const id = Number(orderId)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** Claim this order's set-up, or wait for the delivery that has it and get its conversation. */
export async function claimOrderThread(
  db: any, companyId: string, orderId: unknown, channel: string,
  opts: { waitMs?: number; stepMs?: number; sleep?: (ms: number) => Promise<unknown>; now?: () => number } = {},
): Promise<ThreadClaim> {
  const id = orderIdOf(orderId)
  if (!companyId || id == null) return MINE
  const status = keyFor(channel)
  try {
    const { error } = await db.from('order_chat_events').insert({ company_id: companyId, order_id: id, status })
    if (!error) return MINE
    // Anything but "already claimed" (the table isn't there, the database didn't answer): carry on as before.
    if (!(error.code === '23505' || /duplicate key/i.test(String(error.message || '')))) return MINE
  } catch { return MINE }
  const waitMs = opts.waitMs ?? 5000, stepMs = opts.stepMs ?? 200
  const sleep = opts.sleep || sleepFor, now = opts.now || Date.now
  for (let waited = 0; ; waited += stepMs) {
    try {
      const { data } = await db.from('order_chat_events').select('conversation_id, created_at')
        .eq('company_id', companyId).eq('order_id', id).eq('status', status).limit(1)
      const row = data?.[0]
      if (row?.conversation_id) return { mine: false, conversationId: String(row.conversation_id) }
      const at = row?.created_at ? Date.parse(row.created_at) : NaN
      if (Number.isFinite(at) && now() - at > ABANDONED_MS) return { mine: false, conversationId: null }
    } catch {}
    if (waited >= waitMs) return { mine: false, conversationId: null }
    await sleep(stepMs)
  }
}

/**
 * The conversation this order's set-up settled on, for any delivery waiting
 * on it. The first one recorded stays: a delivery that gave up waiting and
 * made its own doesn't move the order off it.
 */
export async function recordOrderThread(db: any, companyId: string, orderId: unknown, channel: string, conversationId: string | null | undefined): Promise<void> {
  const id = orderIdOf(orderId)
  if (!conversationId || !companyId || id == null) return
  try {
    await db.from('order_chat_events').update({ conversation_id: conversationId })
      .eq('company_id', companyId).eq('order_id', id).eq('status', keyFor(channel)).is('conversation_id', null)
  } catch {}
}

/** The claimed conversation itself (this business's, and where it was merged to, if it was). */
export async function claimedConversation(db: any, companyId: string, conversationId: string | null): Promise<any> {
  if (!conversationId) return null
  try {
    const { data } = await db.from('conversations').select('*').eq('id', conversationId).eq('company_id', companyId).maybeSingle()
    if (!data) return null
    return data.merged_into ? await followMerged(db, companyId, data) : data
  } catch { return null }
}
