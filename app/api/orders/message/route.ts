import { isStaffMember } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { planBulkMessage, sendBulkMessage, MAX_BULK_ORDERS, MAX_BULK_TEXT, type BulkChannel } from '@/lib/order-bulk-message'
import { analyseSms } from '@/lib/sms-segments'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

async function member(db: any, req: NextRequest, companyId: string): Promise<{ ok: boolean; uid: string | null }> {
  const token = (req.headers.get('authorization') || '').replace('Bearer ', '')
  if (!token) return { ok: false, uid: null }
  try {
    const { data } = await db.auth.getUser(token)
    const uid = data?.user?.id
    if (!uid) return { ok: false, uid: null }
    const { data: co } = await db.from('companies').select('owner_id').eq('id', companyId).maybeSingle()
    if (co?.owner_id === uid) return { ok: true, uid }
    return { ok: await isStaffMember(db, companyId, uid), uid }
  } catch { return { ok: false, uid: null } }
}

/**
 * POST /api/orders/message — "Message customers" for orders picked on the
 * Orders page (lib/order-bulk-message).
 * Body: { companyId, orderIds, text, channel?: 'auto'|'sms'|'email', preview?, batchId?, senderName? }
 *
 *   preview: true → who gets it and how, what each reads, and the texts' SMS
 *                    segments; nothing is sent.
 *   otherwise     → sends it (batchId required: the same batch never sends a
 *                    customer a second copy). The page sends a few customers
 *                    per call and shows the progress.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const { companyId, orderIds, preview, batchId, senderName } = body || {}
    const text = String(body?.text || '').trim()
    const channel: BulkChannel = ['sms', 'email'].includes(body?.channel) ? body.channel : 'auto'
    if (!companyId || !Array.isArray(orderIds) || !orderIds.length) return NextResponse.json({ error: 'Choose the orders to message.' }, { status: 400 })
    if (orderIds.length > MAX_BULK_ORDERS) return NextResponse.json({ error: `Up to ${MAX_BULK_ORDERS} orders at a time.` }, { status: 400 })
    if (!text) return NextResponse.json({ error: 'Write the message first.' }, { status: 400 })
    if (text.length > MAX_BULK_TEXT) return NextResponse.json({ error: `Keep the message under ${MAX_BULK_TEXT.toLocaleString('en-AU')} characters.` }, { status: 400 })

    const db = admin()
    const { ok, uid } = await member(db, req, companyId)
    if (!ok) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })

    if (preview) {
      const recipients = await planBulkMessage(db, companyId, orderIds.map(String), text, channel)
      const texts = recipients.filter(r => r.channel === 'sms')
      const segments = texts.reduce((n, r) => n + (analyseSms(r.text).segments || 1), 0)
      return NextResponse.json({
        recipients,
        counts: {
          customers: recipients.length,
          orders: recipients.reduce((n, r) => n + r.orderIds.length, 0),
          sms: texts.length,
          email: recipients.filter(r => r.channel === 'email').length,
          skipped: recipients.filter(r => r.channel === 'none').length,
        },
        segments,
      })
    }

    if (!batchId || !/^[A-Za-z0-9-]{8,64}$/.test(String(batchId))) return NextResponse.json({ error: 'Missing batch id.' }, { status: 400 })
    const results = await sendBulkMessage(db, {
      companyId, orderIds: orderIds.map(String), template: text, channel,
      batchId: String(batchId), senderName: senderName ? String(senderName).slice(0, 80) : null, uid, origin: req.nextUrl.origin,
    })
    return NextResponse.json({ results })
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Something went wrong.' }, { status: 500 })
  }
}
