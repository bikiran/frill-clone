// Runnable tests for the AI agents' Tasks setting (lib/agent/pilot taskMode,
// lib/agent/policy decide): whether the agents create tasks on their own, ask
// first (the default), or not at all.
//
//   • the setting: Ask first unless chosen; one setting for every agent
//   • Ask first: every agent's task waits in Needs you
//   • Create on their own: created, within each agent's own daily limit
//   • Off: no task, and the agent is told to hand over to a person
//
//   npx tsx scripts/agent-task-setting.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST). Made-up business.
// Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'https://colvy.com'
process.env.RECEIPT_LINK_SECRET = 'test-receipt-secret'

// ── A small PostgREST stand-in ──────────────────────────────────────────────
let tables = {}
let seq = 0
let sends = []
let failPost = null
const UNIQUE = { order_chat_events: ['company_id', 'order_id', 'status'] }
// Unique indexes on expressions: (existing row, new row) → clash?
const UNIQUE_FN = {}
// Column defaults the database would fill in.
const DEFAULTS = { stock_waitlist: { status: 'waiting' } }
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
  if (name.startsWith('rpc/')) return json(null)
  const rows = (tables[name] ||= [])
  const filters = []
  let order = null, limit = null
  for (const [k, v] of u.searchParams) {
    if (k === 'select' || k === 'columns' || k === 'on_conflict') continue
    if (k === 'order') { const [col, dir] = v.split('.'); order = [col, dir !== 'desc']; continue }
    if (k === 'limit') { limit = Number(v); continue }
    if (k === 'offset') continue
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
    if (failPost && failPost(name, body)) return json(failPost(name, body), 400)
    const keys = u.searchParams.get('on_conflict').split(',')
    const out = []
    for (const n of (Array.isArray(body) ? body : [body])) {
      const have = rows.find(r => keys.every(k => String(r[k]) === String(n[k])))
      if (have) { Object.assign(have, n); out.push(have) } else { const row = { id: (++seq, crypto.randomUUID()), created_at: new Date().toISOString(), ...n }; rows.push(row); out.push(row) }
    }
    return answer(out)
  }
  if (method === 'POST') {
    if (failPost && failPost(name, body)) return json(failPost(name, body), 400)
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
  // A count (select … { count: 'exact', head: true }).
  if (method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-range': `*/${hit().length}` } })
  let r = hit()
  if (order) { const [k, asc] = order; r = r.slice().sort((a, b) => (String(a[k] ?? '') < String(b[k] ?? '') ? -1 : String(a[k] ?? '') > String(b[k] ?? '') ? 1 : 0) * (asc ? 1 : -1)) }
  if (limit != null) r = r.slice(0, limit)
  return answer(r)
}

let smsAnswer = () => ({ ok: true, id: 'SM1' })
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  const headers = new Headers(init.headers || {})
  const body = init.body ? JSON.parse(String(init.body)) : undefined
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, headers, body)
  if (u.hostname === '127.0.0.1' && u.pathname === '/auth/v1/user') {
    const signedIn = headers.get('authorization') === 'Bearer owner-token'
    return new Response(JSON.stringify(signedIn ? { id: '22222222-2222-4222-8222-222222222222', aud: 'authenticated', email: 'owner@example.test' } : { message: 'invalid JWT' }), { status: signedIn ? 200 : 401, headers: { 'content-type': 'application/json' } })
  }
  if (u.pathname.endsWith('/api/email/reply')) { emails.push(body); return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }) }
  if (u.pathname.endsWith('/api/telnyx/sms/send')) {
    sends.push(body)
    const a = smsAnswer(body)
    return new Response(JSON.stringify(a), { status: a.optedOut ? 409 : 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}
let emails = []

const CO = '11111111-1111-4111-8111-111111111111'
const fresh = () => {
  seq = 0
  tables = { agent_policies: [], agent_steps: [], conversation_tasks: [], conversations: [{ id: 'conv-1', company_id: CO, assigned_location_id: null }] }
}

const { decide, loadPolicies } = await import('../lib/agent/policy.ts')
const { ROLES } = await import('../lib/agent/roles.ts')
const { getAction } = await import('../lib/agent/actions.ts')
const { taskModeFrom, getTaskMode, setTaskMode, DEFAULT_TASK_MODE } = await import('../lib/agent/pilot.ts')
const { createClient } = await import('@supabase/supabase-js')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, 'test-only', { auth: { autoRefreshToken: false, persistSession: false } })

const createTask = getAction('create_task')
const ctx = (roleKey = 'support') => ({ db, companyId: CO, companyName: 'Pet Supply Test', siteOrigin: 'https://colvy.com', runId: 'run-1', roleKey, roleName: ROLES[roleKey].name, mode: 'live', conversationId: 'conv-1', contactId: null, customerVerification: 'unknown', scratch: {} })
const ask = async (roleKey = 'support') => decide(ctx(roleKey), ROLES[roleKey], createTask, { title: 'Call Alex back about the filter' }, await loadPolicies(db, CO))
const withCreateTask = Object.keys(ROLES).filter(k => ROLES[k].actions.includes('create_task'))
// "Per day" counts the allowed create_task steps of the last 24 hours.
const madeToday = n => { for (let i = 0; i < n; i++) tables.agent_steps.push({ id: `s${i}`, company_id: CO, action_key: 'create_task', decision: 'allowed', kind: 'action', autonomy: 'act_within_limits', created_at: new Date().toISOString() }) }

console.log('The setting')
{
  ok(DEFAULT_TASK_MODE === 'ask' && taskModeFrom([]) === 'ask', 'Ask first unless the business chose')
  ok(taskModeFrom([{ role_key: null, action_key: 'create_task', autonomy: 'act_within_limits' }]) === 'auto', 'act on their own: Create on their own')
  ok(taskModeFrom([{ role_key: null, action_key: 'create_task', autonomy: 'off' }]) === 'off', 'off: Off')
  ok(taskModeFrom([{ role_key: 'support', action_key: 'create_task', autonomy: 'off' }]) === 'ask', 'a setting for one agent isn’t the business’s setting')
  fresh()
  ok(await getTaskMode(db, CO) === 'ask', 'a business that never chose: Ask first')
  tables.agent_policies.push({ id: 'old', company_id: CO, role_key: 'operations', action_key: 'create_task', autonomy: 'act_within_limits', limits: {} })
  ok(await setTaskMode(db, CO, 'off', null) === 'off' && await getTaskMode(db, CO) === 'off', 'saved and read back')
  ok(tables.agent_policies.filter(p => p.action_key === 'create_task').length === 1 && tables.agent_policies[0].role_key == null, 'one setting for every agent: a per-agent one is cleared', tables.agent_policies)
  await setTaskMode(db, CO, 'auto', null)
  ok(tables.agent_policies.length === 1 && tables.agent_policies[0].autonomy === 'act_within_limits', 'changed in place', tables.agent_policies)
  ok(await setTaskMode(db, CO, 'nonsense', null) === 'ask', 'anything else: Ask first')
}

console.log('Ask first (the default)')
{
  fresh()
  for (const k of withCreateTask) {
    const d = await ask(k)
    ok(d.verdict === 'needs_approval' && d.autonomy === 'prepare', `${ROLES[k].name}: the task waits in Needs you`, d)
  }
  await setTaskMode(db, CO, 'ask', null)
  ok((await ask()).verdict === 'needs_approval', 'chosen explicitly: the same')
}

console.log('Create on their own')
{
  fresh()
  await setTaskMode(db, CO, 'auto', null)
  for (const k of withCreateTask) {
    const d = await ask(k)
    ok(d.verdict === 'allowed', `${ROLES[k].name}: creates it`, d)
  }
  // Each agent keeps its own daily limit: Support's is 50.
  madeToday(ROLES.support.defaultAutonomy.create_task.limits.max_per_day)
  const over = await ask('support')
  ok(over.verdict === 'needs_approval' && /Daily limit of 50/.test(over.reason), 'past the agent’s daily limit: waits in Needs you', over)
}

console.log('Off')
{
  fresh()
  await setTaskMode(db, CO, 'off', null)
  for (const k of withCreateTask) {
    const d = await ask(k)
    ok(d.verdict === 'denied' && /escalate_to_human/.test(d.reason), `${ROLES[k].name}: no task, told to hand over`, d)
  }
  const other = await decide(ctx(), ROLES.support, getAction('escalate_to_human'), { reason: 'x' }, await loadPolicies(db, CO))
  ok(other.verdict !== 'denied', 'handing over still works', other)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
