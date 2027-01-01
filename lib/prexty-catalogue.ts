// Prexty's products, live (server only). When a business has Prexty connected,
// Prexty is where its stock is kept: the till sells from it and the online
// store shows it. So Colvy reads products from Prexty first — the waitlist
// picker (app/api/prexty/products), the AI agents' and Colvy AI's stock checks
// (check_stock) and adding someone to a waitlist (lib/waitlist-add) — and only
// falls back to WooCommerce or Shopify when Prexty can't be asked.
//
// GET /api/v1/products on the business's Prexty (its external API, the key in
// prexty_integrations): search=, ids= (options), product_ids=, sku=. Each row is
// one option of a product, with its stock at each outlet.
//
// Keys Colvy hands around (waitlist picker, check_stock, add_to_waitlist):
//   prexty:<option id>      one option (a simple product has exactly one)
//   prexty:p<product id>    a product with several options (sizes…)

import { outletRouting, locationForOutlet } from '@/lib/prexty-outlets'
import { buildStoreIndex, storesFromLevels, withStoreStock, type StoreIndex, type StoreStock } from '@/lib/outlet-stock'
import { contextOutletId } from '@/lib/outlet-stock-server'
import { isPlaceholderImage } from '@/lib/prexty-images'

export type PrextyIntegration = { company_id: string; api_key: string; base_url?: string | null }

export type PrextyRow = {
  id: number                       // the option (product_details.id)
  product_id: number
  sku: string | null
  name: string
  variant?: string | null          // "Large / Blue"; empty for a single product
  price: number | string | null
  image_url?: string | null
  track_inventory?: boolean
  url?: string | null
  inventory?: { total_on_hand?: number; total_available?: number; outlets?: { outlet_id: number; name: string | null; on_hand: number; reserved: number; available: number }[] }
}

/** The business's Prexty connection, or null (not connected, switched off, no key). */
export async function prextyIntegration(db: any, companyId: string): Promise<PrextyIntegration | null> {
  try {
    const { data } = await db.from('prexty_integrations').select('company_id, api_key, base_url, is_active').eq('company_id', companyId).maybeSingle()
    return data?.api_key && data.is_active !== false ? { company_id: companyId, api_key: data.api_key, base_url: data.base_url || null } : null
  } catch { return null }
}

