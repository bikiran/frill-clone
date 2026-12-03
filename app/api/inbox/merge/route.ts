import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireCompanyAccess } from '@/lib/company-access'
import { canEdit, type UserRole } from '@/lib/permissions'
import { mergeConversations } from '@/lib/conversation-merge'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

// The caller's role, read with the service role (an anon read is blocked by RLS).
async function roleOf(db: any, userId: string | undefined, companyId: string): Promise<UserRole> {
  if (!userId) return 'viewer'
  try {
    const { data: co } = await db.from('companies').select('owner_id').eq('id', companyId).maybeSingle()
    if (co?.owner_id === userId) return 'owner'
    const { data: m } = await db.from('team_members').select('role').eq('company_id', companyId).eq('user_id', userId).maybeSingle()
    return (m?.role as UserRole) || 'viewer'
  } catch { return 'viewer' }
}

// POST { targetId, sourceId } — merge sourceId INTO targetId (the open
// conversation). Members who can edit only. See lib/conversation-merge.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const targetId = String(body?.targetId || ''), sourceId = String(body?.sourceId || '')
  if (!targetId || !sourceId) return NextResponse.json({ error: 'Choose a conversation to merge.' }, { status: 400 })
  const db = admin()
  const { data: target } = await db.from('conversations').select('company_id').eq('id', targetId).maybeSingle()
  if (!target?.company_id) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
  const access = await requireCompanyAccess(req, db, target.company_id)
  if (!access.ok) return NextResponse.json({ error: 'Not authorized' }, { status: access.unavailable ? 503 : 403 })
  if (!canEdit(await roleOf(db, access.userId, target.company_id))) {
    return NextResponse.json({ error: 'You don’t have permission to merge conversations.' }, { status: 403 })
  }
  const r = await mergeConversations(db, { companyId: target.company_id, sourceId, targetId })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json(r)
}
