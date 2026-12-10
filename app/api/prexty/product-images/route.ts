import { requireCompanyAccess } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { prextyImagesBySku } from '@/lib/prexty-images'

export const dynamic = 'force-dynamic'

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
    { auth: { autoRefreshToken: false, persistSession: false } },
  )
}

/**
 * GET /api/prexty/product-images?companyId=&skus=A,B,C
 *
 * Prexty's product picture for each SKU, for order items whose pictures were
 * on the old WooCommerce site (lib/prexty-images). Answers
 * { connected, images: { sku: url } }; never the API key.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams
  const companyId = q.get('companyId')
  if (!companyId) return NextResponse.json({ error: 'Missing companyId' }, { status: 400 })
  const db = admin()
  if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

  const { data: integ } = await db.from('prexty_integrations')
    .select('company_id, api_key, base_url, is_active').eq('company_id', companyId).maybeSingle()
  if (!integ?.api_key || integ.is_active === false) return NextResponse.json({ connected: false, images: {} })

  const skus = String(q.get('skus') || '').split(',').map(s => s.trim()).filter(Boolean)
  const images = skus.length ? await prextyImagesBySku(integ, skus) : {}
  return NextResponse.json({ connected: true, images }, { headers: { 'Cache-Control': 'private, max-age=600' } })
}
