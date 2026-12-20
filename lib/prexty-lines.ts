// What a Prexty sale line is beyond its name, quantity and price, as Prexty
// sends it (core/app/Lib/Colvy/LineDetails.php) on online orders and register
// sales, and as its Sale Details screen shows it:
//
//   options         the variant's options, "Glass Thickness: 10mm · Glass Type: Low Iron"
//   unit            the unit it was sold in, "5 kg" (a pack: UoM)
//   original_price  the price per unit before a reduction
//   bundle          a bundle's parts as taken for this line: name, sku, options, qty
//
// (The pack's own SKU comes in the line's `sku`.) Kept on each order_items row's
// metadata: `variation` (options and unit, as Shopify's and WooCommerce's
// variations are kept, so the order panel and packing slip show it the same
// way), `unit`, `original_price` and `bundle`.

export type BundlePart = { name: string; sku: string | null; options: string | null; qty: number }
export type LineExtras = { variation: string | null; unit: string | null; original_price: number | null; bundle: BundlePart[] | null }

const str = (v: any, n = 200) => (v == null ? '' : String(v)).trim().slice(0, n)

export function prextyLineExtras(it: any): LineExtras {
  const options = str(it?.options, 300)
  const unit = str(it?.unit, 60)
  const variation = [options, unit ? `Unit: ${unit}` : ''].filter(Boolean).join(' · ') || null

  // Only a real reduction: more than the price paid, to the cent.
  const was = Number(it?.original_price)
  const paid = Number(it?.price)
  const original_price = Number.isFinite(was) && was > 0 && (!Number.isFinite(paid) || Math.round(was * 100) > Math.round(paid * 100))
    ? Math.round(was * 100) / 100 : null

  const parts: BundlePart[] = (Array.isArray(it?.bundle) ? it.bundle : []).slice(0, 50)
    .map((p: any) => ({ name: str(p?.name, 160) || 'Item', sku: str(p?.sku, 80) || null, options: str(p?.options, 200) || null, qty: Math.round((Number(p?.qty) || 0) * 1000) / 1000 }))
    .filter((p: BundlePart) => p.qty > 0)

  return { variation, unit: unit || null, original_price, bundle: parts.length ? parts : null }
}

/** A bundle's parts on one line: "2 × Filter (FLT1), 1 × Net · Colour: Blue". */
export function bundleSummary(parts: BundlePart[] | null | undefined): string {
  return (parts || []).map(p => {
    const q = Number.isInteger(p.qty) ? p.qty : Number(p.qty.toFixed(3))
    return `${q} × ${p.name}${p.sku ? ` (${p.sku})` : ''}${p.options ? ` · ${p.options}` : ''}`
  }).join(', ')
}

/** A line's bundle parts, from an order_items row (or anything with them in its metadata). */
export function bundleParts(item: any): BundlePart[] {
  const b = item?.bundle ?? item?.metadata?.bundle
  return Array.isArray(b) ? b.filter((p: any) => p && (Number(p.qty) || 0) > 0) : []
}

/** A line's price per unit before a reduction, or null. */
export function originalPrice(item: any): number | null {
  const v = Number(item?.original_price ?? item?.metadata?.original_price)
  return Number.isFinite(v) && v > 0 ? v : null
}
