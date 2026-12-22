import { prextyOrderRef } from '@/lib/prexty-order-ref'
import { requireCompanyAccess } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { decodeEntities } from '@/lib/html-entities'
import { queryShape } from '@/lib/order-search-query'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

/**
 * GET /api/orders/search?companyId=&q=
 *
 * Searches synced orders by order or sale number, customer name/email/phone,
 * or an item name. Used by the "Link to an order" picker on tasks. Reads
 * Colvy's own tables, never a store:
 *   - woocommerce_orders: WooCommerce orders, and the in-store Prexty sales
 *     Prexty copied into WooCommerce before it sent them to Colvy (R49966);
 *   - orders: Shopify orders (sales_channel 'shopify'), and Prexty's own
 *     register sales ('pos' from Prexty: OAK1094) and online orders
 *     ('prexty': WEB-00030);
 *   - order_items: item names, for every store at once.
 * Each result says where it came from (`source`: woocommerce | prexty |
 * shopify, and `kind` for Prexty's own: in_store | online). Ids:
 * "shopify-<id>", "prexty-sale-<id>" / "prexty-web-<id>" (lib/prexty-order-ref),
 * "prexty-<number>" for an older copied sale, a WooCommerce order number.
 *
 * Fast: every lookup runs at once (one round of queries, then the answer),
 * each a narrow filter rather than a scan; item names come through
 * order_items' trigram index, and each order's own items with it (one join).
 * COLVY_V447 adds the same kind of index for order numbers and names.
 */
