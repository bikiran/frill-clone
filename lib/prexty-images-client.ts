'use client'

// Order item pictures from Prexty, by SKU (lib/prexty-images): asked once per
// SKU in this tab, and the answer reused by the contact panel and the Orders
// page. A business without Prexty connected is asked once, then never again.

import { authFetch } from '@/lib/auth-fetch'

const known = new Map<string, string | null>()      // companyId:sku → url (null: none)
const notConnected = new Set<string>()

/** Prexty's picture for each SKU it has one for ({ sku: url }). */
export async function prextyImages(companyId: string | null | undefined, skus: unknown[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  if (!companyId || notConnected.has(companyId)) return out
  const all = Array.from(new Set(skus.map(s => String(s ?? '').trim()).filter(Boolean)))
  const ask = all.filter(s => !known.has(`${companyId}:${s}`)).slice(0, 40)
  if (ask.length) {
    try {
      const res = await authFetch(`/api/prexty/product-images?companyId=${encodeURIComponent(companyId)}&skus=${encodeURIComponent(ask.join(','))}`)
      const d = await res.json().catch(() => ({}))
      if (res.ok && d?.connected === false) { notConnected.add(companyId); return out }
      if (res.ok) for (const s of ask) known.set(`${companyId}:${s}`, d?.images?.[s] || null)
    } catch { /* shown without; asked again next time */ }
  }
  for (const s of all) { const u = known.get(`${companyId}:${s}`); if (u) out[s] = u }
  return out
}
