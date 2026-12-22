// Prexty's own sales and online orders as a task links them (components/tasks/
// OrderLink): Colvy's copy in the orders table, by its row id.
//
//   prexty-sale-<orders.id>   a register sale (lib/prexty-sales: sales_channel 'pos', pos_source 'prexty')
//   prexty-web-<orders.id>    an online store order (lib/prexty-orders: sales_channel 'prexty')
//
// Both read as Prexty everywhere a source is read from the "prexty-" prefix.
// The older "prexty-<number>" is a sale Prexty copied into WooCommerce (before
// Prexty sent sales to Colvy itself): still opened from woocommerce_orders.
//
// Client-safe: no server imports.

import { statusMeta } from '@/lib/orders'

export type PrextyKind = 'sale' | 'web'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function prextyOrderRef(row: { id: string; sales_channel?: string | null }): string {
  return `prexty-${row.sales_channel === 'pos' ? 'sale' : 'web'}-${row.id}`
}

/** A prexty-sale-/prexty-web- reference, or null (any other order id). */
export function parsePrextyOrderRef(ref: string | null | undefined): { kind: PrextyKind; id: string } | null {
  const m = /^prexty-(sale|web)-(.+)$/.exec(String(ref || ''))
  return m && UUID.test(m[2]) ? { kind: m[1] as PrextyKind, id: m[2] } : null
}

/** An online store order (not a sale at the register)? */
export const isPrextyOnline = (ref: string | null | undefined, kind?: string | null) =>
  kind === 'online' || parsePrextyOrderRef(ref)?.kind === 'web'

// The orders table's statuses in WooCommerce's words, which the order view colours.
const WOO_STATUS: Record<string, string> = {
  awaiting_shipment: 'processing', packed: 'processing', click_and_collect: 'processing',
  shipped: 'completed', on_hold: 'on-hold', cancelled: 'cancelled', refunded: 'refunded', manual: 'processing',
}

/**
 * Colvy's copy of an order (orders + order_items) in the shape the order view
 * reads (WooCommerce's): items with their options, totals, who, where to.
 */
export function colvyOrderForUi(o: any, items: any[] = []): any {
  const inStore = o?.sales_channel === 'pos'
  const st = String(o?.status || '')
  const meta = o?.metadata && typeof o.metadata === 'object' ? o.metadata : {}
  return {
    id: o?.id,
    number: o?.pos_sale_id || o?.order_number,
    status: o?.payment_status === 'refunded' ? 'refunded' : WOO_STATUS[st] || statusMeta(st).label.toLowerCase(),
    currency: o?.currency || 'AUD',
    total: o?.total,
    total_tax: o?.tax_total,
    shipping_total: o?.shipping_total,
    discount_total: o?.discount_total,
    date_created: o?.order_date,
    customer_note: o?.customer_note || null,
    shipping_method: inStore ? null : o?.shipping_method || null,
    conversation_id: o?.conversation_id || null,
    billing: { first_name: o?.customer_name || '', last_name: '', email: o?.customer_email || '', phone: o?.customer_phone || '' },
    shipping: inStore ? null : o?.shipping_address || null,
    line_items: (items || []).map((i: any) => {
      const v = String(i?.metadata?.variation || '').trim()
      return {
        id: i?.id, name: `${i?.product_name || 'Item'}${v ? ` — ${v}` : ''}`, sku: i?.sku || null,
        quantity: Number(i?.quantity) || 1, total: i?.total_price, subtotal: i?.total_price,
        image: i?.image_url ? { src: i.image_url } : null,
      }
    }),
    // Shown as "Prexty's details" in the order view.
    prexty: {
      ...(inStore ? { prexty_outlet: meta?.prexty?.outlet || null } : {}),
      prexty_sold: inStore ? 'At the register' : 'Online store',
    },
  }
}
