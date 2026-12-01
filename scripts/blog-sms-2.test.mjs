// Runnable checks for the second set of SMS articles (lib/blog-sms-2.ts), so
// what they tell businesses stays true:
//
//   • published, slugs unique, search descriptions fit
//   • every character-limit claim is what Colvy counts (lib/sms-segments),
//     and the campaign checks flag curly quotes as the article says
//   • the price table, top-ups and worked examples are what Colvy charges
//     (lib/sms-pricing, lib/sms-credits-core quoteParts, lib/plan)
//   • the booking texts described are the ones Colvy Bookings sends
//   • every template fits in one plain text once filled in
//   • example numbers are fiction-only; every link goes somewhere real
//
//   npx tsx scripts/blog-sms-2.test.mjs
//
// Exits non-zero if any check fails.

import { readFileSync } from 'node:fs'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const { SMS_POSTS_2 } = await import('../lib/blog-sms-2.ts')
const { POSTS } = await import('../lib/blog.ts')
const { analyseSms, SMS_MAX_CHARS } = await import('../lib/sms-segments.ts')
const { runSmsChecks } = await import('../lib/sms-checks.ts')
const { DEFAULT_PRICING } = await import('../lib/sms-pricing.ts')
const C = await import('../lib/sms-credits-core.ts')
const { PLAN_PRICES, PLAN_LIMITS } = await import('../lib/plan.ts')
const { monthlyPriceAud } = await import('../lib/number-types.ts')
const { resolveBookingSettings } = await import('../lib/booking.ts')
const { allMarketingPaths } = await import('../lib/marketing-routes.ts')

const post = slug => SMS_POSTS_2.find(p => p.slug === slug)
const all = SMS_POSTS_2.map(p => `${p.title}\n${p.excerpt}\n${(p.takeaways || []).join('\n')}\n${p.content}`).join('\n')
const a = n => 'a'.repeat(n)

console.log('The six articles are published')
ok(SMS_POSTS_2.length === 6 && SMS_POSTS_2.every(p => POSTS.some(q => q.slug === p.slug)), 'in the blog', SMS_POSTS_2.map(p => p.slug))
ok(new Set(POSTS.map(p => p.slug)).size === POSTS.length, 'no slug used twice')
ok(SMS_POSTS_2.every(p => (p.seoDescription || p.excerpt).length <= 160), 'search descriptions fit (160 characters)', SMS_POSTS_2.map(p => (p.seoDescription || p.excerpt).length))

console.log('The character limit is what Colvy counts')
{
  const parts = n => analyseSms(a(n)).segments
  ok(parts(160) === 1 && parts(161) === 2 && parts(306) === 2 && parts(307) === 3, '160 → 1, 161 → 2, 306 → 2, 307 → 3', [160, 161, 306, 307].map(parts))
  ok(analyseSms(a(161)).perSegment === 153 && analyseSms(a(70) + '’').perSegment === 67 && analyseSms(a(69) + '’').segments === 1, '153 per part plain; 70 and 67 in Unicode')
  ok(analyseSms(a(150)).segments === 1 && analyseSms(a(150) + '😊').segments === 3, 'a 150-character text is one part; add 😊 and it’s three')
  ok(analyseSms(a(155) + '€€€').segments === 2, '155 plain characters and three euro signs: two parts')
  ok([...'€[]{}~^|\\'].every(ch => analyseSms(ch).length === 2 && analyseSms(ch).encoding === 'GSM-7'), 'each of € [ ] { } ~ ^ | \\ counts twice')
  ok([...'‘’“”–—…'].every(ch => analyseSms('Hi ' + ch).encoding === 'UCS-2'), 'curly quotes, long dashes and ellipses make it Unicode')
  ok(analyseSms('😊').length === 2, 'an emoji counts as two on its own')
  ok(SMS_MAX_CHARS === 1600 && /up to 1,600 characters/.test(post('sms-character-limit').content), 'one text carries up to 1,600 characters')
  const checks = runSmsChecks({ message: 'Hi from Bloom Hair, we’re open Sunday. Reply STOP to opt out', rendered: analyseSms('Hi from Bloom Hair, we’re open Sunday. Reply STOP to opt out'), hasOptOut: true, hasSender: true })
  const uni = checks.find(c => c.id === 'unicode')
  ok(uni && /straight ones/.test(uni.detail) && checks.some(c => c.id === 'parts'), 'the campaign checks show parts and suggest straight quotes', uni)
}

