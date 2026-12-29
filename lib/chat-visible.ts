/**
 * What the website chat may show of its conversation.
 *
 * One conversation can hold a website chat and the texts, emails and calls of
 * the customer it's about. The two aren't known to be the same person: the
 * mobile and email of a chat are whatever its visitor typed, so the texts that
 * arrive on that number can be someone else's. So the chat shows only itself:
 *   • what its visitor wrote in it, never a text, email or other message;
 *   • replies made in it. While the customer's latest message is a text or an
 *     email, that's only what a person on the team sent to the chat: whatever
 *     is automatic then answers that text or email;
 *   • replies the team texted or emailed, only until the customer's first
 *     text or email (from then on they may answer, and quote, those).
 * Never what Colvy posts about the customer (aboutCustomer): anyone who types
 * a customer's email is in a chat linked to them. Those go by text or email.
 * Pure: used by the chat's routes, by what the AI reads before answering in a
 * chat, and by the inbox.
 */

const IN_CHAT = new Set(['', 'chat', 'widget', 'live_chat', 'livechat'])

/** Sent in the chat, going by its delivery channel ('chat' is the column's default). */
export const sentInChat = (m: any): boolean => IN_CHAT.has(String(m?.delivery_channel || '').toLowerCase())

/** Files sent through an upload link (app/api/media-requests/upload), which may have been texted or emailed. */
const linkUploads = (m: any): any[] => (Array.isArray(m?.attachments) ? m.attachments : []).filter((a: any) => a?.from_request)

/** A customer's message that didn't come through the website chat. */
export function fromElsewhere(m: any): boolean {
  if (m?.sender_type !== 'visitor') return false
  const meta = m.metadata || {}
  return !sentInChat(m)
    // Rows saved with the column's default all the same.
    || !!(m.telnyx_message_id || m.meta_message_id || m.email_message_id || m.gmail_message_id || meta.inbound_email)
    // Their account page, where they signed in as themselves.
    || meta.source === 'portal'
}

/** Is the customer in the chat, going by their latest messages (newest first)? Uploads through a link don't say. */
export function lastSaidInChat(newest: any[]): boolean {
  if (!newest.length) return true
  const last = newest.find(m => !linkUploads(m).length)
  return !!last && !fromElsewhere(last)
}

/** On the row of an automatic message about the customer: their order, delivery, cart, receipt, booking. */
const NOTICES = ['order_automation', 'order_update', 'tracking', 'delivery_update', 'cart_recovery', 'bulk_batch', 'sales_followup', 'notice']

const paymentLine = (m: any) => ['payment_received', 'payment_refunded'].includes(m?.metadata?.kind)

/** The few system lines written for the chat. Any other is a note for the team. */
function writtenForChat(m: any): boolean {
  const meta = m.metadata || {}
  if (meta.for_chat || m.message_type === 'order' || meta.kind === 'listing_enquiry' || paymentLine(m)) return true
  // Saved before for_chat was: the chat's first line, and how a claim ended.
  return !Object.keys(meta).length && / started a chat$|^(✅ Refunded|🎟️ Store credit issued|📦 Replacement flagged)/u.test(String(m.content || ''))
}

/**
 * Posted by Colvy about the customer the conversation is linked to, not in
 * answer to what was said in it: an order's update, a delivery and its address,
 * a cart, a receipt, a booking, a sale, a call.
 */
export function aboutCustomer(m: any): boolean {
  if (m?.sender_type === 'system') return !writtenForChat(m)
  if (m?.sender_type !== 'agent') return false
  const meta = m.metadata || {}
  // A review request posted in the chat is one the business chose to send there.
  return NOTICES.some(k => meta[k]) || (!!meta.review_request && !sentInChat(m))
}

/**
 * The messages the chat shows, from its conversation's (oldest first).
 *   partial    earlier messages were left out, so what they were isn't known
 *   othersToo  another conversation was merged into this one, so a texted or
 *              emailed reply may never have been for the chat
 */
export function chatMessages<T extends Record<string, any>>(rows: T[], o: { partial?: boolean; othersToo?: boolean } = {}): T[] {
  let elsewhere = !!o.partial                    // their latest message came from outside the chat
  let wroteElsewhere = !!(o.partial || o.othersToo)   // some message did
  const uploadLinks: string[] = []               // the upload links the chat shows
  let askedToPay = false                         // it shows a payment request
  return rows.filter(m => {
    if (m.sender_type === 'internal' || m.is_internal || m.internal) return false
    if (m.sender_type === 'visitor') {
      const files = linkUploads(m)
      if (files.length) return !wroteElsewhere || files.every(f => uploadLinks.some(t => String(f.url || '').includes(`/${t}/`)))
      elsewhere = fromElsewhere(m)
      if (elsewhere) wroteElsewhere = true
      return !elsewhere
    }
    if (aboutCustomer(m) || (paymentLine(m) && !askedToPay)) return false
    // Only what a person sends from the inbox carries a sender_id.
    const show = sentInChat(m) ? !elsewhere || !!m.sender_id : !wroteElsewhere
    if (show && m.message_type === 'payment') askedToPay = true
    if (show && m.message_type === 'media_request' && m.message_payload?.token) uploadLinks.push(String(m.message_payload.token))
    return show
  })
}
