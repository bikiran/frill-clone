// Prexty online store → Colvy (server only). Events Prexty's storefront sends
// to the business's Prexty webhook (app/api/webhooks/prexty), on top of sales:
//
//   cart.abandoned   a shopper gave their details at checkout and left without
//                    ordering. Saved like a WooCommerce or Shopify abandoned
//                    cart (lib/abandoned-carts): a conversation with the cart in
//                    it, and the optional cart message (Settings → Order
//                    Automation, lib/cart-recovery) follows on its own schedule.
//   cart.recovered   that cart became an order, so no cart message goes out.
//   waitlist.join    "Notify me when it's back" on a sold-out product: the
//                    shopper joins the back-in-stock waitlist (lib/waitlist).
//   stock.back       those products are in stock again: everyone waiting is
//                    texted (or emailed), within sending hours, when the
//                    business has automatic back-in-stock messages on.
//
// Prexty's own ids are kept as `prexty:<cart id>` on the cart and as
// prexty_product_id / prexty_variant_id on waitlist entries (V445).

import { normalizeCart, ingestAbandonedCart } from '@/lib/abandoned-carts'
import { notifyWaitlist, resolveWaitlistSettings, isMissingTable, type NotifyResult } from '@/lib/waitlist'
import { toE164, phoneKey, emailKey } from '@/lib/phone'

const str = (v: any, n = 200) => (v == null ? '' : String(v)).trim().slice(0, n)
const httpsUrl = (v: any) => { const s = str(v, 600); return /^https?:\/\//i.test(s) ? s : null }
const posId = (v: any): number | null => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null }
const amount = (v: any): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100)

/** A mobile in the form contacts are saved in, or null when it isn't a phone number. */
export function storePhone(raw: any): string | null {
  const s = str(raw, 40)
  return s && phoneKey(s).length >= 8 ? toE164(s) : null
}

const customerOf = (body: any) => {
  const c = body?.customer && typeof body.customer === 'object' ? body.customer : {}
  return {
    name: str(c.name, 80) || null,
    email: emailKey(c.email) || null,
    phone: storePhone(c.mobile ?? c.phone),
  }
}

export const cartExternalId = (id: any) => { const s = str(id, 80); return s ? `prexty:${s}` : null }

/** cart.abandoned → an abandoned cart in Colvy (with its conversation). */
export async function prextyCartAbandoned(db: any, companyId: string, body: any) {
  const cart = body?.cart && typeof body.cart === 'object' ? body.cart : {}
  const externalId = cartExternalId(cart.id)
  if (!externalId) return { ok: true, handled: false, reason: 'Cart had no id' }
  const who = customerOf(body)
  if (!who.email && !who.phone) return { ok: true, handled: false, reason: 'Cart had no email or mobile to reach the shopper on' }

  const items = (Array.isArray(cart.items) ? cart.items : []).slice(0, 100).map((it: any) => ({
    product_id: posId(it?.product_id),
    variation_id: posId(it?.variant_id),
    name: str(it?.name) || 'Item',
    sku: str(it?.sku, 80) || null,
    quantity: Number(it?.qty ?? it?.quantity) > 0 ? Number(it?.qty ?? it?.quantity) : 1,
    price: amount(it?.price),
    image: httpsUrl(it?.image),
  }))
  const norm = normalizeCart({
    external_id: externalId,
    name: who.name, email: who.email, phone: who.phone,
    items,
    subtotal: amount(cart.subtotal),
    total: amount(cart.total),
    currency: str(cart.currency, 3).toUpperCase() || 'AUD',
    cart_url: httpsUrl(cart.url),
  })
  // A cart Colvy already counted as bought stays that way.
  const { data: prior } = await db.from('abandoned_carts').select('id, status').eq('company_id', companyId).eq('external_id', externalId).maybeSingle()
  if (prior && prior.status !== 'abandoned') return { ok: true, handled: false, reason: `Cart is already ${prior.status}`, id: prior.id }

  const r = await ingestAbandonedCart(db, companyId, norm)
  return r.ok
    ? { ok: true, handled: true, id: r.id, isNew: r.isNew }
    : { ok: true, handled: false, reason: r.error || 'Cart could not be saved' }
}