console.log('Prices are what Colvy charges')
{
  const text = post('business-sms-cost-australia').content
  const P = DEFAULT_PRICING
  const tiers = Object.fromEntries(P.volume_tiers.map(t => [t.min, t.price]))
  ok(P.price_per_part === 0.15 && tiers[500] === 0.13 && tiers[2000] === 0.115 && tiers[5000] === 0.105 && P.gst_inclusive, 'A$0.15, then 0.13 / 0.115 / 0.105, GST included', P)
  for (const [row, price] of [['1 to 499', '0.15'], ['500 or more', '0.13'], ['2,000 or more', '0.115'], ['5,000 or more', '0.105']]) {
    ok(text.includes(`| ${row} | A$${price} |`), `the table: ${row} at A$${price}`)
  }
  ok(JSON.stringify(C.SMS_CREDIT_PACKS_CENTS) === '[5000,10000,25000,50000]' && /A\$50, A\$100, A\$250 or A\$500/.test(text), 'packs of A$50, 100, 250, 500')
  ok(C.MIN_TOPUP_CENTS === 2000 && C.MAX_TOPUP_CENTS === 500000 && /from A\$20 to A\$5,000/.test(text), 'any amount from A$20 to A$5,000')
  ok(C.DEFAULT_AUTO_AMOUNT_CENTS === 5000 && C.DEFAULT_AUTO_THRESHOLD_CENTS === 1000 && /A\$50 when it falls below A\$10/.test(text), 'auto top-up: A$50 below A$10 by default')
  ok(PLAN_LIMITS.omnichannel.smsPerMonth === 3000 && PLAN_PRICES.omnichannel === 179 && monthlyPriceAud('mobile') === 15, '3,000 texts on the A$179 Inbox plan; a number A$15')

  const q = (parts, left) => C.quoteParts(P, { parts, allowanceRemaining: left })
  const ex1 = q(1200, 3000), ex2 = q(800, 0), ex3 = q(3000, 1000), ex4 = q(1500, 1000)
  ok(ex1.costCents === 0, 'everyday replies within the allowance: nothing extra', ex1)
  ok(ex2.costCents === 10400 && ex2.pricePerPart === 0.13 && /A\$0\.13: \*\*A\$104\*\*/.test(text), '800 parts, none included: A$104 at A$0.13', ex2)
  ok(ex3.costCents === 23000 && ex3.billableParts === 2000 && ex3.pricePerPart === 0.115 && /A\$0\.115: \*\*A\$230\*\*/.test(text), '3,000 parts, 1,000 included: A$230 at A$0.115', ex3)
  ok(ex4.costCents === 6500 && ex4.billableParts === 500 && /A\$0\.13: \*\*A\$65\*\*/.test(text), '1,500 parts, 1,000 included: A$65', ex4)
  ok((ex3.costCents - ex4.costCents) === 16500 && /saves A\$165/.test(text), 'and cutting to one part saves A$165')
  const prices = [...all.matchAll(/A\$(\d[\d,]*(?:\.\d+)?)/g)].map(m => m[1].replace(/,/g, ''))
  const known = new Set(['179', '149', '15', '0.15', '0.13', '0.115', '0.105', '50', '100', '250', '500', '20', '5000', '10', '104', '230', '65', '165'])
  ok(prices.every(p => known.has(p)), 'no other price is quoted', prices.filter(p => !known.has(p)))
}

