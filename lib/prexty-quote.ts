// Prexty's Text quote button (Prexty audit §446): staff text a customer a
// private link to an open quote. Prexty sends `quote.text` with the quote's
// number, total and its own signed link to the quote PDF; Colvy texts it from
// the business's number into the customer's conversation.
//
// A quote is not a sale: unlike `receipt.text`, nothing is kept as a receipt
// and nothing reaches the Orders board or the team alerts. The quote stays in
// Prexty, behind the signed link, which stops working when it expires or once
// the quote is converted or discarded.
//
// Goes through the internal send route (/api/telnyx/sms/send) like the receipt
// text (lib/receipt-text): it picks the business's sender, checks the number
// hasn't opted out (STOP), and files the text in the customer's latest
// conversation (or starts one).
//
// Answers { ok: true, sent: boolean, optedOut?, error? }.

import { internalHeaders } from '@/lib/internal-call'
import { claimEvent } from '@/lib/order-alerts'
import { phoneKey, toE164 } from '@/lib/phone'
import { shortenUrl } from '@/lib/short-link'

const money = (n: number, cur = 'AUD') => {
  try { return new Intl.NumberFormat('en-AU', { style: 'currency', currency: cur, minimumFractionDigits: 2 }).format(n) } catch { return `$${n.toFixed(2)}` }
}

/** Prexty's signed quote link: https, /quote/<id>, with its signature. Nothing else is texted. */
export function prextyQuoteLink(raw: unknown): string | null {
  const s = String(raw ?? '').trim()
  if (!s || s.length > 600) return null
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null
    if (!/^\/quote\/\d+$/.test(u.pathname)) return null
    if (!/^[a-f0-9]{64}$/.test(u.searchParams.get('signature') || '')) return null
    return u.toString()
  } catch {
    return null
  }
}

/** "Hi Sam, here's your quote Q170 from Roxy Aquarium ($1.99): <link>" — worded like the receipt text. */
export function quoteText(o: { name?: string | null; number: string; business: string; total: string; link: string }): string {
  const first = String(o.name || '').trim().split(/\s+/)[0] || 'there'
  return `Hi ${first}, here's your quote ${o.number} from ${o.business} (${o.total}): ${o.link}`
}

export async function prextyQuoteText(db: any, companyId: string, body: any, o: {
  origin: string
  /** Tests pass their own. */
  send?: typeof fetch
  shorten?: typeof shortenUrl
}): Promise<Record<string, any>> {
  const to = toE164(String(body?.text_quote?.to ?? body?.text_quote?.mobile ?? ''))
  if (!/^\+614\d{8}$/.test(to)) return { ok: true, sent: false, error: 'Enter the customer’s Australian mobile number (04…).' }
  const link = prextyQuoteLink(body?.link)
  if (!link) return { ok: true, sent: false, error: 'The quote link is missing or not Prexty’s.' }
  const number = String(body?.quote_no ?? body?.id ?? '').trim().slice(0, 40)
  if (!number) return { ok: true, sent: false, error: 'The quote needs its number to be texted.' }

  // One text a minute for a quote to a number, however often the button is pressed.
  const quoteId = Number(body?.id) || 0
  const fresh = await claimEvent(db, companyId, quoteId, `quote_text:${phoneKey(to)}:${Math.floor(Date.now() / 60_000)}`)
  if (!fresh) return { ok: true, sent: false, error: 'This quote was texted to this number a moment ago.' }

  const { data: company } = await db.from('companies').select('id, name').eq('id', companyId).maybeSingle()
  const business = String(body?.business || company?.name || 'us').slice(0, 60)
  const total = Number(body?.total)
  const cur = String(body?.currency || 'AUD').toUpperCase().slice(0, 3)

  let short = link
  try {
    const s = await (o.shorten || shortenUrl)(link, {
      companyId, kind: 'quote',
      ...(body?.expires_at && Number.isFinite(Date.parse(String(body.expires_at))) ? { expiresAt: new Date(String(body.expires_at)).toISOString() } : {}),
    })
    if (s) short = s
  } catch { /* the full link still works */ }

  const text = quoteText({
    name: body?.customer?.name ?? null,
    number,
    business,
    total: Number.isFinite(total) ? money(total, cur) : '',
    link: short,
  }).replace(' ()', '')

  try {
    const res = await (o.send || fetch)(`${o.origin}/api/telnyx/sms/send`, {
      method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ companyId, to, text, senderName: company?.name || undefined, checkOptOut: true }),
    })
    const d: any = await res.json().catch(() => ({}))
    if (res.ok && d?.ok !== false) return { ok: true, sent: true }
    // 'unknown' means the opt-out list couldn't be checked: a failed send, not an opt-out.
    if (d?.optedOut && d?.reason !== 'unknown') return { ok: true, sent: false, optedOut: true, error: 'This customer has opted out of texts.' }
    return { ok: true, sent: false, error: d?.error || `The text didn’t send (${res.status}).` }
  } catch (e: any) {
    return { ok: true, sent: false, error: e?.message || 'The text didn’t send.' }
  }
}
