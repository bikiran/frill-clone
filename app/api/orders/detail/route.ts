import { parsePrextyOrderRef, colvyOrderForUi } from '@/lib/prexty-order-ref'
import { orderDetail, posColumns } from '@/lib/prexty-pos'
import { requireCompanyAccess } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { resolveShopifyOrderRef, shopifyOrderForUi, ShopifyActionError } from '@/lib/shopify-order-actions'
import { readStoreJson } from '@/lib/store-response'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

/**
 * GET /api/orders/detail?companyId=&orderId=&integrationId=
 *
 * Returns a single order with its line items, fetched live from WooCommerce
 * (or Shopify, for a Shopify order reference).
 * The synced order rows frequently have an empty line_items array, so anything
 * that needs the actual items (the refund modal) reads them here instead.
 */
export async function GET(req: NextRequest) {
  try {
    const companyId = req.nextUrl.searchParams.get('companyId')
    const orderId = req.nextUrl.searchParams.get('orderId')
    const integrationId = req.nextUrl.searchParams.get('integrationId')
    const channel = req.nextUrl.searchParams.get('channel')
    if (!companyId || !orderId) {
      return NextResponse.json({ error: 'Missing companyId or orderId' }, { status: 400 })
    }

    const db = admin()
    // Workspace members only (customer details, orders and refunds).
    if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

    // Prexty's own sales and online orders (prexty-sale-/prexty-web-<id>, or
    // order-<id>): Colvy's copy, in the same shape (lib/prexty-order-ref).
    const own = parsePrextyOrderRef(orderId)?.id || /^order-([0-9a-f-]{36})$/i.exec(orderId)?.[1]
    if (own) {
      const { data: row } = await db.from('orders').select('*').eq('company_id', companyId).eq('id', own).maybeSingle()
      if (!row) return NextResponse.json({ error: 'This order is no longer in Colvy.' }, { status: 404 })
      const { data: items } = await db.from('order_items').select('*').eq('order_id', row.id).eq('company_id', companyId).limit(200)
      return NextResponse.json({ order: colvyOrderForUi(row, items || []) })
    }

    // Shopify orders come straight from Shopify (WooCommerce's shape).
    try {
      const shop = await resolveShopifyOrderRef(db, companyId, { orderId, channel })
      if (shop) return NextResponse.json({ order: await shopifyOrderForUi(db, shop) })
    } catch (e: any) {
      return NextResponse.json({ error: e.message }, { status: e instanceof ShopifyActionError ? e.status : 502 })
    }

    // Try the stored row first — but only trust it if it's actually complete:
    // it must have line items, each with a product image, and a shipping total.
    // Synced rows are often missing images and shipping, so those go live.
    const { data: stored } = await db.from('woocommerce_orders')
      .select('*').eq('company_id', companyId)
      .eq('woo_order_id', orderId).maybeSingle()
    const complete = (o: any) =>
      o && Array.isArray(o.line_items) && o.line_items.length > 0 &&
      o.shipping_total != null &&
      o.line_items.every((li: any) => li?.image?.src)
    // The saved copy carries the rest of the invoice in `detail` (V408).
    if (complete(stored) && stored.detail) {
      return NextResponse.json({ order: { ...stored, ...stored.detail } })
    }

    // Otherwise fetch live.
    let integ: any = null
    if (integrationId) {
      const r = await db.from('woocommerce_integrations').select('*').eq('id', integrationId).eq('company_id', companyId).maybeSingle()
      integ = r.data
    }
    if (!integ) {
      const r = await db.from('woocommerce_integrations').select('*')
        .eq('company_id', companyId).eq('is_active', true)
        .order('created_at', { ascending: true }).limit(1)
      integ = r.data?.[0] || null
    }
    if (!integ?.store_url) {
      return NextResponse.json({ order: stored || { order_id: orderId, line_items: [] } })
    }

    const auth = `Basic ${Buffer.from(`${integ.consumer_key}:${integ.consumer_secret}`).toString('base64')}`
    const res = await fetch(`${integ.store_url}/wp-json/wc/v3/orders/${orderId}`, {
      headers: { 'Authorization': auth, 'Content-Type': 'application/json' },
    })
    // A web page instead of data (security plugin, firewall…): show the stored copy.
    const order = await readStoreJson(res, { provider: 'woocommerce', store: integ.store_url }).catch(() => null)
    if (!res.ok || !order) {
      return NextResponse.json({ order: stored || { order_id: orderId, line_items: [] } })
    }

    // WooCommerce line items already carry image:{id,src}; keep it. Shipping
    // comes from shipping_lines (Flat Rate / Free shipping / Local pickup).
    const lineItems = order.line_items || []
    const shipLine = (order.shipping_lines || [])[0] || null
    const shippingMethod = shipLine?.method_title || null

    // Some order line items come back with an empty image (a variation, or a
    // product whose image just wasn't echoed onto the order) — that's why the
    // order card showed a blank thumbnail. Backfill those from the product
    // catalog so the card has a real image to load.
    const missing = lineItems.filter((li: any) => !li?.image?.src && li?.product_id)
    if (missing.length) {
      const ids = Array.from(new Set(missing.map((li: any) => li.product_id)))
      const imgById: Record<string, string> = {}
      await Promise.all(ids.map(async (pid: any) => {
        try {
          const pr = await fetch(`${integ.store_url}/wp-json/wc/v3/products/${pid}`, { headers: { Authorization: auth } })
          if (!pr.ok) return
          const p = await readStoreJson(pr, { provider: 'woocommerce', store: integ.store_url })
          const src = p?.images?.[0]?.src || p?.image?.src || null
          if (src) imgById[String(pid)] = src
        } catch { /* skip this product */ }
      }))
      for (const li of lineItems) {
        if (!li?.image?.src && imgById[String(li.product_id)]) li.image = { src: imgById[String(li.product_id)] }
      }
    }

    // Persist the enriched items + shipping (and refund state) so the next open
    // is instant and the panel reflects refunds without waiting on a live call.
    const refundedTotal = (order.refunds || []).reduce((s: number, r: any) => s + Math.abs(parseFloat(r.total || 0)), 0)
    try {
      const up = await db.from('woocommerce_orders')
        .update({ line_items: lineItems, shipping_total: order.shipping_total ?? null, status: order.status, total_refunded: refundedTotal, detail: orderDetail(order), ...posColumns(order) })
        .eq('company_id', companyId).eq('woo_order_id', order.id)
      if (up.error) await db.from('woocommerce_orders').update({ line_items: lineItems, shipping_total: order.shipping_total ?? null }).eq('company_id', companyId).eq('woo_order_id', order.id)
    } catch { /* cache only */ }

    return NextResponse.json({
      order: {
        order_id: order.id,
        order_number: order.number,
        line_items: lineItems,
        shipping_total: order.shipping_total,
        shipping_method: shippingMethod,
        shipping_tax: order.shipping_tax,
        discount_total: order.discount_total,
        total_tax: order.total_tax,
        total: order.total,
        total_refunded: (order.refunds || []).reduce((s: number, r: any) => s + Math.abs(parseFloat(r.total || 0)), 0),
        status: order.status,
        billing: order.billing,
        shipping: order.shipping,
        customer_note: order.customer_note,
        payment_method_title: order.payment_method_title,
        date_created: order.date_created,
        date_paid: order.date_paid,
        // Fees (surcharge), coupons, Prexty's own fields, and the rest.
        ...orderDetail(order),
        ...posColumns(order),
      },
    })
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}