console.log('The booking texts are the ones Colvy sends')
{
  const s = resolveBookingSettings({})
  ok(s.reminder_24h && s.reminder_2h && s.followup_review, '24-hour and 2-hour reminders and the review follow-up are on by default')
  const src = readFileSync(new URL('../lib/booking.ts', import.meta.url), 'utf8')
  const sweep = readFileSync(new URL('../lib/booking-sweep.ts', import.meta.url), 'utf8')
  const replies = readFileSync(new URL('../lib/booking-replies.ts', import.meta.url), 'utf8')
  ok(src.includes('Reply C to confirm or R to reschedule.') && /\*\*C\*\* to confirm or \*\*R\*\* to reschedule/.test(post('sms-appointment-reminders').content), 'the reminder asks for C or R, as the article says')
  ok(/24 hours before \(SMS \+ email\) and 2 hours before \(SMS\)/.test(sweep), '24 hours by text and email, 2 hours by text')
  ok(/"C" confirms/.test(replies) && /"R" gets the/.test(replies), 'C confirms and R gets the reschedule link')
  ok(/next 3 days/.test(replies), 'only for a reminded booking in the next few days')
  const templates = [...post('sms-appointment-reminders').content.matchAll(/^> (.+)$/gm)].map(m => m[1].trim())
  ok(templates.length === 5, 'five reminder templates', templates.length)
  const filled = templates.map(t => t.replace(/\[link\]/g, 'https://bloom.colvy.com/l/Ab3dE7x'))
  const bad = filled.map(f => ({ f, ...analyseSms(f) })).filter(x => x.encoding !== 'GSM-7' || x.segments !== 1)
  ok(bad.length === 0, 'each fits in one plain text with a link', bad.map(b => ({ text: b.f, length: b.length, encoding: b.encoding })))
}

console.log('The customer service templates fit in one text')
{
  const templates = [...post('customer-service-text-templates').content.matchAll(/^> (.+)$/gm)].map(m => m[1].trim())
  ok(templates.length === 20, 'twenty of them', templates.length)
  const vals = { Name: 'Alexandra', Business: 'Harbour Plumbing Co', day: 'Wednesday', 'new day': 'Thursday', time: '10:30am', minutes: '15', date: '28 November', item: 'large blue ceramic planter', link: 'https://harbour.colvy.com/l/Ab3dE7x' }
  const filled = templates.map(t => t.replace(/\[([^\]]+)\]/g, (m, k) => vals[k] ?? m))
  ok(filled.every(f => !/\[[^\]]+\]/.test(f)), 'every [placeholder] is one the test knows', filled.filter(f => /\[/.test(f)))
  const over = filled.map((f, i) => ({ n: i + 1, ...analyseSms(f) })).filter(x => x.encoding !== 'GSM-7' || x.segments !== 1)
  ok(over.length === 0, 'each is one plain (GSM-7) text when filled in', over)
  ok(templates.every(t => !/[‘’“”–—…]/.test(t)), 'straight quotes only')
}

console.log('Example numbers and links')
{
  const mobiles = [...all.matchAll(/\b04\d{2} \d{3} \d{3}\b/g)].map(m => m[0])
  ok(mobiles.length >= 2 && mobiles.every(m => /^0491 57\d/.test(m)), 'mobiles: 0491 57x only', mobiles)
  ok(!/\(0[2378]\) \d{4} \d{4}/.test(all.replace(/\(0[2378]\) (5550|7010) \d{4}/g, '')), 'no real-looking landline')

  const slugs = new Set(POSTS.map(p => p.slug))
  const pages = new Set(allMarketingPaths().map(p => `/${p}`.replace(/\/$/, '') || '/'))
  const bad = []
  let count = 0
  for (const p of SMS_POSTS_2) {
    for (const m of (p.content || '').matchAll(/\]\((\/[^)\s#]*)/g)) {
      count++
      const href = m[1].replace(/\/$/, '')
      const fine = href.startsWith('/blog/') ? slugs.has(href.slice(6)) : pages.has(href)
      if (!fine) bad.push(`${p.slug}: ${href}`)
    }
  }
  ok(count >= 20 && bad.length === 0, 'articles and pages that exist', { count, bad })
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
