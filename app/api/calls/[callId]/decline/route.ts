import { requireCompanyAccess } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { declineToAi } from '@/lib/declined-call'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

/**
 * POST /api/calls/:callId/decline — someone pressed Decline on a ringing call.
 *
 * Their own phone stops through Twilio's SDK, as before. This is only for the
 * owner's "Answer declined calls straight away" setting (lib/declined-call):
 * with it on, everyone else's phone stops too and the AI takes the call. The
 * website and the phone app send it for a press of Decline, never when they
 * turn a second call away by themselves.
 *
 * Answers { ok, ai }: whether the AI is taking the call.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ callId: string }> }) {
  try {
    const { callId } = await ctx.params
    if (!/^[0-9a-f-]{36}$/i.test(callId)) return NextResponse.json({ error: 'Call not found' }, { status: 404 })
    const db = admin()
    const { data: call } = await db.from('calls').select('*').eq('id', callId).maybeSingle()
    // The same answer for a call that isn't there and one that isn't theirs.
    const access = call ? await requireCompanyAccess(req, db, call.company_id) : { ok: false, userId: undefined }
    if (!call || !access.ok || !access.userId) return NextResponse.json({ error: 'Call not found' }, { status: 404 })
    return NextResponse.json({ ok: true, ...(await declineToAi(db, call, access.userId)) })
  } catch (e) {
    console.error('[calls decline]', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'Could not pass the call on' }, { status: 500 })
  }
}
