// Runnable tests for replacing a business's number from the super admin
// (app/api/admin/assign-number, "Replaces"): a customer sold the wrong area's
// number gets one bought by hand in Twilio, and it takes over the old one —
// primary, outlet, call settings, price, conversations, and the number calls
// and texts go out from — while the old one is marked released.
//
//   npx tsx scripts/replace-number.test.mjs
//
// Zero-dependency: the route makes its own database client and Twilio calls,
// so a stub answers both from made-up rows. Nothing is changed in Twilio
// beyond the stub, and nothing leaves this machine. Exits non-zero if any
// check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'http://127.0.0.1:1'
process.env.TWILIO_MASTER_ACCOUNT_SID = 'ACtest0000000000000000000000000000'
process.env.TWILIO_MASTER_AUTH_TOKEN = 'test-only'

const { SUPER_ADMIN } = await import('../lib/company-access.ts')

let tables = {}
let account = []       // numbers in Colvy's Twilio account
let webhooksSet = []
let outside = []
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  if (u.pathname === '/auth/v1/user') {
    const who = headers.get('authorization')
    return who === 'Bearer admin' ? json({ id: 'u-admin', email: SUPER_ADMIN }) : who === 'Bearer owner' ? json({ id: 'u-owner', email: 'owner@example.test' }) : json({ message: 'bad token' }, 401)
  }
  if (u.pathname.startsWith('/rest/v1/')) {
    const rows = (tables[u.pathname.slice('/rest/v1/'.length)] ||= [])
    const filters = [...u.searchParams].flatMap(([k, v]) =>
      v.startsWith('eq.') ? [r => String(r[k]) === v.slice(3)] : v.startsWith('neq.') ? [r => String(r[k]) !== v.slice(4)] : [])
    const hit = () => rows.filter(r => filters.every(f => f(r)))
    const one = /vnd\.pgrst\.object/.test(headers.get('accept') || '')
    const answer = list => one ? (list.length ? json(list[0]) : json({ message: 'none' }, 406)) : json(list)
    if (method === 'POST') { const b = JSON.parse(init.body); const list = Array.isArray(b) ? b : [b]; rows.push(...list.map((r, i) => ({ id: `${u.pathname.split('/').pop()}-${rows.length + i + 1}`, ...r }))); return answer(list) }
    if (method === 'PATCH') { const b = JSON.parse(init.body); const h = hit(); h.forEach(r => Object.assign(r, b)); return answer(h) }
    return answer(hit())
  }
  if (u.hostname === 'api.twilio.com') {
    if (u.pathname.endsWith('/IncomingPhoneNumbers.json') && method === 'GET') {
      const want = u.searchParams.get('PhoneNumber')
      return json({ incoming_phone_numbers: account.filter(a => a.phone_number === want) })
    }
    const m = u.pathname.match(/\/IncomingPhoneNumbers\/(PN\w+)\.json$/)
    if (m && method === 'POST') { webhooksSet.push(m[1]); return json({ sid: m[1] }) }
  }
  outside.push(`${method} ${url}`)
  return json({})
}

const { NextRequest } = await import('next/server')
const { POST } = await import('../app/api/admin/assign-number/route.ts')

const CO = 'co-1', OTHER = 'co-2'
const OLD = '+61255550101', NEW = '+61390001111', SPARE = '+61390002222'
const fresh = () => {
  account = [{ phone_number: NEW, sid: 'PNnew' }, { phone_number: SPARE, sid: 'PNspare' }, { phone_number: OLD, sid: 'PNold' }]
  webhooksSet = []; outside = []
  tables = {
    companies: [{ id: CO, name: 'Welbourn Studio' }, { id: OTHER, name: 'Elsewhere' }],
    twilio_integrations: [{ id: 'ti-1', company_id: CO, phone_number: OLD, number_sid: 'PNold', stripe_subscription_id: 'sub_123', monthly_cost: 15 }],
    phone_numbers: [
      { id: 'pn-old', company_id: CO, phone_number: OLD, provider: 'twilio', twilio_sid: 'PNold', is_primary: true, status: 'active', location_id: 'loc-1', label: 'Studio', monthly_cost: 15, is_free: false },
      { id: 'pn-x', company_id: OTHER, phone_number: '+61255550199', status: 'active', is_primary: true },
    ],
    company_locations: [{ id: 'loc-1', company_id: CO, phone_number_id: 'pn-old' }],
    call_routing: [{ id: 'cr-1', company_id: CO, phone_number: OLD, config: { strategy: 'sequential', ringSeconds: 25 } }],
    conversations: [
      { id: 'cv-1', company_id: CO, channel_number: OLD },
      { id: 'cv-2', company_id: CO, channel_number: '+61400000777' },
      { id: 'cv-3', company_id: OTHER, channel_number: OLD },
    ],
  }
}
const assign = async (body, token = 'admin') => {
  const res = await POST(new NextRequest('http://127.0.0.1:1/api/admin/assign-number', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ companyId: CO, makePrimary: true, ...body }) }))
  return { status: res.status, ...(await res.json()) }
}
const row = n => tables.phone_numbers.find(r => r.company_id === CO && r.phone_number === n)

