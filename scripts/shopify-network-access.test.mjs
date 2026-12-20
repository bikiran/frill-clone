// Runnable checks for the Shopify apps' network access declarations
// ([network_access] in shopify/shopify.app.toml and shopify.app.private.toml),
// which Shopify requires for apps with a theme app extension or an app proxy
// ("Allowed sources required" in the Dev Dashboard):
//
//   • both apps declare the same list
//   • every entry is one Shopify accepts: https/wss origins, no path, no
//     trailing slash, no :443, no IP address, no Shopify domain, at most 30;
//     navigation hosts bare and lowercase
//   • everything the storefront code contacts is covered: the theme
//     extension's remote scripts, widget.js's server, and the hosts the
//     widget's announcement images come from (next.config.js)
//
//   npx tsx scripts/shopify-network-access.test.mjs
//
// Reads files only. Exits non-zero if any check fails.

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

// The [network_access] arrays of an app config (one-line arrays of strings, as written there).
function declared(file) {
  const s = readFileSync(file, 'utf8')
  const sec = s.split(/^\[network_access\]\s*$/m)[1]?.split(/^\[/m)[0] ?? null
  const arr = key => {
    const m = sec?.match(new RegExp(`^${key}\\s*=\\s*\\[([^\\]]*)\\]`, 'm'))
    return m ? [...m[1].matchAll(/"([^"]*)"/g)].map(x => x[1]) : null
  }
  return { present: sec != null, sources: arr('allowed_sources'), nav: arr('allowed_navigation_hosts') }
}

// Does an allowed_sources entry cover this origin? "https://*.x.com" covers subdomains, not x.com itself.
const covers = (entry, origin) => {
  const e = new URL(entry.replace('*.', 'wildcard.')), o = new URL(origin)
  if (e.protocol !== o.protocol || e.port !== o.port) return false
  return entry.includes('://*.') ? o.hostname.endsWith(e.hostname.replace(/^wildcard/, '')) && o.hostname !== e.hostname.replace(/^wildcard\./, '') : o.hostname === e.hostname
}
const coveredBy = (list, origin) => list.some(e => covers(e, origin))

const pub = declared('shopify/shopify.app.toml')
const priv = declared('shopify/shopify.app.private.toml')

console.log('Declared')
ok(pub.present && Array.isArray(pub.sources), 'the public app declares allowed_sources', pub)
ok(priv.present && Array.isArray(priv.sources), 'the private app declares allowed_sources', priv)
ok(JSON.stringify(pub) === JSON.stringify(priv), 'both apps declare the same', { pub, priv })

console.log('As Shopify accepts them')
const sources = pub.sources || []
const nav = pub.nav || []
ok(sources.length <= 30 && nav.length <= 30, 'at most 30 of each', { sources: sources.length, nav: nav.length })
for (const e of sources) {
  const shape = /^(https|wss):\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?$/.test(e)
  ok(shape && !/:443$/.test(e) && !/^\w+:\/\/(\*\.)?\d+(\.\d+){3}/.test(e) && !/(myshopify\.com|shopifycdn\.com|shopify\.com)$/.test(e), `"${e}": an https/wss origin, no path or slash, no :443, no IP, not Shopify's`)
}
for (const h of nav) ok(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h), `navigation host "${h}": bare and lowercase`)

console.log('Everything the storefront code contacts is covered')
// The theme extension's own remote scripts and stylesheets (its assets folder is Shopify's, not listed).
const files = dir => readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p] })
const remote = new Set()
for (const f of files('shopify/extensions').filter(f => /\.(liquid|js)$/.test(f))) {
  for (const m of readFileSync(f, 'utf8').matchAll(/(?:src|href)=["'](https:\/\/[^"'{}\s/]+)/g)) remote.add(m[1])
}
ok(remote.size > 0, 'the extension loads something remote (the chat widget)', [...remote])
for (const o of remote) ok(coveredBy(sources, o), `${o} (theme extension)`)

// widget.js: where it loads the chat from and calls.
const widget = readFileSync('public/widget.js', 'utf8')
const bases = [...widget.matchAll(/var (?:BASE|base0) = '(https:\/\/[^']+)'/g)].map(m => m[1])
ok(bases.length >= 1, 'widget.js names its server', bases)
for (const o of bases) ok(coveredBy(sources, o), `${o} (widget.js: script, API calls, chat frame)`)

// The announcement images it shows: Colvy's storage and media hosts, and the Supabase project (next.config.js).
const cfg = readFileSync('next.config.js', 'utf8')
const hosts = [...cfg.matchAll(/^const (?:SUPABASE|STORAGE|MEDIA)_HOST = [^\n]*?'(?:https:\/\/)?([a-z0-9.-]+\.[a-z]{2,})'/gm)].map(m => `https://${m[1]}`)
ok(hosts.length === 3, 'the three image hosts are read from next.config.js', hosts)
for (const o of hosts) ok(coveredBy(sources, o), `${o} (announcement images)`)

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