export async function GET(req: NextRequest) {
  try {
    const companyId = req.nextUrl.searchParams.get('companyId')
    const s = queryShape(req.nextUrl.searchParams.get('q') || '')
    if (!companyId || s.q.length < 2) return NextResponse.json({ orders: [] })

    const db = admin()
    // Workspace members only (customer details, orders and refunds).
    if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

    const like = `%${s.term}%`
    // A lookup that fails (an older schema without a column, a hiccup) just finds nothing.
    const safe = async (run: () => any): Promise<any[]> => {
      try { const { data, error } = await run(); return error ? [] : (data || []) } catch { return [] }
    }
    const newest = (qb: any) => qb.order('order_date', { ascending: false })
    const woo = () => db.from('woocommerce_orders').select('*').eq('company_id', companyId)
    // Shopify and Prexty's own, with each order's item names (one join).
    const ORDER_COLS = 'id, order_number, sales_channel, pos_source, pos_sale_id, external_order_id, customer_name, customer_email, customer_phone, total, status, payment_status, order_date, metadata, order_items(product_name)'
    const own = () => db.from('orders').select(ORDER_COLS).eq('company_id', companyId).in('sales_channel', ['shopify', 'prexty', 'pos'])

    // Item names, once for every store: the orders whose lines match, fetched
    // with the lines in one call (order_items.order_id → orders). A line that
    // comes back without its order (the join unavailable) is fetched after.
    const itemOrders = (async () => {
      if (!s.hasLetters || s.term.length < 3) return [] as any[]
      let lines: any[] = []
      try {
        const { data, error } = await db.from('order_items').select(`order_id, orders(${ORDER_COLS})`).eq('company_id', companyId).ilike('product_name', like).limit(150)
        lines = error ? await safe(() => db.from('order_items').select('order_id').eq('company_id', companyId).ilike('product_name', like).limit(150)) : (data || [])
      } catch { return [] as any[] }
      const found = new Map<string, any>()
      const missing: string[] = []
      for (const l of lines) {
        const o = Array.isArray(l?.orders) ? l.orders[0] : l?.orders
        if (o?.id) found.set(o.id, o)
        else if (l?.order_id && !missing.includes(l.order_id)) missing.push(l.order_id)
      }
      const rest = missing.filter(id => !found.has(id)).slice(0, 60)
      if (rest.length) for (const o of await safe(() => db.from('orders').select(ORDER_COLS).eq('company_id', companyId).in('id', rest).limit(60))) found.set(o.id, o)
      return [...found.values()].slice(0, 60)
    })()

    const asNum = s.numericOnly ? parseInt(s.digits, 10) : NaN
    const [wooRows, ownRows, matchedByItem] = await Promise.all([
      // ── WooCommerce
      Promise.all([
        Number.isFinite(asNum) ? safe(() => woo().eq('woo_order_id', asNum).limit(10)) : [],
        // A copied Prexty sale's number (R49966, or its digits).
        /\d{2,}/.test(s.q) ? safe(() => newest(woo().ilike('pos_sale_id', like)).limit(15)) : [],
        !s.numericOnly ? safe(() => newest(woo().ilike('customer_email', like)).limit(20)) : [],
        s.phoneLike && s.digits.length >= 4 ? safe(() => newest(woo().ilike('billing_phone_norm', `%${s.digits.slice(-9)}%`)).limit(20)) : [],
        // A name, in the billing details (no scan of recent orders).
        s.hasLetters ? safe(() => newest(woo().or([
          `billing->>first_name.ilike.${like}`, `billing->>last_name.ilike.${like}`,
          ...(s.nameParts ? [`and(billing->>first_name.ilike.%${s.nameParts[0]}%,billing->>last_name.ilike.%${s.nameParts[1]}%)`] : []),
        ].join(','))).limit(20)) : [],
        // An item name: WooCommerce orders are on the Orders board too, with their lines.
        itemOrders.then(rows => {
          const ids = rows.filter((o: any) => o.sales_channel === 'woocommerce' && o.external_order_id).map((o: any) => parseInt(o.external_order_id, 10)).filter(Number.isFinite)
          return ids.length ? safe(() => woo().in('woo_order_id', ids).limit(30)) : []
        }),
      ]).then(sets => sets.flat()),
      // ── Shopify and Prexty's own
      Promise.all([
        s.digits.length >= 1 || s.hasLetters ? safe(() => newest(own().ilike('order_number', s.numericOnly ? `%${s.digits}%` : like)).limit(15)) : [],
        s.hasLetters ? safe(() => newest(own().or(`customer_name.ilike.${like},customer_email.ilike.${like}`)).limit(20)) : [],
        s.phoneLike && s.digits.length >= 4 ? safe(() => newest(own().ilike('customer_phone_norm', `%${s.digits.slice(-9)}%`)).limit(15)) : [],
      ]).then(sets => sets.flat()),
      itemOrders,
    ])

    const orders: any[] = []

    // Shopify and Prexty's own (and item matches from them).
    const seenOwn = new Set<string>()
    const prextyNumbers = new Set<string>()
    for (const o of [...ownRows, ...matchedByItem]) {
      if (!o?.id || seenOwn.has(o.id)) continue
      const isShopify = o.sales_channel === 'shopify'
      const isPrexty = o.sales_channel === 'prexty' || (o.sales_channel === 'pos' && o.pos_source === 'prexty')
      if (!isShopify && !isPrexty) continue
      seenOwn.add(o.id)
      const items = (Array.isArray(o.order_items) ? o.order_items : []).map((l: any) => decodeEntities(l?.product_name || '')).filter(Boolean).slice(0, 4)
      if (isShopify) {
        orders.push({
          order_id: `shopify-${o.external_order_id || o.id}`,
          order_number: String(o.order_number || o.external_order_id || ''),
          source: 'shopify',
          customer: o.customer_name || o.customer_email || 'Customer',
          email: o.customer_email || null, phone: o.customer_phone || null,
          total: Number(o.total) || 0, status: o.payment_status || o.status || null, date: o.order_date, items,
        })
        continue
      }
      const inStore = o.sales_channel === 'pos'
      const number = String(o.pos_sale_id || o.order_number || '')
      prextyNumbers.add(number.toLowerCase())
      orders.push({
        order_id: prextyOrderRef(o),
        order_number: number,
        source: 'prexty',
        kind: inStore ? 'in_store' : 'online',
        outlet: inStore ? (o.metadata?.prexty?.outlet || null) : null,
        customer: o.customer_name || o.customer_email || (inStore ? 'Walk-in' : 'Customer'),
        email: o.customer_email || null, phone: o.customer_phone || null,
        total: Number(o.total) || 0, status: o.payment_status || o.status || null, date: o.order_date, items,
      })
    }

    // WooCommerce (and its copies of older Prexty sales).
    const seenWoo = new Set<string>()
    for (const o of wooRows) {
      const id = String(o?.woo_order_id || o?.id || '')
      if (!id || seenWoo.has(id)) continue
      seenWoo.add(id)
      const b = o.billing || {}
      const prexty = o.pos_source === 'prexty'
      const number = prexty && o.pos_sale_id ? String(o.pos_sale_id) : id
      // The same sale as Prexty's own copy above: shown once, as that.
      if (prexty && prextyNumbers.has(number.toLowerCase())) continue
      orders.push({
        order_id: prexty ? `prexty-${id}` : id,
        order_number: number,
        source: prexty ? 'prexty' : 'woocommerce',
        store_number: prexty ? id : null,
        outlet: prexty ? (o.pos_outlet || null) : null,
        customer: `${b.first_name || ''} ${b.last_name || ''}`.trim() || o.customer_email || 'Customer',
        email: o.customer_email || b.email || null,
        phone: b.phone || null,
        total: Number(o.total) || 0,
        status: o.status,
        date: o.order_date,
        items: Array.isArray(o.line_items) ? o.line_items.map((li: any) => decodeEntities(li.name)).filter(Boolean).slice(0, 4) : [],
      })
    }

    // An exact order or sale number first, then newest first.
    const ql = s.q.toLowerCase().replace(/^#/, '')
    const exact = (o: any) => {
      const n = String(o.order_number || '').toLowerCase()
      return n && (n === ql || (s.numericOnly && n.replace(/\D/g, '') === s.digits)) ? 0 : 1
    }
    orders.sort((a, b) => exact(a) - exact(b) || String(b.date || '').localeCompare(String(a.date || '')))

    return NextResponse.json({ orders: orders.slice(0, 30) })
  } catch (e: any) {
    return NextResponse.json({ error: e.message, orders: [] }, { status: 500 })
  }
}
