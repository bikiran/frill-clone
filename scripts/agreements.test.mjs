// Runnable tests for Agreements (contracts and waivers someone signs online):
// who on the team may see one, the blanks, freezing the wording when it's sent,
// signing exactly what was read, and who gets told.
//
//   npx tsx scripts/agreements.test.mjs
//
// Zero-dependency: stubs answer the database (PostgREST), texts, emails and the
// AI. Made-up business and people; nothing leaves the machine. Exits non-zero
// on failure.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'https://colvy.com'
process.env.RESEND_API_KEY = 'test-only'

// ── A small PostgREST stand-in ──────────────────────────────────────────────
let tables = {}
let seq = 0
let fail = null   // (method, table, body) → a PostgREST error to answer with
const UNIQUE = {}
// Unique indexes on expressions: (existing row, new row) → clash?
const UNIQUE_FN = {}
// Column defaults the database would fill in.
const DEFAULTS = { agreements: { status: 'draft', updated_at: '2026-11-01T00:00:00.000Z', fields: {}, token: null, contact_id: null, admins_only: false } }
const tick = () => new Promise(r => setTimeout(r, 1))

const unquote = v => v.replace(/^"(.*)"$/, '$1')
const listOf = v => v.replace(/^\(|\)$/g, '').split(',').map(s => unquote(s.trim()))
const likeRe = p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*') + '$', 'i')
const field = (r, k) => {
  const [col, ...path] = k.split(/->>?/)
  return path.reduce((v, p) => v?.[p], r[col])
}
function test(op, val) {
  if (op.startsWith('not.')) { const t = test(op.slice(4), val); return r => !t(r) }
  const [o, ...rest] = op.split('.')
  const v = rest.join('.')
  return k => r => {
    const x = field(r, k)
    switch (o) {
      case 'eq': return String(x) === v
      case 'neq': return String(x) !== v
      case 'is': return v === 'null' ? x == null : String(x) === v
      case 'ilike': case 'like': return likeRe(v).test(String(x ?? ''))
      case 'in': return listOf(v).includes(String(x))
      case 'gte': return String(x ?? '') >= v
      case 'lte': return String(x ?? '') <= v
      case 'gt': return String(x ?? '') > v
      case 'lt': return String(x ?? '') < v
      case 'cs': { try { const want = JSON.parse(v); return Array.isArray(x) ? want.every(w => x.includes(w)) : true } catch { return true } }
      default: return true
    }
  }
}
// A filter "col=op.value" (or "col.op.value" inside or=(…)).
const filterOf = (k, v) => {
  if (v.startsWith('not.')) { const f = filterOf(k, v.slice(4)); return r => !f(r) }
  return test(v)(k)
}
function orFilter(v) {
  const parts = listOf(v)  // a,b — values here have no commas
  const fs = parts.map(p => { const m = p.match(/^([^.]+)\.(.*)$/); return m ? filterOf(m[1], m[2]) : () => false })
  return r => fs.some(f => f(r))
}

