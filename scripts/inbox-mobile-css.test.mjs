// Runnable checks for the inbox on a phone (components/inbox/inbox-css.ts,
// InboxComposer, ThreadMessages, BrandLogo):
//
//   • the open reply box never scrolls sideways: the row of tools scrolls on
//     its own instead of making the box wider than the screen
//   • the attachment expiry menus open downward on a phone, so the open reply
//     box (a scroll box) doesn't cut them off; the Send menu may show above it
//   • the react / reply buttons keep their small size, so they sit above the
//     message instead of covering its first line
//   • a "Colvy app" conversation's badge is the mark on a soft tile, like the
//     other channels, not the dark app icon
//
// The layout is checked in a real browser at phone width with the inbox's own
// CSS when Playwright is installed (it is in Colvy's cloud sessions); the
// rules themselves are checked either way.
//
//   npx tsx scripts/inbox-mobile-css.test.mjs
//
// Exits non-zero if any check fails.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const { INBOX_CSS, THREAD_MESSAGES_CSS } = await import('../components/inbox/inbox-css.ts')
const composer = readFileSync(new URL('../components/inbox/InboxComposer.tsx', import.meta.url), 'utf8')
const thread = readFileSync(new URL('../components/inbox/ThreadMessages.tsx', import.meta.url), 'utf8')

