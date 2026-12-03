// Runnable tests for merging conversations in the inbox
// (lib/conversation-merge, POST /api/inbox/merge, the inbox's merge picker):
//
//   • the picked conversation's messages, calls, events, tasks and orders
//     move into the open one; it's resolved, archived and marked merged into
//     it; the open one takes the latest message, the number that texted last
//     and the contact; a Colvy app chat follows it
//   • refused, with a reason, when it's the same conversation, another
//     workspace's, or already merged
//   • without the merged_into column (migration V443) it still merges and
//     says later texts won't follow yet; if the messages can't move, nothing
//     is closed
//   • the inbox asks the server and shows its error, and merged conversations
//     leave the list
//
//   npx tsx scripts/conversation-merge.test.mjs
//
// Zero-dependency: a small fake database. Made-up customers and numbers
// (ACMA's fiction ranges). Exits non-zero if any check fails.

import { readFileSync } from 'node:fs'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const UNIQUE = { order_chat_events: ['company_id', 'order_id', 'status'] }
function fakeDb(tables) {
  let seq = 0
  const like = (pattern) => new RegExp('^' + String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$', 'i')
  const get = (r, k) => { const [col, key] = String(k).split('->>'); const v = key ? r[col]?.[key] : r[col]; return key && v != null ? String(v) : v }
  const from = (table) => {
    const q = { filters: [], op: 'select', patch: null, single: false, order: null, limit: null }
    const rows = () => (tables[table] ||= [])
    const match = r => q.filters.every(f => f(r))
    const run = async () => {
      if (q.op === 'update') { const hit = rows().filter(match); hit.forEach(r => Object.assign(r, q.patch)); return { data: q.single ? (hit[0] || null) : hit, error: null } }
      if (q.op === 'insert') {
        const list = (Array.isArray(q.patch) ? q.patch : [q.patch]).map(r => ({ id: r.id || `${table}-${++seq}`, created_at: new Date(Date.now() + seq).toISOString(), ...r }))
        const keys = UNIQUE[table]
        if (keys && list.some(n => rows().some(r => keys.every(k => String(r[k]) === String(n[k]))))) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } }
        rows().push(...list)
        return { data: q.single ? list[0] : list, error: null }
      }
      let r = rows().filter(match)
      if (q.order) { const [k, asc] = q.order; r = r.slice().sort((a, b) => (String(a[k] ?? '') < String(b[k] ?? '') ? -1 : String(a[k] ?? '') > String(b[k] ?? '') ? 1 : 0) * (asc ? 1 : -1)) }
      if (q.limit != null) r = r.slice(0, q.limit)
      return { data: q.single ? (r[0] || null) : r, error: null, count: r.length }
    }
    const chain = new Proxy({}, {
      get(_, prop) {
        switch (prop) {
          case 'then': return (res, rej) => run().then(res, rej)
          case 'eq': return (k, v) => { q.filters.push(r => String(get(r, k)) === String(v)); return chain }
          case 'neq': return (k, v) => { q.filters.push(r => String(get(r, k)) !== String(v)); return chain }
          case 'is': return (k, v) => { q.filters.push(r => v === null ? get(r, k) == null : get(r, k) === v); return chain }
          case 'match': return (o) => { q.filters.push(r => Object.entries(o).every(([k, v]) => String(r[k]) === String(v))); return chain }
          case 'in': return (k, vs) => { q.filters.push(r => vs.map(String).includes(String(get(r, k)))); return chain }
          case 'ilike': return (k, v) => { const re = like(v); q.filters.push(r => re.test(String(get(r, k) ?? ''))); return chain }
          case 'filter': return (k, op, v) => {
            const list = String(v).replace(/[()]/g, '').split(',')
            if (op === 'in') q.filters.push(r => list.includes(String(get(r, k) ?? '')))
            return chain
          }
          case 'order': return (k, o) => { q.order = [k, o?.ascending !== false]; return chain }
          case 'limit': return (n) => { q.limit = n; return chain }
          case 'update': return (patch) => { q.op = 'update'; q.patch = patch; return chain }
          case 'insert': case 'upsert': return (patch) => { q.op = 'insert'; q.patch = patch; return chain }
          case 'maybeSingle': case 'single': return () => { q.single = true; return run() }
          default: return () => chain   // select, gte, lte, not, or…
        }
      },
    })
    return chain
  }
  return { from, rpc: async () => ({ data: null, error: null }), tables }
}

