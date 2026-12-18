import { requireCompanyAccess } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { WooCommerceService } from '@/lib/woocommerce-service'
import { productImagesForSkus } from '@/lib/product-images'

export const dynamic = 'force-dynamic'

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

async function wooFor(companyId: string) {
  const db = admin()
  const { data } = await db.from('woocommerce_integrations').select('*')
    .eq('company_id', companyId).eq('is_active', true).order('created_at', { ascending: true }).limit(1)
  const integ = data?.[0]
  if (!integ?.store_url) return null
  return new WooCommerceService({ companyId, storeUrl: integ.store_url, consumerKey: integ.consumer_key, consumerSecret: integ.consumer_secret } as any)
}

// POST { companyId, skus: string[], broken?: string[] } → { images: { [sku]: url } }
// A product photo for each SKU from wherever the business has one: its order
// lines, its Shopify and WooCommerce products, Prexty, the live WooCommerce
// store (lib/product-images). `broken`: photos that didn't load, never given
// again. Used to fill the Out of Stock List's thumbnails.
export async function POST(req: NextRequest) {
  try {
    const { companyId, skus, broken } = await req.json()
    if (!companyId || !Array.isArray(skus) || skus.length === 0) return NextResponse.json({ images: {} })
    const db = admin()
    if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
    const images = await productImagesForSkus(db, companyId, skus, Array.isArray(broken) ? broken : [], {
      woo: async (want) => { const woo = await wooFor(companyId); return woo ? woo.imagesForSkus(want) : {} },
    })
    return NextResponse.json({ images })
  } catch (err: any) {
    return NextResponse.json({ error: err.message, images: {} }, { status: 500 })
  }
}
