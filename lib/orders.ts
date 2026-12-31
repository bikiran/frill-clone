// Shared, framework-agnostic helpers for the Orders & Fulfillment module.
// Safe to import from both client components and server routes.

export type OrderStatus =
  | 'awaiting_shipment' | 'packed' | 'on_hold' | 'click_and_collect'
  | 'shipped' | 'cancelled' | 'refunded' | 'manual' | 'alert'

// Colvy status styling — restrained, token-driven, no ShipStation green theme.
export const STATUS_META: Record<string, { label: string; bg: string; fg: string }> = {
  awaiting_shipment: { label: 'Awaiting Shipment', bg: '#e0edff', fg: '#1d4ed8' },
  awaiting_payment: { label: 'Awaiting Payment', bg: '#fff1e6', fg: '#c2410c' },
  packed: { label: 'Packed', bg: '#dcfce7', fg: '#15803d' },
  on_hold: { label: 'On Hold', bg: '#fef3c7', fg: '#b45309' },
  click_and_collect: { label: 'Click & Collect', bg: '#f3e8ff', fg: '#7c3aed' },
  shipped: { label: 'Shipped', bg: '#dcfce7', fg: '#15803d' },
  cancelled: { label: 'Cancelled', bg: '#f3f4f6', fg: '#6b7280' },
  refunded: { label: 'Refunded', bg: '#fef2f2', fg: '#dc2626' },
  manual: { label: 'Manual', bg: '#e0edff', fg: '#1d4ed8' },
  alert: { label: 'Alert', bg: '#fee2e2', fg: '#dc2626' },
}
// An order the store hasn't been paid for yet (WooCommerce "Pending payment" or
// a failed payment) isn't ready to ship. It keeps its stored status, so it moves
// on by itself the moment payment lands, but everywhere it's shown and counted
// as Awaiting Payment instead of Awaiting Shipment.
//
// A Prexty online order says so itself: one to pay in store or on account is
// packed (and collected) before it's paid, so only its "waiting for payment"
// stage counts (a bank transfer, a card payment not through yet).
export const isAwaitingPayment = (o: any) => {
  const status = String(o?.status || '')
  const stage = o?.sales_channel === 'prexty' ? o?.metadata?.prexty?.stage : null
  if (stage) return stage === 'pending_payment' && ['awaiting_shipment', 'click_and_collect', 'packed', 'on_hold'].includes(status)
  return ['awaiting_shipment', 'click_and_collect', 'packed'].includes(status) && ['pending', 'failed'].includes(String(o?.payment_status || ''))
}
export const displayStatus = (o: any): string => isAwaitingPayment(o) ? 'awaiting_payment' : String(o?.status || '')

export const statusMeta = (s?: string | null) => STATUS_META[String(s || '')] || { label: s || 'Unknown', bg: '#f3f4f6', fg: '#6b7280' }

// WooCommerce line items carry their chosen variation in `meta_data`: an array of
// { key, display_key, display_value }. Only the human-facing attributes describe
// the variation (e.g. "Size: 500ML"); internal keys (leading underscore, or the
// _reduced_stock / pa_ machinery) are skipped. Returns "" when the line has none.
export function variationFromMeta(meta: any): string {
  if (!Array.isArray(meta)) return ''
  const parts: string[] = []
  for (const m of meta) {
    const key = String(m?.display_key ?? m?.key ?? '').trim()
    if (!key || key.startsWith('_')) continue
    const raw = m?.display_value ?? m?.value
    if (raw == null || typeof raw === 'object') continue
    const val = String(raw).replace(/<[^>]*>/g, '').trim() // strip any HTML Woo adds
    if (!val) continue
    parts.push(`${key}: ${val}`)
  }
  return parts.join(' · ')
}

/**
 * Whether an order's prices already include its tax (Prexty, Shopify in
 * Australia): the subtotal has the GST in it, so nothing was added on top and
 * total − subtotal − shipping is no tax at all. Then the order's own tax figure
 * is what it "includes". False for ex-GST subtotals (WooCommerce), which
 * gstInclFactor turns into GST-inclusive prices instead.
 */
export function taxIncludedInPrices(o: { subtotal?: any; shipping_total?: any; total?: any; tax_total?: any }): boolean {
  const tax = Number(o?.tax_total) || 0
  if (tax <= 0.004 || gstInclFactor(o) > 1) return false
  const added = (Number(o?.total) || 0) - (Number(o?.subtotal) || 0) - (Number(o?.shipping_total) || 0)
  return added < tax / 2
}

// The variation label for an order line item in any shape: a synced order_items
// row (metadata.variation), a live WooCommerce line item (meta_data), or a row
// that stashed the raw meta. Empty string when there's no variation.
export function variationLabel(item: any): string {
  if (!item) return ''
  const direct = item.variation ?? item?.metadata?.variation
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  return variationFromMeta(item.meta_data ?? item?.metadata?.meta_data)
}

