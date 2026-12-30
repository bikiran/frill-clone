/**
 * A mobile, email or address given in a website chat or on a public form (the
 * booking page, a waitlist, a payment link's checkout), and whose record it may
 * go on.
 *
 * Both are linked to the saved customer whose email or mobile was typed, and
 * anyone can type someone else's. Saved on that customer, the rest of what they
 * give sends the customer's order texts, emails or deliveries to them, and lets
 * them sign in to the customer's account. So it goes on a record the chat or
 * form itself made. On a customer the business already had it stays with the
 * chat, booking or payment, and the inbox offers it to the team
 * (components/inbox/GivenInChat).
 *
 * No server imports: the inbox uses it too. The phone app has its own copy
 * (colvy-mobile lib/typedDetails).
 */
import { fromElsewhere } from '@/lib/chat-visible'

type Conv = { visitor_id?: string | null; created_at?: string | null }

/** Where messages and deliveries go. A name isn't: it still fills a blank. */
export const REACHES_THEM = ['phone', 'email', 'address']

const FORM = 'form:'

/** visitor_id of a conversation opened by what someone typed on a public form about a customer the business already had. */
export const formVisitor = (): string => `${FORM}${crypto.randomUUID()}`
export const fromForm = (conv: Conv | null | undefined): boolean => !!conv?.visitor_id?.startsWith(FORM)

/** Is this contact a customer the business had before the chat or form, linked by what was typed in it? */
export function onlyTypedOn(conv: Conv | null | undefined, contact: { created_at?: string | null } | null | undefined): boolean {
  if (!conv?.visitor_id || !contact) return false
  if (fromForm(conv)) return true
  // A chat saves its new contact moments before itself. Unknown dates count as typed.
  return !(Date.parse(contact.created_at || '') >= Date.parse(conv.created_at || '') - 2 * 60_000)
}

export type Given = { field: 'phone' | 'email' | 'address'; value: string }

type Details = { phone?: string | null; email?: string | null; address?: string | null }

/**
 * What was typed on a form that isn't saved on this customer, as the team's note
 * in the conversation keeps it: `metadata` for the inbox to offer it from, `text`
 * to say so. Null when the customer has them all.
 */
export function notSaved(contact: any, typed: Details): { text: string; metadata: { given: Details; given_to: string } } | null {
  const left = (['phone', 'email', 'address'] as const).filter(f => typed[f] && !contact?.[f])
  if (!contact || !left.length) return null
  const first = String(contact.name || '').trim().split(/\s+/)[0] || 'the customer'
  return {
    text: `Not saved on ${first}’s details, as anyone could have typed it: ${left.map(f => typed[f]).join(' · ')}.`,
    metadata: { given: Object.fromEntries(left.map(f => [f, typed[f]])), given_to: contact.id },
  }
}

/**
 * What was given in such a chat, or on a form, that the customer has none of,
 * for the team to add. `found`: what was picked out of the messages' text.
 */
export function givenInChat(
  conv: any, contact: any, messages: any[], found: (text: string) => Details,
): Given[] {
  if (!contact || conv?.contact_id !== contact.id) return []
  const here = messages.filter(m => m.conversation_id === conv.id)
  const given: Details = Object.assign({}, ...here.filter(m => m.metadata?.given_to === contact.id).map(m => m.metadata.given))
  if (onlyTypedOn(conv, contact)) {
    const wrote = here.filter(m => m.sender_type === 'visitor' && !m.message_type)
    const said = found(wrote.map(m => m.content || '').join(' '))
    const typed = wrote.filter(m => !fromElsewhere(m) && m.sender_email).at(-1)?.sender_email
    given.phone = conv.sms_number || said.phone || given.phone
    given.email = typed || said.email || given.email
    given.address = said.address || given.address
  }
  return (['phone', 'email', 'address'] as const).filter(f => given[f] && !contact[f]).map(f => ({ field: f, value: String(given[f]) }))
}
