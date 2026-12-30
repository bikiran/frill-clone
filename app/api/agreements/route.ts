import { NextRequest } from 'next/server'
import { agreementsDb, agreementsAccess, loadCompany, companyTz, todayIn, json, isUuid, failed, knownFor, logEvent, signerOf } from '@/lib/agreements/server'
import { cleanBody, cleanChecks, cleanFields, cleanTitle, finalDoc, isExpired } from '@/lib/agreements/core'

export const dynamic = 'force-dynamic'

// GET ?companyId   every agreement (newest change first) and the business's own templates
// POST { companyId, title, body, checks, adminsOnly?, contactId?, signerName? }   start a draft
// Ones kept to owners and admins are left out for everyone else.

// sent_title is the title as it was sent; a draft's is worked out from its blanks.
const LIST = 'id, title, fields, sent_title:sent_doc->>title, status, admins_only, contact_id, signer_name, signer_email, signer_phone, expires_on, sent_at, sent_via, viewed_at, signed_name, signed_at, declined_at, created_by_name, created_at, updated_at'

export async function GET(req: NextRequest) {
  try {
    const db = agreementsDb()
    const companyId = req.nextUrl.searchParams.get('companyId') || ''
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    let q = db.from('agreements').select(LIST).eq('company_id', companyId)
    let t = db.from('agreement_templates').select('id, name, title, body, checks, admins_only').eq('company_id', companyId)
    if (!me.manager) { q = q.eq('admins_only', false); t = t.eq('admins_only', false) }
    const [list, templates, company] = await Promise.all([
      q.order('updated_at', { ascending: false }).limit(500), t.order('created_at', { ascending: false }).limit(100), loadCompany(db, companyId),
    ])
    if (list.error) throw list.error
    if (templates.error) throw templates.error
    const rows = (list.data || []) as any[]
    const ids = Array.from(new Set(rows.map(r => r.contact_id).filter(Boolean)))
    const people = new Map<string, any>()
    for (let i = 0; i < ids.length; i += 100) {
      const { data } = await db.from('contacts').select('id, name, email, phone').eq('company_id', companyId).in('id', ids.slice(i, i + 100))
      for (const c of (data || []) as any[]) people.set(c.id, c)
    }
    const today = todayIn(companyTz(company))
    return json({
      agreements: rows.map(({ fields, sent_title, ...r }) => {
        const signer = signerOf(r, people.get(r.contact_id))
        const title = sent_title || finalDoc({ title: r.title, body: '', checks: [] }, cleanFields(fields), knownFor(company, signer, today)).title
        return { ...r, title, signer, expired: isExpired(r, today) }
      }),
      templates: templates.data || [], manager: me.manager,
    })
  } catch (e: any) { return failed(e, 'Your agreements couldn’t be loaded. Please try again.') }
}

export async function POST(req: NextRequest) {
  try {
    const db = agreementsDb()
    const b = await req.json().catch(() => ({}))
    const companyId = String(b.companyId || '')
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    let contactId: string | null = null
    if (isUuid(b.contactId)) {
      const { data } = await db.from('contacts').select('id').eq('company_id', companyId).eq('id', b.contactId).maybeSingle()
      contactId = data?.id || null
    }
    const { data, error } = await db.from('agreements').insert({
      company_id: companyId, title: cleanTitle(b.title) || 'Untitled agreement', body: cleanBody(b.body), checks: cleanChecks(b.checks),
      // Only an owner or admin can keep one to owners and admins: anyone else would lose sight of it.
      admins_only: b.adminsOnly === true && me.manager, contact_id: contactId, created_by: me.userId, created_by_name: me.name,
    }).select('*').single()
    if (error) throw error
    await logEvent(db, data, 'created', 'Started the draft', { id: me.userId, name: me.name })
    return json({ agreement: data })
  } catch (e: any) { return failed(e, 'The agreement couldn’t be created. Please try again.') }
}
