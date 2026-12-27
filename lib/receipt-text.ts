// Text a customer their receipt: a signed private link to the receipt page
// (lib/portal/receipt-link), shortened, from the business's number, logged in
// the conversation. Shared by Send receipt (app/api/orders/receipt) and
// Prexty's Text receipt button (app/api/webhooks/prexty).
//
// Goes through the internal send route (/api/telnyx/sms/send), which picks
// the business's sender, checks the number hasn't opted out (STOP) and records
// the text in the thread.

import { internalHeaders } from '@/lib/internal-call'
import { shortenUrl } from '@/lib/short-link'
import { buildReceipt } from '@/lib/portal/receipts'
import { receiptToken, receiptUrl } from '@/lib/portal/receipt-link'

const money = (cents: number, cur = 'AUD') => { try { return new Intl.NumberFormat('en-AU', { style: 'currency', currency: cur, minimumFractionDigits: 2 }).format(cents / 100) } catch { return `$${(cents / 100).toFixed(2)}` } }

/**
 * "Hi Sam, here's your receipt R50806 from Pet Supply ($64.90): <link>" — as Send receipt always worded it.
 * An open lay-by: "Hi Sam, here's your lay-by receipt L1 from Pet Supply ($20.00 paid, $39.90 to go): <link>".
 */
export function receiptText(o: { name?: string | null; title: string; number: string; business: string; total: string; link: string; layby?: { paid: string; balance: string } | null }): string {
  const first = String(o.name || '').trim().split(/\s+/)[0] || 'there'
  if (o.layby) return `Hi ${first}, here's your lay-by receipt ${o.number} from ${o.business} (${o.layby.paid} paid, ${o.layby.balance} to go): ${o.link}`
  return `Hi ${first}, here's your ${o.title.toLowerCase()} ${o.number} from ${o.business} (${o.total}): ${o.link}`
}

export type ReceiptTextResult =
  | { ok: true; url: string; number: string; text: string }
  | { ok: false; error: string; optedOut?: boolean; status: number }

export async function textReceipt(db: any, o: {
  company: any; key: string; to: string; name?: string | null; conversationId?: string | null; origin: string
  /** Tests pass their own. */
  send?: typeof fetch
}): Promise<ReceiptTextResult> {
  const companyId = String(o.company?.id || '')
  const r = await buildReceipt(db, companyId, o.key, null)
  if (!r) return { ok: false, error: 'That sale has no receipt yet.', status: 404 }
  const url = receiptUrl(o.company, receiptToken(companyId, o.key))
  let link = url
  try { const s = await shortenUrl(url, { companyId, conversationId: o.conversationId || undefined, kind: 'receipt' }); if (s) link = s } catch {}
  const layby = r.status === 'layby' && r.paidCents != null && r.balanceCents != null ? { paid: money(r.paidCents, r.currency), balance: money(r.balanceCents, r.currency) } : null
  const text = receiptText({ name: o.name || r.customer, title: r.title, number: r.number, business: o.company.name || 'us', total: money(r.totalCents, r.currency), link, layby })
  try {
    const res = await (o.send || fetch)(`${o.origin}/api/telnyx/sms/send`, {
      method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ companyId, conversationId: o.conversationId || undefined, to: o.to, text, senderName: o.company.name || undefined }),
    })
    const d: any = await res.json().catch(() => ({}))
    if (res.ok && d?.ok !== false) return { ok: true, url, number: r.number, text }
    if (d?.optedOut) return { ok: false, optedOut: true, error: 'This customer has opted out of texts.', status: 409 }
    return { ok: false, error: d?.error || `The text didn’t send (${res.status}).`, status: 502 }
  } catch (e: any) {
    return { ok: false, error: e?.message || 'The text didn’t send.', status: 502 }
  }
}
