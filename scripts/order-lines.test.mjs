// One order, one line in the chat (lib/order-lines). Made-up orders only.
//
//   npx tsx scripts/order-lines.test.mjs

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:1'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'anon'
globalThis.fetch = async () => { throw new Error('network disabled in tests') }

const L = await import('../lib/order-lines.ts')
const A = await import('../lib/order-alerts.ts')

let failures = 0
const ok = (cond, name, extra) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, extra === undefined ? '' : JSON.stringify(extra)) } }

// A small in-memory stand-in for the Supabase client: select / insert / update
// with eq, in, match, order, limit, maybeSingle, and the unique index on
// order_chat_events (company_id, order_id, status).
function fakeDb() {
  const tables = { messages: [], conversations: [], order_chat_events: [] }
  let nextId = 1
  const field = (row, key) => {
    const m = key.match(/^(\w+)->>(\w+)$/)
    if (m) { const v = row[m[1]]?.[m[2]]; return v == null ? null : String(v) }
    return row[key]
  }
  function query(name) {
    const filters = []
    let op = 'select', payload = null, limitN = Infinity, orderBy = null
    const run = () => {
      const rows = tables[name]
      if (op === 'insert') {
        for (const r of [].concat(payload)) {
          if (name === 'order_chat_events' && rows.some(x => x.company_id === r.company_id && x.order_id === r.order_id && x.status === r.status)) {
            return { data: null, error: { code: '23505', message: 'duplicate key' } }
          }
          rows.push({ ...r, id: r.id ?? `id${nextId++}`, created_at: r.created_at ?? new Date(Date.now() + nextId).toISOString() })
        }
        return { data: null, error: null }
      }
      let out = rows.filter(r => filters.every(f => f(r)))
      if (op === 'update') { out.forEach(r => Object.assign(r, payload)); return { data: null, error: null } }
      if (orderBy) out = [...out].sort((a, b) => (a[orderBy.col] < b[orderBy.col] ? -1 : 1) * (orderBy.asc ? 1 : -1))
      return { data: out.slice(0, limitN), error: null }
    }
    const b = {
      select() { return b },
      insert(p) { op = 'insert'; payload = p; return b },
      update(p) { op = 'update'; payload = p; return b },
      eq(k, v) { filters.push(r => String(field(r, k)) === String(v)); return b },
      in(k, vs) { filters.push(r => vs.map(String).includes(String(field(r, k)))); return b },
      match(o) { for (const [k, v] of Object.entries(o)) b.eq(k, v); return b },
      order(col, o) { orderBy = { col, asc: o?.ascending !== false }; return b },
      limit(n) { limitN = n; return b },
      async maybeSingle() { const r = run(); return { data: r.data?.[0] || null, error: r.error } },
      then(res, rej) { return Promise.resolve(run()).then(res, rej) },
    }
    return b
  }
  return { tables, from: name => query(name) }
}

const line = (id, conv, orderId, at, x = {}) => ({ id, conversation_id: conv, company_id: 'c1', sender_type: 'system', created_at: at, metadata: { order_event: true, order_id: orderId, status: 'pending', pos: 'prexty', pos_sale_id: 'R51621' }, ...x })

console.log('which messages are order lines')
ok(L.orderLineKey(line('a', 'v1', 132863, '2026-12-06T01:51:00Z')) === 'woo:132863', 'a WooCommerce order line')
ok(L.orderLineKey({ id: 'p', sender_type: 'system', metadata: { prexty_order: true, prexty_order_id: 991 } }) === 'prexty:991', 'a Prexty order line')
ok(L.orderLineKey({ id: 'x', sender_type: 'agent', metadata: { auto: true, order_automation: 'pending', order_id: 132863 } }) === null, 'the order message sent to the customer is not a line')
ok(L.orderLineKey({ id: 'y', sender_type: 'system', metadata: { cart_recovered: true, order_id: 5 } }) === null, 'a recovered cart is not an order line')

console.log('the chat shows one line per order')
const thread = [
  line('l1', 'v1', 132863, '2026-12-06T01:52:00Z'),
  { id: 'sms', sender_type: 'agent', created_at: '2026-12-06T01:53:00Z', metadata: {} },
  line('l2', 'v1', 132863, '2026-12-06T01:54:00Z'),
  line('l3', 'v1', 132863, '2026-12-06T01:55:00Z', { metadata: { order_event: true, order_id: '132863', status: 'pending' } }),
  line('o2', 'v1', 120464, '2026-07-08T01:00:00Z'),
]
const hidden = L.duplicateOrderLineIds(thread)
ok(hidden.size === 2 && hidden.has('l1') && hidden.has('l2'), 'three lines for #132863: the two older are hidden', [...hidden])
ok(!hidden.has('l3') && !hidden.has('o2') && !hidden.has('sms'), 'the newest line, another order and other messages stay')
ok(L.duplicateOrderLineIds([line('one', 'v1', 1, '2026-12-06T01:00:00Z')]).size === 0, 'a single line is never hidden')

console.log('the webhook finds the line in any of the customer\'s conversations')
{
  const db = fakeDb()
  db.tables.conversations.push({ id: 'v-call', company_id: 'c1', contact_id: 'k-phone' }, { id: 'v-sms', company_id: 'c1', contact_id: 'k-email' }, { id: 'v-other', company_id: 'c1', contact_id: 'k-someone-else' })
  db.tables.messages.push(line('first', 'v-call', 132863, '2026-12-06T01:52:00Z'))
  const ids = await L.customerConversationIds(db, 'c1', ['k-phone', 'k-email'], 'v-sms')
  ok(ids.includes('v-call') && ids.includes('v-sms') && !ids.includes('v-other'), 'the customer\'s call and SMS threads, not another customer\'s', ids)
  const found = await L.findOrderLine(db, 'c1', 132863, ids)
  ok(found?.id === 'first', 'the line posted in the call thread is found from the SMS thread')
  ok((await L.findOrderLine(db, 'c1', 132863, ['v-sms'])) === null, 'looking in one conversation only (the old way) misses it')
  ok((await L.findOrderLine(db, 'c2', 132863, ids)) === null, 'another workspace\'s line is never matched')
}

console.log('two deliveries at the same time post one line')
{
  const db = fakeDb()
  // What the webhook does for one delivery (app/api/webhooks/woocommerce).
  const deliver = async (status) => {
    let prior = await L.findOrderLine(db, 'c1', 132863, ['v1'])
    let may = !!prior || await A.claimEvent(db, 'c1', 132863, 'chat_line', { conversation_id: 'v1' })
    if (!may) { prior = await L.waitForOrderLine(db, 'c1', 132863, ['v1'], 6, 20); may = !!prior }
    if (prior) await db.from('messages').update({ metadata: { ...prior.metadata, status } }).eq('id', prior.id)
    else if (may) {
      await new Promise(r => setTimeout(r, 30)) // the insert takes a moment
      await db.from('messages').insert(line(undefined, 'v1', 132863, undefined, { metadata: { order_event: true, order_id: 132863, status } }))
    }
  }
  await Promise.all([deliver('pending'), deliver('on-hold'), deliver('pending')])
  const lines = db.tables.messages.filter(m => L.orderLineKey(m) === 'woo:132863')
  ok(lines.length === 1, 'three deliveries together: one line', lines.length)
  ok(await A.orderSeenBefore(db, 'c1', 132863, 'processing') === false, 'the line claim does not count as an earlier order status')
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1) }
console.log('\nall passed')
