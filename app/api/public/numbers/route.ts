import { NextRequest, NextResponse } from 'next/server'
import { platformTwilio } from '@/lib/twilio-platform'
import { searchAuNumbers } from '@/lib/number-search'
import { AU_CITY_NDC } from '@/lib/number-types'
import { checkBurst, callerKey } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

// GET /api/public/numbers?type=local&city=Melbourne | ?type=mobile
//
// Real Australian numbers available right now, for the number picker on
// /business-phone-number-australia: a visitor chooses one before signing up,
// and it's carried through sign-up to the buy screen (lib/picked-number). No
// sign-in. A few numbers per city, remembered for 10 minutes per server (and
// cached at the edge), so a busy page doesn't search Twilio for each visitor;
// a burst limit per visitor on top. Nothing is held: the number is bought when
// the business finishes setting up, and another of the same area is offered if
// it's gone by then.
const TTL_MS = 10 * 60_000
const store = globalThis as unknown as { __colvyPublicNumbers?: Map<string, { at: number; numbers: string[] }> }
const cache = () => (store.__colvyPublicNumbers ||= new Map())

export async function GET(req: NextRequest) {
  const type = req.nextUrl.searchParams.get('type') === 'mobile' ? 'mobile' : 'local'
  const city = String(req.nextUrl.searchParams.get('city') || '')
  if (type === 'local' && !AU_CITY_NDC[city]) return NextResponse.json({ error: 'Choose a city' }, { status: 400 })
  if (!checkBurst(`public-numbers:${callerKey(req)}`, 30)) return NextResponse.json({ error: 'Too many searches. Try again in a minute.' }, { status: 429 })

  const key = `${type}:${type === 'local' ? city : ''}`
  const hit = cache().get(key)
  const headers = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' }
  if (hit && Date.now() - hit.at < TTL_MS) return NextResponse.json({ type, city, numbers: hit.numbers }, { headers })

  const svc = platformTwilio()
  if (!svc) return NextResponse.json({ type, city, numbers: [], unavailable: true }, { headers: { 'Cache-Control': 'no-store' } })
  try {
    const found = await searchAuNumbers(svc, { type, city, max: 4 })
    const numbers = found.numbers.map(n => n.phone_number)
    if (numbers.length) cache().set(key, { at: Date.now(), numbers })
    return NextResponse.json({ type, city, numbers }, { headers: numbers.length ? headers : { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ type, city, numbers: [], unavailable: true }, { headers: { 'Cache-Control': 'no-store' } })
  }
}
