import { NextRequest, NextResponse } from 'next/server'
import { adminDb } from '@/lib/integration-access'
import { requireCompanyAccess } from '@/lib/company-access'
import { PixcastError, copyPixcastPhoto, listPixcastPhotos, pixcastKey } from '@/lib/pixcast'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const MAX_AT_ONCE = 10
const problem = (e: any) => NextResponse.json({ connected: true, error: e instanceof PixcastError ? e.message : 'Something went wrong. Try again.' }, { status: e instanceof PixcastError ? e.status : 500 })

/**
 * The Pixcast side of "Send from gallery" (lib/pixcast). Members only; the key
 * never leaves the server.
 *
 * GET ?companyId=&check=1            → { connected }  (doesn't ask Pixcast)
 * GET ?companyId=&q=&before=         → { connected, photos, nextBefore }
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams
  const companyId = p.get('companyId') || ''
  const db = adminDb()
  if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  const key = await pixcastKey(db, companyId)
  if (!key || p.get('check') === '1') return NextResponse.json({ connected: !!key, photos: [], nextBefore: null })
  try { return NextResponse.json({ connected: true, ...(await listPixcastPhotos(key, { search: p.get('q') || '', before: p.get('before') })) }) } catch (e) { return problem(e) }
}

/**
 * POST { companyId, photos: [{ id, name, url }] } → { items: [{ id, title, url, kind }] }
 * Copies the chosen photos into Colvy, ready to attach. All or none: one that
 * can't be copied says why, rather than being left out of the message quietly.
 */
export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({}))
  const companyId = String(b?.companyId || '')
  const db = adminDb()
  if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
  if (!(await pixcastKey(db, companyId))) return NextResponse.json({ connected: false, error: 'Pixcast isn’t connected.' }, { status: 409 })
  const photos: any[] = Array.isArray(b?.photos) ? b.photos : []
  if (!photos.length || photos.length > MAX_AT_ONCE) return NextResponse.json({ error: `Choose up to ${MAX_AT_ONCE} photos at a time.` }, { status: 400 })
  try {
    // Settled, so no copy is still running when this answers.
    const copies = await Promise.allSettled(photos.map(async ph => ({
      id: `pixcast:${ph?.id}`, title: String(ph?.name || '').slice(0, 200) || 'Photo', kind: 'image', url: await copyPixcastPhoto(db, companyId, ph),
    })))
    const failed = copies.find(c => c.status === 'rejected')
    if (failed) throw (failed as PromiseRejectedResult).reason
    return NextResponse.json({ connected: true, items: copies.map(c => (c as PromiseFulfilledResult<any>).value) })
  } catch (e) { return problem(e) }
}
