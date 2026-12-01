// Runnable checks for the call forwarding articles (lib/blog-call-forwarding.ts),
// so what they tell businesses stays true to how Colvy forwards calls:
//
//   • published, slugs unique, search descriptions fit
//   • the limits and defaults they quote are the ones in lib/call-routing
//     (ring times, how many phones, how many people in order, the total
//     ring cap, press 1 on and the business number shown by default)
//   • what the person answering hears, and which callers' numbers can be
//     passed through, are what the code does
//   • the example menus would fit Colvy's menu (greeting length, keys)
//   • the diversion codes are the standard ones, and every example number is
//     in ACMA's ranges for fiction
//   • prices are what Colvy charges; every link goes somewhere real
//
//   npx tsx scripts/blog-call-forwarding.test.mjs
//
// Exits non-zero if any check fails.

import { readFileSync } from 'node:fs'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const { CALL_FORWARDING_POSTS } = await import('../lib/blog-call-forwarding.ts')
const { POSTS } = await import('../lib/blog.ts')
const R = await import('../lib/call-routing.ts')
const { PLAN_PRICES, PLAN_LIMITS } = await import('../lib/plan.ts')
const { allMarketingPaths } = await import('../lib/marketing-routes.ts')

const post = slug => CALL_FORWARDING_POSTS.find(p => p.slug === slug)
const textOf = p => `${p.title}\n${p.excerpt}\n${(p.takeaways || []).join('\n')}\n${p.content}`
const all = CALL_FORWARDING_POSTS.map(textOf).join('\n')

console.log('The six articles are published')
ok(CALL_FORWARDING_POSTS.length === 6 && CALL_FORWARDING_POSTS.every(p => POSTS.some(q => q.slug === p.slug)), 'in the blog', CALL_FORWARDING_POSTS.map(p => p.slug))
ok(new Set(POSTS.map(p => p.slug)).size === POSTS.length, 'no slug used twice')
ok(CALL_FORWARDING_POSTS.every(p => (p.seoDescription || p.excerpt).length <= 160), 'search descriptions fit (160 characters)', CALL_FORWARDING_POSTS.map(p => (p.seoDescription || p.excerpt).length))

