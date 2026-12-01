// Runnable tests for the business number page's number picker and the hand-off
// to the buy screen (/business-phone-number-australia):
//
//   • lib/picked-number   only real Australian numbers are carried, through the
//                         address and this browser, for a few days
//   • lib/number-search   numbers offered for a city carry its area code
//   • /api/public/numbers real numbers for the picker, without signing in:
//                         a city it knows, a few numbers, remembered for 10
//                         minutes, and a limit per visitor
//   • the page's FAQ      leads with the price a business can actually buy
//
//   npx tsx scripts/business-number-landing.test.mjs
//
// Zero-dependency: Twilio is a stub, nothing leaves this machine. Example
// numbers use ACMA's fiction ranges. Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.TWILIO_MASTER_ACCOUNT_SID = 'ACtest0000000000000000000000000000'
process.env.TWILIO_MASTER_AUTH_TOKEN = 'test-only'

const { cleanPick, pickQuery, pickFromParams, readPick, savePick, formatPick, PICK_KEY } = await import('../lib/picked-number.ts')
const { searchAuNumbers } = await import('../lib/number-search.ts')

console.log('The number carried from the page')
{
  ok(cleanPick({ number: '+61355502184', city: 'Melbourne' })?.type === 'local', 'an 03 landline', cleanPick({ number: '+61355502184', city: 'Melbourne' }))
  ok(cleanPick({ number: '+61491570156' })?.type === 'mobile', 'an 04 mobile')
  ok(cleanPick({ number: '+61491570156', city: 'Melbourne' })?.city === undefined, 'a mobile has no city')
  ok(!cleanPick({ number: '+6135550218' }) && !cleanPick({ number: '+15555550100' }) && !cleanPick({ number: 'javascript:alert(1)' }) && !cleanPick({ number: '+61155502184' }), 'nothing else: short, foreign, junk or a non-geographic number')
  ok(cleanPick({ number: '+61355502184', city: '<script>' })?.city === undefined, 'a city that isn’t a plain name is dropped')

  const p = cleanPick({ number: '+61355502184', city: 'Gold Coast' })
  const q = pickQuery(p, true)
  const back = pickFromParams(new URLSearchParams(q))
  ok(back?.number === '+61355502184' && back.city === 'Gold Coast' && new URLSearchParams(q).get('plan') === 'phone', 'it survives the address (the + and the space included)', { q, back })
  ok(pickQuery(null, true) === 'plan=phone' && pickQuery(null) === '', 'the plan alone, or nothing')
  ok(!pickFromParams(new URLSearchParams('pick=%2B6135550')), 'a broken number in the address is ignored')

  ok(formatPick('+61355502184') === '(03) 5550 2184' && formatPick('+61491570156') === '0491 570 156', 'shown the Australian way')

  // This browser keeps it for a few days.
  const mem = new Map()
  globalThis.localStorage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) }
  savePick({ ...p, at: Date.now() })
  ok(readPick()?.number === '+61355502184', 'kept for sign-up and onboarding')
  ok(readPick(Date.now() + 4 * 86_400_000) === null, 'but not after a few days')
  mem.set(PICK_KEY, '{"number":"+15555550100"}')
  ok(readPick() === null, 'and never something that isn’t an Australian number')
}

