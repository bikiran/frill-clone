// Server helpers for Agreements: who may use them, what the signing page may
// see, the record of what happened, and telling the team. The rules are in
// lib/agreements/core.

import { createHash } from 'crypto'
import { bearerToken, verifyToken, isStaffRow, staffUserIds, SUPER_ADMIN } from '@/lib/company-access'
import { canUseFeature, hasFullAccess } from '@/lib/permissions'
import { filterUsersByFeature } from '@/lib/feature-access'
import { internalHeaders } from '@/lib/internal-call'
import { companyBase } from '@/lib/booking'
import { liveConversation } from '@/lib/same-customer'
import { json, isUuid, clip, companyTz, todayIn } from '@/lib/jobs/server'
import { blanksOf, cleanChecks, cleanFields, dayText, finalDoc, type FinalDoc, type Known } from '@/lib/agreements/core'

export { jobsDb as agreementsDb, json, isUuid, clip, loadCompany, companyTz, todayIn, newPublicToken } from '@/lib/jobs/server'

export const MIGRATION_HINT = 'Agreements needs a database update: run migrations/COLVY_V449_AGREEMENTS.sql in the Supabase SQL editor.'
export const isMissingAgreementsSchema = (e: any) => {
  const m = `${e?.message || ''} ${e?.code || ''} ${e?.details || ''}`
  return /42P01|42703|PGRST205|PGRST204|does not exist|could not find the|schema cache/i.test(m) && /agreement/i.test(m)
}
/** The answer for a failed request: the setup note when the tables aren't there yet. */
export const failed = (e: any, fallback: string) => {
  if (isMissingAgreementsSchema(e)) return json({ error: MIGRATION_HINT, needsMigration: true }, 503)
  console.error('[agreements]', e?.message || e)
  return json({ error: fallback }, 500)
}

// ── Who may use it ──────────────────────────────────────────────────────────

export type Caller = { ok: true; userId: string; name: string; manager: boolean; response?: undefined } | { ok: false; response: Response; userId?: undefined; name?: undefined; manager?: undefined }

/** Signed-in staff of THIS workspace whose permissions allow Agreements. `manager`: owner or admin. */
export async function agreementsAccess(req: Request, db: any, companyId: any): Promise<Caller> {
  const deny = (status: number, error: string): Caller => ({ ok: false, response: json({ error }, status) })
  if (!isUuid(companyId)) return deny(400, 'A workspace is needed.')
  const token = bearerToken(req as any)
  const user = token ? await verifyToken(db, token).catch(() => null) : null
  if (!user) return deny(401, 'Please sign in again.')
  const email = String(user.email || '')
  const fallback = String((user as any).user_metadata?.display_name || (user as any).user_metadata?.full_name || email.split('@')[0] || 'Team')
  if (email.toLowerCase() === SUPER_ADMIN) return { ok: true, userId: user.id, name: fallback, manager: true }
  const [own, team] = await Promise.all([
    db.from('companies').select('id').eq('id', companyId).eq('owner_id', user.id).maybeSingle(),
    db.from('team_members').select('*').eq('company_id', companyId).eq('user_id', user.id).limit(5),
  ])
  if (own?.error || team?.error) return deny(503, 'Colvy couldn’t check your access just now. Please try again.')
  const rows = ((team?.data || []) as any[]).filter(isStaffRow)
  const name = String(rows.find(r => r.name || r.display_name)?.name || rows.find(r => r.display_name)?.display_name || fallback).slice(0, 80)
  if (own?.data) return { ok: true, userId: user.id, name, manager: true }
  if (!rows.length) return deny(403, 'Not authorized for this workspace.')
  const manager = rows.some(r => hasFullAccess(r.role))
  if (!manager && !rows.some(r => canUseFeature(r.role, r.permissions && typeof r.permissions === 'object' ? r.permissions : null, 'agreements'))) {
    return deny(403, 'You don’t have access to Agreements. Ask the owner to switch it on for you in Team.')
  }
  return { ok: true, userId: user.id, name, manager }
}

/**
 * One agreement of this workspace that the caller may see. One kept to owners
 * and admins reads as not found for everyone else, so its name isn't given away.
 */
export async function loadAgreement(db: any, companyId: string, id: string, manager: boolean): Promise<any | null> {
  if (!isUuid(id)) return null
  const { data, error } = await db.from('agreements').select('*').eq('company_id', companyId).eq('id', id).maybeSingle()
  if (error) throw error
  return !data || (data.admins_only && !manager) ? null : data
}

// ── The document ────────────────────────────────────────────────────────────

export const agreementUrl = (company: any, token: string) => `${companyBase(company).base}/sign/${token}`

