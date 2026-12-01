// Runnable checks for the second set of business phone number articles
// (lib/blog-phone-numbers-2.ts), so what they tell businesses stays true:
//
//   • published, slugs unique, search descriptions fit
//   • prices match what Colvy charges (lib/plan, lib/number-types) and the
//     worked examples add up
//   • every example number is in ACMA's ranges for fiction, so nobody real
//     gets rung
//   • the voicemail greetings fit Colvy's greeting box (500 characters) once
//     filled in, and stay short enough to read in about 20 seconds
//   • the area codes and cities agree with the number picker (AU_CITY_NDC)
//   • every link goes to an article or a page that exists
//
//   npx tsx scripts/blog-phone-numbers.test.mjs
//
// Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const { PHONE_NUMBER_POSTS_2 } = await import('../lib/blog-phone-numbers-2.ts')
const { POSTS } = await import('../lib/blog.ts')
const { PLAN_PRICES, PLAN_LIMITS } = await import('../lib/plan.ts')
const { monthlyPriceAud, AU_CITY_NDC } = await import('../lib/number-types.ts')
const { allMarketingPaths } = await import('../lib/marketing-routes.ts')

const post = slug => PHONE_NUMBER_POSTS_2.find(p => p.slug === slug)
const all = PHONE_NUMBER_POSTS_2.map(p => `${p.title}\n${p.excerpt}\n${(p.takeaways || []).join('\n')}\n${p.content}`).join('\n')

console.log('The six articles are published')
ok(PHONE_NUMBER_POSTS_2.length === 6 && PHONE_NUMBER_POSTS_2.every(p => POSTS.some(q => q.slug === p.slug)), 'in the blog', PHONE_NUMBER_POSTS_2.map(p => p.slug))
ok(new Set(POSTS.map(p => p.slug)).size === POSTS.length, 'no slug used twice')
ok(PHONE_NUMBER_POSTS_2.every(p => (p.seoDescription || p.excerpt).length <= 160), 'search descriptions fit (160 characters)', PHONE_NUMBER_POSTS_2.map(p => (p.seoDescription || p.excerpt).length))
ok(PHONE_NUMBER_POSTS_2.every(p => !p.date || !Number.isNaN(Date.parse(p.date))), 'dates parse')

console.log('Prices are what Colvy charges')
{
  const local = monthlyPriceAud('local'), mobile = monthlyPriceAud('mobile'), tollfree = monthlyPriceAud('tollfree')
  const phone = PLAN_PRICES.phone, inbox = PLAN_PRICES.omnichannel
  ok(local === 15 && mobile === 15 && tollfree === 25 && phone === 35 && inbox === 179, 'the prices the articles quote', { local, mobile, tollfree, phone, inbox })
  ok(PLAN_LIMITS.phone.forwardMinutes === 100 && PLAN_LIMITS.phone.teamMembers === 3 && PLAN_LIMITS.omnichannel.smsPerMonth === 3000, '100 minutes and 3 team members on A$35; 3,000 SMS on Inbox')
  const prices = [...all.matchAll(/A\$(\d+(?:\.\d+)?)/g)].map(m => Number(m[1]))
  const known = new Set([local, tollfree, phone, inbox, 149, 0.15, inbox + local, 149 + local, inbox + 3 * local, 149 + 3 * local])
  ok(prices.every(p => known.has(p)), 'no other price is quoted', prices.filter(p => !known.has(p)))
  const cost = post('business-phone-number-cost-australia').content
  ok(cost.includes(`A$${inbox} + one number A$${local} = A$${inbox + local}`) && cost.includes(`A$149 + A$${local} = A$${149 + local}`), 'one number on Inbox adds up')
  ok(cost.includes(`A$${inbox} + three numbers × A$${local} = A$${inbox + 3 * local}`) && cost.includes(`A$${149 + 3 * local} billed yearly`), 'three numbers on Inbox add up')
  ok(!/porting fee (is|of) A\$|A\$\d+ (to port|porting)/i.test(all), 'no porting fee amount (it’s set per deployment and shown on the form)')
  ok(/1300 numbers are coming soon/i.test(all) && !/1300 numbers? (is|are) A\$/i.test(all), '1300 is “coming soon”, not priced')
}

console.log('Example numbers are in the ranges set aside for fiction')
{
  // ACMA: (0X) 5550 xxxx and (0X) 7010 xxxx landlines, 0491 57x xxx mobiles.
  const landlines = [...all.matchAll(/\(0[2378]\) (\d{4}) \d{4}|\+61 [2378] (\d{4}) \d{4}/g)].map(m => m[1] || m[2])
  const mobiles = [...all.matchAll(/\b04\d{2} \d{3} \d{3}\b|\+61 4\d{2} \d{3} \d{3}/g)].map(m => m[0])
  const digitsOnly = [...all.matchAll(/\b1[38]00 \d{3} \d{3}\b/g)].map(m => m[0])
  ok(landlines.length >= 2 && landlines.every(p => p === '5550' || p === '7010'), 'landlines: 5550 or 7010', landlines)
  ok(mobiles.length >= 2 && mobiles.every(m => /^(04|\+61 4)91 57\d/.test(m)), 'mobiles: 0491 57x', mobiles)
  ok(digitsOnly.length === 0, 'no real-looking 1300 or 1800 number', digitsOnly)
}