console.log('The rules')
{
  const narrow = THREAD_MESSAGES_CSS.split('@container (max-width: 470px){')[1]?.split('@container (max-width: 300px)')[0] || ''
  ok(/\.cmp-bar\{[^}]*flex-direction:column[^}]*flex-wrap:nowrap/.test(narrow), 'narrow reply box: one column that doesn’t wrap', narrow.slice(0, 300))
  ok(/\.cmp-tools\{[^}]*width:100%;max-width:100%/.test(narrow), 'the tools row is held to the box’s width')
  ok(/\.inbox-composer\.mcmp-open \{ overflow-x: hidden; \}/.test(INBOX_CSS), 'the open reply box never scrolls sideways')
  ok(/\.inbox-composer \.cmp-exp-menu \{ top: calc\(100% \+ 6px\) !important; bottom: auto !important; \}/.test(INBOX_CSS), 'expiry menus open downward on a phone')
  ok(/\.inbox-composer\.mcmp-open:has\(\[data-cmp-pop\]\) \{ overflow: visible; \}/.test(INBOX_CSS), 'the Send menu may show above the reply box')
  ok((composer.match(/className="cmp-exp-menu"/g) || []).length === 2, 'both expiry menus carry the class')
  ok(/<div data-cmp-pop style=\{\{ position: 'absolute', bottom: '120%', right: 0, width: 190/.test(composer), 'the Send menu is marked')
  ok(/\.chat-msg-actions button \{ min-height: 0 !important;[^}]*height: 22px/.test(THREAD_MESSAGES_CSS), 'react / reply buttons keep their small size')
  ok(!/>↩<\/button>/.test(thread) && /title="Reply" aria-label="Reply">\s*<svg/.test(thread), 'the reply button is a drawn arrow, lined up with the smiley')
}

console.log('The Colvy app badge')
{
  const React = (await import('react')).default
  const { renderToStaticMarkup } = await import('react-dom/server')
  const mod = await import('../components/BrandLogo.tsx')
  const BrandLogo = mod.default?.default || mod.default
  const small = renderToStaticMarkup(React.createElement(BrandLogo, { brand: 'colvy', size: 18, radius: 9 }))
  const big = renderToStaticMarkup(React.createElement(BrandLogo, { brand: 'colvy', size: 44 }))
  const sms = renderToStaticMarkup(React.createElement(BrandLogo, { brand: 'sms', size: 18, radius: 9 }))
  ok(!/icon-192/.test(small) && /<svg/.test(small) && /color-mix\(in srgb, #ff6a4d/.test(small), 'as a badge: the mark on a soft coral tile', small)
  ok(/border-radius:9px/.test(small) && /border-radius:9px/.test(sms), 'round, like the SMS badge')
  ok(/icon-192\.png/.test(big), 'larger: the app icon, as before')
}

console.log('At phone width, in a browser')
let chromium = null
try { chromium = createRequire(import.meta.url)('playwright').chromium } catch {}
if (!chromium) console.log('  skip  Playwright isn’t installed here')
else {
  const tool = '<button class="cmp-tool" style="width:34px;height:34px;border-radius:10px;border:none;flex-shrink:0;display:flex">·</button>'
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
:root{--border:#e5e7eb;--coral:#ff6a4d;--peach:#fff1ee;--slate:#64748b;--ink:#111827;--canvas:#f8f9fb}body{margin:0;font-family:sans-serif}
${INBOX_CSS}${THREAD_MESSAGES_CSS}</style></head><body><div class="inbox-root"><div style="height:780px;display:flex;flex-direction:column">
<div class="inbox-messages" style="flex:1;overflow-y:auto"><div style="height:80px"></div>
 <div class="chat-msg-row" style="display:flex;justify-content:flex-end;position:relative"><div class="chat-msg-col" style="max-width:70%;position:relative">
  <p style="margin:0 4px 3px 0;font-size:10px;text-align:right">Team member</p>
  <div class="msg-bubble" id="bubble" style="padding:7px 11px;background:#ff6a4d;color:#fff;font-size:13px">Hi, upon your request we swapped your number.</div>
  <div class="chat-msg-actions pinned" id="pill" style="position:absolute;top:-10px;left:-8px;display:flex;gap:2px;background:#fff;border-radius:20px;padding:2px 4px">
   <button style="border:none;background:none;padding:2px 4px;display:inline-flex">a</button><button style="border:none;background:none;padding:2px 4px;display:inline-flex">b</button></div>
 </div></div></div>
<div class="inbox-composer mcmp-open" id="composer" style="padding:10px 14px;background:#fff;position:relative">
 <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px"><span>5 attachments</span>
  <div style="position:relative;flex-shrink:0"><button style="height:28px;white-space:nowrap">Set expiry for all · Keep forever</button>
   <div class="cmp-exp-menu" style="position:absolute;bottom:120%;right:0;width:180px;background:#fff;z-index:60;padding:4px 0">
    <button id="first" style="display:block;width:100%;padding:8px 12px;border:none">Keep forever</button>${'<button style="display:block;width:100%;padding:8px 12px;border:none">x</button>'.repeat(4)}</div></div></div>
 <div style="height:148px"></div>
 <div class="cmp-card"><div class="cmp-head"><span>Reply</span></div><textarea class="cmp-input" style="width:100%;height:96px;box-sizing:border-box;display:block"></textarea>
  <div class="composer-bar cmp-bar"><div class="composer-tools cmp-tools" id="tools">${tool.repeat(9)}</div>
   <div class="cmp-send"><button class="cmp-tool" style="width:38px;height:38px"></button><div style="position:relative;display:flex"><button style="height:38px">Send</button></div></div></div></div>
</div></div></div></body></html>`
  const b = await chromium.launch()
  try {
    const p = await b.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })
    await p.setContent(html)
    const r = await p.evaluate(() => {
      const box = el => el.getBoundingClientRect()
      const c = document.getElementById('composer'), tools = document.getElementById('tools'), first = document.getElementById('first')
      const f = box(first)
      return {
        composerWidth: c.scrollWidth, screen: innerWidth, toolsWidth: Math.round(box(tools).width), toolsScroll: tools.scrollWidth > tools.clientWidth,
        menuShows: document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2) === first,
        pillOverBubble: Math.round(box(document.getElementById('pill')).bottom - box(document.getElementById('bubble')).top),
      }
    })
    ok(r.composerWidth <= r.screen, 'the open reply box is no wider than the screen', r)
    ok(r.toolsWidth < r.screen && r.toolsScroll, 'the tools row scrolls on its own', r)
    ok(r.menuShows, 'the expiry menu’s first choice can be tapped', r)
    ok(r.pillOverBubble <= 2, 'react / reply sit above the message, not on it', r)
  } finally { await b.close() }
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
