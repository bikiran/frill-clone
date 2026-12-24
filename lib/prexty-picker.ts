// The store pickers' products from Prexty (server only). With Prexty connected,
// Prexty is where the business's products and stock live, so the pickers that
// only show or send products ask for it with ?prefer=prexty on
// /api/orders/products: the checklist's "Add products", the inbox's product
// search, email and campaign product blocks, listings, and on the phone the
// checklist, product search and waitlist. Their answer keeps the shape those
// pickers read from WooCommerce (lib/prexty-catalogue pickerProducts).
//
// Create Order and Edit Order don't ask: their orders are made in WooCommerce
// or Shopify, with that store's product ids.

import { prextyIntegration, searchPrexty, prextyByIds, prextyByProduct, parsePrextyKey, prextyStoreIndex, pickerProducts, pickerOption } from '@/lib/prexty-catalogue'

type Ask = { prefer: boolean; flat?: boolean; q?: string | null; productId?: string | null; catalog?: boolean; stores?: boolean }

/**
 * The answer from Prexty, or null when the usual store should answer: not
 * asked for, Prexty not connected, or Prexty couldn't be asked (it's down, or
 * the plan has no API access). A Prexty product's options (?productId=prexty:p12)
 * are only Prexty's to give, so those answer even when not asked for: empty
 * when Prexty can't be reached.
 */
export async function prextyAnswer(db: any, companyId: string, ask: Ask, fetcher?: typeof fetch): Promise<Record<string, any> | null> {
  const key = ask.productId ? parsePrextyKey(ask.productId) : null
  if (!key && !ask.prefer) return null
  const integ = await prextyIntegration(db, companyId)
  if (!integ) return key ? { variations: [] } : null

  if (key) {
    const rows = key.productId ? await prextyByProduct(integ, [key.productId], fetcher) : await prextyByIds(integ, [key.optionId!], fetcher)
    if (!rows) return { variations: [] }
    const index = ask.stores ? await prextyStoreIndex(db, companyId, rows) : null
    return { variations: rows.map(r => pickerOption(r, index)), source: 'prexty' }
  }

  // The whole catalogue can't come down for searching on the device: an empty
  // one tells the picker to search live, which answers with Prexty's stock now.
  if (ask.catalog) return { products: [], source: 'prexty' }
  const q = String(ask.q || '').trim()
  if (q.length < 2) return { products: [], source: 'prexty' }

  const rows = await searchPrexty(integ, q, fetcher, 50)
  if (!rows) return null
  const index = ask.stores ? await prextyStoreIndex(db, companyId, rows) : null
  return { products: pickerProducts(rows, q, index, { flat: ask.flat }), source: 'prexty' }
}
