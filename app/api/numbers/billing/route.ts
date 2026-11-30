import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireCompanyAccess, requireCompanyAdmin } from '@/lib/company-access'
import { audit } from '@/lib/activity-logging'
import { colvyStripe } from '@/lib/tax-invoices'
import { numberBilling, setNumberCancel } from '@/lib/number-billing'

export const dynamic = 'force-dynamic'

// A business's numbers and what each costs (lib/number-billing), for
// Settings → Calls & SMS, and cancelling one.
//
// GET  ?companyId=…   { numbers: [{ phoneNumber, paid, included, cancelAtPeriodEnd, periodEnd, monthly }] }
//                     any member of the workspace
// POST { companyId, phoneNumber, action: 'cancel' | 'keep' }
//                     the owner or an admin. Cancelling takes effect at the
//                     end of the month it's paid for: the number works until
//                     then, and is released when it ends.
const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
)
const noStore = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const db = admin()
  const companyId = req.nextUrl.searchParams.get('companyId')
  if (!companyId) return NextResponse.json({ error: 'Missing companyId' }, { status: 400 })
  if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  try {
    const numbers = await numberBilling(db, await colvyStripe(), companyId)
    return NextResponse.json({ numbers }, { headers: noStore })
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Couldn’t read billing' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const db = admin()
  const body = await req.json().catch(() => ({}))
  const { companyId, phoneNumber, action } = body || {}
  if (!companyId || !phoneNumber || !['cancel', 'keep'].includes(action)) return NextResponse.json({ error: 'Missing companyId, phoneNumber or action' }, { status: 400 })
  const access = await requireCompanyAdmin(req, db, companyId)
  if (!access.ok) return NextResponse.json({ error: access.notAdmin ? 'Only the owner or an admin can cancel a number.' : 'Not authorized' }, { status: 403 })
  const r = await setNumberCancel(db, await colvyStripe(), { companyId, phoneNumber: String(phoneNumber), cancel: action === 'cancel' })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status })
  const when = r.billing?.periodEnd ? new Date(r.billing.periodEnd).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Australia/Sydney' }) : null
  try {
    await audit(req, db, companyId, action === 'cancel' ? 'phone_number_cancelled' : 'phone_number_kept',
      action === 'cancel' ? `Cancelled the number ${phoneNumber}${when ? `: it ends on ${when}` : ''}` : `Kept the number ${phoneNumber} (cancellation undone)`, { phone_number: phoneNumber })
  } catch {}
  return NextResponse.json({ ok: true, billing: r.billing })
}