/** Who the agreement is for: what was typed on it, else their contact's details. */
export function signerOf(a: any, contact: any) {
  return { name: a.signer_name || contact?.name || '', email: a.signer_email || contact?.email || '', phone: a.signer_phone || contact?.phone || '' }
}

export function knownFor(company: any, signer: { name?: string }, today: string): Known {
  return {
    signer: signer.name || '', business: company?.name || '', abn: company?.abn_acn || '', address: company?.business_address || '',
    phone: company?.business_mobile || '', email: company?.business_email || '', date: dayText(today),
  }
}

export function documentOf(a: any, company: any, contact: any) {
  const doc = { title: String(a.title || ''), body: String(a.body || ''), checks: cleanChecks(a.checks) }
  const fields = cleanFields(a.fields), known = knownFor(company, signerOf(a, contact), todayIn(companyTz(company)))
  return { final: finalDoc(doc, fields, known), blanks: blanksOf(doc, fields, known) }
}

/** The fingerprint of what they were asked to sign. A signature is only taken against this. */
export const hashOf = (d: FinalDoc) => createHash('sha256').update(JSON.stringify([d.title, d.html, d.checks])).digest('hex')

export const businessView = (company: any) => ({
  name: company?.name || '', logo_url: company?.logo_url || null, accent_color: company?.accent_color || null,
  abn: company?.abn_acn || null, address: company?.business_address || null, phone: company?.business_mobile || null, email: company?.business_email || null,
})

// ── The record, and telling people ──────────────────────────────────────────

export async function logEvent(db: any, a: { id: string; company_id: string }, type: string, summary: string, who: { type?: 'staff' | 'signer'; id?: string | null; name?: string | null } = {}) {
  try {
    await db.from('agreement_events').insert({
      company_id: a.company_id, agreement_id: a.id, type, summary: summary.slice(0, 300),
      actor_type: who.type || 'staff', actor_id: who.id || null, actor_name: who.name ? String(who.name).slice(0, 120) : null,
    })
  } catch {}
}

/** How the activity log names it: one kept to owners and admins doesn't give its title away there. */
export const logName = (a: any, title?: string) => (a.admins_only ? 'an owners-only agreement' : `agreement “${title || a.sent_doc?.title || a.title}”`)

/**
 * A note in the customer's conversation, for the team only. Never for one kept
 * to owners and admins: the whole team reads the inbox.
 */
export async function noteInConversation(db: any, a: any, content: string) {
  if (a.admins_only) return
  try {
    let conv: any = null
    if (a.conversation_id) conv = (await db.from('conversations').select('*').eq('company_id', a.company_id).eq('id', a.conversation_id).maybeSingle()).data
    if (!conv && a.contact_id) {
      const { data } = await db.from('conversations').select('*').eq('company_id', a.company_id).eq('contact_id', a.contact_id).order('last_message_at', { ascending: false }).limit(1)
      conv = data?.[0]
    }
    if (!conv) return
    const live = await liveConversation(db, a.company_id, conv)
    await db.from('messages').insert({ conversation_id: live.id, company_id: a.company_id, sender_type: 'system', content, is_internal: true, metadata: { internal: true, agreement_id: a.id } })
  } catch {}
}

/** The team members who may know about this agreement. */
export async function agreementAudience(db: any, a: any): Promise<string[]> {
  const staff = Array.from(await staffUserIds(db, a.company_id))
  const allowed = await filterUsersByFeature(db, a.company_id, staff, ['agreements'])
  if (!a.admins_only) return staff.filter(id => allowed.has(id))
  const [{ data: co }, { data: rows }] = await Promise.all([
    db.from('companies').select('owner_id').eq('id', a.company_id).maybeSingle(),
    db.from('team_members').select('user_id, role, status').eq('company_id', a.company_id),
  ])
  const managers = new Set(((rows || []) as any[]).filter(r => isStaffRow(r) && hasFullAccess(r.role)).map(r => r.user_id))
  return staff.filter(id => id === co?.owner_id || managers.has(id))
}

/** The bell and the phone, for a signature or a no. Never throws. */
export async function tellTeam(db: any, a: any, title: string, message: string) {
  try {
    const ids = await agreementAudience(db, a)
    if (!ids.length) return
    await db.from('notifications').insert(ids.map(uid => ({
      user_id: uid, company_id: a.company_id, type: 'agreement', message, link: `/admin/agreements/${a.id}`, actor_name: a.signed_name || a.signer_name || null, is_read: false,
    })))
    const base = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
    await fetch(`${base}/api/push/send`, {
      method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ companyId: a.company_id, userIds: ids, feature: 'agreements', title, body: message }),
    }).catch(() => {})
  } catch (e: any) { console.error('[agreements] tellTeam', e?.message || e) }
}