console.log('Replacing the 02 with an 03')
{
  fresh()
  const r = await assign({ phoneNumber: NEW, replaces: OLD })
  ok(r.ok && r.replaced === OLD && r.isPrimary === true, 'the 03 replaces the 02', r)
  ok(webhooksSet.includes('PNnew'), 'its calls and texts are pointed at Colvy')
  const n = row(NEW), o = row(OLD)
  ok(n?.is_primary === true && n.status === 'active', 'the 03 is the primary number', n)
  ok(n?.location_id === 'loc-1' && n.label === 'Studio' && Number(n.monthly_cost) === 15 && n.is_free === false, 'with the 02’s outlet, label and price', n)
  ok(o?.status === 'released' && o.is_primary === false && o.location_id === null, 'the 02 is marked released', o)
  const ti = tables.twilio_integrations[0]
  ok(ti.phone_number === NEW && ti.number_sid === 'PNnew', 'calls and texts go out from the 03', ti)
  ok(ti.stripe_subscription_id === 'sub_123', 'her subscription carries on unchanged')
  ok(tables.company_locations[0].phone_number_id === n?.id, 'the outlet points at the 03')
  ok(tables.call_routing.some(c => c.phone_number === NEW && c.config?.strategy === 'sequential' && c.company_id === CO), 'its call settings carry over', tables.call_routing)
  ok(tables.conversations.find(c => c.id === 'cv-1').channel_number === NEW, 'conversations on the 02 carry on from the 03')
  ok(tables.conversations.find(c => c.id === 'cv-2').channel_number === '+61400000777' && tables.conversations.find(c => c.id === 'cv-3').channel_number === OLD, 'other lines and other businesses are left alone')
  ok(tables.phone_numbers.find(r => r.id === 'pn-x').is_primary === true, 'another business’s primary number is untouched')
}

console.log('Refused')
{
  fresh()
  ok((await assign({ phoneNumber: NEW, replaces: '+61255550199' })).status === 400, 'a number that isn’t this business’s')
  ok((await assign({ phoneNumber: OLD, replaces: OLD })).status === 400, 'the same number')
  ok((await assign({ phoneNumber: '+61390009999', replaces: OLD })).status === 404, 'a number that isn’t in Colvy’s Twilio account')
  ok(row(OLD).status === 'active' && tables.twilio_integrations[0].phone_number === OLD, 'and nothing changes', row(OLD))
  ok((await assign({ phoneNumber: NEW, replaces: OLD }, 'owner')).status === 403, 'anyone but the super admin')
}

console.log('Assigning without replacing')
{
  fresh()
  const r = await assign({ phoneNumber: SPARE, makePrimary: false })
  ok(r.ok && !r.replaced && row(SPARE)?.is_primary === false, 'added as another number', r)
  ok(tables.twilio_integrations[0].phone_number === OLD && tables.twilio_integrations[0].number_sid === 'PNold', 'calls still go out from the primary number', tables.twilio_integrations[0])
  ok(row(OLD).status === 'active' && row(OLD).is_primary === true, 'the primary stays as it was')

  fresh()
  const p = await assign({ phoneNumber: SPARE })
  ok(p.ok && row(SPARE)?.is_primary === true && row(OLD).is_primary === false, 'made primary', p)
  ok(tables.twilio_integrations[0].phone_number === SPARE, 'and calls go out from it (they stayed on the old number before)', tables.twilio_integrations[0])
  ok(row(OLD).status === 'active', 'the old number is kept, not released')
}

ok(outside.length === 0, 'nothing else was called', outside)
console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)
