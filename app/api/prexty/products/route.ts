import { requireCompanyAccess } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { prextyIntegration, searchPrexty, groupProducts, rankProducts, optionKey, productKey, optionName, rowImage, rowPrice, rowInStock, rowQty, prextyStoreIndex, rowStores, type PrextyRow } from '@/lib/prexty-catalogue'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
  { auth: { autoRefreshToken: false, persistSession: false } },
)

/**
 * GET /api/prexty/products?companyId=&q=
 *
 * The waitlist picker's products, live from Prexty (lib/prexty-catalogue):
 * Prexty's stock, prices and pictures, not a WooCommerce copy. Answers
 * { connected: false } without Prexty, and { connected: true, available: false }
 * when Prexty couldn't be asked, so the picker falls back to the other stores.
 * A product with several options lists them, each with its own stock.
 */
export async function GET(req: NextRequest) {
  const companyId = req.nextUrl.searchParams.get('companyId')
  const q = String(req.nextUrl.searchParams.get('q') || '').trim()
  if (!companyId) return NextResponse.json({ error: 'Missing companyId' }, { status: 400 })
  const db = admin()
  if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  const integ = await prextyIntegration(db, companyId)
  if (!integ) return NextResponse.json({ connected: false, products: [] })
  if (q.length < 2) return NextResponse.json({ connected: true, available: true, products: [] })

  const rows = await searchPrexty(integ, q)
  if (!rows) return NextResponse.json({ connected: true, available: false, products: [] })
  const index = await prextyStoreIndex(db, companyId, rows)
  const option = (r: PrextyRow) => ({
    id: optionKey(r), prexty_variant_id: r.id, sku: r.sku || null,
    // "Option: Large / Blue" reads as "Large / Blue" in the picker's size chips.
    attributes: `Option: ${optionName(r) || r.name}`,
    price: rowPrice(r), image: rowImage(r),
    stock_status: rowInStock(r) ? 'instock' : 'outofstock', stock_quantity: rowQty(r),
    stores: rowStores(r, index),
  })
  const products = rankProducts(groupProducts(rows), q, 8).map(p => {
    const one = p.options.length === 1 && !optionName(p.options[0]) ? p.options[0] : null
    const first = p.options[0]
    return {
      source: 'prexty',
      id: one ? optionKey(one) : productKey(p.productId),
      prexty_product_id: p.productId, prexty_variant_id: one ? one.id : null,
      name: p.name, sku: one?.sku || null,
      image: p.options.map(rowImage).find(Boolean) || null,
      permalink: first?.url || null,
      price: one ? rowPrice(one) : null,
      stock_status: p.options.some(rowInStock) ? 'instock' : 'outofstock',
      stock_quantity: one ? rowQty(one) : null,
      has_variations: !one,
      ...(one ? { stores: rowStores(one, index) } : { variations: p.options.map(option) }),
    }
  })
  return NextResponse.json({ connected: true, available: true, products })
}
