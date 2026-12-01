// Runnable checks for the virtual receptionist articles
// (lib/blog-virtual-receptionist.ts), so what they tell businesses stays true
// to Colvy's AI receptionist (lib/phone-receptionist, lib/phone-agent):
//
//   • published, slugs unique, search descriptions fit
//   • every example greeting fits the greeting box (400 characters) once the
//     business name is filled in, and says it's an AI (as the card's tip asks)
//   • the "never discuss" examples fit the list (20 lines, 200 characters)
//   • the modes, skills, due times, limits and defaults named are the real ones
//   • the voices are Australian, female and male
//   • prices are what Colvy charges; every link goes somewhere real
//
//   npx tsx scripts/blog-virtual-receptionist.test.mjs
//
// Exits non-zero if any check fails.

import { readFileSync } from 'node:fs'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const { VIRTUAL_RECEPTIONIST_POSTS } = await import('../lib/blog-virtual-receptionist.ts')
const { POSTS } = await import('../lib/blog.ts')
const RC = await import('../lib/phone-receptionist.ts')
const { MAX_TEST_NUMBERS, PHONE_VOICES } = await import('../lib/phone-agent.ts')
const { PLAN_PRICES } = await import('../lib/plan.ts')
const { monthlyPriceAud } = await import('../lib/number-types.ts')
const { allMarketingPaths } = await import('../lib/marketing-routes.ts')

const post = slug => VIRTUAL_RECEPTIONIST_POSTS.find(p => p.slug === slug)
const all = VIRTUAL_RECEPTIONIST_POSTS.map(p => `${p.title}\n${p.excerpt}\n${(p.takeaways || []).join('\n')}\n${p.content}`).join('\n')
const setup = post('set-up-ai-receptionist').content
// The settings card the owner uses, and what it tells them.
const card = readFileSync(new URL('../components/AiReceptionistCard.tsx', import.meta.url), 'utf8')

console.log('The six articles are published')
ok(VIRTUAL_RECEPTIONIST_POSTS.length === 6 && VIRTUAL_RECEPTIONIST_POSTS.every(p => POSTS.some(q => q.slug === p.slug)), 'in the blog', VIRTUAL_RECEPTIONIST_POSTS.map(p => p.slug))
ok(new Set(POSTS.map(p => p.slug)).size === POSTS.length, 'no slug used twice')
ok(VIRTUAL_RECEPTIONIST_POSTS.every(p => (p.seoDescription || p.excerpt).length <= 160), 'search descriptions fit (160 characters)', VIRTUAL_RECEPTIONIST_POSTS.map(p => (p.seoDescription || p.excerpt).length))

console.log('The example greetings fit and say it’s an AI')
{
  const fromGuide = [...post('ai-receptionist-greeting-examples').content.matchAll(/^> (.+)$/gm)].map(m => m[1].trim())
  ok(fromGuide.length === 12, 'twelve in the greeting guide', fromGuide.length)
  const everywhere = [...all.matchAll(/^> (.+\{business\}.+)$/gm)].map(m => m[1].trim())
  ok(everywhere.length >= 14, 'plus the ones in the other articles', everywhere.length)
  const setupFor = { reason: 'no_answer', skills: RC.DEFAULT_SKILLS, bookable: true }
  const filled = everywhere.map(g => RC.callGreeting('Harbour Plumbing and Gas Services', g, setupFor))
  ok(filled.every(f => !f.includes('{business}') && f.includes('Harbour Plumbing and Gas Services')), '{business} is filled in by the greeting the call uses')
  ok(filled.every(f => f.length <= RC.MAX_GREETING), `each fits ${RC.MAX_GREETING} characters with a long business name`, filled.map(f => f.length))
  ok(everywhere.every(g => RC.greetingSaysAi(g)), 'each says it’s an AI (no “say it’s an AI” tip)', everywhere.filter(g => !RC.greetingSaysAi(g)))
  ok(['after_hours', 'no_answer', 'always'].every(reason => RC.greetingSaysAi(RC.defaultGreeting('X', { reason, skills: RC.DEFAULT_SKILLS, bookable: false }))), 'the standard greeting says it too')
  ok(/up to 400 characters/.test(post('ai-receptionist-greeting-examples').content) && /up to 400 characters/.test(setup) && RC.MAX_GREETING === 400, 'the articles give the real limit')
  const emergency = everywhere.filter(g => /emergency/i.test(g))
  ok(emergency.length >= 1 && emergency.every(g => /triple zero/.test(g)), 'an emergency greeting points to triple zero')
}

