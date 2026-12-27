// Runnable tests for the texting-only Prexty link (lib/prexty-texting-link,
// app/api/prexty/setup textingOnly):
//
//   • a workspace with no Prexty connection gets a link with no key and no store
//   • asking again returns the same link; a switched-off one is switched back on
//   • an existing store connection is left exactly as it is
//   • the key never leaves the server; texting_only says whether there is one
//   • nothing that calls Prexty uses a texting-only row (catalogue, POS copies)
//
//   npx tsx scripts/prexty-texting-link.test.mjs
//
// Zero-dependency: a tiny stand-in answers the database. Made-up workspaces.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'

const { createTextingLink, isTextingOnly, publicRow, TEXTING_ONLY_NAME } = await import('../lib/prexty-texting-link.ts')
const { prextyIntegration } = await import('../lib/prexty-catalogue.ts')
const { prextyActive } = await import('../lib/pos-copies.ts')

// ── prexty_integrations stand-in ─────────────────────────────────────────────
let rows = []
let n = 0
function db() {
  return {
    from(table) {
      const where = {}
      let patch = null, insertRow = null
      const match = () => rows.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v))
      const q = {
        select() { return q },
        eq(k, v) { where[k] = v; if (patch) { for (const r of match()) Object.assign(r, patch); return Promise.resolve({ error: null }) } return q },
        maybeSingle() { return Promise.resolve({ data: match()[0] || null }) },
        single() { return Promise.resolve({ data: insertRow, error: insertRow ? null : { message: 'no row' } }) },
        update(p) { patch = p; return q },
        insert(row) {
          if (table !== 'prexty_integrations') throw new Error('unexpected table ' + table)
          if (rows.some((r) => r.company_id === row.company_id)) { insertRow = null; return q }
          insertRow = { id: 'pi_' + (++n), webhook_token: 'tok' + n + 'abcdefghijklmnopqrstuvwx', webhook_secret: 'secret', created_at: 'now', ...row }
          rows.push(insertRow); return q
        },
      }
      return q
    },
  }
}

console.log('create')
let r = await createTextingLink(db(), 'co_prexty')
ok(r.created === true && !r.error, 'link created for a workspace with no connection', r)
ok(rows.length === 1 && rows[0].api_key === '' && rows[0].is_active === true, 'stored with no key, switched on', rows[0])
ok(rows[0].store_name === TEXTING_ONLY_NAME, 'named as texting only', rows[0].store_name)
ok(r.data.texting_only === true && !!r.data.webhook_token, 'answer says texting only and carries the link token', r.data)
ok(!('api_key' in r.data) && !('webhook_secret' in r.data), 'answer has no key or secret', Object.keys(r.data))

console.log('again')
const token = rows[0].webhook_token
r = await createTextingLink(db(), 'co_prexty')
ok(r.created === false && r.data.webhook_token === token && rows.length === 1, 'asking again returns the same link', r)
rows[0].is_active = false
r = await createTextingLink(db(), 'co_prexty')
ok(rows[0].is_active === true && r.data.is_active === true, 'a switched-off link is switched back on', rows[0])

console.log('store connection untouched')
rows.push({ id: 'pi_store', company_id: 'co_shop', api_key: 'real-key', base_url: 'https://prexty.com', store_name: 'prexty.com', is_active: true, webhook_token: 'shoptokenabcdefghijklmnop' })
r = await createTextingLink(db(), 'co_shop')
const shop = rows.find((x) => x.company_id === 'co_shop')
ok(r.created === false && shop.api_key === 'real-key' && shop.store_name === 'prexty.com', 'existing store connection kept as it is', shop)
ok(r.data.texting_only === false && !('api_key' in r.data), 'answer says it is a store connection, without the key', r.data)

console.log('helpers')
ok(isTextingOnly({ api_key: '' }) && isTextingOnly({ api_key: '  ' }) && isTextingOnly({ api_key: null }), 'empty, blank or missing key is texting only')
ok(!isTextingOnly({ api_key: 'k' }) && !isTextingOnly(null), 'a key, or no row, is not texting only')
ok(publicRow(null) === null, 'no row stays null')

console.log('nothing calls Prexty for a texting-only link')
ok(await prextyIntegration(db(), 'co_prexty') === null, 'catalogue/product lookups skip it')
ok(await prextyActive(db(), 'co_prexty') === false, 'in-store sale copies skip it')
ok(!!(await prextyIntegration(db(), 'co_shop')) && await prextyActive(db(), 'co_shop') === true, 'a store connection still counts')

console.log(failures ? `\n${failures} FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
