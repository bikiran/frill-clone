// Runnable tests for Shopify tracking in the dispatch message
// (lib/shopify-tracking, lib/order-messages withTracking, lib/order-automation):
// Shopify keeps the carrier, tracking number and link on each shipment, so a
// fulfilled order's message carries the link ("Track your parcel: …") instead
// of "We'll send tracking details soon". Tracking added after that message
// went out is sent once ("Tracking added later"). Also saved on the order.
//
//   npx tsx scripts/shopify-tracking.test.mjs
//
// Zero-dependency: a small fake database and stubbed text / email routes, so
// nothing is sent and nothing leaves this machine. Made-up customers, orders
// and tracking numbers. Exits non-zero if any check fails.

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

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-only'
let sends = []
let failEmail = false
globalThis.fetch = async (url, init) => {
  const u = String(url)
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  if (u.endsWith('/api/telnyx/sms/send')) { const b = JSON.parse(init?.body || '{}'); sends.push({ via: 'sms', text: b.text }); return json({ ok: true, id: 'SM1' }) }
  if (u.endsWith('/api/email/reply') && failEmail) return new Response(JSON.stringify({ error: 'mailbox unavailable' }), { status: 500, headers: { 'content-type': 'application/json' } })
  if (u.endsWith('/api/email/reply')) { const b = JSON.parse(init?.body || '{}'); sends.push({ via: 'email', text: b.content, subject: b.subject }); return json({ ok: true, id: 'em1' }) }
  return json(u.includes('/rest/v1/') ? [] : {})
}

const { shopifyTracking, shopifyTrackingColumns } = await import('../lib/shopify-tracking.ts')
const { withTracking, trackingText } = await import('../lib/order-messages.ts')
const { analyseSms } = await import('../lib/sms-segments.ts')
const { runShopifyOrderAutomations } = await import('../lib/shopify-automation.ts')

const STATUS_PAGE = 'https://shop.example.test/123/orders/abc/authenticate?key=test'
const ship = (over = {}) => ({ status: 'SUCCESS', createdAt: '2026-11-30T01:00:00Z', trackingInfo: [], ...over })

