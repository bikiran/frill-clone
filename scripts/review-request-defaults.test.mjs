// Runnable checks for how a review request goes out when the business hasn't
// chosen (lib/review-request-defaults DEFAULT_REVIEW_CHANNELS):
//
//   • by text and by email, and posted in the conversation (its record there)
//   • the Google reviews settings page starts with exactly that ticked
//   • the sender (app/api/reviews/dispatch) uses it for settings saved
//     without a choice, rather than Chat alone, which reached almost no one
//
//   npx tsx scripts/review-request-defaults.test.mjs
//
// Reads code only. Exits non-zero if any check fails.

import { readFileSync } from 'node:fs'

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const { DEFAULT_REVIEW_CHANNELS } = await import('../lib/review-request-defaults.ts')
ok(DEFAULT_REVIEW_CHANNELS.sms === true && DEFAULT_REVIEW_CHANNELS.email === true, 'text and email are on to start with', DEFAULT_REVIEW_CHANNELS)
ok(DEFAULT_REVIEW_CHANNELS.chat === true, 'and it’s posted in the conversation, so the request shows there', DEFAULT_REVIEW_CHANNELS)

const page = readFileSync('app/admin/crm-settings/channels/google-reviews/page.tsx', 'utf8')
ok(/channels:\s*\{\s*\.\.\.DEFAULT_REVIEW_CHANNELS\s*\}/.test(page) && !/channels:\s*\{\s*chat:\s*true,\s*sms:\s*false,\s*email:\s*false\s*\}/.test(page), 'the settings page starts from it (not Chat alone)')
const dispatch = readFileSync('app/api/reviews/dispatch/route.ts', 'utf8')
ok(/cfg\.channels \|\| DEFAULT_REVIEW_CHANNELS/.test(dispatch) && !/cfg\.channels \|\| \{ chat: true \}/.test(dispatch), 'the sender falls back to it (not Chat alone)')

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