console.log('Limits and defaults are the ones calls run on')
{
  const fwd = R.defaultForward(), route = R.defaultRouting()
  ok(R.FORWARD_SECONDS.min === 5 && R.FORWARD_SECONDS.max === 60 && R.FORWARD_SECONDS.def === 25, 'forwarded calls ring 5 to 60 seconds, 25 by default', R.FORWARD_SECONDS)
  ok(/5 to 60 seconds; 25 is the default/.test(post('call-forwarding-not-working').content) && /from 5 to 60 seconds/.test(post('after-hours-call-forwarding').content), 'and the articles say so')
  ok(R.STEP_SECONDS.min === 5 && R.STEP_SECONDS.max === 60 && R.STEP_SECONDS.def === 15 && R.MAX_ORDER_STEPS === 8, 'in order: up to 8 people, 5 to 60 seconds each, 15 by default', { ...R.STEP_SECONDS, steps: R.MAX_ORDER_STEPS })
  ok(/up to \*\*eight people\*\*, each ringing for 5 to 60 seconds \(15 by default\)/.test(post('forward-calls-to-multiple-phones').content), 'and the article says so')
  const phones = 1 + R.MAX_FORWARD_ALSO
  ok(phones === 5 && /up to four more/.test(post('forward-calls-to-multiple-phones').content), 'a forward rings five phones: one plus up to four more', { also: R.MAX_FORWARD_ALSO })
  const fives = [...all.matchAll(/up to (\w+) phones at once/gi)].map(m => m[1].toLowerCase())
  ok(fives.length >= 3 && fives.every(n => n === 'five'), '“up to five phones at once” everywhere it’s said', fives)
  ok(R.MAX_TOTAL_RING === 240 && /under four minutes/.test(post('forward-calls-to-multiple-phones').content), 'total ringing capped at four minutes', R.MAX_TOTAL_RING)
  ok(fwd.screen === true && /press 1 to accept\*\* \(it's on by default/.test(post('call-forwarding-not-working').content), 'press 1 to accept is on by default')
  ok(fwd.callerId === 'business' && /This is Colvy's default/.test(post('call-forwarding-caller-id').content), 'the business number shows by default')
  ok(route.strategy === 'simultaneous' && /This is the default/.test(post('forward-calls-to-multiple-phones').content), 'ringing everyone at once is the default')
  ok(R.STRATEGIES.find(s => s.id === 'in_order')?.about.includes('skipping anyone offline or on a call'), 'ring in order skips people offline or on a call')
}

console.log('What the person answering hears')
{
  const priv = R.screenSay({ businessName: 'Harbour Plumbing', callerName: null, from: 'anonymous' })
  const named = R.screenSay({ businessName: 'Harbour Plumbing', callerName: 'Sam Example', from: '+61491570156' })
  ok(priv === 'Call for Harbour Plumbing from a private number. Press 1 to take the call.', 'a hidden caller is “a private number”', priv)
  ok(/from Sam Example\. Press 1 to take the call\.$/.test(named), 'a customer is named', named)
  const quoted = [...all.matchAll(/"Call for \[your business\] from \[the caller\]\. Press 1 to take the call\."/g)]
  ok(quoted.length >= 2, 'the articles quote it as the code says it')
  ok(R.passableCallerId('+61355501234') && R.passableCallerId('+61491570156') && !R.passableCallerId('+14155550100') && !R.passableCallerId('anonymous'), 'only Australian numbers pass through; overseas and hidden don’t')
}

console.log('The example after-hours menus fit Colvy’s menu')
{
  const text = post('after-hours-call-forwarding').content
  const menus = [...text.matchAll(/^> (.+)$/gm)].map(m => m[1].trim())
  ok(menus.length === 3, 'three example menus', menus.length)
  ok(menus.every(m => m.length <= R.MAX_GREETING), `each fits the ${R.MAX_GREETING}-character greeting`, menus.map(m => m.length))
  ok(menus.every(m => /We're closed right now\./.test(m)), 'each opens like the after-hours menu does')
  const src = readFileSync(new URL('../components/CallRoutingSettings.tsx', import.meta.url), 'utf8')
  ok(src.includes('Thanks for calling {business}. We’re closed right now.') && /defaultAction: \{ type: 'voicemail' \}/.test(src), 'the after-hours menu starts that way, and goes to voicemail when nobody presses a key')
  const keys = menus.map(m => [...m.matchAll(/press (\d)/g)].map(k => k[1]))
  ok(keys.every(k => k.length >= 2 && k.length <= R.MENU_KEYS.length && new Set(k).size === k.length), 'keys used once each', keys)
  const actions = R.MENU_ACTIONS.map(a => a.label)
  ok(['Forward to an outside number', 'Voicemail', 'Play a message', 'Text the caller', 'AI receptionist', 'Ring everyone'].every(a => actions.includes(a)), 'every action the article lists is one a menu has', actions)
}

console.log('Diversion codes and example numbers')
{
  const text = post('call-diversion-australia').content
  const row = name => text.split('\n').find(l => l.startsWith(`| **${name}** | \``)) || ''
  ok(/\*\*21\*0491570156#/.test(row('All calls')) && /##21#/.test(row('All calls')), 'all calls: **21* / ##21#')
  ok(/\*\*67\*0491570156#/.test(row('When busy')) && /##67#/.test(row('When busy')), 'busy: **67* / ##67#')
  ok(/\*\*61\*0491570156#/.test(row('When not answered')) && /##61#/.test(row('When not answered')), 'no answer: **61* / ##61#')
  ok(/\*\*62\*0491570156#/.test(row('When out of range')) && /##62#/.test(row('When out of range')), 'out of range: **62* / ##62#')
  ok(/`##002#`/.test(text) && /`\*#21#`/.test(text), 'all off ##002#, check *#21#')

  const landlines = [...all.matchAll(/\(0[2378]\) (\d{4}) \d{4}|\+61 [2378] (\d{4}) \d{4}/g)].map(m => m[1] || m[2])
  const mobiles = [...all.matchAll(/\b04\d{2} ?\d{3} ?\d{3}\b|\+61 ?4\d{2} ?\d{3} ?\d{3}/g)].map(m => m[0].replace(/\s/g, ''))
  ok(landlines.every(p => p === '5550' || p === '7010'), 'landlines: 5550 or 7010 only', landlines)
  ok(mobiles.length >= 4 && mobiles.every(m => /^(04|\+614)9157\d/.test(m)), 'mobiles: 0491 57x only', mobiles)
  ok(![...all.matchAll(/\b1[38]00 ?\d{3} ?\d{3}\b/g)].length, 'no real-looking 1300 or 1800 number')
}

console.log('Prices are what Colvy charges')
{
  const prices = [...all.matchAll(/A\$(\d+(?:\.\d+)?)/g)].map(m => Number(m[1]))
  ok(PLAN_PRICES.phone === 35 && prices.length >= 4 && prices.every(p => p === PLAN_PRICES.phone), 'only the A$35 Business number plan is priced', prices)
  ok(PLAN_LIMITS.phone.forwardMinutes === 100 && PLAN_LIMITS.phone.teamMembers === 3, '100 minutes and 3 team members on that plan')
  ok(!/A\$\d+[^\n]*(carrier|Telstra|Optus|Vodafone)/i.test(all), 'no carrier prices')
}

console.log('Every link goes somewhere real')
{
  const slugs = new Set(POSTS.map(p => p.slug))
  const pages = new Set(allMarketingPaths().map(p => `/${p}`.replace(/\/$/, '') || '/'))
  const bad = []
  let count = 0
  for (const p of CALL_FORWARDING_POSTS) {
    for (const m of (p.content || '').matchAll(/\]\((\/[^)\s#]*)/g)) {
      count++
      const href = m[1].replace(/\/$/, '')
      const fine = href.startsWith('/blog/') ? slugs.has(href.slice(6)) : pages.has(href)
      if (!fine) bad.push(`${p.slug}: ${href}`)
    }
  }
  ok(count >= 25 && bad.length === 0, 'articles and pages that exist', { count, bad })
  ok(CALL_FORWARDING_POSTS.every(p => /\]\(\/business-phone-number-australia\)/.test(p.content)), 'each ends on the business number page')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
