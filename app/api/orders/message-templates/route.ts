import { isStaffMember } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { MAX_BULK_TEXT } from '@/lib/order-bulk-message'

export const dynamic = 'force-dynamic'

/**
 * Saved templates for "Message customers" (components/orders/BulkMessageModal),
 * shared by the business's team. Table: order_message_templates (COLVY_V446).
 *
 *   GET    ?companyId=…                       → { templates, ready }
 *   POST   { companyId, title, body }         → { template }
 *   PATCH  { companyId, id, title?, body? }   → { template }
 *   DELETE { companyId, id }                  → { ok }
 *
 * Before V446 has run, GET answers an empty list with ready: false, and a save
 * says the update is needed (503), so the window still works without it.
 */

const MAX_TEMPLATES = 50
const MAX_TITLE = 60

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

const COLS = 'id, title, body, created_by_name, created_at, updated_at'
const NOT_READY = 'Saving templates needs a database update (COLVY_V446_ORDER_MESSAGE_TEMPLATES.sql). Your message is still here to send.'
const missingTable = (e: any) => /does not exist|schema cache|PGRST205|42P01/i.test(`${e?.code || ''} ${e?.message || ''}`)

async function member(db: any, req: NextRequest, companyId: string): Promise<{ ok: boolean; uid: string | null }> {
  const token = (req.headers.get('authorization') || '').replace('Bearer ', '')
  if (!token || !companyId) return { ok: false, uid: null }
  try {
    const { data } = await db.auth.getUser(token)
    const uid = data?.user?.id
    if (!uid) return { ok: false, uid: null }
    const { data: co } = await db.from('companies').select('owner_id').eq('id', companyId).maybeSingle()
    if (co?.owner_id === uid) return { ok: true, uid }
    return { ok: await isStaffMember(db, companyId, uid), uid }
  } catch { return { ok: false, uid: null } }
}

/** A title and body as they're kept, or what's wrong with them. */
function clean(title: unknown, body: unknown): { title: string; body: string } | { error: string } {
  const t = String(title ?? '').replace(/\s+/g, ' ').trim()
  const b = String(body ?? '').trim()
  if (!t) return { error: 'Give the template a name.' }
  if (t.length > MAX_TITLE) return { error: `Keep the name under ${MAX_TITLE} characters.` }
  if (!b) return { error: 'Write the message first.' }
  if (b.length > MAX_BULK_TEXT) return { error: `Keep the message under ${MAX_BULK_TEXT.toLocaleString('en-AU')} characters.` }
  return { title: t, body: b }
}

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

export async function GET(req: NextRequest) {
  const companyId = req.nextUrl.searchParams.get('companyId') || ''
  const db = admin()
  if (!(await member(db, req, companyId)).ok) return fail('Not allowed', 403)
  const { data, error } = await db.from('order_message_templates').select(COLS).eq('company_id', companyId).order('created_at', { ascending: true }).limit(MAX_TEMPLATES)
  if (error) return missingTable(error) ? NextResponse.json({ templates: [], ready: false }) : fail(error.message, 500)
  return NextResponse.json({ templates: data || [], ready: true })
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const companyId = String(body?.companyId || '')
  const db = admin()
  const { ok, uid } = await member(db, req, companyId)
  if (!ok) return fail('Not allowed', 403)
  const c = clean(body?.title, body?.body)
  if ('error' in c) return fail(c.error, 400)

  const { data: have, error: readErr } = await db.from('order_message_templates').select('id, title').eq('company_id', companyId).limit(MAX_TEMPLATES + 1)
  if (readErr) return missingTable(readErr) ? fail(NOT_READY, 503) : fail(readErr.message, 500)
  if ((have || []).length >= MAX_TEMPLATES) return fail(`You have ${MAX_TEMPLATES} templates already. Delete one you don't use first.`, 400)
  if ((have || []).some((t: any) => String(t.title || '').toLowerCase() === c.title.toLowerCase())) return fail(`There's already a template called “${c.title}”. Pick another name, or update that one.`, 409)

  const { data, error } = await db.from('order_message_templates').insert({
    company_id: companyId, title: c.title, body: c.body,
    created_by: uid, created_by_name: body?.senderName ? String(body.senderName).slice(0, 80) : null, updated_by: uid,
  }).select(COLS).maybeSingle()
  if (error) return missingTable(error) ? fail(NOT_READY, 503) : fail(error.message, 500)
  return NextResponse.json({ template: data })
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const companyId = String(body?.companyId || '')
  const id = String(body?.id || '')
  const db = admin()
  const { ok, uid } = await member(db, req, companyId)
  if (!ok) return fail('Not allowed', 403)
  if (!id) return fail('Which template?', 400)

  const { data: cur, error: readErr } = await db.from('order_message_templates').select('id, title, body').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (readErr) return missingTable(readErr) ? fail(NOT_READY, 503) : fail(readErr.message, 500)
  if (!cur) return fail('That template has been deleted.', 404)
  const c = clean(body?.title ?? cur.title, body?.body ?? cur.body)
  if ('error' in c) return fail(c.error, 400)
  if (c.title.toLowerCase() !== String(cur.title || '').toLowerCase()) {
    const { data: same } = await db.from('order_message_templates').select('id').eq('company_id', companyId).ilike('title', c.title).limit(1)
    if ((same || []).some((t: any) => t.id !== id)) return fail(`There's already a template called “${c.title}”.`, 409)
  }

  const { data, error } = await db.from('order_message_templates')
    .update({ title: c.title, body: c.body, updated_by: uid, updated_at: new Date().toISOString() })
    .eq('id', id).eq('company_id', companyId).select(COLS).maybeSingle()
  if (error) return fail(error.message, 500)
  return NextResponse.json({ template: data })
}

export async function DELETE(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const companyId = String(body?.companyId || '')
  const id = String(body?.id || '')
  const db = admin()
  if (!(await member(db, req, companyId)).ok) return fail('Not allowed', 403)
  if (!id) return fail('Which template?', 400)
  const { error } = await db.from('order_message_templates').delete().eq('id', id).eq('company_id', companyId)
  if (error) return missingTable(error) ? fail(NOT_READY, 503) : fail(error.message, 500)
  return NextResponse.json({ ok: true })
}
