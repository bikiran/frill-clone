import { NextRequest } from 'next/server'
import { audit } from '@/lib/activity-logging'
import { agreementsDb, agreementsAccess, loadAgreement, json, clip, failed, logEvent, logName } from '@/lib/agreements/server'
import { cleanSignature, cleanChecks } from '@/lib/agreements/core'

export const dynamic = 'force-dynamic'

// POST { companyId, action, … }
//   reopen           take it back to a draft to change it (their link says it's being updated)
//   cancel           they can no longer sign it
//   sign_business    { name, role?, signature }   the business's own signature, on a draft
//   unsign_business
//   duplicate        a new draft with the same wording, for someone else
//   save_template    { name }

type Ctx = { params: Promise<{ id: string }> }

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const { id } = await ctx.params
    const db = agreementsDb()
    const b = await req.json().catch(() => ({}))
    const companyId = String(b.companyId || '')
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    const a = await loadAgreement(db, companyId, id, me.manager)
    if (!a) return json({ error: 'Agreement not found.' }, 404)
    const who = { id: me.userId, name: me.name }, now = new Date().toISOString()
    // Only while it still has the status we looked at: they may be signing right now.
    const change = async (p: any) => {
      const { data, error } = await db.from('agreements').update({ ...p, updated_at: now }).eq('company_id', companyId).eq('id', id).eq('status', a.status).select('id')
      if (error) throw error
      return !!data?.length
    }
    const moved = () => json({ error: 'This agreement just changed. Refresh to see it.' }, 409)

    switch (String(b.action)) {
      case 'reopen': {
        if (!['sent', 'declined', 'cancelled'].includes(a.status)) return json({ error: a.status === 'signed' ? 'It’s signed, so it can’t change. Make a copy instead.' : 'This is already a draft.' }, 409)
        if (!(await change({ status: 'draft', sent_doc: null, sent_hash: null, viewed_at: null, declined_at: null, declined_reason: null }))) return moved()
        await logEvent(db, a, 'reopened', 'Took it back to change it', who)
        return json({ ok: true })
      }
      case 'cancel': {
        if (a.status !== 'sent') return json({ error: 'Only one that’s waiting for a signature can be cancelled.' }, 409)
        if (!(await change({ status: 'cancelled' }))) return moved()
        await logEvent(db, a, 'cancelled', 'Cancelled it', who)
        await audit(req, db, companyId, 'agreement_cancelled', `Cancelled ${logName(a)}`, { agreement_id: id })
        return json({ ok: true })
      }
      case 'sign_business': {
        if (a.status !== 'draft') return json({ error: 'Sign it before you send it.' }, 409)
        const signature = cleanSignature(b.signature), name = clip(b.name, 120)
        if (name.length < 2) return json({ error: 'Type your name.' }, 400)
        if (!signature) return json({ error: 'Add your signature first.' }, 400)
        const business_signature = { ...signature, name, role: clip(b.role, 80) || null, at: now, user_id: me.userId }
        if (!(await change({ business_signature }))) return moved()
        await logEvent(db, a, 'business_signed', `Signed for the business as ${name}`, who)
        return json({ business_signature })
      }
      case 'unsign_business': {
        if (a.status !== 'draft') return json({ error: 'It’s already been sent.' }, 409)
        return (await change({ business_signature: null })) ? json({ ok: true }) : moved()
      }
      case 'duplicate': {
        const { data, error } = await db.from('agreements').insert({
          company_id: companyId, title: a.title, body: a.body, checks: cleanChecks(a.checks), admins_only: a.admins_only, created_by: me.userId, created_by_name: me.name,
        }).select('*').single()
        if (error) throw error
        await logEvent(db, data, 'created', 'Started from a copy', who)
        return json({ agreement: { id: data.id } })
      }
      case 'save_template': {
        const name = clip(b.name, 80) || a.title
        const { data, error } = await db.from('agreement_templates').insert({
          company_id: companyId, name, title: a.title, body: a.body, checks: cleanChecks(a.checks), admins_only: a.admins_only, created_by: me.userId, created_by_name: me.name,
        }).select('id, name').single()
        if (error) throw error
        return json({ template: data })
      }
      default: return json({ error: 'Unknown action.' }, 400)
    }
  } catch (e: any) { return failed(e, 'That didn’t work. Please try again.') }
}
