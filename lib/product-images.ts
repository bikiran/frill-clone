// A product photo for each SKU, from wherever the business has one (server
// only). Used by the Out of Stock List (components/OutOfStockModal), whose
// rows only carry the photo the order line had when it was flagged: often
// none, and for a business that has left WooCommerce one that no longer loads.
//
// Asked in order, each only for the SKUs still without a photo:
//   1. the business's own order lines (order_items) with that SKU, newest first;
//   2. its Shopify products (shopify_products: every variant's SKU);
//   3. its WooCommerce products (woocommerce_products);
//   4. Prexty, when connected (lib/prexty-images);
//   5. the live WooCommerce store, when one is connected.
// `broken` are photos that failed to load in the browser: never answered again.

import { prextyImagesBySku, isPlaceholderImage } from '@/lib/prexty-images'

export type ImageSources = {
  /** The live WooCommerce store's photos by SKU, or null when there's none. */
  woo?: (skus: string[]) => Promise<Record<string, string>> | null
  fetcher?: typeof fetch
}

const clean = (s: unknown) => String(s ?? '').trim().slice(0, 80)
// PostgREST filter values: no separators or wildcards.
const safe = (s: string) => s.replace(/[,()%*\\"]/g, '')

export async function productImagesForSkus(db: any, companyId: string, skus: unknown[], broken: unknown[] = [], sources: ImageSources = {}): Promise<Record<string, string>> {
  const want = Array.from(new Set(skus.map(clean).filter(Boolean))).slice(0, 60)
  const bad = new Set(broken.map(u => String(u ?? '').trim()).filter(Boolean))
  const out: Record<string, string> = {}
  const usable = (url: unknown): string | null => {
    const u = String(url ?? '').trim()
    return u && !bad.has(u) && !isPlaceholderImage(u) ? u : null
  }
  const left = () => want.filter(s => !out[s])
  const take = (sku: string, url: unknown) => { const u = usable(url); if (u && !out[sku]) out[sku] = u }

  // 1. The business's own order lines.
  if (left().length) {
    try {
      const { data } = await db.from('order_items').select('sku, image_url, created_at')
        .eq('company_id', companyId).in('sku', left()).not('image_url', 'is', null)
        .order('created_at', { ascending: false }).limit(500)
      for (const r of data || []) take(clean(r?.sku), r?.image_url)
    } catch {}
  }

  // 2. Shopify products: any variant's SKU.
  if (left().length) {
    try {
      const terms = left().map(safe).filter(Boolean)
      if (terms.length) {
        const { data } = await db.from('shopify_products').select('sku, skus, image')
          .eq('company_id', companyId).or(terms.map(s => `skus.ilike.%${s}%`).join(',')).limit(300)
        for (const sku of left()) {
          const hit = (data || []).find((p: any) => String(p?.skus || p?.sku || '').split(/\s+/).some(x => x.trim().toLowerCase() === sku.toLowerCase()))
          if (hit) take(sku, hit.image)
        }
      }
    } catch {}
  }

  // 3. WooCommerce products, as last synced.
  if (left().length) {
    try {
      const { data } = await db.from('woocommerce_products').select('sku, image').eq('company_id', companyId).in('sku', left()).limit(300)
      for (const r of data || []) take(clean(r?.sku), r?.image)
    } catch {}
  }

  // 4. Prexty.
  if (left().length) {
    try {
      const { data: integ } = await db.from('prexty_integrations').select('company_id, api_key, base_url, is_active').eq('company_id', companyId).maybeSingle()
      if (integ?.api_key && integ.is_active !== false) {
        const found = await prextyImagesBySku(integ, left(), { fetcher: sources.fetcher })
        for (const [sku, url] of Object.entries(found || {})) take(sku, url)
      }
    } catch {}
  }

  // 5. The live WooCommerce store.
  if (left().length && sources.woo) {
    try {
      const found = await sources.woo(left())
      for (const [sku, url] of Object.entries(found || {})) take(sku, url)
    } catch {}
  }

  return out
}
