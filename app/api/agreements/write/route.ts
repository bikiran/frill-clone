import { NextRequest } from 'next/server'
import { guardAiRequest } from '@/lib/rate-limit'
import { writeAgreement } from '@/lib/ai-agreement'
import { agreementsDb, agreementsAccess, json, failed } from '@/lib/agreements/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// POST { companyId, describe } → a drafted agreement { title, body, checks,
// adminsOnly, note }. Nothing is saved or sent: the page makes a draft of it.
export async function POST(req: NextRequest) {
  try {
    const db = agreementsDb()
    const b = await req.json().catch(() => ({}))
    const companyId = String(b.companyId || '')
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    const guard = await guardAiRequest(req, companyId, 'ai_agreement')
    if (!guard.ok) return guard.response!
    const { data: co } = await db.from('companies').select('name, industry').eq('id', companyId).maybeSingle()
    const r = await writeAgreement({ describe: String(b.describe || ''), business: { name: co?.name, industry: co?.industry } }, companyId, db)
    if ('error' in r) return json({ error: r.error }, 422)
    return json(r)
  } catch (e: any) { return failed(e, 'Colvy AI couldn’t write that. Please try again.') }
}