// The status tabs, in order, with the DB status(es) each covers. "All" and
// "Order Alerts" are computed specially by the caller.
export const STATUS_TABS: { key: string; label: string; match?: OrderStatus[] }[] = [
  { key: 'all', label: 'All Orders' },
  // Packed and Click & Collect are both sub-states of awaiting fulfilment
  // (packed-but-not-shipped, or waiting for the customer to collect), so they
  // stay in this tab — otherwise a C&C order would vanish from the default view.
  { key: 'awaiting_shipment', label: 'Awaiting Shipment', match: ['awaiting_shipment', 'packed', 'click_and_collect'] },
  // Unpaid store orders (see isAwaitingPayment): computed by the caller.
  { key: 'awaiting_payment', label: 'Awaiting Payment' },
  { key: 'on_hold', label: 'On Hold', match: ['on_hold'] },
  { key: 'manual', label: 'Manual Orders', match: ['manual'] },
  { key: 'shipped', label: 'Shipped', match: ['shipped'] },
  { key: 'cancelled', label: 'Cancelled', match: ['cancelled'] },
  { key: 'refunded', label: 'Refunded', match: ['refunded'] },
  { key: 'alerts', label: 'Order Alerts' },
]

// WooCommerce sends both `date_created` (the store's LOCAL time, no offset) and
// `date_created_gmt` (UTC, no offset). Passing the local one to `new Date()`
// treats it as UTC, shifting every recent order into the future — which is why
// fresh orders all showed "1 min" old. Prefer the GMT field and mark it UTC.
//
// The REST API sends these as strings ("2026-08-22T10:53:19"), but the WEBHOOK
// serialises the WC_DateTime object as { date: "2026-08-22 10:53:19.000000",
// timezone: "UTC" }. The old code did `String(obj)` → "[object Object]" → no
// valid date → callers fell back to now(), so webhook-synced orders showed a
// bogus "1 min" age. Handle both shapes, the space separator and any fractional
// seconds.
export function wooDateToISO(o: any): string | null {
  const pick = (v: any): string | null => (v && typeof v === 'object' ? (v.date || null) : (v || null))
  const norm = (s: string) => String(s).trim().replace(' ', 'T').replace(/\.\d+/, '')
  const gmt = pick(o?.date_created_gmt) || pick(o?.date_paid_gmt) || pick(o?.date_modified_gmt)
  if (gmt) { const s = norm(gmt); const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z'); if (!isNaN(d.getTime())) return d.toISOString() }
  const local = pick(o?.date_created) || pick(o?.order_date) || pick(o?.date_paid)
  if (local) { const s = norm(local); const d = new Date(s); if (!isNaN(d.getTime())) return d.toISOString() }
  return null
}

// WooCommerce status → operational status / payment.
export function mapWooStatus(woo?: string | null): OrderStatus {
  const s = String(woo || '').toLowerCase()
  // `failed` is a PAYMENT failure (declined card, SCA drop-out), NOT a
  // cancellation — such orders very commonly recover when the customer retries,
  // and WooCommerce keeps them as live orders. Mapping it to the terminal
  // `cancelled` stranded recovered orders on the board (imported during the brief
  // failed window, then stuck cancelled forever once paid). Treat it as an unpaid
  // awaiting_shipment order instead: the payment status (see mapWooPayment) keeps
  // it out of the shippable queue, and it flips to a normal paid order the moment
  // payment succeeds. Only `cancelled`/`trash` are true terminal cancellations.
  if (['processing', 'pending', 'failed'].includes(s)) return 'awaiting_shipment'
  if (s === 'on-hold') return 'on_hold'
  if (['completed'].includes(s)) return 'shipped'
  if (s === 'refunded') return 'refunded'
  if (['cancelled', 'trash'].includes(s)) return 'cancelled'
  return 'awaiting_shipment'
}
export function mapWooPayment(woo?: string | null): string {
  const s = String(woo || '').toLowerCase()
  if (['processing', 'completed'].includes(s)) return 'paid'
  if (s === 'refunded') return 'refunded'
  if (s === 'failed') return 'failed'
  return 'pending'
}

// Sales-channel badge (emoji keeps it dependency-free; swap for real logos later).
export const CHANNEL_META: Record<string, { label: string; icon: string }> = {
  shopify: { label: 'Shopify', icon: '🛍️' },
  woocommerce: { label: 'WooCommerce', icon: '🟣' },
  prexty: { label: 'Prexty online store', icon: '🛒' },
  ebay: { label: 'eBay', icon: '🏷️' },
  amazon: { label: 'Amazon', icon: '📦' },
  pos: { label: 'POS', icon: '🧾' },
  phone: { label: 'Phone', icon: '📞' },
  website: { label: 'Website', icon: '🌐' },
  manual: { label: 'Manual', icon: '✍️' },
  colvy: { label: 'Colvy', icon: '🌊' },
}
export const channelMeta = (c?: string | null) => CHANNEL_META[String(c || '')] || { label: c || 'Order', icon: '📦' }

export const CARRIERS = ['australia_post', 'startrack', 'team_global_express', 'sendle', 'aramex', 'dhl', 'custom'] as const
export const CARRIER_LABEL: Record<string, string> = {
  australia_post: 'Australia Post', startrack: 'StarTrack', team_global_express: 'Team Global Express',
  sendle: 'Sendle', aramex: 'Aramex', dhl: 'DHL', custom: 'Custom carrier',
}
// The services each carrier offers (drives the label form's service dropdown).
export const CARRIER_SERVICES: Record<string, string[]> = {
  australia_post: ['Parcel Post', 'Express Post', 'Parcel Post Signature', 'Express Post Signature'],
  startrack: ['Road Express', 'Premium (Next Day)', 'Fixed Price Premium'],
  team_global_express: ['Road Express', 'Priority (Overnight)', 'Sensitive Express'],
  sendle: ['Standard', 'Express'],
  aramex: ['Road', 'Express', 'Next Flight'],
  dhl: ['Express Worldwide', 'Express 12:00', 'Economy Select'],
  custom: ['Standard'],
}
// Public tracking-page templates ({tn} → tracking number).
export const CARRIER_TRACK_URL: Record<string, string> = {
  australia_post: 'https://auspost.com.au/mypost/track/#/details/{tn}',
  startrack: 'https://startrack.com.au/track/search?id={tn}',
  team_global_express: 'https://www.mytoll.com/?searchIds={tn}&pageType=track',
  sendle: 'https://track.sendle.com/tracking?ref={tn}',
  aramex: 'https://www.aramex.com/us/en/track/results?ShipmentNumber={tn}',
  dhl: 'https://www.dhl.com/au-en/home/tracking.html?tracking-id={tn}',
  custom: '',
}
export const carrierTrackUrl = (carrier?: string | null, tn?: string | null): string | null => {
  const tpl = CARRIER_TRACK_URL[String(carrier || '')] || ''
  return tpl && tn ? tpl.replace('{tn}', encodeURIComponent(tn)) : null
}

// Order age — highly visible, warning-coloured as it gets older.
export function orderAge(orderDate?: string | null): { label: string; color: string } {
  if (!orderDate) return { label: '—', color: 'var(--slate)' }
  const t = new Date(orderDate).getTime()
  if (isNaN(t)) return { label: '—', color: 'var(--slate)' }
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000))
  const hrs = mins / 60
  const days = hrs / 24
  const label = hrs < 1 ? `${Math.max(1, mins)} min` : hrs < 24 ? `${Math.floor(hrs)} hr` : `${Math.floor(days)} day${Math.floor(days) === 1 ? '' : 's'}`
  // Fresh (green) < 12h, moderate (amber) < 48h, delayed (red) beyond.
  const color = hrs < 12 ? '#16a34a' : hrs < 48 ? '#d97706' : '#dc2626'
  return { label, color }
}

