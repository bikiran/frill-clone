// Prexty's member sign-up (Prexty audit §347): a customer joining the shop's
// members by scanning a QR at the counter proves the mobile is theirs with a
// 6-digit code. Prexty makes the code and sends it here as `member.code`;
// Colvy texts it from the business's number.
//
// Goes through the internal send route (/api/telnyx/sms/send), like the
// receipt text (lib/receipt-text): it picks the business's sender and checks
// the number hasn't opted out (STOP). skipChatMessage keeps the code out of the
// conversation, so it never sits in the team's inbox.
//
// Answers { ok: true, sent: boolean, optedOut?, error? }. The event's name
// must not contain "verify": the webhook answers those as a connection test.

import { internalHeaders } from '@/lib/internal-call'
import { claimEvent } from '@/lib/order-alerts'
import { phoneKey, toE164 } from '@/lib/phone'

/** "482913 is your Roxy Aquarium code. It works for 10 minutes." */
export function memberCodeText(o: { code: string; business: string; minutes: number }): string {
  const mins = Math.max(1, Math.min(60, Math.round(o.minutes || 10)))
  return `${o.code} is your ${o.business || 'sign-up'} code. It works for ${mins} minutes. Don't share it with anyone.`
}

export async function prextyMemberCode(db: any, companyId: string, body: any, o: {
  origin: string
  /** Tests pass their own. */
  send?: typeof fetch
}): Promise<Record<string, any>> {
  const code = String(body?.code ?? '').trim()
  if (!/^\d{6}$/.test(code)) return { ok: true, sent: false, error: 'No code to send.' }
  const to = toE164(String(body?.to ?? ''))
  if (!/^\+614\d{8}$/.test(to)) return { ok: true, sent: false, error: 'That isn’t an Australian mobile number.' }

  // At most one code a minute to a number from this business, whatever Prexty sends.
  const fresh = await claimEvent(db, companyId, 0, `member_code:${phoneKey(to)}:${Math.floor(Date.now() / 60_000)}`)
  if (!fresh) return { ok: true, sent: false, error: 'A code was sent to this number a moment ago.' }

  const { data: company } = await db.from('companies').select('id, name').eq('id', companyId).maybeSingle()
  const business = String(body?.business || company?.name || '').slice(0, 60)
  const text = memberCodeText({ code, business, minutes: Number(body?.minutes) || 10 })
  try {
    const res = await (o.send || fetch)(`${o.origin}/api/telnyx/sms/send`, {
      method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ companyId, to, text, senderName: company?.name || undefined, skipChatMessage: true, checkOptOut: true }),
    })
    const d: any = await res.json().catch(() => ({}))
    if (res.ok && d?.ok !== false) return { ok: true, sent: true }
    // 'unknown' means the opt-out list couldn't be checked: a failed send, not an opt-out.
    if (d?.optedOut && d?.reason !== 'unknown') return { ok: true, sent: false, optedOut: true, error: 'This number has opted out of texts.' }
    return { ok: true, sent: false, error: d?.error || `The text didn’t send (${res.status}).` }
  } catch (e: any) {
    return { ok: true, sent: false, error: e?.message || 'The text didn’t send.' }
  }
}
