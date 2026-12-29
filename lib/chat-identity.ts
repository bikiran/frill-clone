import { fromElsewhere } from '@/lib/chat-visible'
import { isWebsiteChat } from '@/lib/widget-access'
import { findContactByPhone, onlyTypedNumber } from '@/lib/contact-capture'

/**
 * Who Colvy AI and the AI agents are talking to in a website chat.
 *
 * A chat is linked to the saved customer whose email or mobile its visitor
 * typed (app/api/widget/start), and anyone can type someone else's. The team
 * needs that link; the AI answers whoever is in the chat. So there it knows
 * what the visitor typed, never the customer's record: no saved details, notes,
 * purchases, open tasks or bookings, and an order only by its number together
 * with the email or mobile they gave. What the AI isn't given, it can't be
 * talked into telling.
 */
export type Visitor = { name: string | null; email: string | null; phone: string | null }

type Conv = { id: string; company_id: string; channel?: string | null; visitor_id?: string | null; sms_number?: string | null }

const digits = (s: unknown) => String(s || '').replace(/\D/g, '').slice(-9)
const line = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || null

/**
 * Is the customer on this conversation only who a chat's visitor said they are?
 * Also once they go on by text from a number that isn't the customer's: the
 * chat they started is what linked them. `arrivedOn` is the channel the message
 * being answered came in on, when known: an email or a call is answered there,
 * whatever the conversation's own channel is.
 */
export async function onlyTyped(db: any, conv: Conv | null | undefined, contact: { id: string; phone?: string | null } | null | undefined, arrivedOn?: string | null): Promise<boolean> {
  if (!conv) return false
  const came = String(arrivedOn || conv.channel || '').toLowerCase()
  if (came === 'email' || came === 'phone') return false
  // Either one: they may have written in the chat, or texted, since.
  if (isWebsiteChat({ ...conv, channel: came }) || isWebsiteChat(conv)) return true
  if (came !== 'sms' || !conv.visitor_id || !contact) return false
  if (digits(conv.sms_number) === digits(contact.phone)) return false
  // Their other mobile, if the team confirmed it (lib/same-customer).
  return (await findContactByPhone(db, conv.company_id, conv.sms_number || ''))?.id !== contact.id
}

/**
 * The number for a text about the customer (their order, refund, delivery),
 * from their conversation: the one it's on, unless a chat's visitor only typed
 * it. Then the customer's saved mobile, or null.
 */
export async function customerNumber(db: any, conv: any, contact: any): Promise<string | null> {
  const n = conv?.sms_number || null, saved = contact?.phone || null
  return n && await onlyTypedNumber(db, conv.company_id, conv, contact, n) ? saved : n || saved
}

/** What the visitor typed when they opened the chat, from their latest message in it. */
export async function chatVisitor(db: any, conv: Conv): Promise<Visitor> {
  const { data } = await db.from('messages').select('*').eq('conversation_id', conv.id).eq('sender_type', 'visitor').order('created_at', { ascending: false }).limit(20)
  const m = ((data || []) as any[]).find(x => !fromElsewhere(x))
  return { name: line(m?.sender_name), email: line(m?.sender_email), phone: conv.sms_number || null }
}

/**
 * The same, for an AI's instructions. Not the mobile itself: an order or the
 * team may have put the customer's own number on the conversation since.
 */
export function visitorText(v: Visitor): string {
  const gave = [v.name && `Name: ${v.name}`, v.email && `Email: ${v.email}`, v.phone && 'Mobile: given (the team has it)'].filter(Boolean)
  return [
    gave.length ? `They typed these when they opened the chat, so never ask for them again:\n${gave.join('\n')}` : 'They gave no details when they opened the chat.',
    'Nobody has checked that they are who they say, so you have no saved details, address, past orders, payments or bookings for them. If they ask what’s on file, say you can’t share saved details here and offer to get a person. Don’t say whether they’re an existing customer.',
  ].join('\n')
}
