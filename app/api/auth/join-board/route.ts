import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { bearerToken, verifyToken } from '@/lib/company-access'
import { joinBoard, pendingBoardId } from '@/lib/board-join'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
  { auth: { autoRefreshToken: false, persistSession: false } },
)

/**
 * POST /api/auth/join-board  (Bearer: the person's session)
 *
 * After confirming a sign-up on a business's board: joins that board as one of
 * its members (lib/board-join) and answers its address, so the confirm page can
 * open it. Only the board signup noted on the account (server-side, at sign-up)
 * is joined: nothing in the request picks a board.
 *
 * 401 signed out · 404 no board to join · 200 { slug, companyId }
 */
export async function POST(req: NextRequest) {
  const db = admin()
  const user = await verifyToken(db, bearerToken(req)).catch(() => null)
  if (!user?.id) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 })
  const companyId = pendingBoardId(user)
  if (!companyId) return NextResponse.json({ error: 'There’s no board to join.' }, { status: 404 })
  try {
    const joined = await joinBoard(db, { id: user.id, email: user.email }, companyId)
    if (!joined) return NextResponse.json({ error: 'There’s no board to join.' }, { status: 404 })
    return NextResponse.json(joined)
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Couldn’t join the board.' }, { status: 500 })
  }
}