const { mergeConversations, missingMergedInto } = await import('../lib/conversation-merge.ts')

const CO = 'co-1'
const world = () => fakeDb({
  conversations: [
    { id: 'A', company_id: CO, contact_id: null, channel: 'sms', status: 'open', sms_number: '+61491570156', last_message: 'Older', last_message_at: '2026-12-01T00:00:00Z', merged_into: null },
    { id: 'B', company_id: CO, contact_id: 'ct-steph', channel: 'colvy', status: 'open', sms_number: null, last_message: 'Please cancel my trial', last_message_at: '2026-12-02T08:18:00Z', merged_into: null },
    { id: 'X', company_id: 'co-2', contact_id: null, channel: 'sms', status: 'open', merged_into: null },
    { id: 'M', company_id: CO, status: 'resolved', merged_into: 'A' },
  ],
  messages: [
    { id: 'm1', conversation_id: 'A', sender_type: 'agent', content: 'Hi', created_at: '2026-12-01T00:00:00Z' },
    { id: 'm2', conversation_id: 'B', sender_type: 'visitor', content: 'Please cancel my trial', delivery_channel: 'colvy', created_at: '2026-12-02T08:18:00Z' },
    { id: 'm3', conversation_id: 'B', sender_type: 'visitor', sender_name: '+61491570159', delivery_channel: 'sms', content: 'Also texting', created_at: '2026-12-02T08:00:00Z' },
  ],
  calls: [{ id: 'c1', conversation_id: 'B' }],
  conversation_events: [{ id: 'e1', conversation_id: 'B' }],
  conversation_tasks: [{ id: 't1', conversation_id: 'B' }],
  orders: [{ id: 'o1', conversation_id: 'B' }],
  colvy_chats: [{ user_id: 'u-steph', conversation_id: 'B' }],
})

console.log('Merging one conversation into the open one')
{
  const db = world()
  const r = await mergeConversations(db, { companyId: CO, sourceId: 'B', targetId: 'A' })
  const T = db.tables
  ok(r.ok && r.moved === 2 && r.followsLater === true, 'merged, two messages moved', r)
  ok(T.messages.every(m => m.conversation_id === 'A'), 'every message is in the open conversation')
  ok(['calls', 'conversation_events', 'conversation_tasks', 'orders'].every(t => T[t][0].conversation_id === 'A'), 'its calls, timeline, tasks and orders too')
  const B = T.conversations.find(c => c.id === 'B'), A = T.conversations.find(c => c.id === 'A')
  ok(B.status === 'resolved' && B.is_archived === true && B.merged_into === 'A', 'the other one is resolved, archived and marked merged', B)
  ok(A.last_message === 'Please cancel my trial' && A.last_message_at === '2026-12-02T08:18:00Z', 'the open one shows the latest message', A)
  ok(A.sms_number === '+61491570159' && A.sms_enabled === true, 'replies go to the number that texted last', A)
  ok(A.contact_id === 'ct-steph', 'and it takes the contact it lacked')
  ok(T.colvy_chats[0].conversation_id === 'A', 'their Colvy app chat now reads and writes the open one')
  ok(r.conversation?.sms_number === '+61491570159' && r.conversation?.id === 'A', 'the open conversation comes back as it is now')
}

