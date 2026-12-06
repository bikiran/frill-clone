// One order, one line in the chat.
//
// A WooCommerce order (an in-store sale Prexty pushed, or a website order) gets
// one system line in the customer's chat ("In-store sale R51621 at … · Order
// #132863 · $2620.00"), updated in place as its status changes. It used to be
// looked for only in the conversation the webhook landed in. A customer with
// several conversations (a call, an SMS thread, the order) could have each
// update land in a different one, find no line there, and post another; two
// updates arriving together could both post one too. Seen live: one order
// (#132863, one WooCommerce order) showed three "In-store sale" lines.
//
// Now the line is looked for in every conversation of the customer, the first
// delivery claims the right to post it (the others wait for it and update it),
// and the chat shows at most one line per order whatever is already stored.

type Msg = { id: string; created_at?: string | null; sender_type?: string | null; metadata?: any }

/** "woo:132863" for a WooCommerce order line, "prexty:991" for a Prexty order line, else null. */
export function orderLineKey(m: Msg): string | null {
  if (m.sender_type && m.sender_type !== 'system') return null
  const md = m.metadata || {}
  if (md.order_event && md.order_id != null && String(md.order_id) !== '') return `woo:${String(md.order_id)}`
  if (md.prexty_order && md.prexty_order_id != null && String(md.prexty_order_id) !== '') return `prexty:${String(md.prexty_order_id)}`
  return null
}

/**
 * The lines to hide: for each order with more than one line, all but the newest
 * (it carries the latest status). Other messages are never touched.
 */
export function duplicateOrderLineIds(messages: Msg[]): Set<string> {
  const newest = new Map<string, Msg>()
  for (const m of messages) {
    const key = orderLineKey(m)
    if (!key) continue
    const had = newest.get(key)
    if (!had || stamp(m) >= stamp(had)) newest.set(key, m)
  }
  const hide = new Set<string>()
  for (const m of messages) {
    const key = orderLineKey(m)
    if (key && newest.get(key)?.id !== m.id) hide.add(m.id)
  }
  return hide
}

/** The newest line already posted for this WooCommerce order among these messages, or null. */
export function pickOrderLine(messages: Msg[], orderId: string | number): Msg | null {
  const key = `woo:${String(orderId)}`
  let best: Msg | null = null
  for (const m of messages) if (orderLineKey(m) === key && (!best || stamp(m) >= stamp(best))) best = m
  return best
}

/** The customer's conversations in this workspace: their own and their linked contacts', plus this one. */
export async function customerConversationIds(db: any, companyId: string, contactIds: string[], convId: string): Promise<string[]> {
  const ids = new Set<string>([convId])
  const contacts = contactIds.filter(Boolean)
  if (contacts.length) {
    try {
      const { data } = await db.from('conversations').select('id').eq('company_id', companyId).in('contact_id', contacts).limit(200)
      for (const c of data || []) ids.add(String(c.id))
    } catch { /* this conversation alone, as before */ }
  }
  return Array.from(ids)
}

/** The line already posted for this WooCommerce order in any of these conversations, or null. */
export async function findOrderLine(db: any, companyId: string, orderId: string | number, conversationIds: string[]): Promise<Msg | null> {
  try {
    const { data } = await db.from('messages')
      .select('id, created_at, sender_type, metadata, conversation_id')
      .eq('company_id', companyId).in('conversation_id', conversationIds)
      .eq('sender_type', 'system').eq('metadata->>order_id', String(orderId))
      .order('created_at', { ascending: false }).limit(20)
    return pickOrderLine(data || [], orderId)
  } catch {
    return null
  }
}

/**
 * Another delivery claimed the line and is posting it: wait briefly for it to
 * appear, so this delivery updates it instead of posting a second one.
 */
export async function waitForOrderLine(db: any, companyId: string, orderId: string | number, conversationIds: string[], tries = 6, delayMs = 500): Promise<Msg | null> {
  for (let i = 0; i < tries; i++) {
    const line = await findOrderLine(db, companyId, orderId, conversationIds)
    if (line) return line
    await new Promise(r => setTimeout(r, delayMs))
  }
  return null
}

function stamp(m: Msg): number {
  const t = m.created_at ? Date.parse(m.created_at) : NaN
  return Number.isFinite(t) ? t : 0
}
