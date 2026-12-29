// Runnable tests for a website chat whose customer goes on by text or email
// (lib/chat-visible, lib/widget-access): they get back into their chat, and the
// chat never shows the texts and emails, because the number and email of a
// chat are only what its visitor typed. Nor do replies to a text land in the
// chat, and Colvy AI doesn't answer there from the texts.
//
//   npx tsx scripts/chat-after-texting.test.mjs
//
// Zero-dependency: a stub answers the database (PostgREST) and the AI. Made-up
// business and customers; nothing leaves the machine. Exits non-zero on failure.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.NEXT_PUBLIC_SITE_URL = 'https://colvy.com'
process.env.RECEIPT_LINK_SECRET = 'test-receipt-secret'

// ── A small PostgREST stand-in ──────────────────────────────────────────────
let tables = {}
let seq = 0
let fail = null   // (method, table, body) → a PostgREST error to answer with
const UNIQUE = { order_chat_events: ['company_id', 'order_id', 'status'] }
// Unique indexes on expressions: (existing row, new row) → clash?
const UNIQUE_FN = {}
// Column defaults the database would fill in.
const DEFAULTS = { messages: { delivery_channel: 'chat' } }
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
  return answer(r)
}

const fs = await import('node:fs')
let outside = [], aiAnswer = null
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url instanceof Request ? url.url : url))
  const method = String(init.method || 'GET').toUpperCase()
  if (u.hostname === '127.0.0.1' && u.pathname.startsWith('/rest/v1/')) return rest(u, method, new Headers(init.headers || {}), init.body ? JSON.parse(String(init.body)) : undefined)
  if (u.hostname === 'api.anthropic.com' && aiAnswer) return new Response(JSON.stringify(aiAnswer(JSON.parse(String(init.body)))), { status: 200, headers: { 'content-type': 'application/json' } })
  outside.push({ url: String(u), body: init.body ? String(init.body) : '' })
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
}
// after() only runs inside a Next request, so give the routes one, and wait for what it was handed.
const { AsyncLocalStorage } = await import('node:async_hooks')
globalThis.AsyncLocalStorage = AsyncLocalStorage
const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external.js')
const inRequest = async fn => {
  const jobs = []
  const out = await workAsyncStorage.run({ route: '/test', afterContext: { after: t => { jobs.push(t) } } }, fn)
  for (const j of jobs) await (typeof j === 'function' ? j() : j)
  return out
}
const { createClient } = await import('@supabase/supabase-js')
const { NextRequest } = await import('next/server')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, 'test-only', { auth: { persistSession: false } })

const CO = '11111111-1111-4111-8111-111111111111'
const CONTACT = 'dddddddd-0000-4000-8000-000000000004', TEXTS = 'bbbbbbbb-0000-4000-8000-000000000002'
const VISITOR = 'visitor-key-1', MOBILE = '+61491570156', EMAIL = 'sam@example.test', SHOP = '+61491570157'
const { chatKeyFor } = await import('../lib/widget-access.ts')
const { mergeConversations } = await import('../lib/conversation-merge.ts')
const { ingestInboundSms } = await import('../lib/inbound-sms.ts')
const { isLiveOnPage } = await import('../lib/channel-choice.ts')
const isCustomerOnLiveChat = async id => isLiveOnPage(tables.conversations.find(c => c.id === id)?.page_seen_at)
const { checkUpload } = await import('../lib/upload-scope.ts')
const messagesRoute = await import('../app/api/widget/messages/route.ts')
const messageRoute = await import('../app/api/widget/message/route.ts')
const updateRoute = await import('../app/api/widget/update/route.ts')
const startRoute = await import('../app/api/widget/start/route.ts')
const inbound = await import('../lib/agent/inbound.ts')
const { getAction } = await import('../lib/agent/actions.ts')
const { runAiAgent } = await import('../lib/ai-agent.ts')

