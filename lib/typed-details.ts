/**
 * A mobile, email or address given in a website chat, and whose record it may
 * go on.
 *
 * A chat is linked to the saved customer whose email or mobile its visitor
 * typed (app/api/widget/start), and anyone can type someone else's. Saved on
 * that customer, the rest of what they give sends the customer's order texts,
 * emails or deliveries to them. So it goes on a record the chat itself made. On
 * a customer the business already had it stays with the chat, and the inbox
 * offers it to the team (components/inbox/GivenInChat).
 *
 * No server imports: the inbox uses it too. The phone app has its own copy
 * (colvy-mobile lib/typedDetails).
 */
import { fromElsewhere } from '@/lib/chat-visible'

type Conv = { visitor_id?: string | null; created_at?: string | null }

/** Where messages and deliveries go. A name isn't: it still fills a blank. */
export const REACHES_THEM = ['phone', 'email', 'address']

/** Is this contact a customer the business had before the chat, linked by what its visitor typed? */
export function onlyTypedOn(conv: Conv | null | undefined, contact: { created_at?: string | null } | null | undefined): boolean {
  if (!conv?.visitor_id || !contact) return false
  // A chat saves its new contact moments before itself. Unknown dates count as typed.
  return !(Date.parse(contact.created_at || '') >= Date.parse(conv.created_at || '') - 2 * 60_000)
}

export type Given = { field: 'phone' | 'email' | 'address'; value: string }

/**
 * What the visitor of such a chat gave that the customer has none of, for the
 * team to add. `found`: what was picked out of the messages' text.
 */
export function givenInChat(
  conv: any, contact: any, messages: any[], found: (text: string) => { phone?: string | null; email?: string | null; address?: string | null },
): Given[] {
  if (!contact || conv?.contact_id !== contact.id || !onlyTypedOn(conv, contact)) return []
  const wrote = messages.filter(m => m.conversation_id === conv.id && m.sender_type === 'visitor' && !m.message_type)
  const said = found(wrote.map(m => m.content || '').join(' '))
  const typed = wrote.filter(m => !fromElsewhere(m) && m.sender_email).at(-1)?.sender_email
  const given = { phone: conv.sms_number || said.phone, email: typed || said.email, address: said.address }
  return (['phone', 'email', 'address'] as const).filter(f => given[f] && !contact[f]).map(f => ({ field: f, value: String(given[f]) }))
}
