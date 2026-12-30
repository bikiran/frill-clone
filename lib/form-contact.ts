import { onlyTypedNumber } from '@/lib/contact-capture'
import { toE164, phoneKey, ilikeExact, exactEmailRow } from '@/lib/phone'
import { liveConversation } from '@/lib/same-customer'
import { formVisitor, fromForm } from '@/lib/typed-details'

/**
 * The conversation for a booking or waitlist entry: the customer's latest, or a
 * new one with the mobile or email on it.
 *
 * `typed`: they filled it in themselves on a public page, and `contact` is a
 * customer the business already had. A mobile that isn't one of that customer's
 * then gets a conversation of its own (lib/typed-details). In the customer's, the
 * booking's texts would make it the number their order updates go to, and
 * whoever has it would be answered as them.
 */
export async function formConversation(db: any, companyId: string, o: {
  contact: { id: string; name?: string | null; phone?: string | null } | null
  typed: boolean; name?: string | null; phone?: string | null; email?: string | null; fallback: string
}): Promise<string | null> {
  const { contact } = o
  const visitor = o.typed ? formVisitor() : null
  const own = !!visitor && await onlyTypedNumber(db, companyId, { visitor_id: visitor }, contact, o.phone)
  if (contact?.id) {
    const { data } = await db.from('conversations').select('*').eq('company_id', companyId).eq('contact_id', contact.id)
      .order('last_message_at', { ascending: false }).limit(20)
    const theirs = (data || []) as any[]
    const mine = own ? theirs.find(c => fromForm(c) && phoneKey(c.sms_number) === phoneKey(o.phone))
      // Never one with a mobile someone else may have typed.
      : theirs.find(c => !fromForm(c)) || theirs.find(c => !c.sms_number)
    if (mine) return (await liveConversation(db, companyId, mine)).id
  }
  const number = o.phone ? toE164(o.phone) || o.phone : null
  const { data } = await db.from('conversations').insert({
    company_id: companyId, channel: number ? 'sms' : 'email',
    subject: o.name || o.phone || o.email || o.fallback,
    contact_id: contact?.id || null, status: 'open',
    sms_number: number, sms_enabled: !!number, ...(own ? { visitor_id: visitor } : {}),
    last_message: '', last_message_at: new Date().toISOString(),
  }).select('id').maybeSingle()
  return data?.id || null
}

/**
 * Is this email already another customer's? A form that makes a new customer from
 * a mobile then leaves it off them: their orders are matched by email, and
 * anyone can type someone else's.
 */
export async function emailTaken(db: any, companyId: string, email?: string | null): Promise<boolean> {
  if (!email) return false
  const { data } = await db.from('contacts').select('id, email').eq('company_id', companyId).ilike('email', ilikeExact(email)).limit(10)
  return !!exactEmailRow(data as { email?: string | null }[], email)
}
