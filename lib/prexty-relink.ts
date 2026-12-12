// Link waiting customers to Prexty products (server only). A business that
// moves from WooCommerce (or Shopify) to Prexty has customers waiting on
// products of the old store. Prexty's restocks find waiting customers by
// Prexty product (lib/prexty-store stock.back → lib/waitlist), so until they're
// linked those customers only hear when someone presses Notify now.
//
// For each waiting entry not linked to Prexty yet: the old product's SKU
// (WooCommerce's synced catalogue), looked up in Prexty; failing that, the
// item's name, when it is exactly one Prexty product's (or option's) name.
// The entry keeps everything else; its picture and link become Prexty's.

import { normName } from '@/lib/waitlist-add'
import { prextyIntegration, prextyBySku, searchPrexty, groupProducts, rowLabel, rowImage, type PrextyIntegration, type PrextyRow } from '@/lib/prexty-catalogue'

export type RelinkResult = { ok: true; linked: number; unmatched: { id: string; item: string }[]; remaining: number } | { ok: false; error: string }

const PER_RUN = 150
const AT_ONCE = 4

/** The option an entry means among rows of one SKU or search: its own option, else the product (any option). */
export function pickFor(rows: PrextyRow[], item: string): { productId: number; variantId: number | null; row: PrextyRow } | null {
  if (!rows.length) return null
  const want = normName(item)
  const byLabel = rows.filter(r => normName(rowLabel(r)) === want)
  if (byLabel.length === 1) return { productId: byLabel[0].product_id, variantId: byLabel[0].id, row: byLabel[0] }
  const products = groupProducts(rows)
  if (products.length !== 1) return null
  const p = products[0]
  return p.options.length === 1 ? { productId: p.productId, variantId: p.options[0].id, row: p.options[0] } : { productId: p.productId, variantId: null, row: p.options[0] }
}

export async function relinkWaitlistToPrexty(db: any, companyId: string, opts: { integ?: PrextyIntegration; fetcher?: typeof fetch } = {}): Promise<RelinkResult> {
  const integ = opts.integ || await prextyIntegration(db, companyId)
  if (!integ) return { ok: false, error: 'Prexty isn’t connected.' }
  const { data: entries, error } = await db.from('stock_waitlist')
    .select('id, item_name, woo_product_id, shopify_product_id, prexty_product_id')
    .eq('company_id', companyId).in('status', ['waiting', 'queued']).is('prexty_product_id', null)
    .order('created_at', { ascending: true }).limit(1000)
  if (error) return { ok: false, error: /prexty_/.test(String(error.message || '')) ? 'Waitlists need a database update first (COLVY_V445).' : error.message }
  const todo = (entries || []).slice(0, PER_RUN)

  // The old products' SKUs, from WooCommerce's synced catalogue.
  const wooIds = Array.from(new Set(todo.map((e: any) => Number(e.woo_product_id)).filter((n: number) => n > 0)))
  const skuOf = new Map<number, string>()
  for (let i = 0; i < wooIds.length; i += 200) {
    const { data } = await db.from('woocommerce_products').select('woo_product_id, sku').eq('company_id', companyId).in('woo_product_id', wooIds.slice(i, i + 200))
    for (const p of data || []) if (p?.sku) skuOf.set(Number(p.woo_product_id), String(p.sku))
  }

  const lookups = new Map<string, Promise<PrextyRow[] | null>>()
  const once = (k: string, f: () => Promise<PrextyRow[] | null>) => { if (!lookups.has(k)) lookups.set(k, f()); return lookups.get(k)! }
  let linked = 0
  const unmatched: { id: string; item: string }[] = []

  const one = async (e: any) => {
    const item = String(e.item_name || '')
    let hit: ReturnType<typeof pickFor> = null
    const sku = e.woo_product_id ? skuOf.get(Number(e.woo_product_id)) : null
    if (sku) hit = pickFor((await once(`sku:${sku}`, () => prextyBySku(integ, sku, opts.fetcher))) || [], item)
    if (!hit && item.trim()) {
      const rows = (await once(`q:${normName(item)}`, () => searchPrexty(integ, item, opts.fetcher))) || []
      // By name only when it is exactly one product's (or option's) name.
      const exact = rows.filter(r => normName(r.name) === normName(item) || normName(rowLabel(r)) === normName(item))
      hit = pickFor(exact, item)
    }
    if (!hit) { unmatched.push({ id: e.id, item }); return }
    const img = rowImage(hit.row)
    const { error: err } = await db.from('stock_waitlist').update({
      prexty_product_id: hit.productId, prexty_variant_id: hit.variantId,
      ...(img ? { item_image: img } : {}), ...(hit.row.url ? { item_url: hit.row.url } : {}),
    }).eq('id', e.id).eq('company_id', companyId).is('prexty_product_id', null)
    if (err) unmatched.push({ id: e.id, item })
    else linked++
  }
  for (let i = 0; i < todo.length; i += AT_ONCE) await Promise.all(todo.slice(i, i + AT_ONCE).map(one))
  return { ok: true, linked, unmatched, remaining: Math.max(0, (entries || []).length - todo.length) }
}