/** cart.recovered → the cart became an order: no cart message, and the thread says so. */
export async function prextyCartRecovered(db: any, companyId: string, body: any) {
  const externalId = cartExternalId(body?.cart?.id)
  if (!externalId) return { ok: true, handled: false, reason: 'Cart had no id' }
  const order = body?.order && typeof body.order === 'object' ? body.order : {}
  const orderRef = str(order.number || order.id, 80) || null

  const { data: cart } = await db.from('abandoned_carts').select('id, status, conversation_id')
    .eq('company_id', companyId).eq('external_id', externalId).maybeSingle()
  if (!cart) return { ok: true, handled: false, reason: 'No abandoned cart with that id' }
  if (cart.status !== 'abandoned') return { ok: true, handled: false, reason: `Cart is already ${cart.status}` }

  const { data: flipped } = await db.from('abandoned_carts')
    .update({ status: 'recovered', recovered_order_id: orderRef, updated_at: new Date().toISOString() })
    .eq('id', cart.id).eq('status', 'abandoned').select('id')
  if (!flipped?.length) return { ok: true, handled: false, reason: 'Cart is already recovered' }

  if (cart.conversation_id) {
    const total = amount(order.total)
    const line = `Abandoned cart recovered${orderRef ? ` — order #${orderRef} placed` : ''}${total != null ? ` ($${total.toFixed(2)})` : ''}`
    try {
      await db.from('messages').insert({
        conversation_id: cart.conversation_id, company_id: companyId, sender_type: 'system',
        content: `🛒→✅ ${line}`,
        metadata: { cart_recovered: true, cart_id: cart.id, prexty_order_id: str(order.id, 80) || null, order_number: orderRef },
      })
      await db.from('conversations').update({ cart_status: 'recovered', last_message: line, last_message_at: new Date().toISOString() })
        .eq('id', cart.conversation_id).eq('company_id', companyId)
    } catch {}
  }
  return { ok: true, handled: true, id: cart.id }
}

/** waitlist.join → the shopper is on the back-in-stock waitlist for that product. */
export async function prextyWaitlistJoin(db: any, companyId: string, body: any) {
  const p = body?.product && typeof body.product === 'object' ? body.product : {}
  const productId = posId(p.id)
  const variantId = posId(p.variant_id)
  const itemName = str(p.name)
  if (!productId || !itemName) return { ok: true, joined: false, error: 'Missing product' }
  const who = customerOf(body)
  const rawPhone = str(body?.customer?.mobile ?? body?.customer?.phone, 40)
  if (rawPhone && !who.phone) return { ok: true, joined: false, error: 'That mobile number doesn’t look right.' }
  if (!who.phone && !who.email) return { ok: true, joined: false, error: 'Enter a mobile number or email.' }

  // Someone Colvy already knows: attach them, so the text lands in their thread
  // and their STOP / block status is respected.
  let contactId: string | null = null
  let customerName = who.name
  try {
    let q = db.from('contacts').select('id, name').eq('company_id', companyId).limit(1)
    q = who.phone ? q.eq('phone_norm', phoneKey(who.phone)) : q.ilike('email', who.email!)
    const { data } = await q
    if (data?.[0]) { contactId = data[0].id; customerName = customerName || data[0].name || null }
  } catch {}

  const row: Record<string, any> = {
    company_id: companyId, contact_id: contactId,
    item_name: itemName, item_image: httpsUrl(p.image), item_url: httpsUrl(p.url),
    customer_name: customerName, phone: who.phone, email: who.email, source: 'website',
  }
  const ids = { prexty_product_id: productId, prexty_variant_id: variantId }
  let { data, error } = await db.from('stock_waitlist').insert({ ...row, ...ids }).select('id').maybeSingle()
  // Before V445 the ids have nowhere to go: keep the sign-up by name, so it
  // still shows on the Waitlists page and can be notified from there.
  if (error && /prexty_/.test(String(error.message || ''))) {
    ({ data, error } = await db.from('stock_waitlist').insert(row).select('id').maybeSingle())
  }
  const via = who.phone ? 'sms' : 'email'
  if (error) {
    if ((error as any).code === '23505') return { ok: true, joined: true, duplicate: true, via }
    if (isMissingTable(error)) return { ok: true, joined: false, error: 'Back-in-stock alerts aren’t set up in Colvy yet.' }
    return { ok: true, joined: false, error: 'Couldn’t add you just now. Please try again.' }
  }
  return { ok: true, joined: true, id: data?.id || null, via }
}

/** stock.back → tell everyone waiting on these products (when automatic alerts are on). */
export async function prextyStockBack(db: any, companyId: string, body: any): Promise<Record<string, any>> {
  const list = (Array.isArray(body?.items) ? body.items : []).slice(0, 200)
  const variantIds = Array.from(new Set(list.map((i: any) => posId(i?.variant_id)).filter(Boolean))) as number[]
  const productIds = Array.from(new Set(list.map((i: any) => posId(i?.product_id)).filter(Boolean))) as number[]
  if (!variantIds.length && !productIds.length) return { ok: true, handled: false, reason: 'No products' }
  const { data: co } = await db.from('companies').select('waitlist_settings').eq('id', companyId).maybeSingle()
  if (!resolveWaitlistSettings(co?.waitlist_settings).auto_notify) return { ok: true, handled: false, reason: 'Automatic back-in-stock messages are off' }
  const r: NotifyResult = await notifyWaitlist(db, { companyId, prextyVariantIds: variantIds, prextyProductIds: productIds, respectHours: true })
  return { ok: true, handled: true, ...r }
}