/** Ask Prexty. Null when it couldn't be asked (down, no API access on the plan…): fall back. */
async function ask(integ: PrextyIntegration, params: Record<string, string>, fetcher?: typeof fetch): Promise<PrextyRow[] | null> {
  try {
    const url = new URL(`${String(integ.base_url || 'https://prexty.com').replace(/\/+$/, '')}/api/v1/products`)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    const res = await (fetcher || fetch)(url.toString(), { headers: { 'X-Prexty': integ.api_key, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    const body: any = await res.json().catch(() => null)
    const page = body?.data?.products
    const rows = Array.isArray(page?.data) ? page.data : Array.isArray(page) ? page : null
    return rows ? rows.filter((r: any) => Number(r?.id) > 0) : null
  } catch { return null }
}

const ids = (list: (number | string)[]) => Array.from(new Set(list.map(Number).filter(n => Number.isSafeInteger(n) && n > 0))).slice(0, 100)

// Words only: "Discus – Large" searches "Discus Large" (Prexty matches every word, options' names included).
const searchWords = (q: string) => String(q || '').split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).join(' ').slice(0, 120)
// size: how many options Prexty sends back (one of its page sizes: 10, 20, 30, 50, 100).
export const searchPrexty = (integ: PrextyIntegration, q: string, fetcher?: typeof fetch, size: 30 | 50 | 100 = 30) =>
  searchWords(q) ? ask(integ, { search: searchWords(q), paginate: String(size) }, fetcher) : Promise.resolve([] as PrextyRow[])
// Only what was asked for: a Prexty from before these filters answers with every product.
const only = (rows: PrextyRow[] | null, keep: (r: PrextyRow) => boolean) => (rows ? rows.filter(keep) : null)
export const prextyByIds = async (integ: PrextyIntegration, list: (number | string)[], fetcher?: typeof fetch) =>
  ids(list).length ? only(await ask(integ, { ids: ids(list).join(','), paginate: '100' }, fetcher), r => ids(list).includes(Number(r.id))) : [] as PrextyRow[]
export const prextyByProduct = async (integ: PrextyIntegration, list: (number | string)[], fetcher?: typeof fetch) =>
  ids(list).length ? only(await ask(integ, { product_ids: ids(list).join(','), paginate: '100' }, fetcher), r => ids(list).includes(Number(r.product_id))) : [] as PrextyRow[]
export const prextyBySku = (integ: PrextyIntegration, sku: string, fetcher?: typeof fetch) =>
  ask(integ, { sku: String(sku).trim().slice(0, 80), paginate: '30' }, fetcher)

/**
 * Product names for the phone AI's word list (lib/phone-catalog): newest first, a page of 100 options at a time,
 * up to `maxPages`. Null when Prexty couldn't be asked, so the caller falls back to another store.
 */
export async function prextyNames(integ: PrextyIntegration, maxPages = 10, fetcher?: typeof fetch): Promise<string[] | null> {
  const page = async (n: number): Promise<{ rows: PrextyRow[]; last: number } | null> => {
    try {
      const url = new URL(`${String(integ.base_url || 'https://prexty.com').replace(/\/+$/, '')}/api/v1/products`)
      url.searchParams.set('paginate', '100'); url.searchParams.set('page', String(n))
      const res = await (fetcher || fetch)(url.toString(), { headers: { 'X-Prexty': integ.api_key, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
      if (!res.ok) return null
      const p: any = (await res.json().catch(() => null))?.data?.products
      const rows = Array.isArray(p?.data) ? p.data : Array.isArray(p) ? p : null
      return rows ? { rows, last: Number(p?.last_page) || 1 } : null
    } catch { return null }
  }
  const first = await page(1)
  if (!first) return null
  const more = await Promise.all(Array.from({ length: Math.max(0, Math.min(first.last, maxPages) - 1) }, (_, i) => page(i + 2).then(r => r?.rows || [])))
  const names = [...first.rows, ...more.flat()].map(r => String(r?.name || '').trim()).filter(Boolean)
  return names.length ? Array.from(new Set(names)) : null
}

/** "prexty:12" → { optionId: 12 }; "prexty:p4" → { productId: 4 }; anything else → null. */
export function parsePrextyKey(key: unknown): { optionId?: number; productId?: number } | null {
  const m = /^prexty[:#-](p)?(\d+)$/i.exec(String(key ?? '').trim())
  if (!m) return null
  const n = Number(m[2])
  if (!Number.isSafeInteger(n) || n <= 0) return null
  return m[1] ? { productId: n } : { optionId: n }
}
export const optionKey = (r: Pick<PrextyRow, 'id'>) => `prexty:${r.id}`
export const productKey = (productId: number) => `prexty:p${productId}`

export const optionName = (r: Pick<PrextyRow, 'variant'>) => String(r.variant || '').trim()
/** "Sakura Snakeskin Leopard Discus – Large", or the name alone for a single product. */
export const rowLabel = (r: Pick<PrextyRow, 'name' | 'variant'>) => optionName(r) ? `${r.name} – ${optionName(r)}` : String(r.name || '')
export const rowImage = (r: Pick<PrextyRow, 'image_url'>) => (isPlaceholderImage(r.image_url) ? null : String(r.image_url))
export const rowPrice = (r: Pick<PrextyRow, 'price'>): number | null => { const n = Number(r.price); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null }
/** Untracked products never run out; otherwise, any available at any outlet. */
export const rowInStock = (r: PrextyRow) => r.track_inventory === false || Number(r.inventory?.total_available || 0) > 0
export const rowQty = (r: PrextyRow): number | null => (r.track_inventory === false ? null : Math.max(0, Math.trunc(Number(r.inventory?.total_available || 0))))

/** A product and its options, in the order Prexty gave them. */
export type PrextyProduct = { productId: number; name: string; options: PrextyRow[] }
export function groupProducts(rows: PrextyRow[]): PrextyProduct[] {
  const by = new Map<number, PrextyProduct>()
  for (const r of rows) {
    const g = by.get(r.product_id) || { productId: r.product_id, name: String(r.name || ''), options: [] }
    g.options.push(r)
    by.set(r.product_id, g)
  }
  return Array.from(by.values())
}

/**
 * "Starts with what you typed" first, then every word, then any (as the other
 * catalogues rank). A product none of the words appear in is left out (a
 * Prexty from before search= answers with every product).
 */
export function rankProducts(products: PrextyProduct[], query: string, limit = 8): PrextyProduct[] {
  const ql = String(query || '').toLowerCase().trim()
  const terms = ql.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w))
  const score = (p: PrextyProduct) => {
    const name = p.name.toLowerCase()
    const text = [name, ...p.options.flatMap(o => [String(o.sku || ''), String(o.variant || '')])].join(' ').toLowerCase()
    if (p.options.some(o => String(o.sku || '').toLowerCase() === ql)) return 0
    if (name === ql) return 1
    if (name.startsWith(ql)) return 2
    if (name.includes(ql)) return 3
    const hit = terms.filter(t => text.includes(t)).length
    if (!hit) return null
    return hit === terms.length ? 5 : 6 + (terms.length - hit)
  }
  return products.map((p, i) => ({ p, s: score(p), i })).filter(x => x.s != null).sort((a, b) => ((a.s as number) - (b.s as number)) || (a.i - b.i)).slice(0, limit).map(x => x.p)
}

/**
 * Which stores stock is answered for: Prexty's outlets, matched to the
 * business's Colvy locations (lib/prexty-outlets). Null with fewer than two.
 */
export async function prextyStoreIndex(db: any, companyId: string, rows: PrextyRow[], reading?: ReturnType<typeof outletRouting>): Promise<StoreIndex | null> {
  try {
    const seen = new Map<string, string>()
    for (const r of rows) for (const o of r.inventory?.outlets || []) if (o?.outlet_id) seen.set(String(o.outlet_id), String(o.name || `Outlet ${o.outlet_id}`))
    if (seen.size < 2) return null
    const routing = await (reading || outletRouting(db, companyId))
    const mapping = Array.from(seen.entries()).map(([id, name]) => ({
      external_location_id: id, location_name: name,
      outlet_id: locationForOutlet(name, routing.locations, routing.map) || locationForOutlet(id, routing.locations, routing.map),
    }))
    return buildStoreIndex(mapping, routing.locations as any)
  } catch { return null }
}

/** One option's stock at each store, or null (untracked, or per-store answers are off). */
export function rowStores(r: PrextyRow, index: StoreIndex | null): StoreStock[] | null {
  if (!index || r.track_inventory === false) return null
  return storesFromLevels((r.inventory?.outlets || []).map(o => ({ locationId: String(o.outlet_id), locationName: String(o.name || ''), available: Number(o.available) })), index)
}

// ── check_stock (the AI agents and Colvy AI) ─────────────────────────────────

type StockCtx = { companyId: string; conversationId?: string | null; contactId?: string | null; dialledNumber?: string | null; outletId?: string | null }

/** Every store's units across a product's options (null when any option's are unknown). */
function sumStores(list: (StoreStock[] | null)[]): StoreStock[] | null {
  if (!list.length || list.some(s => !s)) return null
  const by = new Map<string, number>()
  for (const s of list as StoreStock[][]) for (const x of s) by.set(x.store, (by.get(x.store) || 0) + x.available)
  return Array.from(by.entries()).map(([store, available]) => ({ store, available }))
}

/**
 * check_stock from Prexty, in the shape the WooCommerce and Shopify lookups
 * return: each product with its productId (what add_to_waitlist takes), stock,
 * price and link, its options when it has several, and the stock at each
 * store. Null when Prexty couldn't be asked: the caller falls back.
 */
export async function prextyCheckStock(db: any, ctx: StockCtx, integ: PrextyIntegration, query: string, opts: { asked?: string | null; money: (n: any) => string; fetcher?: typeof fetch }): Promise<any | null> {
  // The stores, and which one this customer is with, are read while Prexty is
  // asked: someone may be waiting on the phone for the answer.
  const reading = outletRouting(db, ctx.companyId)
  const theirStore = contextOutletId(db, ctx.companyId, ctx).catch(() => null)
  reading.catch(() => {})
  const rows = await searchPrexty(integ, query, opts.fetcher)
  if (!rows) return null
  const top = rankProducts(groupProducts(rows), query, 8)
  if (!top.length) return { products: [] }
  const price = (r: PrextyRow) => { const n = rowPrice(r); return n == null ? null : opts.money(n) }
  const status = (inStock: boolean) => (inStock ? 'instock' : 'outofstock')
  const index = await prextyStoreIndex(db, ctx.companyId, rows, reading)
  const byProduct: Record<string, StoreStock[] | null> = {}
  const byOption: Record<string, StoreStock[] | null> = {}
  const products = top.map(p => {
    const one = p.options.length === 1 && !optionName(p.options[0]) ? p.options[0] : null
    const link = p.options.find(o => o.url)?.url || null
    if (one) {
      byProduct[optionKey(one)] = rowStores(one, index)
      return { productId: optionKey(one), name: p.name, sku: one.sku || null, stockStatus: status(rowInStock(one)), stockQty: rowQty(one), price: price(one), hasVariations: false, link }
    }
    for (const o of p.options) byOption[optionKey(o)] = rowStores(o, index)
    byProduct[productKey(p.productId)] = sumStores(p.options.map(o => byOption[optionKey(o)]))
    return {
      productId: productKey(p.productId), name: p.name, sku: null,
      stockStatus: status(p.options.some(rowInStock)), stockQty: null, price: null, hasVariations: true, link,
      note: 'Has sizes/options: stock is per option. Use the productId of the option the customer wants.',
      options: p.options.slice(0, 15).map(o => ({ productId: optionKey(o), option: optionName(o) || o.name, stockStatus: status(rowInStock(o)), stockQty: rowQty(o), price: price(o) })),
    }
  })
  return withStoreStock({ products }, { byProduct, byOption }, { index, asked: opts.asked, contextOutletId: await theirStore })
}

// ── The store pickers (/api/orders/products?prefer=prexty) ──────────────────

/**
 * An option in the shape a WooCommerce variation has in the pickers (checklist
 * "Add products", the phone's waitlist sizes): its own price, stock, picture
 * and, where set up, stock at each store. "Option: Large / Blue" reads as
 * "Large / Blue" where the pickers show a size.
 */
export function pickerOption(r: PrextyRow, index: StoreIndex | null) {
  const price = rowPrice(r)
  return {
    id: optionKey(r), source: 'prexty' as const, prexty_product_id: r.product_id, prexty_variant_id: r.id,
    sku: r.sku || null, attributes: `Option: ${optionName(r) || r.name}`,
    price, regular_price: price, sale_price: null, on_sale: false,
    image: rowImage(r),
    stock_status: rowInStock(r) ? 'instock' : 'outofstock', stock_quantity: rowQty(r), manage_stock: r.track_inventory !== false,
    stores: rowStores(r, index),
  }
}

/**
 * Prexty's products in the shape every picker already reads from WooCommerce
 * (id, name, sku, type, price, stock_status, stock_quantity, manage_stock,
 * image, permalink, has_variations…), plus Prexty's ids. A product with
 * several options is "variable": its price is the lowest option's, its options
 * come with it (and from ?productId=prexty:p<id>), and its stores add theirs up.
 *
 * flat: each option on its own row instead ("Discus – Large"), for pickers
 * that send one item's price and stock to a customer (the inbox and the phone's
 * product search).
 */
export function pickerProducts(rows: PrextyRow[], query: string, index: StoreIndex | null, opts: { limit?: number; flat?: boolean } = {}) {
  const top = rankProducts(groupProducts(rows), query, opts.limit ?? 20)
  const base = { short_description: '', variation_ids: [] as number[] }
  if (opts.flat) {
    return top.flatMap(p => {
      const link = p.options.find(o => o.url)?.url || null
      return p.options.map(o => {
        const { attributes: _a, ...one } = pickerOption(o, index)
        return { ...base, ...one, name: rowLabel({ name: p.name, variant: o.variant }), type: 'simple', has_variations: false, permalink: o.url || link }
      })
    }).slice(0, 40)
  }
  return top.map(p => {
    const one = p.options.length === 1 && !optionName(p.options[0]) ? p.options[0] : null
    const link = p.options.find(o => o.url)?.url || null
    const image = p.options.map(rowImage).find(Boolean) || null
    if (one) {
      const { attributes: _a, ...o } = pickerOption(one, index)
      return { ...base, ...o, name: p.name, type: 'simple', has_variations: false, image: o.image || image, permalink: one.url || link }
    }
    const options = p.options.map(o => pickerOption(o, index))
    const prices = options.map(o => o.price).filter((n): n is number => n != null)
    const from = prices.length ? Math.min(...prices) : null
    return {
      ...base, id: productKey(p.productId), source: 'prexty' as const, prexty_product_id: p.productId, prexty_variant_id: null,
      name: p.name, sku: null, type: 'variable', has_variations: true,
      price: from, regular_price: from, sale_price: null, on_sale: false,
      image, permalink: link,
      stock_status: options.some(o => o.stock_status === 'instock') ? 'instock' : 'outofstock', stock_quantity: null, manage_stock: false,
      stores: sumStores(options.map(o => o.stores)),
      variations: options,
    }
  })
}
