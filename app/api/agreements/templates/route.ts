import { NextRequest } from 'next/server'
import { agreementsDb, agreementsAccess, json, isUuid, failed } from '@/lib/agreements/server'

export const dynamic = 'force-dynamic'

// DELETE ?companyId&id   remove one of the business's own templates. (They're
// saved from an agreement: /api/agreements/[id]/action save_template.)
export async function DELETE(req: NextRequest) {
  try {
    const db = agreementsDb()
    const sp = req.nextUrl.searchParams, companyId = sp.get('companyId') || '', id = sp.get('id') || ''
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    if (!isUuid(id)) return json({ error: 'Template not found.' }, 404)
    let q = db.from('agreement_templates').delete().eq('company_id', companyId).eq('id', id)
    if (!me.manager) q = q.eq('admins_only', false)
    const { data, error } = await q.select('id')
    if (error) throw error
    return data?.length ? json({ ok: true }) : json({ error: 'Template not found.' }, 404)
  } catch (e: any) { return failed(e, 'The template couldn’t be deleted. Please try again.') }
}