console.log('Refused, with a reason')
{
  const db = world()
  const same = await mergeConversations(db, { companyId: CO, sourceId: 'A', targetId: 'A' })
  const other = await mergeConversations(db, { companyId: CO, sourceId: 'X', targetId: 'A' })
  const again = await mergeConversations(db, { companyId: CO, sourceId: 'M', targetId: 'A' })
  const into = await mergeConversations(db, { companyId: CO, sourceId: 'B', targetId: 'M' })
  ok(!same.ok && same.status === 400, 'the same conversation', same)
  ok(!other.ok && other.status === 404, 'another workspace’s conversation', other)
  ok(!again.ok && again.status === 409 && /already merged/.test(again.error), 'one already merged away', again)
  ok(!into.ok && into.status === 409 && /Open that one instead/.test(into.error), 'into one that was merged away', into)
  ok(db.tables.messages.filter(m => m.conversation_id === 'B').length === 2, 'and nothing moved')
}

console.log('Before migration V443')
{
  const db = world()
  const from = db.from
  db.from = (t) => {
    const q = from(t)
    if (t !== 'conversations') return q
    return new Proxy(q, { get(target, prop) {
      if (prop !== 'update') return target[prop]
      return (patch) => 'merged_into' in patch
        ? { eq: async () => ({ data: null, error: { code: 'PGRST204', message: "Could not find the 'merged_into' column of 'conversations' in the schema cache" } }) }
        : target.update(patch)
    } })
  }
  const r = await mergeConversations(db, { companyId: CO, sourceId: 'B', targetId: 'A' })
  const B = db.tables.conversations.find(c => c.id === 'B')
  ok(r.ok && r.followsLater === false, 'still merges, and says later texts won’t follow yet', r)
  ok(B.status === 'resolved' && B.is_archived === true && db.tables.messages.every(m => m.conversation_id === 'A'), 'the other one is closed and its messages moved', B)
  ok(missingMergedInto({ message: 'column "merged_into" of relation "conversations" does not exist' }) && !missingMergedInto({ message: 'timeout' }), 'recognises the missing column, and only that')
}

console.log('When the messages can’t move')
{
  const db = world()
  const from = db.from
  db.from = (t) => t === 'messages'
    ? { update: () => ({ eq: () => ({ select: async () => ({ data: null, error: { message: 'permission denied' } }) }) }), select: () => from(t).select() }
    : from(t)
  const r = await mergeConversations(db, { companyId: CO, sourceId: 'B', targetId: 'A' })
  const B = db.tables.conversations.find(c => c.id === 'B')
  ok(!r.ok && /nothing was merged/.test(r.error), 'says so', r)
  ok(B.status === 'open' && !B.merged_into && db.tables.colvy_chats[0].conversation_id === 'B', 'and closes nothing', B)
}

console.log('The inbox')
{
  const ctl = readFileSync(new URL('../components/inbox/useInboxController.tsx', import.meta.url), 'utf8')
  const fn = ctl.slice(ctl.indexOf('const mergeConversation = async'), ctl.indexOf('const refreshThread = async'))
  ok(/authFetch\('\/api\/inbox\/merge'/.test(fn) && !/from\('messages'\)\.update/.test(fn), 'asks the server, not the browser’s database client')
  ok(/if \(!res\.ok \|\| !r\?\.ok\) \{ showToast\('Could not merge: '/.test(fn), 'and shows its error instead of “merged”')
  ok(/const convs = \(data \|\| \[\]\)\.filter\(\(c: any\) => !c\.merged_into\)/.test(ctl), 'merged conversations leave the list')
  const route = readFileSync(new URL('../app/api/inbox/merge/route.ts', import.meta.url), 'utf8')
  ok(/requireCompanyAccess\(req, db, target\.company_id\)/.test(route) && /canEdit\(await roleOf/.test(route), 'the route is for members who can edit')
  const sql = readFileSync(new URL('../migrations/COLVY_V443_CONVERSATION_MERGED_INTO.sql', import.meta.url), 'utf8')
  ok(/ADD COLUMN IF NOT EXISTS merged_into UUID REFERENCES conversations\(id\) ON DELETE SET NULL/.test(sql) && /NOTIFY pgrst/.test(sql), 'V443 adds the column, safe to re-run')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
