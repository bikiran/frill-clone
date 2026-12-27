// Prexty's loyalty texts (Prexty audit §540): on a customer's birthday Prexty
// adds bonus points, and 30 days before points expire it warns them. When the
// business switched texts on, Prexty sends `loyalty.text` with the wording
// already written from the business's own template; Colvy texts it from the
// business's number into the customer's conversation.
//
// Nothing is kept as a receipt or an order and the team is not alerted. Goes
// through the internal send route (/api/telnyx/sms/send) like the receipt and
// quote texts: it picks the business's sender, checks the number hasn't opted
// out (STOP), and files the text in the customer's latest conversation.
//
// One text per customer, kind and day, however often Prexty retries.
//
// Answers { ok: true, sent: boolean, optedOut?, error? }.

import { internalHeaders } from '@/lib/internal-call'
import { claimEvent } from '@/lib/order-alerts'
import { phoneKey, toE164 } from '@/lib/phone'

const KINDS = new Set(['birthday', 'expiring'])

/** The wording Prexty wrote: plain text, no links, at most 320 characters. */
export function loyaltyTextBody(raw: unknown): string | null {
  const s = String(raw ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
  if (!s || s.length > 320) return null
  // Prexty never puts a link in these; refuse one rather than text it.
  if (/https?:\/\/|www\./i.test(s)) return null
  return s
}

export async function prextyLoyaltyText(db: any, companyId: string, body: any, o: {
  origin: string
  /** Tests pass their own. */
  send?: typeof fetch
  now?: Date
}): Promise<Record<string, any>> {
  const kind = String(body?.kind || '').toLowerCase()
  if (!KINDS.has(kind)) return { ok: true, sent: false, error: 'Unknown loyalty message.' }
  const to = toE164(String(body?.text_loyalty?.to ?? ''))
  if (!/^\+614\d{8}$/.test(to)) return { ok: true, sent: false, error: 'Not an Australian mobile number.' }
  const text = loyaltyTextBody(body?.text_loyalty?.text)
  if (!text) return { ok: true, sent: false, error: 'The message is missing or too long.' }

  const customerId = Math.max(0, Math.floor(Number(body?.customer?.id) || 0))
  const day = (o.now || new Date()).toISOString().slice(0, 10)
  const fresh = await claimEvent(db, companyId, customerId, `loyalty_${kind}:${phoneKey(to)}:${day}`)
  if (!fresh) return { ok: true, sent: false, error: 'This customer was already sent this message today.' }

  const { data: company } = await db.from('companies').select('id, name').eq('id', companyId).maybeSingle()

  try {
    const res = await (o.send || fetch)(`${o.origin}/api/telnyx/sms/send`, {
      method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ companyId, to, text, senderName: company?.name || undefined, checkOptOut: true }),
    })
    const d: any = await res.json().catch(() => ({}))
    if (res.ok && d?.ok !== false) return { ok: true, sent: true }
    if (d?.optedOut && d?.reason !== 'unknown') return { ok: true, sent: false, optedOut: true, error: 'This customer has opted out of texts.' }
    return { ok: true, sent: false, error: d?.error || `The text didn’t send (${res.status}).` }
  } catch (e: any) {
    return { ok: true, sent: false, error: e?.message || 'The text didn’t send.' }
  }
}
