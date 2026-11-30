// The tracking Shopify holds for an order: each shipment (fulfillment) carries
// the carrier, tracking number and tracking link the store entered or its
// shipping app added. Used for the dispatch message (lib/order-automation) and
// saved on the order so the Orders board and the AI agent see it too.
//
// A number with no link gets the carrier's tracking page when Colvy knows the
// carrier, else the order's Shopify status page (which shows the tracking).

import { carrierKey } from '@/lib/tracking'
import { carrierTrackUrl } from '@/lib/orders'

export type ShopifyParcel = { carrier: string | null; number: string | null; url: string | null }

const DEAD = new Set(['CANCELLED', 'ERROR', 'FAILURE'])
const clean = (s: any) => { const v = String(s ?? '').trim(); return v || null }
const httpUrl = (s: any) => { const v = clean(s); return v && /^https?:\/\//i.test(v) ? v : null }

/** The order's tracking, newest shipment first: at most three parcels, no repeats. */
export function shopifyTracking(o: any): ShopifyParcel[] {
  const list: any[] = Array.isArray(o?.fulfillments) ? o.fulfillments : Array.isArray(o?.fulfillments?.nodes) ? o.fulfillments.nodes : []
  const live = list.filter(f => f && !DEAD.has(String(f.status || '').toUpperCase()))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
  const out: ShopifyParcel[] = []
  const seen = new Set<string>()
  for (const f of live) {
    for (const t of Array.isArray(f.trackingInfo) ? f.trackingInfo : []) {
      const number = clean(t?.number)
      const carrier = clean(t?.company)
      const url = httpUrl(t?.url) || (number ? carrierTrackUrl(carrierKey(carrier) || carrier, number) || httpUrl(o?.statusPageUrl) : null)
      if (!number && !url) continue
      const key = url || `${carrier}|${number}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ carrier, number, url })
      if (out.length >= 3) return out
    }
  }
  return out
}

/** For the orders row: the newest parcel, in Colvy's carrier keys where it knows them. */
export function shopifyTrackingColumns(o: any): { carrier: string | null; tracking_number: string | null; tracking_url: string | null } | null {
  const p = shopifyTracking(o)[0]
  if (!p) return null
  return { carrier: carrierKey(p.carrier) || p.carrier, tracking_number: p.number, tracking_url: p.url }
}