console.log('Reading the tracking off Shopify’s shipments')
{
  const one = shopifyTracking({ fulfillments: [ship({ trackingInfo: [{ company: 'Australia Post', number: 'TEST0001', url: 'https://auspost.com.au/mypost/track/details/TEST0001' }] })] })
  ok(one.length === 1 && one[0].url === 'https://auspost.com.au/mypost/track/details/TEST0001' && one[0].number === 'TEST0001', 'the link Shopify has', one)

  const noUrl = shopifyTracking({ statusPageUrl: STATUS_PAGE, fulfillments: [ship({ trackingInfo: [{ company: 'Australia Post', number: 'TEST0002', url: null }] })] })
  ok(/^https:\/\//.test(noUrl[0]?.url || '') && noUrl[0].url.includes('TEST0002') && noUrl[0].url !== STATUS_PAGE, 'a number without a link, for a carrier Colvy knows: the carrier’s tracking page', noUrl)

  const unknown = shopifyTracking({ statusPageUrl: STATUS_PAGE, fulfillments: [ship({ trackingInfo: [{ company: 'Local Courier Co', number: 'LC-77', url: '' }] })] })
  ok(unknown[0]?.url === STATUS_PAGE && unknown[0].number === 'LC-77', 'an unknown carrier: the order’s Shopify status page, which shows the tracking', unknown)

  const mixed = shopifyTracking({ fulfillments: [
    ship({ createdAt: '2026-11-29T00:00:00Z', trackingInfo: [{ company: 'Sendle', number: 'OLD1', url: 'https://track.example.test/OLD1' }] }),
    ship({ status: 'CANCELLED', createdAt: '2026-11-30T05:00:00Z', trackingInfo: [{ number: 'GONE', url: 'https://track.example.test/GONE' }] }),
    ship({ createdAt: '2026-11-30T02:00:00Z', trackingInfo: [{ number: 'NEW1', url: 'https://track.example.test/NEW1' }, { number: 'NEW1', url: 'https://track.example.test/NEW1' }] }),
  ] })
  ok(mixed.map(p => p.number).join(',') === 'NEW1,OLD1', 'newest shipment first, cancelled ones left out, no repeats', mixed)
  ok(shopifyTracking({}).length === 0 && shopifyTracking({ fulfillments: [ship()] }).length === 0, 'no shipments, or one with no tracking: nothing')
  const cols = shopifyTrackingColumns({ fulfillments: [ship({ trackingInfo: [{ company: 'Australia Post', number: 'TEST0001', url: 'https://auspost.com.au/mypost/track/details/TEST0001' }] })] })
  ok(cols?.carrier === 'australia_post' && cols.tracking_number === 'TEST0001' && cols.tracking_url?.includes('TEST0001'), 'for the order row, in Colvy’s carrier names', cols)
}

console.log('The message')
{
  const base = 'Hi Emma, your order #1042 has been dispatched. Thanks for choosing Reef & Co!'
  const link = [{ carrier: 'Australia Post', number: 'TEST0001', url: 'https://auspost.com.au/mypost/track/details/TEST0001' }]
  ok(withTracking(base, link) === `${base}\n\nTrack your parcel: https://auspost.com.au/mypost/track/details/TEST0001`, 'the link on its own line at the end', withTracking(base, link))
  ok(withTracking('Your order #1042 is on its way: {tracking}', link) === 'Your order #1042 is on its way: https://auspost.com.au/mypost/track/details/TEST0001', 'or where the business put {tracking}')
  const two = withTracking(base, [...link, { carrier: null, number: 'X2', url: 'https://track.example.test/X2' }])
  ok(two.endsWith('Track your parcels:\nhttps://auspost.com.au/mypost/track/details/TEST0001\nhttps://track.example.test/X2'), 'two parcels, a link each', two)
  ok(withTracking(base, [{ carrier: 'Local Courier Co', number: 'LC-77', url: null }]).endsWith('Tracking number: LC-77 (Local Courier Co)'), 'no link at all: the number and carrier')
  ok(withTracking(base, []) === base && withTracking(base, null) === base, 'no tracking: the message as it was')
  ok(withTracking('Here: {tracking}', []) === 'Here: ', 'no tracking: an unfilled {tracking} isn’t sent as-is')
  ok(analyseSms(withTracking(base, link)).encoding === 'GSM-7', 'it stays an ordinary (cheaper) text')
  ok(trackingText(link) === link[0].url, 'trackingText is the links')
}

// ── The automation, as the Shopify webhook runs it ─────────────────────────
const CO = 'co-1'
const shopifyOrder = (over = {}) => ({
  id: 'gid://shopify/Order/5700000003003', legacyResourceId: '5700000003003', name: '#1044',
  displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED', cancelledAt: null,
  totalPriceSet: { shopMoney: { amount: '58.00' } }, totalRefundedSet: { shopMoney: { amount: '0.0' } }, currencyCode: 'AUD',
  email: 'emma@example.test', phone: null, sourceName: 'web', statusPageUrl: STATUS_PAGE,
  billingAddress: { firstName: 'Emma', lastName: 'Lane' }, shippingAddress: { firstName: 'Emma', lastName: 'Lane', address1: '1 Test St', city: 'Testville' },
  shippingLines: { nodes: [{ title: 'Standard shipping' }] }, customAttributes: [],
  processedAt: new Date(Date.now() - 86_400_000).toISOString(),
  fulfillments: [ship({ trackingInfo: [{ company: 'Australia Post', number: 'TEST0003', url: 'https://auspost.com.au/mypost/track/details/TEST0003' }] })],
  ...over,
})
const world = (cfg = { enabled: true }, extra = {}) => fakeDb({
  companies: [{ id: CO, name: 'Reef & Co', order_chat_automation: cfg }],
  contacts: [{ id: 'ct-1', company_id: CO, name: 'Emma Lane', email: 'emma@example.test', phone: null }],
  orders: [{ id: 'ord-1', company_id: CO, sales_channel: 'shopify', external_order_id: '5700000003003', conversation_id: null }],
  conversations: [], messages: [], order_chat_events: [], google_reviews: [], scheduled_messages: [], order_events: [],
  ...extra,
})
const go = async (db, o) => { sends = []; await runShopifyOrderAutomations(db, CO, o) }
const autos = db => db.tables.messages.filter(m => m.sender_type === 'agent' && m.metadata?.order_automation)

console.log('Fulfilled in Shopify with tracking')
{
  const db = world()
  await go(db, shopifyOrder())
  const rows = autos(db)
  ok(rows.length === 1 && /has been dispatched\. Thanks for choosing Reef & Co!\n\nTrack your parcel: https:\/\/auspost\.com\.au\/mypost\/track\/details\/TEST0003$/.test(rows[0]?.content || ''), 'the dispatch message carries the tracking link', rows.map(r => r.content))
  ok(!/send tracking details soon/.test(rows[0]?.content || ''), 'not “We’ll send tracking details soon”')
  ok(rows[0]?.metadata?.tracking === true, 'and counts as tracking sent', rows[0]?.metadata)
  ok(sends.length === 1 && sends[0].text === rows[0]?.content, 'sent once, as shown in the thread', sends)

  await go(db, shopifyOrder())
  ok(sends.length === 0 && autos(db).length === 1, 'another update to the order sends nothing more', sends)
}

console.log('Fulfilled first, tracking added later')
{
  const db = world()
  await go(db, shopifyOrder({ fulfillments: [ship()] }))
  ok(autos(db).length === 1 && /send tracking details soon/.test(autos(db)[0].content), 'first: “We’ll send tracking details soon”', autos(db).map(r => r.content))

  await go(db, shopifyOrder())
  const later = autos(db).filter(m => m.metadata.order_automation === 'tracking_update')
  ok(later.length === 1 && later[0].content === "Hi Emma, here's the tracking for your order #1044:\nhttps://auspost.com.au/mypost/track/details/TEST0003\n\n- Reef & Co", 'then the tracking, as promised', later.map(r => r.content))
  ok(sends.length === 1 && sends[0].text === later[0]?.content && /Tracking for your order #1044/.test(sends[0].subject || ''), 'sent once (by email here, titled for it)', sends)

  await go(db, shopifyOrder())
  ok(sends.length === 0 && autos(db).length === 2, 'and only once', sends)
}

console.log('When the link isn’t added')
{
  const sent = world({ enabled: true }, { messages: [{ id: 'm0', conversation_id: 'cv-x', sender_type: 'agent', content: 'Tracking: …', metadata: { tracking: 'true' }, created_at: new Date().toISOString() }], conversations: [{ id: 'cv-x', company_id: CO, contact_id: 'ct-1', last_message_at: new Date().toISOString() }] })
  await go(sent, shopifyOrder())
  const r = autos(sent)
  // Colvy's tracking message already told them (lib/order-messages trackingMessageReached): no second message.
  ok(r.length === 0 && sends.length === 0, 'tracking already sent from Colvy: no second dispatch message', { auto: r.map(x => x.content), sends })

  // Colvy's tracking message failed to send: the plain dispatch message, as before.
  const notReached = world({ enabled: true }, { messages: [{ id: 'm0', conversation_id: 'cv-x', sender_type: 'agent', content: 'Tracking: …', metadata: { tracking: 'true', delivery_failed: true }, created_at: new Date().toISOString() }], conversations: [{ id: 'cv-x', company_id: CO, contact_id: 'ct-1', last_message_at: new Date().toISOString() }] })
  await go(notReached, shopifyOrder())
  const nr = autos(notReached)
  ok(nr.length === 1 && nr[0].content === 'Hi Emma, your order #1044 has been dispatched. Thanks for choosing Reef & Co!', 'Colvy’s tracking message failed: the plain dispatch message', nr.map(x => x.content))

  const pickup = world()
  await go(pickup, shopifyOrder({ shippingLines: { nodes: [{ title: 'Click & Collect - Testville' }] } }))
  ok(autos(pickup).length === 1 && /thanks for collecting/.test(autos(pickup)[0].content) && !/Track/.test(autos(pickup)[0].content), 'picked up: the collection message, no tracking', autos(pickup).map(x => x.content))

  const failed = world()
  failEmail = true
  await go(failed, shopifyOrder({ fulfillments: [ship()] }))
  failEmail = false
  ok(autos(failed).length === 1 && autos(failed)[0].metadata?.delivery_failed, 'a dispatch message that didn’t reach the customer…', autos(failed).map(x => x.metadata))
  await go(failed, shopifyOrder())
  ok(autos(failed).length === 1 && sends.length === 0, '…isn’t followed by tracking they weren’t promised', sends)

  const custom = world({ enabled: true, messages: { completed: 'Your order #{order} is on its way: {tracking}' } })
  await go(custom, shopifyOrder())
  ok(autos(custom)[0]?.content === 'Your order #1044 is on its way: https://auspost.com.au/mypost/track/details/TEST0003', 'the business’s own wording with {tracking}', autos(custom).map(x => x.content))

  const quiet = world({ enabled: true, messages: { tracking_update: '' } })
  await go(quiet, shopifyOrder({ fulfillments: [ship()] }))
  await go(quiet, shopifyOrder())
  ok(autos(quiet).length === 1, '“Tracking added later” left blank: not sent', autos(quiet).map(x => x.content))
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
