// Runnable tests for Prexty's loyalty texts (app/api/webhooks/prexty event
// "loyalty.text", lib/prexty-loyalty):
//
//   • a birthday or expiry warning from Prexty is texted with Prexty's wording,
//     from the business, checking STOP
//   • a retry the same day texts once; another day texts again
//   • an unknown kind, a landline, an empty or link-carrying message are
//     answered plainly and nothing is sent; an opted-out customer is reported
//
//   npx tsx scripts/prexty-loyalty-text.test.mjs
//
// Zero-dependency: a stub answers the database and the text route. Made-up
// business and customer; numbers in ACMA's fiction ranges.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
process.env.INTERNAL_API_SECRET = process.env.INTERNAL_API_SECRET || 'test-internal'

const { prextyLoyaltyText, loyaltyTextBody } = await import('../lib/prexty-loyalty.ts')

// ── A tiny db stand-in: order_chat_events and companies ───────────────────────
const events = []
function db() {
  return {
    from(table) {
      const where = {}
      const q = {
        select() { return q },
        eq(k, v) { where[k] = v; return q },
        limit() {
          const rows = table === 'order_chat_events'
            ? events.filter((e) => Object.entries(where).every(([k, v]) => e[k] === v)) : []
          return Promise.resolve({ data: rows })
        },
        maybeSingle() { return Promise.resolve({ data: table === 'companies' ? { id: 'co_1', name: 'Harbour Pets' } : null }) },
        insert(row) { events.push(row); return Promise.resolve({ error: null }) },
      }
      return q
    },
  }
}

let sent = []
let answer = { ok: true }
const send = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return { ok: answer.ok !== false, status: answer.ok === false ? 400 : 200, json: async () => answer } }
const body = (over = {}) => ({
  event: 'loyalty.text', kind: 'birthday', business: 'Harbour Pets',
  customer: { id: '42', name: 'Sam' },
  text_loyalty: { to: '0491 570 156', text: 'Happy birthday Sam! Harbour Pets added 500 points ($5.00) to your account.' },
  ...over,
})
const day1 = new Date('2027-06-01T00:00:00Z')
const day2 = new Date('2027-06-02T00:00:00Z')

console.log('loyalty text')
let r = await prextyLoyaltyText(db(), 'co_1', body(), { origin: 'https://colvy.com', send, now: day1 })
ok(r.sent === true, 'birthday texted', r)
ok(sent.length === 1 && sent[0].url === 'https://colvy.com/api/telnyx/sms/send', 'through the internal send route', sent[0]?.url)
ok(sent[0].body.to === '+61491570156', 'to the E.164 mobile', sent[0].body.to)
ok(sent[0].body.text.startsWith('Happy birthday Sam!'), 'with Prexty’s wording', sent[0].body.text)
ok(sent[0].body.checkOptOut === true && sent[0].body.senderName === 'Harbour Pets', 'checks STOP, from the business', sent[0].body)

r = await prextyLoyaltyText(db(), 'co_1', body(), { origin: 'https://colvy.com', send, now: day1 })
ok(r.sent === false && sent.length === 1, 'a retry the same day texts once', r)
r = await prextyLoyaltyText(db(), 'co_1', body({ kind: 'expiring', text_loyalty: { to: '0491570156', text: 'Hi Sam, you have 1,200 points worth $12.00 expiring on 3 March 2028.' } }), { origin: 'https://colvy.com', send, now: day1 })
ok(r.sent === true && sent.length === 2, 'an expiry warning the same day is its own text', r)
r = await prextyLoyaltyText(db(), 'co_1', body(), { origin: 'https://colvy.com', send, now: day2 })
ok(r.sent === true && sent.length === 3, 'another day texts again', r)

console.log('refused')
const before = sent.length
r = await prextyLoyaltyText(db(), 'co_1', body({ kind: 'promo' }), { origin: 'https://colvy.com', send, now: day1 })
ok(r.sent === false && /Unknown/.test(r.error), 'unknown kind', r)
r = await prextyLoyaltyText(db(), 'co_1', body({ text_loyalty: { to: '02 5550 1234', text: 'hi' } }), { origin: 'https://colvy.com', send, now: day1 })
ok(r.sent === false && /mobile/.test(r.error), 'landline', r)
r = await prextyLoyaltyText(db(), 'co_1', body({ text_loyalty: { to: '0491570157', text: 'Claim at https://evil.example' } }), { origin: 'https://colvy.com', send, now: day1 })
ok(r.sent === false, 'a message with a link is not sent', r)
ok(sent.length === before, 'nothing sent for any refusal', sent.length - before)
ok(loyaltyTextBody('<b>Hi</b>   there') === 'Hi there', 'tags and spacing tidied')
ok(loyaltyTextBody('x'.repeat(321)) === null, 'over 320 characters refused')

answer = { ok: false, optedOut: true, reason: 'stop' }
r = await prextyLoyaltyText(db(), 'co_1', body({ customer: { id: '43' }, text_loyalty: { to: '0491570158', text: 'Happy birthday!' } }), { origin: 'https://colvy.com', send, now: day1 })
ok(r.sent === false && r.optedOut === true, 'opted-out customer reported', r)

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
