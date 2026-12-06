import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireCompanyAccess } from '@/lib/company-access'
import { canEdit, type UserRole } from '@/lib/permissions'
import { confirmChatPayment } from '@/lib/chat-payment-confirm'
import { reconcilePayments } from '@/lib/payment-links'
import { audit } from '@/lib/activity-logging'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

async function roleOf(db: any, userId: string | undefined, companyId: string): Promise<UserRole> {
  if (!userId) return 'viewer'
  try {
    const { data: co } = await db.from('companies').select('owner_id').eq('id', companyId).maybeSingle()
    if (co?.owner_id === userId) return 'owner'
    const { data: m } = await db.from('team_members').select('role').eq('company_id', companyId).eq('user_id', userId).maybeSingle()
    return (m?.role as UserRole) || 'viewer'
  } catch { return 'viewer' }
}

/**
 * A payment link's card in a conversation, still "Awaiting payment".
 *
 *   POST { companyId, messageId, action: 'check' }
 *     Asks Stripe now (lib/payment-links reconcilePayments, which also finds a
 *     payment made on an earlier checkout of the link) and says what it found:
 *     { status: 'paid' | 'unpaid' | …, message }.
 *   POST { companyId, messageId, action: 'mark_paid' }
 *     It was paid another way (in store, bank transfer…): the card turns PAID,
 *     "Payment received" goes in the thread, and the link stops taking
 *     payments (/pay/<id> shows "paid"). The customer isn't messaged. Members
 *     who can edit only; it's in the audit log.
 */
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}))
  const companyId = String(b?.companyId || ''), messageId = String(b?.messageId || '')
  if (!companyId || !messageId) return NextResponse.json({ error: 'Missing payment' }, { status: 400 })
  const db = admin()
  const access = await requireCompanyAccess(req, db, companyId)
  if (!access.ok) return NextResponse.json({ error: 'Not authorized' }, { status: access.unavailable ? 503 : 403 })

  const { data: pay } = await db.from('chat_payments').select('*').eq('company_id', companyId).eq('message_id', messageId).maybeSingle()
  if (!pay) return NextResponse.json({ error: 'That payment link isn’t in Colvy any more.' }, { status: 404 })
  if (pay.status !== 'pending') return NextResponse.json({ ok: true, status: pay.status, message: pay.status === 'paid' ? 'It’s already paid.' : `It’s ${pay.status}.` })

  if (b?.action === 'check') {
    const r = await reconcilePayments(db, [pay], { searchAlways: true })
    const res = r.results?.[0] || {}
    if (res.status === 'paid' || res.status === 'already-confirmed') return NextResponse.json({ ok: true, status: 'paid', message: 'Stripe says it’s paid. The card now shows PAID.' })
    if (res.error) return NextResponse.json({ ok: true, status: 'error', message: `Couldn’t check with Stripe: ${String(res.error).slice(0, 200)}` })
    return NextResponse.json({ ok: true, status: res.status || 'unpaid', message: 'Stripe has no payment for this link yet. If they paid another way, use Mark as paid.' })
  }

  if (b?.action === 'mark_paid') {
    if (!canEdit(await roleOf(db, access.userId, companyId))) {
      return NextResponse.json({ error: 'You don’t have permission to mark payments as paid.' }, { status: 403 })
    }
    const r = await confirmChatPayment(db, {
      id: pay.id, company_id: pay.company_id, conversation_id: pay.conversation_id, message_id: pay.message_id, amount_cents: pay.amount_cents,
    }, { notifyCustomer: false })
    if (!r.confirmed) return NextResponse.json({ ok: true, status: 'paid', message: 'It’s already paid.' })
    // Say on the card and in the thread that it was marked by hand, not paid through the link.
    try {
      const { data: m } = await db.from('messages').select('message_payload').eq('id', messageId).maybeSingle()
      await db.from('messages').update({ message_payload: { ...((m as any)?.message_payload || {}), marked_paid: true } }).eq('id', messageId)
      if (pay.conversation_id) {
        await db.from('messages').insert({
          conversation_id: pay.conversation_id, company_id: companyId, sender_type: 'system', is_internal: true,
          content: 'Marked as paid by hand (not through the payment link). The link no longer takes payments.',
          metadata: { internal: true, payment_marked_paid: true, payment_id: pay.id },
        })
      }
    } catch {}
    await audit(req, db, companyId, 'payment_marked_paid', `Marked a $${((pay.amount_cents || 0) / 100).toFixed(2)} payment link as paid${pay.description ? ` — ${String(pay.description).slice(0, 120)}` : ''}`, { payment_id: pay.id, conversation_id: pay.conversation_id })
    return NextResponse.json({ ok: true, status: 'paid', message: 'Marked as paid.' })
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