// A Click & Collect / local-pickup order — by status, or by a WooCommerce
// shipping method whose name says pickup/collect (e.g. "Click & Collect -
// Somerton Store", "Local pickup").
export const isClickCollect = (o: any): boolean =>
  o?.status === 'click_and_collect' || /pickup|collect/i.test(String(o?.shipping_method || ''))

export const fmtMoney = (n: number | null | undefined, currency = 'AUD') =>
  `$${(Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// Saved filters offered in the UI (client resolves them against the row set).
export const SAVED_FILTERS = ['Today', 'Overdue', 'High Priority', 'Click & Collect', 'Unassigned'] as const

// ── Line-item fulfilment keys ────────────────────────────────────────────────
// Stable, re-sync-proof key for an order_items row. Prefers the store's own
// line id (metadata.woo_line_id / metadata.shopify_line_id, set by the syncs); otherwise
// product|sku|occurrence (nth identical line), computed from the list order so
// it does not depend on order_items.id (which the webhook regenerates on every
// order update). Shared by the fulfilment panel and the packing slip so a
// "sent" flag maps to the same line in both.
export function buildOrderLineKeys(items: any[]): Map<string, string> {
  const seen = new Map<string, number>()
  const out = new Map<string, string>()
  for (const it of items || []) {
    const wl = it?.metadata?.woo_line_id
    if (wl != null && wl !== '') { out.set(it.id, `w:${wl}`); continue }
    const sl = it?.metadata?.shopify_line_id
    if (sl != null && sl !== '') { out.set(it.id, `s:${sl}`); continue }
    const base = `${it.product_id || ''}|${it.sku || ''}`
    const n = seen.get(base) || 0
    seen.set(base, n + 1)
    out.set(it.id, `k:${base}|${n}`)
  }
  return out
}

// A multiplier that turns an ex-GST line price into a GST-inclusive one, derived
// from the order's own totals so it matches whatever tax the store actually
// charged (no assumption of a fixed 10%). Returns 1 when there's no usable tax
// signal, and is clamped to a sane GST range so odd data never distorts prices.
export function gstInclFactor(o: any): number {
  const sub = Number(o?.subtotal) || 0
  if (sub <= 0) return 1
  const shipping = Number(o?.shipping_total) || 0
  const total = Number(o?.total) || 0
  const goodsIncl = total - shipping // goods incl GST (approx; ignores any shipping GST)
  if (goodsIncl <= 0) return 1
  const f = goodsIncl / sub
  return f > 1.001 && f < 1.2 ? f : 1
}
