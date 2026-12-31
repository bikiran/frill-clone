import { NextRequest } from 'next/server'
import { audit } from '@/lib/activity-logging'
import {
  agreementsDb, agreementsAccess, loadAgreement, loadCompany, companyTz, todayIn, json, isUuid, clip, failed, businessView, knownFor, signerOf, agreementUrl, logName,
} from '@/lib/agreements/server'
import { cleanBody, cleanChecks, cleanFields, cleanTitle, isDay, isExpired, sameBody } from '@/lib/agreements/core'

export const dynamic = 'force-dynamic'

// One agreement.
//   GET     everything the page needs
//   PATCH   the draft's wording, who it's for and its options (drafts only)
//   DELETE  a draft, or one that's cancelled or declined; a signed one only by
//           an owner or admin who says so (&signed=1)

type Ctx = { params: Promise<{ id: string }> }

async function contactOf(db: any, a: any) {
  if (!a.contact_id) return null
  const { data } = await db.from('contacts').select('id, name, email, phone').eq('company_id', a.company_id).eq('id', a.contact_id).maybeSingle()
  return data || null
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { id } = await ctx.params
    const db = agreementsDb()
    const companyId = req.nextUrl.searchParams.get('companyId') || ''
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    const a = await loadAgreement(db, companyId, id, me.manager)
    if (!a) return json({ error: 'Agreement not found.' }, 404)
    const [contact, company, events] = await Promise.all([
      contactOf(db, a), loadCompany(db, companyId),
      db.from('agreement_events').select('id, type, actor_type, actor_name, summary, created_at').eq('agreement_id', id).order('created_at', { ascending: true }).limit(200),
    ])
    const tz = companyTz(company), today = todayIn(tz), { token, ...agreement } = a
    return json({
      agreement, contact, events: events.data || [], business: businessView(company), known: knownFor(company, signerOf(a, contact), today),
      url: token && a.status !== 'draft' ? agreementUrl(company, token) : null, expired: isExpired(a, today), today, timezone: tz, manager: me.manager, me: { name: me.name },
    })
  } catch (e: any) { return failed(e, 'This agreement couldn’t be loaded. Please try again.') }
}

export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const { id } = await ctx.params
    const db = agreementsDb()
    const b = await req.json().catch(() => ({}))
    const companyId = String(b.companyId || '')
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    const a = await loadAgreement(db, companyId, id, me.manager)
    if (!a) return json({ error: 'Agreement not found.' }, 404)
    if (a.status !== 'draft') return json({ error: 'This agreement has been sent, so its wording can’t change. Press “Change it” first.' }, 409)

    const p: any = {}
    if ('title' in b) p.title = cleanTitle(b.title) || 'Untitled agreement'
    if ('body' in b) p.body = cleanBody(b.body)
    if ('checks' in b) p.checks = cleanChecks(b.checks)
    if ('fields' in b) p.fields = cleanFields(b.fields)
    if ('signerName' in b) p.signer_name = clip(b.signerName, 120) || null
    if ('signerEmail' in b) p.signer_email = clip(b.signerEmail, 200) || null
    if ('signerPhone' in b) p.signer_phone = clip(b.signerPhone, 40) || null
    if ('expiresOn' in b) p.expires_on = isDay(b.expiresOn) ? b.expiresOn : null
    if ('adminsOnly' in b && me.manager) p.admins_only = b.adminsOnly === true
    if ('contactId' in b) {
      p.contact_id = null
      if (isUuid(b.contactId)) {
        const { data } = await db.from('contacts').select('id').eq('company_id', companyId).eq('id', b.contactId).maybeSingle()
        if (!data) return json({ error: 'That customer isn’t in this workspace.' }, 400)
        p.contact_id = data.id
      }
      // The conversation belongs to whoever it was for before.
      if (p.contact_id !== a.contact_id) p.conversation_id = null
    }
    // The business signed what it said then. Different wording needs signing again.
    const same = (k: string) => !(k in p) || JSON.stringify(p[k]) === JSON.stringify(a[k])
    const unsigned = !!a.business_signature && !(same('title') && (!('body' in p) || sameBody(p.body, a.body)) && same('checks') && same('fields'))
    if (unsigned) p.business_signature = null

    const { data, error } = await db.from('agreements').update({ ...p, updated_at: new Date().toISOString() }).eq('company_id', companyId).eq('id', id).eq('status', 'draft').select('*')
    if (error) throw error
    if (!data?.length) return json({ error: 'Someone else just sent this agreement. Refresh to see it.' }, 409)
    const { token: _t, ...agreement } = data[0]
    return json({ agreement, unsigned })
  } catch (e: any) { return failed(e, 'Your changes couldn’t be saved. Please try again.') }
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const { id } = await ctx.params
    const db = agreementsDb()
    const sp = req.nextUrl.searchParams, companyId = sp.get('companyId') || ''
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    const a = await loadAgreement(db, companyId, id, me.manager)
    if (!a) return json({ error: 'Agreement not found.' }, 404)
    if (a.status === 'sent') return json({ error: 'This one is waiting for a signature. Cancel it first, then delete it.' }, 409)
    if (a.status === 'signed' && !(me.manager && sp.get('signed') === '1')) return json({ error: 'Only an owner or admin can delete a signed agreement.' }, 403)
    // Same status as we checked: one signed a moment ago isn't deleted as a draft.
    const { data, error } = await db.from('agreements').delete().eq('company_id', companyId).eq('id', id).eq('status', a.status).select('id')
    if (error) throw error
    if (!data?.length) return json({ error: 'This agreement just changed. Refresh to see it.' }, 409)
    await audit(req, db, companyId, 'agreement_deleted', `Deleted ${logName(a)}${a.status === 'signed' ? ' (signed)' : ''}`, { agreement_id: id, status: a.status })
    return json({ ok: true })
  } catch (e: any) { return failed(e, 'The agreement couldn’t be deleted. Please try again.') }
}