async function rest(u, method, headers, body) {
  await tick()
  const json = (b, status = 200) => new Response(b === undefined ? null : JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  const name = u.pathname.slice('/rest/v1/'.length)
  const err = fail && fail(method, name, body)
  if (err) return json(err, 400)
  if (name.startsWith('rpc/')) return json(null)
  const rows = (tables[name] ||= [])
  const filters = []
  let order = null, limit = null, offset = 0
  for (const [k, v] of u.searchParams) {
    if (k === 'select' || k === 'columns' || k === 'on_conflict') continue
    if (k === 'order') { const [col, dir] = v.split('.'); order = [col, dir !== 'desc']; continue }
    if (k === 'limit') { limit = Number(v); continue }
    if (k === 'offset') { offset = Number(v); continue }
    if (k === 'or') { filters.push(orFilter(v)); continue }
    filters.push(filterOf(k, v))
  }
  const hit = () => rows.filter(r => filters.every(f => f(r)))
  const one = /vnd\.pgrst\.object/.test(headers.get('accept') || '')
  const answer = list => {
    if (!one) return json(list)
    if (list.length === 1) return json(list[0])
    return json({ code: 'PGRST116', details: `The result contains ${list.length} rows`, hint: null, message: 'JSON object requested, multiple (or no) rows returned' }, 406)
  }
  if (method === 'POST' && u.searchParams.get('on_conflict') && /merge-duplicates/.test(headers.get('prefer') || '')) {
    const keys = u.searchParams.get('on_conflict').split(',')
    const out = []
    for (const n of (Array.isArray(body) ? body : [body])) {
      const have = rows.find(r => keys.every(k => String(r[k]) === String(n[k])))
      if (have) { Object.assign(have, n); out.push(have) } else { const row = { id: (++seq, crypto.randomUUID()), created_at: new Date().toISOString(), ...n }; rows.push(row); out.push(row) }
    }
    return answer(out)
  }
  if (method === 'POST') {
    const list = (Array.isArray(body) ? body : [body]).map(r => ({ id: (++seq, crypto.randomUUID()), created_at: new Date().toISOString(), ...(DEFAULTS[name] || {}), ...r }))
    const keys = UNIQUE[name], same = UNIQUE_FN[name]
    if ((keys && list.some(n => rows.some(r => keys.every(k => String(r[k]) === String(n[k]))))) || (same && list.some(n => rows.some(r => same(r, n))))) {
      return json({ code: '23505', details: null, hint: null, message: `duplicate key value violates unique constraint "${name}_uniq"` }, 409)
    }
    rows.push(...list)
    return answer(list)
  }
  if (method === 'PATCH') { const h = hit(); h.forEach(r => Object.assign(r, body)); return answer(h) }
  if (method === 'DELETE') { const h = hit(); tables[name] = rows.filter(r => !h.includes(r)); return answer(h) }
  let r = hit()
  if (order) { const [k, asc] = order; r = r.slice().sort((a, b) => (String(a[k] ?? '') < String(b[k] ?? '') ? -1 : String(a[k] ?? '') > String(b[k] ?? '') ? 1 : 0) * (asc ? 1 : -1)) }
  const total = r.length
  r = r.slice(offset, offset + Math.min(limit ?? 1000, 1000))   // Supabase answers with 1,000 rows at most
  if (/count=exact/.test(headers.get('prefer') || '')) return new Response(JSON.stringify(r), { status: 206, headers: { 'content-type': 'application/json', 'content-range': `${offset}-${offset + r.length - 1}/${total}` } })
  // Only the columns asked for, as the database answers.
  const cols = u.searchParams.get('select')
  if (cols && !/[*(]/.test(cols)) r = r.map(x => Object.fromEntries(cols.split(',').map(c => [c.trim(), x[c.trim()] ?? null])))
  return answer(r)
}

let outside = [], emailDown = false, optedOut = false, aiAnswer = null
const people = {
  owner: { id: 'aaaaaaaa-0000-4000-8000-000000000001', email: 'owner@example.test' },
  admin: { id: 'aaaaaaaa-0000-4000-8000-000000000002', email: 'admin@example.test' },
  staff: { id: 'aaaaaaaa-0000-4000-8000-000000000003', email: 'staff@example.test' },
  limited: { id: 'aaaaaaaa-0000-4000-8000-000000000004', email: 'limited@example.test' },
  visitor: { id: 'aaaaaaaa-0000-4000-8000-000000000005', email: 'visitor@example.test' },
  stranger: { id: 'aaaaaaaa-0000-4000-8000-000000000006', email: 'stranger@example.test' },
}
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url)), method = String(init.method || 'GET').toUpperCase(), h = new Headers(init.headers || {})
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, h, init.body ? JSON.parse(String(init.body)) : undefined)
  if (u.pathname === '/auth/v1/user') { const p = people[(h.get('authorization') || '').replace(/^Bearer /, '')]; return p ? json({ ...p, aud: 'authenticated' }) : json({ message: 'bad token' }, 401) }
  if (u.hostname === 'api.anthropic.com') return json(aiAnswer(JSON.parse(String(init.body))))
  outside.push({ url: String(u), body: init.body ? JSON.parse(String(init.body)) : null })
  if (u.hostname === 'api.resend.com' && emailDown) return json({ error: 'down' }, 500)
  if (/sms\/send/.test(u.pathname)) return optedOut ? json({ ok: false, optedOut: true }, 409) : json({ ok: true, conversationId: CONV })
  return json({})
}
// Anything that skips fetch must not get out either.
const https = (await import('node:https')).default
https.request = () => { throw new Error('The test tried to reach the internet') }

