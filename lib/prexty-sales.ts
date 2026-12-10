// Prexty register sales on the Orders board (server only). Prexty sends each
// completed register sale to the business's Prexty webhook (event "pos.sale",
// app/api/webhooks/prexty): the same sales it used to copy into WooCommerce,
// which Colvy then showed as "In store · R…". With WooCommerce gone they come
// straight from Prexty, and land in the same places:
//
//   * the Orders board: one row per sale (sales_channel 'pos', pos_source
//     'prexty', the receipt number as pos_sale_id), filed under the shop it was
//     rung up at, walk-ins included, as WooCommerce's copies were;
//   * for a customer with an email or mobile, their conversation gets the
//     sale's line and the team one "In-store sale" alert (the webhook route).
//
// The customer is never messaged: they bought in person.

import { insertResilient, updateResilient, phoneNorm } from '@/lib/orders-sync'
import { inStoreLabel } from '@/lib/order-alerts'

const str = (v: any, n = 200) => (v == null ? '' : String(v)).trim().slice(0, n)
const num = (v: any): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100)
const httpUrl = (v: any): string | null => { const s = str(v, 600); return /^https?:\/\//i.test(s) ? s : null }

export const SALE_WORDS = ['completed', 'processing', 'refunded', 'cancelled'] as const
export type SaleWord = typeof SALE_WORDS[number]

/** A register sale's status in Prexty's words; anything else reads as completed. */
export function saleWord(v: any): SaleWord {
  const s = str(v, 40).toLowerCase()
  return (SALE_WORDS as readonly string[]).includes(s) ? s as SaleWord : 'completed'
}

/** Where the sale sits on the Orders board: done at the counter, still to be delivered, or reversed. */
export function saleBoard(word: SaleWord): { status: string; payment_status: string; fulfilment_status: string } {
  if (word === 'refunded') return { status: 'refunded', payment_status: 'refunded', fulfilment_status: 'fulfilled' }
  if (word === 'cancelled') return { status: 'cancelled', payment_status: 'paid', fulfilment_status: 'unfulfilled' }
  if (word === 'processing') return { status: 'awaiting_shipment', payment_status: 'paid', fulfilment_status: 'unfulfilled' }
  return { status: 'shipped', payment_status: 'paid', fulfilment_status: 'fulfilled' }
}

/**
 * The team's alert for a sale, as WooCommerce's in-store copies had it: the
 * first time "In-store sale R50270 at Roxy Aquarium Somerton", afterwards only
 * a refund or a cancellation. Null: no alert.
 */
export function saleAlertTitle(o: { first: boolean; word: SaleWord; saleNo: string; shop: string | null }): string | null {
  if (o.first) return inStoreLabel({ saleId: o.saleNo }, o.shop)
  if (o.word === 'refunded') return `In-store sale ${o.saleNo} refunded`.replace(/\s+/g, ' ')
  if (o.word === 'cancelled') return `In-store sale ${o.saleNo} cancelled`.replace(/\s+/g, ' ')
  return null
}

export type RegisterSale = {
  saleId: string                 // Prexty's sale id
  saleNo: string                 // the receipt number, e.g. R51621
  word: SaleWord
  total: number | null
  currency: string | null
  createdAt: string | null       // ISO with its offset, from Prexty
  locationId: string | null      // the Colvy location of the outlet
  outlet: string | null
  contactId: string | null
  conversationId: string | null
  name: string | null
  email: string | null
  phone: string | null
  items: { name: string; qty: number; price: number; total: number | null; sku: string | null }[]
}

/** Puts the sale on the Orders board, or brings its row up to date. The row's id, or null. */
export async function upsertRegisterSale(db: any, companyId: string, s: RegisterSale, body: any): Promise<string | null> {
  const board = saleBoard(s.word)
  const zoned = /([zZ]|[+-]\d{2}:?\d{2})$/.test(str(s.createdAt, 60)) ? Date.parse(str(s.createdAt, 60)) : NaN
  const when = Number.isFinite(zoned) ? new Date(zoned).toISOString() : new Date().toISOString()
  const src: any = {
    company_id: companyId,
    ...(s.contactId ? { contact_id: s.contactId } : {}),
    ...(s.conversationId ? { conversation_id: s.conversationId } : {}),
    external_order_id: s.saleId,
    order_number: s.saleNo,
    sales_channel: 'pos',
    pos_source: 'prexty',
    pos_sale_id: s.saleNo,
    payment_status: board.payment_status,
    primary_sku: str(s.items[0]?.sku, 80) || null,
    subtotal: num(body?.subtotal),
    tax_total: num(body?.tax),
    discount_total: num(body?.discount),
    total: s.total,
    currency: s.currency,
    item_count: s.items.reduce((n, it) => n + (Number(it.qty) || 0), 0),
    customer_name: s.name || s.email || 'Walk-in customer',
    customer_email: s.email,
    customer_phone: s.phone,
    customer_phone_norm: phoneNorm(s.phone),
    order_date: when,
    updated_at: new Date().toISOString(),
  }
  const meta = { prexty: { in_store: true, outlet: s.outlet, admin_url: httpUrl(body?.admin_url) } }

  const { data: prev } = await db.from('orders').select('id, status, metadata, store_location_id')
    .eq('company_id', companyId).eq('sales_channel', 'pos').eq('external_order_id', s.saleId).maybeSingle()
  let orderId: string
  if (prev?.id) {
    const patch: any = { ...src, metadata: { ...(prev.metadata || {}), ...meta } }
    if (prev.status !== board.status && (s.word !== 'processing' || prev.status === 'awaiting_shipment')) {
      patch.status = board.status
      patch.fulfilment_status = board.fulfilment_status
      if (board.status === 'shipped') patch.shipped_at = new Date().toISOString()
    }
    if (!prev.store_location_id && s.locationId) patch.store_location_id = s.locationId
    await updateResilient(db, 'orders', patch, prev.id)
    orderId = prev.id
  } else {
    const ins = await insertResilient(db, 'orders', [{
      ...src, status: board.status, fulfilment_status: board.fulfilment_status, flagged: false,
      ...(s.locationId ? { store_location_id: s.locationId } : {}),
      ...(board.status === 'shipped' ? { shipped_at: when } : {}),
      metadata: meta,
    }], 'id')
    if (!ins[0]?.id) return null
    orderId = ins[0].id
    try {
      await insertResilient(db, 'order_events', [{
        order_id: orderId, company_id: companyId, type: 'created', actor_name: 'Prexty',
        detail: `In-store sale${s.outlet ? ` at ${s.outlet}` : ''}`,
      }])
    } catch {}
  }

  try {
    await db.from('order_items').delete().eq('order_id', orderId)
    const rows = s.items.slice(0, 200).map(it => ({
      order_id: orderId, company_id: companyId,
      product_name: str(it.name) || 'Item', sku: str(it.sku, 80) || null,
      quantity: Number(it.qty) || 1, unit_price: num(it.price), total_price: it.total == null ? num((Number(it.price) || 0) * (Number(it.qty) || 1)) : num(it.total),
    }))
    if (rows.length) await insertResilient(db, 'order_items', rows)
  } catch {}
  return orderId
}
