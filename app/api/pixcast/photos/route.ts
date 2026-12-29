import { NextRequest, NextResponse } from 'next/server'
import { adminDb } from '@/lib/integration-access'
import { requireCompanyAccess } from '@/lib/company-access'
import { PixcastError, copyPixcast, listPixcast, pixcastKey } from '@/lib/pixcast'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

const MAX_AT_ONCE = 10
const problem = (e: any) => NextResponse.json({ connected: true, error: e instanceof PixcastError ? e.message : 'Something went wrong. Try again.' }, { status: e instanceof PixcastError ? e.status : 500 })

/**
 * The Pixcast side of "Send from gallery" (lib/pixcast). Members only; the key
 * never leaves the server.
 *
 * GET ?companyId=&check=1            → { connected }  (doesn't ask Pixcast)
 * GET ?companyId=&q=&before=         → { connected, photos, nextBefore, leftOut }
 *
 * "photos" are photos and videos (kind says which).
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  const companyId = p.get('companyId') || ''
  const db = adminDb()
  if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  if (p.get('check') === '1') return NextResponse.json({ connected: !!(await pixcastKey(db, companyId).catch(() => null)) })
  try {
    const key = await pixcastKey(db, companyId)
    if (!key) return NextResponse.json({ connected: false, photos: [], nextBefore: null, leftOut: 0 })
    return NextResponse.json({ connected: true, ...(await listPixcast(key, { search: p.get('q') || '', before: p.get('before') })) })
  } catch (e) { return problem(e) }
}

/**
 * POST { companyId, channel, photos: [{ id, name, url, kind }] } → { items: [{ id, title, url, kind, type }] }
 * Copies the chosen ones into Colvy, ready to attach. All or none: one that
 * can't be copied, or that the reply's channel won't take, says why rather than
 * being left out of the message quietly.
 */
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}))
  const companyId = String(b?.companyId || '')
  const db = adminDb()
  if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  const chosen: any[] = Array.isArray(b?.photos) ? b.photos : []
  if (!chosen.length || chosen.length > MAX_AT_ONCE) return NextResponse.json({ error: `Choose up to ${MAX_AT_ONCE} at a time.` }, { status: 400 })
  try {
    if (!(await pixcastKey(db, companyId))) return NextResponse.json({ connected: false, error: 'Pixcast isn’t connected.' }, { status: 409 })
    const copy = async (it: any) => ({
      id: `pixcast:${it?.id}`, title: String(it?.name || '').slice(0, 200) || (it?.kind === 'video' ? 'Video' : 'Photo'), ...(await copyPixcast(db, companyId, it, String(b?.channel || ''))),
    })
    const items: any[] = new Array(chosen.length)
    const isVideo = (it: any) => it?.kind === 'video'
    // Photos together (settled, so no copy is still running when this answers),
    // then videos one by one: each is held in memory while it's copied.
    const photos = await Promise.allSettled(chosen.map(async (it, i) => { if (!isVideo(it)) items[i] = await copy(it) }))
    const failed = photos.find(c => c.status === 'rejected')
    if (failed) throw (failed as PromiseRejectedResult).reason
    for (const [i, it] of chosen.entries()) if (isVideo(it)) items[i] = await copy(it)
    return NextResponse.json({ connected: true, items })
  } catch (e) { return problem(e) }
}