const { NextRequest } = await import('next/server')
const core = await import('../lib/agreements/core.ts')
const { STARTERS } = await import('../lib/agreements/starters.ts')
const { agreementEmailHtml } = await import('../lib/booking-email.ts')
const { can, canUseFeature } = await import('../lib/permissions.ts')
const { STAFF_ONLY_NOTIFICATION_TYPES } = await import('../lib/notification-types.ts')
const { notificationPath } = await import('../lib/notification-path.ts').then(m => ({ notificationPath: Object.values(m).find(f => typeof f === 'function') }))
const list = await import('../app/api/agreements/route.ts')
const oneR = await import('../app/api/agreements/[id]/route.ts')
const sendR = await import('../app/api/agreements/[id]/send/route.ts')
const actR = await import('../app/api/agreements/[id]/action/route.ts')
const tplR = await import('../app/api/agreements/templates/route.ts')
const writeR = await import('../app/api/agreements/write/route.ts')
const signR = await import('../app/api/sign/[token]/route.ts')

const CO = '11111111-1111-4111-8111-111111111111', OTHER = '11111111-1111-4111-8111-222222222222'
const SAM = 'cccccccc-0000-4000-8000-000000000001', CONV = 'dddddddd-0000-4000-8000-000000000001'
let ip = 1
const world = () => {
  outside = []; emailDown = optedOut = false; fail = null
  tables = {
    companies: [
      { id: CO, owner_id: people.owner.id, name: 'Test & Co', slug: 'test-co', plan: 'enterprise', abn_acn: '11 111 111 111', business_address: '1 Test St', business_mobile: '0491 570 157', accent_color: '#0d9488', booking_settings: { timezone: 'Australia/Melbourne' } },
      { id: OTHER, owner_id: people.stranger.id, name: 'Other', slug: 'other', plan: 'enterprise' },
    ],
    team_members: [
      { id: 't2', company_id: CO, user_id: people.admin.id, role: 'admin', status: 'active', name: 'Ada Admin' },
      { id: 't3', company_id: CO, user_id: people.staff.id, role: 'editor', status: 'active', name: 'Stef Staff', permissions: { agreements: { view: true, edit: true } } },
      { id: 't4', company_id: CO, user_id: people.limited.id, role: 'editor', status: 'active', permissions: { inbox: { view: true } } },
      { id: 't5', company_id: CO, user_id: people.visitor.id, role: 'viewer', status: 'active' },
    ],
    contacts: [{ id: SAM, company_id: CO, name: 'Sam Tester', email: 'sam@example.test', phone: '+61491570156' }],
    conversations: [{ id: CONV, company_id: CO, contact_id: SAM, channel: 'sms', status: 'open', last_message_at: '2026-11-01T00:00:00Z' }],
  }
}
const call = async (fn, who, method, path, body, params) => {
  const r = await fn(new NextRequest(`https://colvy.com${path}`, { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${(ip++ % 250) + 1}`, 'user-agent': 'Test Phone', ...(who ? { authorization: `Bearer ${who}` } : {}) }, body: body ? JSON.stringify(body) : undefined }), { params: Promise.resolve(params || {}) })
  const j = await r.json()   // an agreement has a status of its own
  return { status: r.status, ...j, http: r.status }
}
const A = {
  list: who => call(list.GET, who, 'GET', `/api/agreements?companyId=${CO}`),
  make: (who, b = {}) => call(list.POST, who, 'POST', '/api/agreements', { companyId: CO, title: 'Work at [Property address]', body: '## 1. The work\nFor [Customer name]. Price: [Price].', checks: ['Moving it costs extra.'], ...b }),
  get: (who, id) => call(oneR.GET, who, 'GET', `/api/agreements/${id}?companyId=${CO}`, null, { id }),
  edit: (who, id, b) => call(oneR.PATCH, who, 'PATCH', `/api/agreements/${id}`, { companyId: CO, ...b }, { id }),
  del: (who, id, q = '') => call(oneR.DELETE, who, 'DELETE', `/api/agreements/${id}?companyId=${CO}${q}`, null, { id }),
  send: (who, id, b) => call(sendR.POST, who, 'POST', `/api/agreements/${id}/send`, { companyId: CO, ...b }, { id }),
  act: (who, id, action, b) => call(actR.POST, who, 'POST', `/api/agreements/${id}/action`, { companyId: CO, action, ...b }, { id }),
}
const open = (token, q = '') => call(signR.GET, null, 'GET', `/api/sign/${token}${q}`, null, { token })
const post = (token, b) => call(signR.POST, null, 'POST', `/api/sign/${token}`, b, { token })
const row = id => tables.agreements.find(a => a.id === id)
const PEN = { kind: 'drawn', strokes: [[100, 200, 300, 100, 500, 220], [520, 100, 700, 200]] }
const full = v => ({ action: 'sign', hash: v.hash, name: 'Sam Tester', signature: PEN, checks: [true], agree: true })
const texts = () => outside.filter(o => /sms\/send/.test(o.url)), emails = () => outside.filter(o => /resend/.test(o.url))
/** A filled-in draft for Sam. */
const ready = async (b = {}) => {
  const { agreement } = await A.make('owner', { contactId: SAM, ...b })
  await A.edit('owner', agreement.id, { fields: { 'Property address': '10/5 Test St', Price: '$500' } })
  return agreement.id
}
const sentOut = async (b, how = { channel: 'email' }) => { const id = await ready(b); const r = await A.send('owner', id, how); return { id, r, token: row(id).token } }

console.log('\nThe wording')
{
  const doc = { title: 'For [Customer name]', body: '<p>[Price] at [price], [Installation&nbsp;address] &amp; [Business name]</p>', checks: ['I paid [Price]'] }
  const known = { signer: 'Sam', business: 'Test & Co' }
  const b = core.blanksOf(doc, { price: '$5 <b>' }, known)
  ok(b.map(x => x.label).join('|') === 'Customer name|Price|Installation address|Business name', 'each blank is listed once, in reading order', b)
  const f = core.finalDoc(doc, { price: '$5 <b>' }, known)
  ok(f.title === 'For Sam' && /\$5 &lt;b&gt; at \$5 &lt;b&gt;/.test(f.html) && /Test &amp; Co/.test(f.html) && f.checks[0] === 'I paid $5 <b>', 'every copy of a blank is filled, and what’s typed can’t add code', f)
  ok(core.unfilled(f).join() === 'Installation address', 'what’s still empty is found', core.unfilled(f))
  ok(core.unfilled(core.finalDoc({ ...doc, body: '<p>[<b>Deposit</b>]</p>' }, {}, known)).includes('Deposit'), 'even when it has bold inside')
  ok(!/script|onerror|<img|<video|javascript/i.test(core.cleanBody('<p onclick="x()">Hi<script>alert(1)</script><img src=x onerror=y><a href="javascript:z()">a</a><video src=v></video></p>')), 'code, pictures and video are taken out')
  ok(/<h3/.test(core.cleanBody('## Heading\nText\n\n- one')) && /<li>/.test(core.cleanBody('## Heading\nText\n\n- one')), 'plain text becomes headings and lists')
  const f2 = core.cleanFields({ __proto__: 1, ' Price  now ': ' $5\n' }); ok(f2['price now'] === '$5' && Object.keys(f2).length === 1, 'answers are tidied', f2)
  ok(core.sameBody('<p>say &quot;hi&quot;&nbsp;now</p>', '<p>say "hi" now</p>') && !core.sameBody('<p>a</p>', '<p>b</p>'), 'the same wording written two ways counts as the same')
}

console.log('\nSignatures')
{
  ok(core.cleanSignature(PEN)?.strokes.length === 2, 'a drawn one is kept')
  ok(!core.cleanSignature({ kind: 'drawn', strokes: [[5, 5]] }) && !core.cleanSignature({ kind: 'drawn', strokes: [] }) && !core.cleanSignature(null), 'a dot or nothing isn’t a signature')
  ok(!core.cleanSignature({ kind: 'drawn', strokes: [['a"/><script>', 1, 2, 3]] }), 'only numbers are taken')
  const wild = core.cleanSignature({ kind: 'drawn', strokes: [[-500, 9999, 5000, -20]] }); ok(wild.strokes[0].join() === '0,340,1000,0', 'and they stay on the pad', wild)
  ok(core.cleanSignature({ kind: 'typed', text: ' Sam  Tester ' })?.text === 'Sam Tester' && !core.cleanSignature({ kind: 'typed', text: 'S' }), 'a typed name works too')
}

{
  const b = core.brandOf
  ok(b('#0d9488').on === '#ffffff' && b('#111111').on === '#ffffff' && b('#ffe066').on === '#18181b' && b(null).color === '#18181b' && b('red;}').color === '#18181b', 'the business’s colour carries text people can read')
}

console.log('\nWho can see it')
{
  world()
  const open1 = (await A.make('staff', { adminsOnly: true })).agreement, priv = (await A.make('admin', { title: 'Employment agreement', adminsOnly: true })).agreement
  ok(open1 && !row(open1.id).admins_only && row(priv.id).admins_only, 'only an owner or admin can keep one to owners and admins')
  ok((await A.list('owner')).agreements.length === 2 && (await A.list('staff')).agreements.length === 1, 'staff don’t see it in the list')
  for (const [n, r] of [['open', await A.get('staff', priv.id)], ['change', await A.edit('staff', priv.id, { title: 'x' })], ['send', await A.send('staff', priv.id, { channel: 'link' })], ['copy', await A.act('staff', priv.id, 'duplicate')], ['delete', await A.del('staff', priv.id)]]) ok(r.status === 404, `staff can’t ${n} it`, r)
  for (const who of ['limited', 'visitor', 'stranger']) ok((await A.list(who)).status === 403, `${who}: no access`)
  ok((await A.list(null)).status === 401, 'signed out: no access')
  await A.act('admin', priv.id, 'save_template', { name: 'Staff contract' })
  ok((await A.list('staff')).templates.length === 0 && (await A.list('admin')).templates.length === 1, 'its template is hidden too')
  const t = tables.agreement_templates[0]
  ok((await call(tplR.DELETE, 'staff', 'DELETE', `/api/agreements/templates?companyId=${CO}&id=${t.id}`)).status === 404 && tables.agreement_templates.length === 1, 'and staff can’t delete it')
  ok((await call(oneR.GET, 'stranger', 'GET', `/api/agreements/${open1.id}?companyId=${OTHER}`, null, { id: open1.id })).status === 404, 'another business can’t open it by its number')
  ok(!canUseFeature('editor', { inbox: { view: true } }, 'agreements') && canUseFeature('admin', null, 'agreements'), 'staff with set permissions need it switched on')
}

console.log('\nSending')
{
  world()
  const id = (await A.make('owner', { contactId: SAM })).agreement.id
  const stopped = await A.send('owner', id, { channel: 'email' })
  ok(stopped.status === 400 && stopped.blanks.join() === 'Property address,Price' && row(id).status === 'draft' && !outside.length, 'it isn’t sent with blanks nobody meant to leave', stopped)
  ok((await A.send('owner', (await A.make('owner', { body: '' })).agreement.id, { channel: 'link' })).status === 400, 'an empty one can’t go')
  await A.edit('owner', id, { fields: { 'Property address': '10/5 Test St', Price: '$500' }, expiresOn: '2999-01-31' })
  const inList = (await A.list('owner')).agreements.find(x => x.id === id)
  ok(inList.title === 'Work at 10/5 Test St' && !('fields' in inList), 'the list names it with its blanks filled in', inList)
  const p = await A.send('owner', id, { channel: 'sms', preview: true })
  ok(p.to === '+61491570156' && p.message.includes(p.url) && /^https:\/\/test-co\.colvy\.com\/sign\/[\w-]{24,}$/.test(p.url) && row(id).status === 'draft' && !outside.length, 'the message shows first, and sends nothing', p)
  ok((await open(row(id).token)).status === 404, 'its link opens nothing until it’s sent')
  const s = await A.send('owner', id, { channel: 'sms', message: p.message })
  const a = row(id)
  ok(s.delivered && s.url === p.url && texts().length === 1 && a.status === 'sent' && a.conversation_id === CONV, 'then it goes by text, with the same link', s)
  ok(a.sent_doc.title === 'Work at 10/5 Test St' && /For Sam Tester\. Price: \$500/.test(a.sent_doc.html) && a.sent_doc.business.name === 'Test & Co' && /^[0-9a-f]{64}$/.test(a.sent_hash), 'what they’ll read is frozen, blanks filled', a.sent_doc)
  ok((await A.edit('owner', id, { title: 'New' })).status === 409 && row(id).title === 'Work at [Property address]', 'the wording can’t change after that')
  tables.contacts[0].name = 'Someone Else'; tables.companies[0].name = 'New Name'
  const v = await open(a.token)
  ok(v.doc.title === 'Work at 10/5 Test St' && v.signer === 'Sam Tester' && v.business.name === 'Test & Co', 'even if the customer or business is renamed', v)
  ok(row(id).viewed_at && !tables.agreement_events.filter(e => e.type === 'viewed')[1], 'opening it is noted once')
  ok(!JSON.stringify(v).includes(people.owner.id) && !('signed_ip' in v) && !JSON.stringify(v).includes('sam@example') && v.copyTo === 's•••@example.test', 'the page gives out only what the signer needs', v)
  const again = await A.send('owner', id, { channel: 'email' })
  ok(again.delivered && emails().length === 1 && /Reminder/.test(emails()[0].body.subject) && row(id).sent_hash === a.sent_hash, 'sending again is a reminder with the same wording')
  world(); optedOut = true
  const o = await sentOut({}, { channel: 'sms' }); ok(!o.r.delivered && /opted out/.test(o.r.warning), 'a text that doesn’t go says so', o.r)
  world(); emailDown = true
  const e = await sentOut(); ok(!e.r.delivered && /didn’t send/.test(e.r.warning), 'so does an email', e.r)
  world()
  const n = (await A.make('owner', { body: 'Please read this short agreement.', title: 'Plain', checks: [] })).agreement.id
  ok((await A.send('owner', n, { channel: 'email' })).status === 400, 'with nobody chosen it asks for an address')
  await A.send('owner', n, { channel: 'email', to: 'kim@example.test' })
  ok(row(n).status === 'sent' && row(n).signer_email === 'kim@example.test' && tables.contacts.length === 1, 'an address typed when sending stays on the agreement, not on a customer')
  const priv = await ready({ adminsOnly: true, title: 'Private pay deal' })
  ok((await A.send('owner', priv, { channel: 'sms' })).status === 400 && !texts().length, 'one for owners and admins never goes by text (texts show in the Inbox)')
  await A.send('owner', priv, { channel: 'email' })
  ok(row(priv).status === 'sent' && !(tables.messages || []).some(m => /Private pay/.test(m.content)) && tables.activity_logs.some(l => /owners-only/.test(JSON.stringify(l))) && !JSON.stringify(tables.activity_logs).includes('Private pay'), 'and its name isn’t put in the customer’s conversation or the activity log')
  ok((await A.send('owner', await ready({}), { channel: 'email', message: 'No link here' })).status === 400, 'the message must keep the link')
  const late = await ready(); await A.edit('owner', late, { expiresOn: '2020-01-01' })
  ok((await A.send('owner', late, { channel: 'link' })).status === 400, 'a “sign by” day in the past is stopped')
}

console.log('\nSigning')
{
  world()
  const { id, token } = await sentOut(), v = await open(token); outside = []
  const good = full(v)
  for (const [n, b] of [['no name', { name: ' ' }], ['no signature', { signature: { kind: 'drawn', strokes: [[1, 1]] } }], ['a point not ticked', { checks: [false] }], ['“I agree” not ticked', { agree: 'yes' }]]) {
    const r = await post(token, { ...good, ...b }); ok(r.status === 400 && row(id).status === 'sent', `${n}: not signed`, r)
  }
  ok((await post(token, { ...good, hash: 'f'.repeat(64) })).status === 409 && row(id).status === 'sent', 'a page showing other wording can’t sign it')
  const s = await post(token, { ...good, email: 'someone@example.test' }), a = row(id)
  ok(s.http === 200 && s.signed.name === 'Sam Tester' && a.status === 'signed' && a.signed_ip?.startsWith('203.0.113.') && a.signed_user_agent === 'Test Phone', 'signed, with the time, address and device kept', s)
  ok(emails().length === 1 && emails()[0].body.to[0] === 'sam@example.test' && /Price: \$500/.test(emails()[0].body.html) && /Price: \$500/.test(emails()[0].body.text), 'their copy has the whole wording, and goes to the address on file, not one typed in')
  const told = tables.notifications.map(x => x.user_id).sort()
  ok(told.join() === [people.owner.id, people.admin.id, people.staff.id].join() && tables.notifications.every(x => x.type === 'agreement' && x.link === `/admin/agreements/${id}`), 'the team members who use Agreements get an alert', told)
  ok(tables.messages.some(m => m.conversation_id === CONV && m.is_internal && /^Signed “Work at 10\/5 Test St” \(Sam Tester\)/.test(m.content)), 'the customer’s conversation has a private note')
  ok(!tables.contacts[0].address && tables.contacts[0].email === 'sam@example.test', 'the customer’s own details aren’t touched')
  ok((await post(token, good)).status === 409 && emails().length === 1, 'it can’t be signed twice')
  ok((await post(token, { action: 'decline' })).status === 409 && (await A.act('owner', id, 'reopen')).status === 409 && (await A.act('owner', id, 'cancel')).status === 409 && row(id).status === 'signed', 'a signed one can’t be declined, changed or cancelled')
  ok((await A.del('staff', id, '&signed=1')).status === 403 && (await A.del('owner', id)).status === 403 && (await A.del('owner', id, '&signed=1')).ok, 'only an owner or admin who says so can delete it')

  world()
  const two = await sentOut(), t2 = await open(two.token)
  const both = await Promise.all([post(two.token, full(t2)), post(two.token, full(t2))])
  ok(both.filter(r => r.http === 200).length === 1 && emails().filter(e => /signed copy/i.test(e.body.subject)).length === 1, 'two taps at once sign it once')
}
{
  world()
  const { id, token } = await sentOut(), v = await open(token)
  await A.act('owner', id, 'reopen')
  const w = await open(token); ok(w.status === 'updating' && !w.doc && (await post(token, full(v))).status === 409, 'taken back to change: the link says so and can’t be signed', w)
  await A.edit('owner', id, { body: 'New wording for everyone to read, now with a price of [Price].' }); await A.send('owner', id, { channel: 'link' })
  const old = await post(token, full(v)); ok(row(id).token === token && old.status === 409 && old.reload && row(id).status === 'sent', 'sent again: an old page can’t sign the new wording', old)
  const v2 = await open(token); ok(/New wording/.test(v2.doc.html) && (await post(token, full(v2))).http === 200, 'the same link opens and signs the new one')
  world()
  const d = await sentOut(); outside = []
  await post(d.token, { action: 'decline', reason: 'The price is wrong' })
  ok(row(d.id).status === 'declined' && row(d.id).declined_reason === 'The price is wrong' && tables.notifications.length === 3 && tables.messages.some(m => /Didn’t agree/.test(m.content)), 'saying no tells the team why')
  world()
  const c = await sentOut(); await A.act('owner', c.id, 'cancel')
  const cv = await open(c.token); ok(cv.status === 'cancelled' && !cv.doc && (await post(c.token, full({ hash: row(c.id).sent_hash }))).status === 409, 'a cancelled one shows no wording and can’t be signed')
  world()
  const x = await sentOut(); row(x.id).expires_on = '2020-01-01'
  const xv = await open(x.token); ok(xv.expired && (await post(x.token, full(xv))).status === 409 && row(x.id).status === 'sent', 'after the last day it can’t be signed')
  world()
  const pr = await sentOut({ adminsOnly: true }), pv = await open(pr.token); await post(pr.token, full(pv))
  ok(tables.notifications.map(n => n.user_id).sort().join() === [people.owner.id, people.admin.id].join() && !(tables.messages || []).length, 'one for owners and admins alerts only them')
  world()
  const nob = (await A.make('owner', { title: 'Plain', body: 'Please read this short agreement.', checks: [] })).agreement.id; await A.send('owner', nob, { channel: 'link' })
  const nv = await open(row(nob).token); ok(nv.copyTo === '' && (await post(row(nob).token, { ...full(nv), email: 'nope' })).status === 400, 'a wrong email is caught')
  await post(row(nob).token, { ...full(nv), checks: [], email: 'kim@example.test' })
  ok(row(nob).copy_email === 'kim@example.test' && emails().length === 1 && tables.contacts.length === 1, 'with no email on file, theirs is asked for and kept only here')
  ok((await open('short')).status === 404 && (await open('x'.repeat(32))).status === 404, 'a made-up link opens nothing')
}

console.log('\nThe business’s own signature, copies and templates')
{
  world()
  const id = await ready()
  await A.act('owner', id, 'sign_business', { name: 'Olive Owner', role: 'Owner', signature: PEN })
  ok(row(id).business_signature?.name === 'Olive Owner', 'the business can sign first')
  const same = await A.edit('owner', id, { body: row(id).body.replace(/"/g, '&quot;'), contactId: SAM, expiresOn: '2999-01-31' })
  ok(!same.unsigned && row(id).business_signature, 'choosing the person or the last day keeps it')
  const ch = await A.edit('owner', id, { fields: { Price: '$900' } }); ok(ch.unsigned && !row(id).business_signature, 'changing the wording or an amount takes it off')
  await A.act('owner', id, 'sign_business', { name: 'Olive Owner', signature: PEN }); await A.edit('owner', id, { fields: { Price: '$900', 'Property address': '5 Test St' } })
  await A.act('owner', id, 'sign_business', { name: 'Olive Owner', signature: PEN }); await A.send('owner', id, { channel: 'link' })
  const v = await open(row(id).token); ok(v.businessSignature.name === 'Olive Owner' && !v.businessSignature.user_id, 'they see it when they open the link')
  const copy = (await A.act('staff', id, 'duplicate')).agreement.id, c = row(copy)
  ok(c.status === 'draft' && !c.contact_id && !c.token && !c.business_signature && /\[Price\]/.test(c.body) && !Object.keys(c.fields).length, 'a copy starts fresh, blanks and all', c)
  await A.act('staff', id, 'save_template', { name: 'House work' })
  const t = tables.agreement_templates[0]; ok(t.name === 'House work' && /\[Price\]/.test(t.body) && !JSON.stringify(t).includes('$900') && !JSON.stringify(t).includes('Sam'), 'a template keeps the wording, not the person or the amounts')
}

console.log('\nWritten by Colvy AI')
{
  world(); process.env.ANTHROPIC_API_KEY = 'test-only'
  let asked = null
  const say = o => ({ id: 'm', model: 'test', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(o) }] })
  aiAnswer = b => { asked = b; return say({ title: 'Heavy item upstairs', body: '## 1. The building\nYou confirm the building allows it.\n\nFee: [Removal fee]', checks: ['a', 'b', 'c', 'd', 'e'], about_staff: false, note: 'Check the fee.' }) }
  const w = (who, describe) => call(writeR.POST, who, 'POST', '/api/agreements/write', { companyId: CO, describe })
  const r = await w('owner', 'Installing something heavy upstairs')
  ok(r.title === 'Heavy item upstairs' && /<h3/.test(r.body) && /\[Removal fee\]/.test(r.body) && r.checks.length === 4 && !r.adminsOnly && !(tables.agreements || []).length, 'it answers with a draft, and saves and sends nothing', r)
  ok(/Installing something heavy/.test(asked.messages[0].content) && /to the extent the law allows/.test(asked.system) && /Never invent facts/.test(asked.system), 'it’s told not to invent facts or overclaim')
  ok((await w('limited', 'Installing something heavy upstairs')).status === 403 && (await w('owner', 'x')).status === 422, 'only for people with access, and only with something to go on')
  aiAnswer = () => ({ ...say({}), stop_reason: 'refusal' }); ok(/can’t help/.test((await w('owner', 'Something it won’t write')).error), 'a no is said plainly')
}

console.log('\nThe rest')
{
  world()
  fail = (m, t) => (/^agreement/.test(t) ? { code: 'PGRST205', message: "Could not find the table 'public.agreements' in the schema cache" } : null)
  const r = await A.list('owner'); ok(r.status === 503 && r.needsMigration && /COLVY_V449/.test(r.error), 'before the database update, the page says what to run', r); fail = null
  ok(STARTERS.every(s => core.cleanTitle(s.title) === s.title && !core.isEmptyDoc(s.body) && s.checks.length <= 4) && new Set(STARTERS.map(s => s.key)).size === STARTERS.length, 'every starting point is usable')
  ok(!/aquarium|fish|tank|reef|roxy|10th/i.test(JSON.stringify(STARTERS)), 'and none is about one trade')
  ok(STARTERS.filter(s => ['onsite', 'service', 'waiver'].includes(s.key)).every(s => /Australian Consumer Law/.test(s.body)) && !/not liable for any|no liability/i.test(JSON.stringify(STARTERS)), 'customer ones keep consumer rights')
  ok(STARTERS.filter(s => s.adminsOnly).map(s => s.key).join() === 'employment,contractor', 'staff and contractor ones start private')
  ok(STAFF_ONLY_NOTIFICATION_TYPES.includes ? STAFF_ONLY_NOTIFICATION_TYPES.includes('agreement') : STAFF_ONLY_NOTIFICATION_TYPES.has('agreement'), 'board visitors never get these alerts')
  const m = agreementEmailHtml({ business: 'A <b>', title: '<i>T', url: 'https://x.test/s', kind: 'signed', signedName: '"><script>', html: '<p>Body</p>', checks: ['<u>'] })
  ok(!/<script>|<i>T|A <b>|<u>/.test(m) && /<p>Body<\/p>/.test(m), 'names in the email can’t add code')
  const sql = (await import('node:fs')).readFileSync('migrations/COLVY_V449_AGREEMENTS.sql', 'utf8')
  ok(['agreements', 'agreement_templates', 'agreement_events'].every(t => sql.includes(`CREATE TABLE IF NOT EXISTS public.${t} (`)) && /ENABLE ROW LEVEL SECURITY/.test(sql) && !/CREATE POLICY|TO anon|TO authenticated/.test(sql), 'the tables are for the server only')
  const stray = outside.filter(o => !/resend\.com|colvy\.com\/api\//.test(o.url)); ok(!stray.length, 'nothing else was called', stray)
}

console.log(failures ? `\n${failures} failed` : '\nAll good')
process.exit(failures ? 1 : 0)
