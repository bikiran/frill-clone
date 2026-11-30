import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { isSuperAdminEmail } from '@/lib/super-admin'
import { closedWorkspace, reopenWorkspace } from '@/lib/workspace-reopen'
import { colvyStripe } from '@/lib/tax-invoices'
import { workspaceReopenedEmail } from '@/lib/colvy-account-emails'
import { audit } from '@/lib/activity-logging'

export const dynamic = 'force-dynamic'

// Super Admin → Companies → a closed workspace → Reopen workspace
// (lib/workspace-reopen). Super Admin only.
//
// GET  ?companyId=…          { closed: { closedAt, purgeAfter, reason, ownerEmail, members } | null }
// POST { companyId, email }  reopens it and emails the owner a link to set up a
//                            login: { ok, emailed, inviteLink, restored, numbers }
const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
)

async function superAdmin(req: NextRequest, db: any): Promise<string | null> {
  try {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    if (!token) return null
    const { data } = await db.auth.getUser(token)
    const email = data?.user?.email || null
    return isSuperAdminEmail(email) ? email : null
  } catch { return null }
}

export async function GET(req: NextRequest) {
  const db = admin()
  if (!(await superAdmin(req, db))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  const companyId = req.nextUrl.searchParams.get('companyId')
  if (!companyId) return NextResponse.json({ error: 'Missing companyId' }, { status: 400 })
  return NextResponse.json({ closed: await closedWorkspace(db, companyId) }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(req: NextRequest) {
  const db = admin()
  const by = await superAdmin(req, db)
  if (!by) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  const { companyId, email } = await req.json().catch(() => ({}))
  if (!companyId || !email) return NextResponse.json({ error: 'Missing companyId or email' }, { status: 400 })

  const r = await reopenWorkspace(db, { stripe: await colvyStripe() }, { companyId: String(companyId), email: String(email), by })
  if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status })

  const origin = (process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com').replace(/\/$/, '')
  const inviteLink = `${origin}/team/join?company=${encodeURIComponent(r.company.slug || '')}&email=${encodeURIComponent(r.email)}&role=owner&token=${encodeURIComponent(r.token)}`

  // The owner's email: set up a login. If it can't go, the link is shown to share.
  let emailed = false
  if (process.env.RESEND_API_KEY) {
    try {
      const mail = workspaceReopenedEmail({ companyName: r.company.name || 'Your workspace', inviteLink, email: r.email, numbers: r.numbers.map(n => n.phoneNumber) })
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: 'Colvy <invites@updates.colvy.com>', to: r.email, subject: mail.subject, html: mail.html, text: mail.text }),
      })
      emailed = res.ok
      if (!res.ok) console.error('[reopen-workspace] email not sent', await res.text().catch(() => ''))
    } catch (e: any) { console.error('[reopen-workspace] email failed', e?.message || e) }
  }

  try {
    await audit(req, db, r.company.id, 'workspace_reopened',
      `Reopened the workspace (closed when its owner deleted their account) and invited ${r.email} back as owner`,
      { email: r.email, restored: r.restored, numbers: r.numbers })
  } catch {}

  return NextResponse.json({ ok: true, emailed, inviteLink, email: r.email, restored: r.restored, numbers: r.numbers })
}
