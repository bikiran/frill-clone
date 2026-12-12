import { requireCompanyAccess } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { relinkWaitlistToPrexty } from '@/lib/prexty-relink'
import { audit } from '@/lib/activity-logging'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
  { auth: { autoRefreshToken: false, persistSession: false } },
)

/**
 * POST /api/prexty/relink-waitlist { companyId }
 *
 * Links customers waiting on the old store's products to the same products in
 * Prexty (lib/prexty-relink), so Prexty's restocks text them. Answers
 * { ok, linked, unmatched: [{ id, item }], remaining }. Nobody is messaged.
 */
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}))
  const companyId = String(b?.companyId || '')
  if (!companyId) return NextResponse.json({ error: 'Missing companyId' }, { status: 400 })
  const db = admin()
  if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  const r = await relinkWaitlistToPrexty(db, companyId)
  if (!r.ok) return NextResponse.json(r, { status: 400 })
  if (r.linked) { try { await audit(req, db, companyId, 'settings_updated', `Linked ${r.linked} waiting customer${r.linked === 1 ? '' : 's'} to Prexty products`) } catch {} }
  return NextResponse.json(r)
}
