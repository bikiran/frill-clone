import { visitorConversation, visitorMessages } from '@/lib/widget-access'
import { withoutSavedDetails } from '@/lib/claim-form'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

const uuid = (v: any): string | null =>
  (typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) ? v : null

/**
 * GET /api/widget/messages?companyId=&conversationId=&since=
 *
 * The conversation history for the public chat widget.
 *
 * The widget used to SELECT from `messages` directly with the anon key, which
 * is why that table had to stay readable by anyone. Serving it here means the
 * table can be closed: the server checks the conversation belongs to the
 * company being claimed, and that the caller is the visitor who started it
 * (lib/widget-access.ts), and returns only that thread.
 *
 * `since` (an ISO timestamp) fetches just what's newer — used to catch up after
 * a reconnect without re-sending the whole conversation.
 *
 * Internal notes are never returned; they're staff-only.
 */
export async function GET(req: NextRequest) {
  try {
    const companyId = uuid(req.nextUrl.searchParams.get('companyId'))
    const conversationId = uuid(req.nextUrl.searchParams.get('conversationId'))
    const since = req.nextUrl.searchParams.get('since')

    if (!companyId || !conversationId) {
      return NextResponse.json({ messages: [] })
    }

    const db = admin()

    // Only the visitor who started this chat (their chat key, or for older
    // sessions their browser's visitor id) gets the thread.
    const conv = await visitorConversation(req, db, companyId, conversationId)
    if (!conv) return NextResponse.json({ messages: [], error: 'not_your_chat' }, { status: 403 })

    // Never staff-only notes; and in a conversation their chat was merged into,
    // only the chat and what came after.
    const messages = await visitorMessages(db, conv, since)
    if (!messages) return NextResponse.json({ messages: [] }, { status: 500 })
    return NextResponse.json({ messages: messages.map(withoutSavedDetails) })
  } catch (e: any) {
    console.error('[widget messages] failed', e)
    return NextResponse.json({ messages: [] }, { status: 500 })
  }
}
