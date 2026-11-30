// Runnable tests for buying a business number in the area the customer chose:
// "Buy a number" with Melbourne chosen buys an 03 (it bought the first
// Australian number Twilio listed, often a Sydney 02), and a picked number
// that can't be bought after payment is swapped only for one in the same area.
//
//   npx tsx scripts/number-area.test.mjs
//
// Zero-dependency: the routes make their own database client and Twilio
// calls, so a stub answers both from made-up rows and a made-up Twilio
// inventory. Nothing is bought and nothing leaves this machine. Exits non-zero
// if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:1'
process.env.TWILIO_MASTER_ACCOUNT_SID = 'ACtest0000000000000000000000000000'
process.env.TWILIO_MASTER_AUTH_TOKEN = 'test-only'

// ── The stubbed network ─────────────────────────────────────────────────────
let tables = {}
let inventory = []        // what Twilio has for sale, in the order it lists them
let taken = new Set()     // numbers whose purchase fails ("not available")
let bought = []
let outside = []
const OWNER = 'u-owner'
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  // Supabase Auth: the signed-in owner.
  if (u.pathname === '/auth/v1/user') {
    return headers.get('authorization') === 'Bearer good' ? json({ id: OWNER, email: 'owner@example.test', aud: 'authenticated' }) : json({ message: 'bad token' }, 401)
  }
  // The database: rows filtered by col=eq.value.
  if (u.pathname.startsWith('/rest/v1/')) {
    const rows = (tables[u.pathname.slice('/rest/v1/'.length)] ||= [])
    const filters = [...u.searchParams].filter(([, v]) => v.startsWith('eq.')).map(([k, v]) => r => String(r[k]) === v.slice(3))
    const hit = () => rows.filter(r => filters.every(f => f(r)))
    const one = /vnd\.pgrst\.object/.test(headers.get('accept') || '')
    const answer = list => one ? (list.length ? json(list[0]) : json({ message: 'none' }, 406)) : json(list)
    if (method === 'POST') { const b = JSON.parse(init.body); const list = Array.isArray(b) ? b : [b]; rows.push(...list.map(r => ({ id: `${rows.length + 1}`, ...r }))); return answer(list) }
    if (method === 'PATCH') { const b = JSON.parse(init.body); const h = hit(); h.forEach(r => Object.assign(r, b)); return answer(h) }
    return answer(hit())
  }
  // Twilio: the inventory, and buying from it.
  if (u.hostname === 'api.twilio.com') {
    const kind = (u.pathname.match(/AvailablePhoneNumbers\/AU\/(\w+)\.json/) || [])[1]
    if (kind) {
      const contains = u.searchParams.get('Contains')
      const inLocality = u.searchParams.get('InLocality')
      const sms = u.searchParams.get('SmsEnabled')
      const matches = n => !contains || (n.phone_number.length === contains.length && [...contains].every((c, i) => c === '*' || c === n.phone_number[i]))
      const list = inventory.filter(n => n.kind === kind && matches(n) && (!inLocality || n.locality === inLocality) && (sms !== 'true' || n.sms !== false))
      return json({ available_phone_numbers: list.slice(0, Number(u.searchParams.get('PageSize') || 10)) })
    }
    if (u.pathname.endsWith('/IncomingPhoneNumbers.json') && method === 'POST') {
      const pn = new URLSearchParams(init.body).get('PhoneNumber')
      if (taken.has(pn)) return json({ code: 21422, message: `PhoneNumber ${pn} is not available.`, status: 400 }, 400)
      bought.push(pn)
      return json({ sid: `PN${bought.length}`, phone_number: pn })
    }
  }
  outside.push(`${method} ${url}`)
  return json({})
}

const n = (phone_number, kind = 'Local', locality = null, sms = true) => ({ phone_number, kind, locality, sms })
// Twilio's first page leads with Sydney numbers, as it did for the customer.
const SYD1 = '+61255550101', SYD2 = '+61255550102', MEL1 = '+61390001111', MEL2 = '+61390002222', MOB1 = '+61412000111', MOB2 = '+61412000222'
const stock = () => [n(SYD1, 'Local', 'Sydney'), n(SYD2, 'Local', 'Sydney'), n(MEL1, 'Local', 'Melbourne'), n(MEL2, 'Local', 'Melbourne'), n(MOB1, 'Mobile'), n(MOB2, 'Mobile')]

const CO = 'co-1'
const fresh = (extra = {}) => {
  tables = { companies: [{ id: CO, owner_id: OWNER, name: 'Welbourn Studio', free_number_credits: 1, ...extra }], team_members: [], phone_numbers: [], twilio_integrations: [], number_regulatory_bundles: [], company_locations: [] }
  inventory = stock(); taken = new Set(); bought = []; outside = []
}

const nt = await import('../lib/number-types.ts')
const pn = await import('../lib/platform-number.ts')
const { NextRequest } = await import('next/server')
const { internalHeaders } = await import('../lib/internal-call.ts')
const finalize = (await import('../app/api/twilio/number-finalize/route.ts')).POST
const webhookBuy = (await import('../app/api/twilio/number/route.ts')).POST

const callFinalize = async (body) => {
  const res = await finalize(new NextRequest('http://127.0.0.1:1/api/twilio/number-finalize', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer good' }, body: JSON.stringify({ companyId: CO, free: true, ...body }) }))
  return { status: res.status, ...(await res.json()) }
}
const callWebhookBuy = async (body) => {
  const res = await webhookBuy(new NextRequest('http://127.0.0.1:1/api/twilio/number', { method: 'POST', headers: internalHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ companyId: CO, ...body }) }))
  return { status: res.status, ...(await res.json()) }
}