console.log('Numbers for a city carry its area code')
{
  const svc = { calls: [], async searchAvailableNumbers(p) {
    this.calls.push(p)
    if (p.type === 'mobile') return [{ phone_number: '+61491570156' }, { phone_number: '+61491570159' }, { phone_number: '+6149157' }]
    // The first page mixes areas, like Twilio's does.
    return [{ phone_number: '+61255503317', locality: 'Sydney' }, { phone_number: '+61355502184', locality: 'Melbourne' }, { phone_number: '+61755506610' }, { phone_number: '+61355507731' }, { phone_number: '+61355504402' }, { phone_number: '+61355509999' }]
  } }
  const mel = await searchAuNumbers(svc, { type: 'local', city: 'Melbourne', max: 4 })
  ok(mel.numbers.length === 4 && mel.numbers.every(n => n.phone_number.startsWith('+613')), 'Melbourne gets 03 numbers only, as many as asked', mel.numbers)
  const mob = await searchAuNumbers(svc, { type: 'mobile' })
  ok(mob.numbers.length === 2 && mob.numbers.every(n => /^\+614\d{8}$/.test(n.phone_number)), 'mobiles: complete numbers only', mob.numbers)
  const none = await searchAuNumbers({ async searchAvailableNumbers() { return [] } }, { type: 'local', city: 'Perth' })
  ok(none.numbers.length === 0 && /Perth \(08\)/.test(none.error || ''), 'none free: says which area', none)
  const noMob = await searchAuNumbers({ async searchAvailableNumbers() { return [] } }, { type: 'mobile' })
  ok(!/landline numbers work for both calls and SMS/.test(noMob.error || ''), 'and never that a landline can text', noMob.error)
}

console.log('The picker’s numbers, without signing in')
{
  let twilioCalls = 0
  globalThis.fetch = async (url) => {
    const u = new URL(String(url))
    if (u.hostname === 'api.twilio.com' && /AvailablePhoneNumbers\/AU\/(Local|Mobile)\.json/.test(u.pathname)) {
      twilioCalls++
      const mobile = u.pathname.includes('Mobile')
      const list = mobile
        ? ['+61491570156', '+61491570159', '+61491570313', '+61491570110', '+61491570111']
        : ['+61255503317', '+61355502184', '+61355507731', '+61355504402', '+61355501148', '+61355502273']
      return new Response(JSON.stringify({ available_phone_numbers: list.map(n => ({ phone_number: n })) }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { status: 404 })
  }
  const { NextRequest } = await import('next/server')
  const { GET } = await import('../app/api/public/numbers/route.ts')
  const get = async (qs, ip = '203.0.113.7') => {
    const res = await GET(new NextRequest(`http://127.0.0.1:1/api/public/numbers?${qs}`, { headers: { 'x-forwarded-for': ip } }))
    return { status: res.status, cache: res.headers.get('cache-control'), ...(await res.json()) }
  }

  const mel = await get('type=local&city=Melbourne')
  ok(mel.status === 200 && mel.numbers.length === 4 && mel.numbers.every(n => n.startsWith('+613')), 'four real Melbourne numbers', mel)
  ok(/s-maxage/.test(mel.cache || ''), 'cached at the edge', mel.cache)
  const before = twilioCalls
  await get('type=local&city=Melbourne', '203.0.113.8')
  ok(twilioCalls === before, 'the next visitor in 10 minutes doesn’t search Twilio again', { before, after: twilioCalls })

  const mob = await get('type=mobile')
  ok(mob.numbers.length === 4 && mob.numbers.every(n => n.startsWith('+614')), 'mobiles too', mob)
  ok((await get('type=local&city=Atlantis')).status === 400 && (await get('type=local')).status === 400, 'a city it doesn’t know is refused')

  let last
  for (let i = 0; i < 31; i++) last = await get('type=mobile', '198.51.100.9')
  ok(last.status === 429, 'one visitor can’t search without limit', last)
}

console.log('The page leads with a price you can buy')
{
  const { BUSINESS_NUMBER_FAQS } = await import('../lib/business-number-faqs.ts')
  const first = BUSINESS_NUMBER_FAQS[0]
  ok(/A\$35 a month, all in/.test(first.a) && /14 days are free/.test(first.a), 'the first answer is A$35 all in, 14 days free', first.a)
  ok(!BUSINESS_NUMBER_FAQS.some(f => /Contact us to cancel/i.test(f.a)), 'no “contact us to cancel”: it’s done in the app')
  ok(BUSINESS_NUMBER_FAQS.some(f => /Is there a free trial/.test(f.q)) && BUSINESS_NUMBER_FAQS.some(f => /private/.test(f.q)), 'trial and privacy answered')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