console.log('The voicemail greetings fit and stay short')
{
  const greetings = [...post('business-voicemail-greeting-examples').content.matchAll(/^> (.+)$/gm)].map(m => m[1].trim())
  ok(greetings.length === 15, 'fifteen of them', greetings.length)
  // Long-ish details filled in.
  const fill = g => g
    .replace(/\[Business\]|\[Agency\]|\[Clinic\]/g, 'Harbour Plumbing and Gas Services')
    .replace(/\[Name\]/g, 'Alexandra')
    .replace(/\[Suburb\]/g, 'Port Melbourne')
    .replace(/\[days and times\]/g, 'Monday to Friday, 7:30 am to 5 pm, and Saturday 8 am to 12 noon')
    .replace(/\[hours\]/g, 'Monday to Saturday, 9 am to 5 pm')
    .replace(/\[address\]/g, '1234 Example Road, Port Melbourne')
    .replace(/\[date\]/g, 'Tuesday 23 December').replace(/\[time\]/g, '7:30 am')
  const filled = greetings.map(fill)
  ok(filled.every(f => !/\[[^\]]+\]/.test(f)), 'every [placeholder] is one the test knows', filled.filter(f => /\[/.test(f)))
  ok(filled.every(f => f.length <= 500), 'each fits the 500-character greeting box', filled.map(f => f.length))
  const words = filled.map(f => f.split(/\s+/).length)
  ok(words.every(w => w <= 60), 'each is 60 words or fewer (about 20 seconds)', words)
  ok(greetings.some(g => /emergency/i.test(g) && /triple zero/i.test(g)), 'the clinic greeting points emergencies to triple zero')
  ok(!greetings.some(g => /card|password|PIN/i.test(g)), 'none asks for card details or passwords')
  const text = post('business-voicemail-greeting-examples').content
  ok(/up to 500 characters/.test(text) && /up to \*\*3 minutes\*\*/.test(text) && /\*\*20 to 60 seconds\*\*/.test(text), 'Colvy’s limits as the settings have them (500 characters, 3 minutes, 20–60 seconds)')
}

console.log('Area codes agree with the number picker')
{
  const text = post('australian-area-codes-business-numbers').content
  const rows = [...text.matchAll(/^\| ([A-Z][A-Za-z ]+) \| 0([2378]) \|$/gm)].map(m => ({ city: m[1], code: m[2] }))
  ok(rows.length >= 12, 'a city table', rows.length)
  ok(rows.every(r => !AU_CITY_NDC[r.city] || AU_CITY_NDC[r.city] === r.code), 'each city’s code matches AU_CITY_NDC', rows.filter(r => AU_CITY_NDC[r.city] && AU_CITY_NDC[r.city] !== r.code))
  ok(Object.keys(AU_CITY_NDC).every(c => rows.some(r => r.city === c)), 'every city the app offers is in the table', Object.keys(AU_CITY_NDC).filter(c => !rows.some(r => r.city === c)))
  const picker = text.match(/\*\*Sydney 02, Melbourne 03, Brisbane 07, Adelaide 08, Perth 08\*\*/)
  ok(!!picker, 'the page picker’s cities as listed')
}

console.log('Porting says what the porting form does')
{
  const text = post('port-business-phone-number-australia').content
  ok(/Don't cancel with your old provider first/.test(text) && /1 to 3 weeks/.test(text), 'don’t cancel first; 1 to 3 weeks')
  ok(/13 and 1300 numbers can't be moved yet/.test(text), '13 and 1300 can’t be moved yet')
  ok(/withdraw the request any time before it's lodged/.test(text), 'can be withdrawn before it’s lodged')
}

console.log('Every link goes somewhere real')
{
  const slugs = new Set(POSTS.map(p => p.slug))
  const pages = new Set(allMarketingPaths().map(p => `/${p}`.replace(/\/$/, '') || '/'))
  const bad = []
  let count = 0
  for (const p of PHONE_NUMBER_POSTS_2) {
    for (const m of (p.content || '').matchAll(/\]\((\/[^)\s#]*)/g)) {
      count++
      const href = m[1].replace(/\/$/, '')
      const fine = href.startsWith('/blog/') ? slugs.has(href.slice(6)) : pages.has(href)
      if (!fine) bad.push(`${p.slug}: ${href}`)
    }
  }
  ok(count >= 20 && bad.length === 0, 'articles and pages that exist', { count, bad })
  ok(PHONE_NUMBER_POSTS_2.every(p => /\]\(\/business-phone-number-australia\)/.test(p.content)), 'each ends on the business number page')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