console.log('Which area a number must be in')
{
  ok(nt.sameAreaPrefix('+61390001111') === '+613' && nt.sameAreaPrefix('03 9000 1111') === '+613', 'an 03 number, however written → 03')
  ok(nt.sameAreaPrefix('+61412000111') === '+614' && nt.sameAreaPrefix('+611800123456') === '+611800', 'a mobile → mobile; an 1800 → 1800')
  ok(nt.areaPrefixFor({ type: 'local', city: 'Melbourne' }) === '+613' && nt.areaPrefixFor({ type: 'local', city: 'Perth' }) === '+618', 'a city → its area code')
  ok(nt.areaPrefixFor({ type: 'local', city: 'Melbourne', like: SYD1 }) === '+612', 'a stand-in for a picked number keeps the picked number’s area')
  ok(nt.areaPrefixFor({ type: 'local' }) === null && nt.areaPrefixFor({ type: 'mobile' }) === '+614', 'no city for a landline → any; a mobile is a mobile')
  ok(nt.patternForPrefix('+613') === '+613********' && nt.patternForPrefix('+611800') === '+611800******', 'search patterns the length of a whole number')
  ok(pn.areaWords({ type: 'local', city: 'Melbourne' }) === 'Melbourne (03)' && pn.areaWords({ type: 'local', like: MEL1 }) === '03' && pn.areaWords({ type: 'mobile' }) === 'mobile', 'how the area is said')
}

console.log('"Buy a number" with Melbourne chosen (no number picked)')
{
  fresh()
  const r = await callFinalize({ numberType: 'local', locality: 'Melbourne' })
  ok(r.ok && r.phoneNumber?.startsWith('+613'), 'buys a Melbourne 03, though Twilio lists Sydney 02s first', r)
  ok(bought.length === 1 && !bought.some(b => b.startsWith('+612')), 'and never an 02', bought)
  ok(tables.phone_numbers.some(p => p.phone_number === r.phoneNumber && p.company_id === CO), 'recorded as the business’s number')

  fresh()
  const syd = await callFinalize({ numberType: 'local', locality: 'Sydney' })
  ok(syd.phoneNumber?.startsWith('+612'), 'Sydney chosen → an 02', syd)

  fresh()
  inventory = inventory.filter(x => !x.phone_number.startsWith('+613'))
  const none = await callFinalize({ numberType: 'local', locality: 'Melbourne' })
  ok(none.status === 502 && /Melbourne \(03\)/.test(none.error || ''), 'no 03 free → says so, instead of buying an 02', none)
  ok(bought.length === 0, 'nothing bought', bought)
  ok(tables.companies[0].free_number_credits === 1, 'and the free number is handed back')

  fresh()
  const any = await callFinalize({ numberType: 'local' })
  ok(any.ok && bought.length === 1, 'no city given at all → any number, as before', any)
}

console.log('A picked number that can’t be bought after payment')
{
  fresh()
  taken = new Set([MEL1])
  const r = await callFinalize({ numberType: 'local', phoneNumber: MEL1 })
  ok(r.ok && r.phoneNumber === MEL2 && r.substituted === true, 'another 03 is bought instead', r)
  ok(!bought.some(b => b.startsWith('+612')), 'never an 02', bought)
  ok(/The number you picked, \(03\) 9000 1111, couldn’t be set up once payment went through, so we set up another 03 number instead\./.test(r.notice || ''), 'and the customer is told', r.notice)

  fresh()
  taken = new Set([MEL1, MEL2])
  const none = await callFinalize({ numberType: 'local', phoneNumber: MEL1 })
  ok(none.status === 502 && bought.length === 0, 'no other 03 can be bought → nothing is bought', { none, bought })
  ok(tables.companies[0].free_number_credits === 1, 'and the free number is handed back')

  fresh()
  inventory = inventory.filter(x => x.phone_number !== MEL2)
  taken = new Set([MEL1])
  const gone = await callFinalize({ numberType: 'local', phoneNumber: MEL1 })
  ok(gone.status === 502 && /isn’t another 03 number free/.test(gone.error || '') && bought.length === 0, 'no other 03 for sale → says so, no 02 bought', gone)

  fresh()
  taken = new Set([MOB1])
  const mob = await callFinalize({ numberType: 'mobile', phoneNumber: MOB1 })
  ok(mob.ok && mob.phoneNumber === MOB2, 'a mobile is swapped for a mobile', mob)

  fresh()
  const fine = await callFinalize({ numberType: 'local', phoneNumber: MEL1 })
  ok(fine.ok && fine.phoneNumber === MEL1 && !fine.substituted && !fine.notice, 'the picked number buys as before when it can', fine)
}

console.log('The Stripe webhook’s purchase (it can get there first)')
{
  fresh({ free_number_credits: 0 })
  const r = await callWebhookBuy({ numberType: 'local', locality: 'Melbourne' })
  ok(r.ok && r.phoneNumber?.startsWith('+613'), '"Buy a number" with Melbourne → an 03 here too', r)
  fresh({ free_number_credits: 0 })
  const picked = await callWebhookBuy({ numberType: 'local', phoneNumber: MEL2 })
  ok(picked.ok && picked.phoneNumber === MEL2, 'a picked number as before', picked)
}

ok(outside.length === 0, 'nothing else was called', outside)
console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)