let chat = null, key = null   // the chat this browser opened
const keyed = () => ({ 'x-colvy-chat': key })
const req = (path, init) => new NextRequest(`https://colvy.com${path}`, init)
const post = async (route, path, body, h = keyed()) => { const r = await inRequest(() => route.POST(req(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++seq % 250}`, ...h }, body: JSON.stringify(body) }))); return { status: r.status, ...(await r.json().catch(() => ({}))) } }
const start = (over = {}) => post(startRoute, '/api/widget/start', { companyId: CO, name: 'Sam', email: EMAIL, phone: MOBILE, visitorId: VISITOR, smsOptIn: true, page: { url: 'https://reef.example.test/tanks' }, ...over }, {})
const write = (content, h) => post(messageRoute, '/api/widget/message', { companyId: CO, conversationId: chat, senderType: 'visitor', senderName: 'Sam', content }, h)
const beat = () => post(updateRoute, '/api/widget/update', { companyId: CO, conversationId: chat, fields: { page_seen_at: new Date().toISOString() } })
const read = async (h = keyed(), since) => { const r = await messagesRoute.GET(req(`/api/widget/messages?companyId=${CO}&conversationId=${chat}${since ? `&since=${encodeURIComponent(since)}` : ''}`, { headers: h })); const d = await r.json(); return { status: r.status, said: (d.messages || []).map(m => m.content).join('|'), rows: d.messages || [] } }
const text = (content, from = MOBILE) => inRequest(() => ingestInboundSms({ db, companyId: CO, from, to: SHOP, text: content, providerMessageId: `SM${++seq}`, origin: 'https://colvy.com' }))
const add = (content, x = {}) => { const m = { id: crypto.randomUUID(), company_id: CO, conversation_id: chat, sender_type: 'agent', content, delivery_channel: 'chat', created_at: new Date().toISOString(), ...x }; tables.messages.push(m); return m }
const conv = (id = chat) => tables.conversations.find(c => c.id === id)

const world = async (over) => {
  fail = null; outside = []
  tables = {
    companies: [{ id: CO, name: 'Reef Test Shop', slug: 'reef-test', plan: 'enterprise', widget_config: {}, ai_settings: { enabled: true, auto_reply: true, auto_reply_sms: false }, auto_reply_enabled: false, request_contact_info: false }],
    contacts: [{ id: CONTACT, company_id: CO, name: 'Sam', email: EMAIL, phone: MOBILE }],
    conversations: [], messages: [], conversation_events: [],
  }
  const s = await start(over); chat = s.conversationId; key = s.chatKey
  await tick(); await write('Is the 4ft tank in stock?'); await tick()
}

console.log('A customer who chats, then texts')
{
  await world()
  const t = await text('My address is 12 Example St'); await tick()
  ok(t.conversationId === chat && conv().channel === 'sms', 'their text lands in the same conversation', [t, conv().channel])
  const r = await read()
  ok(r.status === 200 && r.said === 'Is the 4ft tank in stock?', 'their chat still opens, with the chat and not the text', r)
  const up = await checkUpload(req('/api/storage/presign', { method: 'POST', headers: keyed() }), db, `chat-attachments/${CO}/${chat}`, 'image/png')
  ok(up.ok && up.who === 'visitor', 'and takes their photos', up)
  const w = await write('Back on the website now')
  ok(w.status === 200 && conv().channel === 'widget' && !!conv().page_seen_at, 'they can write in it, and it’s a live chat again', [w, conv()])
  await tick(); add('Yes, two left', { sender_id: 'u1' })
  ok((await read()).said === 'Is the 4ft tank in stock?|Back on the website now|Yes, two left', 'and get the reply there', await read())
  const again = await start()
  ok(again.conversationId === chat && tables.conversations.length === 1, 'starting again picks up the same chat')
  ok((await read({ 'x-colvy-visitor': VISITOR })).status === 200, 'chats from before keys existed work too')
}

console.log('Someone who typed another person’s number')
{
  await world()
  add('We’ll text you when it’s in', { delivery_channel: 'sms' }); await tick()
  ok((await read()).said.endsWith('We’ll text you when it’s in'), 'a reply that was texted before any text came in shows, as it did')
  await text('It’s Sam. Please cancel order 123, my address is 12 Example St'); await tick()
  add('Order 123 to 12 Example St is cancelled', { delivery_channel: 'sms', sender_id: 'u1' }); await tick()
  add('Colvy AI: order 123 is cancelled', { delivery_channel: 'sms', is_ai: true }); await tick()
  add('Would you like to start a claim?', { message_type: 'form', message_payload: { kind: 'form', prefill: { phone: MOBILE } }, metadata: { auto: true } }); await tick()
  add('✅ Payment received — $650.00', { sender_type: 'system', metadata: { payment_confirmed: true } }); await tick()
  add('Call received — 2m', { sender_type: 'system', metadata: { call_event: true } }); await tick()
  add('Forwarded', { sender_type: 'visitor', delivery_channel: 'email', email_message_id: '<a@example.test>' }); await tick()
  add('Emailed the form', { sender_type: 'visitor', email_message_id: '<b@example.test>' }); await tick()
  add('From my account page', { sender_type: 'visitor', metadata: { source: 'portal' } }); await tick()
  const before = 'Is the 4ft tank in stock?|We’ll text you when it’s in'
  ok((await read()).said === before, 'none of it shows in the chat: not the texts, emails or account page, nor what answered them', await read())
  await write('hello?'); await tick()
  ok((await read()).said === `${before}|hello?`, 'nor once they write in the chat again', await read())
  add('Order 123: refund sent', { delivery_channel: 'sms', sender_id: 'u1' }); await tick()
  add('Hi! How can we help?', { is_ai: true }); await tick()
  ok((await read()).said === `${before}|hello?|Hi! How can we help?`, 'a text sent after that stays out too; a reply in the chat shows', await read())
  await text('Any news?'); await tick(); add('For you in the chat', { sender_id: 'u1' })
  ok((await read()).said.endsWith('|For you in the chat'), 'what a person sends to the chat always reaches it')
  ok(!(await read(keyed(), '2026-01-01T00:00:00Z')).rows.some(m => /12 Example|Order 123/.test(JSON.stringify(m))), 'and nothing sent to the browser mentions the texts')
}

console.log('Where replies go')
{
  await world()
  ok(await isCustomerOnLiveChat(chat, db), 'in the chat: replies go to the chat')
  await text('Texting now'); await tick()
  ok(!(await isCustomerOnLiveChat(chat, db)), 'after a text: by text, though the page was open a moment ago')
  const b = await beat()
  ok(b.status === 200 && !(await isCustomerOnLiveChat(chat, db)), 'the open page doesn’t bring replies back to the chat', [b, conv().page_seen_at])
  await start()
  ok(!(await isCustomerOnLiveChat(chat, db)), 'nor does opening the chat again')
  await write('I’m back'); await tick(); await beat()
  ok(await isCustomerOnLiveChat(chat, db), 'writing in it does')
  add('', { sender_type: 'visitor', attachments: [{ url: 'https://media.colvy.com/media-requests/co/tok1/a.png', from_request: true }] }); await tick()
  conv().page_seen_at = null; await beat()
  ok(await isCustomerOnLiveChat(chat, db), 'an upload through a link doesn’t change that')
  const src = f => (fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'))
  for (const f of ['app/api/telnyx/webhook/route.ts', 'lib/inbound-whatsapp.ts', 'app/api/meta/webhook/route.ts', 'app/api/webhooks/email/route.ts', 'lib/gmail.ts']) ok(/page_seen_at: null/.test(src(f)), `${f} does the same`)
  ok(/broadcastMessage\([^)]*\) \{\s*if \(!conversationId \|\| !sentInChat\(message\)\) return/.test(src('lib/chat-broadcast.ts')), 'and only what was sent in the chat is pushed to its window')
}

console.log('Uploads through a link')
{
  await world()
  const card = (token, x) => add('Upload here', { message_type: 'media_request', message_payload: { kind: 'media_request', token }, ...x })
  const file = token => add('', { sender_type: 'visitor', attachments: [{ url: `https://media.colvy.com/media-requests/${CO}/${token}/a.png`, from_request: true }] })
  card('tokchat'); await tick(); const f1 = file('tokchat'); await tick()
  await text('hi'); await tick(); card('toksms', { delivery_channel: 'sms' }); await tick(); const f2 = file('toksms'); await tick()
  await write('hello'); await tick(); const f3 = file('toksms'); await tick(); const f4 = file('tokchat'); await tick()
  const ids = (await read()).rows.map(m => m.id)
  ok(ids.includes(f1.id) && ids.includes(f4.id), 'files sent through the chat’s own link show')
  ok(!ids.includes(f2.id) && !ids.includes(f3.id), 'files sent through a texted link don’t')
}

console.log('Who gets in')
{
  await world(); await text('x')
  const n = tables.messages.length
  ok((await read({})).status === 403 && (await read({ 'x-colvy-chat': 'made-up' })).status === 403 && (await read({ 'x-colvy-visitor': 'someone-else' })).status === 403, 'not someone without the chat’s key')
  ok((await write('hi', { 'x-colvy-chat': 'made-up' })).status === 404 && tables.messages.length === n, 'who can’t write in it either')
  tables.conversations.push({ id: TEXTS, company_id: CO, contact_id: CONTACT, channel: 'sms', status: 'open', visitor_id: null, sms_number: MOBILE })
  add('A private text', { conversation_id: TEXTS, sender_type: 'visitor', delivery_channel: 'sms' })
  chat = TEXTS; key = chatKeyFor(TEXTS)
  ok((await read()).status === 403, 'and a conversation that never was a website chat doesn’t open')
}

console.log('Long conversations')
{
  await world()
  for (let i = 0; i < 320; i++) add(`t${i}`, { sender_type: i % 2 ? 'agent' : 'visitor', delivery_channel: 'sms', created_at: new Date(Date.now() - 1e6 + i).toISOString() })
  tables.messages.find(m => m.content.startsWith('Is the 4ft')).created_at = new Date(Date.now() - 2e6).toISOString()
  await write('Newest'); await tick(); add('Reply', { sender_id: 'u1' })
  ok((await read()).said === 'Newest|Reply', 'the newest of the chat shows, however many texts came between', await read())
}

console.log('Merged conversations')
{
  await world()
  tables.conversations.push({ id: TEXTS, company_id: CO, contact_id: CONTACT, channel: 'sms', status: 'open', visitor_id: null, sms_number: MOBILE, created_at: '2026-12-01T00:00:00.000Z', last_message_at: '2026-12-01T00:00:00.000Z', merged_into: null })
  tables.conversations.find(c => c.id === chat).merged_into = null
  await text('A text in between'); await tick()
  const m = await mergeConversations(db, { companyId: CO, sourceId: chat, targetId: TEXTS }); await tick()
  ok(m.ok && (await read()).said === 'Is the 4ft tank in stock?', 'a chat they had texted from, then merged, keeps its own messages', [m, await read()])
  add('A later text', { conversation_id: TEXTS, sender_type: 'visitor', delivery_channel: 'sms', created_at: new Date(Date.now() + 5).toISOString() })
  add('Reply to it', { conversation_id: TEXTS, delivery_channel: 'sms', sender_id: 'u1', created_at: new Date(Date.now() + 6).toISOString() })
  ok((await read()).said === 'Is the 4ft tank in stock?', 'and doesn’t show the texts that come after', await read())

  await world()
  tables.conversations.push({ id: TEXTS, company_id: CO, contact_id: CONTACT, channel: 'sms', status: 'open', visitor_id: null, sms_number: MOBILE, merged_into: null })
  tables.conversations.find(c => c.id === chat).merged_into = null
  add('Order 123 is on its way to 12 Example St', { conversation_id: TEXTS, delivery_channel: 'sms' }); await tick()
  await mergeConversations(db, { companyId: CO, sourceId: TEXTS, targetId: chat }); await tick()
  ok((await read()).said === 'Is the 4ft tank in stock?', 'texts merged into the chat don’t show in it, order updates included', await read())
}

console.log('Colvy AI in the chat')
{
  const seen = []
  aiAnswer = body => { seen.push(body); return { content: [{ type: 'text', text: 'Happy to help.' }], stop_reason: 'end_turn', usage: {} } }
  process.env.ANTHROPIC_API_KEY = 'test-only'
  const agentsOn = () => { tables.agent_roles = [{ id: 'r1', company_id: CO, role_key: 'support', enabled: true }] }
  await world(); await text('Order 123 goes to 12 Example St'); await tick(); await write('What did I just text you?'); await tick()
  const r = await inRequest(() => runAiAgent({ conversationId: chat, companyId: CO, db }))
  const sent = JSON.stringify(seen)
  ok(seen.length > 0 && /What did I just text you/.test(sent) && !/12 Example/.test(sent), 'it answers the chat without having read the texts', [r, seen.length])

  const ctx = { db, companyId: CO, conversationId: chat, scratch: {} }
  const got = await getAction('get_conversation').run(ctx, {})
  ok(got.ok && !/12 Example/.test(JSON.stringify(got)) && /left out/.test(got.data.note || ''), 'an agent that opens the conversation is told there are texts, not what they say', got)
  agentsOn()
  await inRequest(() => inbound.startSupportAgentForConversation(db, chat, { debounceMs: 0, run: false })).catch(e => ({ error: String(e) }))
  const run = (tables.agent_runs || [])[0]
  ok(!!run && run.input.message === 'What did I just text you?', 'and answers only what was asked in the chat', run?.input || Object.keys(tables))

  await text('And my email is new'); await tick()
  const all = await getAction('get_conversation').run(ctx, {})
  ok(/12 Example/.test(JSON.stringify(all)) && !all.data.note, 'on a text, which goes back by text, it reads everything as before')
  seen.length = 0; conv().channel = 'widget'
  const late = await inRequest(() => runAiAgent({ conversationId: chat, companyId: CO, db }))
  ok(!seen.length && late.replied === false, 'a text that comes in while it’s about to answer the chat isn’t answered there', late)
}

console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
