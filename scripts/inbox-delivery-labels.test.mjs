// Runnable checks for what the inbox says under an agent message
// (components/inbox/inbox-shared deliveryIssue, deliveryReason, receiptChannel):
//
//   • a message that reached no one (metadata.delivery_failed: review
//     requests, order updates, tracking, refunds, Message customers) says
//     "Not delivered · only in this conversation", not "Delivered | Live Chat",
//     with the sender's reason as a sentence
//   • a text held for sending hours says when it goes; once that time has
//     passed, it reads as before
//   • a review request that only went by email says Email, not Live Chat
//
//   npx tsx scripts/inbox-delivery-labels.test.mjs
//
// Pure functions: no database, no network. Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

const { deliveryIssue, deliveryReason, receiptChannel, fmtReceipt } = await import('../components/inbox/inbox-shared.tsx')

console.log('Reached no one')
{
  const review = { sender_type: 'agent', delivery_channel: 'chat', metadata: { review_request: true, delivery_failed: true, review_title: 'Review Request Not Sent',
    delivery_error: 'Not sent to the customer: texting is off for review requests; email is off for review requests; only posted in the thread, and the customer was not on the website chat' } }
  const i = deliveryIssue(review)
  ok(i?.kind === 'failed' && i.label === 'Not delivered · only in this conversation', 'says it wasn’t delivered', i)
  ok(i?.reason === 'Texting is off for review requests · email is off for review requests · only posted in the thread, and the customer was not on the website chat', 'with the reason as a sentence', i?.reason)
  ok(deliveryIssue({ metadata: { delivery_failed: true, delivery_error: null } })?.reason === null, 'no reason recorded: none shown')
  ok(deliveryReason('The text was refused (not a mobile number)') === 'The text was refused (not a mobile number)', 'a reason without the prefix is kept')
}

console.log('Held for sending hours')
{
  const now = Date.parse('2026-12-21T12:00:00Z')
  const held = deliveryIssue({ metadata: { deferred_until: '2026-12-21T22:00:00Z' } }, now)
  ok(held?.kind === 'held' && /^Text held until .+ \(sending hours\)$/.test(held.label), 'a text waiting for 9am says so', held)
  ok(deliveryIssue({ metadata: { deferred_until: '2026-12-21T10:00:00Z' } }, now) === null, 'once its time has passed: as before')
}

console.log('Everything else, as before')
{
  ok(deliveryIssue({ metadata: {} }) === null && deliveryIssue({}) === null && deliveryIssue(null) === null, 'an ordinary message: no change')
  ok(/^Delivered .+ \| Live Chat$/.test(fmtReceipt('2026-12-21T06:00:00Z', true, receiptChannel({ delivery_channel: 'chat', metadata: {} }))), 'a chat reply still reads Delivered | Live Chat')
  ok(receiptChannel({ delivery_channel: 'chat', metadata: { review_request: true, sent_via: 'email' } }) === 'email', 'a review request that went by email: Email, not Live Chat')
  ok(receiptChannel({ delivery_channel: 'sms', metadata: {} }) === 'sms', 'a text: SMS')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
