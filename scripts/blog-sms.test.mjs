// Runnable checks for the SMS marketing and automation builder articles
// (lib/blog-sms-automations.ts), so what they tell businesses stays true:
//
//   • every example text fits in ONE ordinary text (GSM-7, 160 characters)
//     once its merge tags are filled with long-ish values, names the
//     business, and ends with the opt-out
//   • the merge tags are ones campaigns fill (lib/campaign-credits)
//   • the automation recipes only name blocks the builder has
//     (lib/automations/graph KINDS) and placeholders it fills
//   • every link goes to an article or a page that exists
//
//   npx tsx scripts/blog-sms.test.mjs
//
// Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const { SMS_AUTOMATION_POSTS } = await import('../lib/blog-sms-automations.ts')
const { POSTS } = await import('../lib/blog.ts')
const { analyseSms } = await import('../lib/sms-segments.ts')
const { campaignVars } = await import('../lib/campaign-credits.ts')
const { KINDS } = await import('../lib/automations/graph.ts')
const { allMarketingPaths } = await import('../lib/marketing-routes.ts')

const post = slug => SMS_AUTOMATION_POSTS.find(p => p.slug === slug)

console.log('The four articles are published')
ok(SMS_AUTOMATION_POSTS.length === 4 && SMS_AUTOMATION_POSTS.every(p => POSTS.some(q => q.slug === p.slug)), 'in the blog', SMS_AUTOMATION_POSTS.map(p => p.slug))
ok(new Set(POSTS.map(p => p.slug)).size === POSTS.length, 'no slug used twice')
ok(SMS_AUTOMATION_POSTS.every(p => (p.seoDescription || p.excerpt).length <= 160), 'search descriptions fit (160 characters)', SMS_AUTOMATION_POSTS.map(p => (p.seoDescription || p.excerpt).length))

console.log('The example texts fit in one text')
{
  const examples = [...post('sms-marketing-examples-australia').content.matchAll(/^> (.+)$/gm)].map(m => m[1].trim())
  ok(examples.length === 15, 'fifteen of them', examples.length)
  const known = Object.keys(campaignVars({ attachments: [] }, { name: 'x' }, 'x', 'x'))
  const tags = new Set(examples.flatMap(e => [...e.matchAll(/\{\{(\w+)\}\}/g)].map(m => m[1])))
  ok([...tags].every(t => known.includes(t)), 'only merge tags campaigns fill', { used: [...tags], known })
  // Long-ish values: a 9-letter first name, a 16-character business name, a
  // tracked link on a long subdomain, an 8-character code.
  const vars = { first_name: 'Alexandra', store_name: 'Harbour Plant Co', short_link: 'https://harbour-plant-co.colvy.com/l/Ab3dE7x', coupon_code: 'THANKS10', outlet: 'Harbour Plant Co' }
  const filled = examples.map(e => e.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? ''))
  const over = filled.map((f, i) => ({ i: i + 1, ...analyseSms(f), text: f })).filter(a => a.encoding !== 'GSM-7' || a.segments !== 1)
  ok(over.length === 0, 'each is one ordinary (GSM-7) text when filled in', over.map(o => ({ n: o.i, encoding: o.encoding, length: o.length })))
  ok(examples.every(e => e.endsWith('Reply STOP to opt out')), 'each ends with the opt-out')
  ok(examples.every(e => e.includes('{{store_name}}')), 'each says who it’s from')
  ok(examples.every(e => !/[‘’“”]/.test(e)), 'straight quotes only (a curly one would make it Unicode)')
}

console.log('The automation recipes use real blocks')
{
  const text = post('sms-automation-recipes').content
  const labels = new Set(Object.values(KINDS).map(k => k.label))
  const named = [...text.matchAll(/\*\*([^*]+?)\*\*/g)].map(m => m[1].trim())
  const blockish = named.filter(n => /^(Send a reply|Assign to|Tag the customer|Create a task|Add a note|Notify the team|Hand to Colvy AI|Pause Colvy AI here|Close the conversation|Wait|Message mentions…|Customer has tag|Still waiting for a reply\??|Came in on…|New customer|Open or closed)$/.test(n))
  ok(blockish.length >= 20, 'the recipes name the builder’s blocks', blockish.length)
  ok(blockish.every(n => labels.has(n.replace(/\?$/, ''))), 'every block named is one the builder has', blockish.filter(n => !labels.has(n.replace(/\?$/, ''))))
  const italics = [...text.matchAll(/(?<![*\w])\*([^*\n]+?)\*(?![*\w])/g)].map(m => m[1].trim())
  const triggers = ['A customer sends a message', 'A call is missed']
  const notBlocks = italics.filter(n => !labels.has(n) && !triggers.includes(n) && !/^(Try it|Runs)$/.test(n))
  ok(notBlocks.length === 0, 'block names in italics are real too', notBlocks)
  const placeholders = new Set([...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).filter(p => !/^\{/.test(p)))
  ok([...placeholders].every(p => ['first_name', 'name', 'business_name'].includes(p)), 'replies use only {first_name}, {name}, {business_name}', [...placeholders])
}

console.log('Every link goes somewhere real')
{
  const slugs = new Set(POSTS.map(p => p.slug))
  const pages = new Set(allMarketingPaths().map(p => `/${p}`.replace(/\/$/, '') || '/'))
  const bad = []
  for (const p of SMS_AUTOMATION_POSTS) {
    for (const m of (p.content || '').matchAll(/\]\((\/[^)\s#]*)/g)) {
      const href = m[1].replace(/\/$/, '')
      const fine = href.startsWith('/blog/') ? slugs.has(href.slice(6)) : pages.has(href)
      if (!fine) bad.push(`${p.slug}: ${href}`)
    }
  }
  ok(bad.length === 0, 'articles and pages that exist', bad)
}

console.log('Wide tables stack on a phone')
{
  const { renderMarkdown } = await import('../lib/markdown.ts')
  const three = renderMarkdown('| | Campaign | "Built-in" texts |\n|---|---|---|\n| Who | You | An order |\n')
  ok(/class="table-wrap stack"/.test(three) && /<td data-label="Campaign">You<\/td>/.test(three) && /data-label="&quot;Built-in&quot; texts"/.test(three), 'three columns: stacked, each cell labelled (quotes escaped)', three)
  ok(/<td>Who<\/td>/.test(three), 'the row’s own label has none')
  const two = renderMarkdown('| Example | Send to |\n|---|---|\n| Sale | Everyone |\n')
  ok(/class="table-wrap"/.test(two) && !/data-label/.test(two), 'two columns stay a table', two)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