console.log('The “never discuss” examples fit the list')
{
  const text = post('ai-receptionist-greeting-examples').content
  const section = text.split('## Never discuss: examples')[1].split('\n## ')[0]
  const groups = section.split(/\n\*\*[^*]+\*\*\n/).slice(1).map(g => [...g.matchAll(/^- (.+)$/gm)].map(m => m[1]))
  ok(groups.length === 4 && groups.every(g => g.length >= 3), 'four example lists', groups.map(g => g.length))
  ok(groups.every(g => g.length <= RC.MAX_NEVER_LINES) && groups.flat().every(l => l.length <= 200), `each fits (${RC.MAX_NEVER_LINES} lines, 200 characters a line)`)
  ok(RC.MAX_NEVER_LINES === 20 && /up to 20/.test(text) && /up to 20 topics/.test(setup), 'the articles give the real limit')
}

console.log('Modes, skills and settings are the real ones')
{
  const modes = RC.PHONE_MODES.map(m => m.label)
  ok(['Test numbers only', 'Out of hours', 'When nobody answers', 'Always'].every(l => modes.includes(l)) && modes.length === 4, 'four modes', modes)
  ok(/\*\*Test numbers only\*\*/.test(setup) && /\*\*When nobody answers\*\*/.test(setup) && /\*\*Out of hours\*\*/.test(setup) && /\*\*Always\*\*/.test(setup), 'the set-up guide names them as the card does')
  const skillRows = [...setup.matchAll(/^\| \*\*(.+?)\*\* \| .+ \|$/gm)].map(m => m[1])
  const labels = RC.PHONE_SKILLS.map(s => s.label)
  ok(skillRows.length === labels.length && skillRows.every(r => labels.includes(r)), 'the skills table lists every skill by its name', { skillRows, labels })
  ok(/never books on its own/.test(RC.PHONE_SKILLS.find(s => s.id === 'booking').about) && /never books on its own/i.test(all), 'bookings: it never books on its own')
  ok(RC.DEFAULT_SKILLS.booking === false && /Add an active service in Bookings first/.test(card), 'bookings needs an active service')
  ok(JSON.stringify(RC.DUE_HOURS) === '[1,2,4,8,24,48]' && /within 1, 2, 4, 8, 24 or 48 hours/.test(setup), 'due times 1 to 48 hours')
  ok(RC.DEFAULT_TASK_RULES.urgentPriority === 'high' && /high priority \(the default\)/.test(setup), 'urgent messages are high priority by default')
  ok(MAX_TEST_NUMBERS === 5 && /up to 5 test numbers/.test(setup), 'up to 5 test numbers')
  ok(/press 0/i.test(card) && /Press \*\*0\*\*/.test(setup), 'callers can press 0 for voicemail')
}

console.log('The voices are Australian')
{
  ok(PHONE_VOICES.length > 0 && PHONE_VOICES.every(v => /Australian/.test(v.label)), 'every voice', PHONE_VOICES.map(v => v.label))
  ok(PHONE_VOICES.some(v => /female/.test(v.label)) && PHONE_VOICES.some(v => /\bmale/.test(v.label)), 'female and male')
}

console.log('Prices are what Colvy charges')
{
  const prices = [...all.matchAll(/A\$(\d+)/g)].map(m => Number(m[1]))
  const known = new Set([PLAN_PRICES.omnichannel, 149, monthlyPriceAud('local'), PLAN_PRICES.phone])
  ok(PLAN_PRICES.omnichannel === 179 && monthlyPriceAud('local') === 15 && PLAN_PRICES.phone === 35, 'A$179 Inbox, A$15 a number, A$35 Business number')
  ok(prices.length >= 10 && prices.every(p => known.has(p)), 'no other price is quoted', prices.filter(p => !known.has(p)))
  ok(!/A\$\d+[^\n]{0,40}(answering service|per call|per minute)/i.test(all), 'no answering-service prices')
}

console.log('Every link goes somewhere real')
{
  const slugs = new Set(POSTS.map(p => p.slug))
  const pages = new Set(allMarketingPaths().map(p => `/${p}`.replace(/\/$/, '') || '/'))
  const bad = []
  let count = 0
  for (const p of VIRTUAL_RECEPTIONIST_POSTS) {
    for (const m of (p.content || '').matchAll(/\]\((\/[^)\s#]*)/g)) {
      count++
      const href = m[1].replace(/\/$/, '')
      const fine = href.startsWith('/blog/') ? slugs.has(href.slice(6)) : pages.has(href)
      if (!fine) bad.push(`${p.slug}: ${href}`)
    }
  }
  ok(count >= 25 && bad.length === 0, 'articles and pages that exist', { count, bad })
  ok(VIRTUAL_RECEPTIONIST_POSTS.every(p => /\]\(\/business-phone-number-australia\)/.test(p.content)), 'each ends on the business number page')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
