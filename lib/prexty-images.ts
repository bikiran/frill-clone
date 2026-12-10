// Product pictures from Prexty, by SKU (server only). Orders that came through
// WooCommerce carry their product pictures as addresses on the WooCommerce
// site; once a business moves its website to Prexty's online store (Roxy
// Aquarium did), those addresses stop loading. Prexty has the same products,
// so the order cards and the Orders page show Prexty's picture for an item's
// SKU instead (GET /api/v1/products?sku=…, Prexty's external API, with the
// business's key).
//
// Looked up a few at a time and remembered for a while on this server, so a
// customer's order history costs Prexty one lookup per product, not per view.

const TTL_FOUND = 6 * 3600_000
const TTL_MISSING = 3600_000
const MAX_SKUS = 40
const AT_ONCE = 5

const remembered = new Map<string, { url: string | null; at: number }>()

/** Prexty's stand-in pictures: "no image", the sized placeholder, a colour swatch. Not a product photo. */
export function isPlaceholderImage(url: unknown): boolean {
  const s = String(url || '').trim()
  if (!s || !/^https?:\/\//i.test(s)) return true
  return /\/assets\/images\/default\.(png|jpe?g|svg|webp)(\?|$)/i.test(s) || /\/placeholder-image\//i.test(s)
}

const clean = (sku: unknown) => String(sku ?? '').trim().slice(0, 80)

/** The picture for one SKU in Prexty's answer: the product with exactly that SKU, else the only one. */
export function pickImage(body: any, sku: string): string | null {
  const page = body?.data?.products
  const rows: any[] = Array.isArray(page?.data) ? page.data : Array.isArray(page) ? page : []
  const exact = rows.find(r => String(r?.sku || '').trim().toLowerCase() === sku.toLowerCase())
  const row = exact || (rows.length === 1 ? rows[0] : null)
  const url = row?.image_url
  return isPlaceholderImage(url) ? null : String(url).trim()
}

/**
 * Prexty's picture for each SKU ({ sku: url }; a SKU Prexty has no picture for
 * is left out). Never throws: a lookup that fails is simply missing.
 */
export async function prextyImagesBySku(
  integ: { company_id: string; api_key: string; base_url?: string | null },
  skus: unknown[],
  opts: { fetcher?: typeof fetch; now?: number } = {},
): Promise<Record<string, string>> {
  const doFetch = opts.fetcher || fetch
  const now = opts.now ?? Date.now()
  const base = String(integ.base_url || 'https://prexty.com').replace(/\/+$/, '')
  const wanted = Array.from(new Set(skus.map(clean).filter(Boolean))).slice(0, MAX_SKUS)
  const out: Record<string, string> = {}
  const todo: string[] = []
  for (const sku of wanted) {
    const hit = remembered.get(`${integ.company_id}:${sku.toLowerCase()}`)
    if (hit && now - hit.at < (hit.url ? TTL_FOUND : TTL_MISSING)) { if (hit.url) out[sku] = hit.url }
    else todo.push(sku)
  }

  const lookUp = async (sku: string) => {
    try {
      const url = new URL(`${base}/api/v1/products`)
      url.searchParams.set('sku', sku)
      const res = await doFetch(url.toString(), { headers: { 'X-Prexty': integ.api_key, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
      if (!res.ok) return   // not remembered: tried again next time
      const found = pickImage(await res.json().catch(() => null), sku)
      remembered.set(`${integ.company_id}:${sku.toLowerCase()}`, { url: found, at: now })
      if (found) out[sku] = found
    } catch { /* missing this time */ }
  }
  for (let i = 0; i < todo.length; i += AT_ONCE) await Promise.all(todo.slice(i, i + AT_ONCE).map(lookUp))
  return out
}

/** For tests. */
export function forgetPrextyImages() { remembered.clear() }
