// Runnable tests for a business number's own A$15 subscription
// (lib/number-billing, lib/business-number-plan): cancelling it, what happens
// when it ends, and the Business number plan taking it over instead of
// charging on top of it.
//
//   npx tsx scripts/number-billing.test.mjs
//
// Zero-dependency: small fakes stand in for the database, Stripe and Twilio.
// Made-up businesses and numbers. Exits non-zero if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

// Alerts to the Colvy team are fire-and-forget requests: none leave here.
globalThis.fetch = async () => { throw new Error('network disabled in tests') }

// ── Fakes ───────────────────────────────────────────────────────────────────
function fakeDb(tables) {
  let seq = 0
  const from = (table) => {
    const q = { filters: [], op: 'select', patch: null, single: false, count: false, conflict: 'id' }
    const list = () => (tables[table] ||= [])
    const rows = () => list().filter(r => q.filters.every(f => f(r)))
    const run = () => {
      if (q.op === 'insert') { const r = { id: `${table}-${++seq}`, ...q.patch }; list().push(r); return { data: r, error: null } }
      if (q.op === 'upsert') {
        const ex = list().find(r => r[q.conflict] === q.patch[q.conflict])
        if (ex) Object.assign(ex, q.patch); else list().push({ ...q.patch })
        return { data: null, error: null }
      }
      if (q.op === 'update') { const hit = rows(); hit.forEach(r => Object.assign(r, q.patch)); return { data: q.single ? (hit[0] || null) : hit, error: null } }
      const r = rows()
      return { data: q.single ? (r[0] || null) : r, count: r.length, error: null }
    }
    const chain = {
      select: (_c, o) => { if (o?.count) q.count = true; return chain },
      order: () => chain, limit: () => chain,
      eq: (k, v) => { q.filters.push(r => r[k] === v); return chain },
      neq: (k, v) => { q.filters.push(r => r[k] !== v); return chain },
      update: (p) => { q.op = 'update'; q.patch = p; return chain },
      insert: (p) => { q.op = 'insert'; q.patch = p; return chain },
      upsert: (p, o) => { q.op = 'upsert'; q.patch = p; q.conflict = o?.onConflict || 'id'; return chain },
      maybeSingle: () => { q.single = true; return Promise.resolve(run()) },
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    }
    return chain
  }
  return { from, tables }
}
function fakeStripe(subs) {
  const updates = []
  return {
    updates, subs,
    subscriptions: {
      retrieve: async (id) => { const s = subs[id]; if (!s) throw new Error('No such subscription'); return JSON.parse(JSON.stringify(s)) },
      update: async (id, patch) => { updates.push([id, patch]); Object.assign(subs[id], patch); return subs[id] },
    },
  }
}
const fakeTwilio = (fail = false) => { const released = []; return { released, releaseNumber: async (sid) => { if (fail) throw new Error('Twilio says no'); released.push(sid) }, getPhoneNumberSid: async () => null } }
const alerts = () => { const sent = []; const fn = async (_db, a) => { sent.push(a); return true }; fn.sent = sent; return fn }

const nb = await import('../lib/number-billing.ts')
const plan = await import('../lib/business-number-plan.ts')

const CO = 'co-1', OTHER = 'co-2'
const MEL = '+61345140901', SPARE = '+61390002222'
const END = Math.floor(Date.parse('2026-12-30T00:00:00Z') / 1000)
const world = (o = {}) => fakeDb({
  companies: [{ id: CO, name: 'Welbourn Studio', free_number_credits: 0 }, { id: OTHER, name: 'Elsewhere' }],
  phone_numbers: [
    { id: 'pn-mel', company_id: CO, phone_number: MEL, provider: 'twilio', twilio_sid: 'PNmel', is_primary: true, status: 'active', location_id: 'loc-1', monthly_cost: 15, provisioned_by_colvy: true, ...(o.withColumn === false ? {} : { stripe_subscription_id: 'sub_mel' }) },
    { id: 'pn-spare', company_id: CO, phone_number: SPARE, provider: 'twilio', twilio_sid: 'PNspare', is_primary: false, status: 'active', monthly_cost: 15, provisioned_by_colvy: true, ...(o.withColumn === false ? {} : { stripe_subscription_id: 'sub_spare' }) },
    { id: 'pn-old', company_id: CO, phone_number: '+61255550101', provider: 'twilio', twilio_sid: 'PNold', status: 'released', stripe_subscription_id: 'sub_old' },
    { id: 'pn-x', company_id: OTHER, phone_number: '+61299990000', provider: 'twilio', twilio_sid: 'PNx', status: 'active', stripe_subscription_id: 'sub_x' },
  ],
  twilio_integrations: [{ company_id: CO, phone_number: MEL, number_sid: o.integSid || 'PNmel', stripe_subscription_id: o.integSub || 'sub_mel' }],
  company_locations: [{ id: 'loc-1', company_id: CO, phone_number_id: 'pn-mel' }],
  platform_settings: [],
})
const stripeWorld = () => fakeStripe({
  sub_mel: { id: 'sub_mel', status: 'active', cancel_at_period_end: false, current_period_end: END, metadata: { kind: 'phone_number', companyId: CO }, items: { data: [{ price: { unit_amount: 1500 } }] } },
  sub_spare: { id: 'sub_spare', status: 'active', cancel_at_period_end: false, current_period_end: END, metadata: { kind: 'phone_number', companyId: CO }, items: { data: [{ price: { unit_amount: 1500 } }] } },
  sub_x: { id: 'sub_x', status: 'active', cancel_at_period_end: false, current_period_end: END, metadata: { kind: 'phone_number', companyId: OTHER }, items: { data: [{ price: { unit_amount: 1500 } }] } },
})

console.log('Which subscription pays for which number')
{
  const subs = await nb.numberSubscriptions(world(), CO)
  ok(subs.length === 2 && subs.find(s => s.phoneNumber === MEL)?.subscriptionId === 'sub_mel' && subs.find(s => s.phoneNumber === SPARE)?.subscriptionId === 'sub_spare', 'each number with its own subscription', subs.map(s => [s.phoneNumber, s.subscriptionId]))
  ok(!subs.some(s => s.subscriptionId === 'sub_old' || s.subscriptionId === 'sub_x'), 'not a released number, nor another business’s')
  const before = await nb.numberSubscriptions(world({ withColumn: false }), CO)
  ok(before.length === 1 && before[0].phoneNumber === MEL && before[0].subscriptionId === 'sub_mel', 'before the migration: the integration’s latest subscription, on its number', before.map(s => [s.phoneNumber, s.subscriptionId]))

  const bill = await nb.numberBilling(world(), stripeWorld(), CO)
  const mel = bill.find(b => b.phoneNumber === MEL)
  ok(mel?.paid && !mel.included && !mel.cancelAtPeriodEnd && mel.monthly === 15 && mel.periodEnd === '2026-12-30T00:00:00.000Z', 'its billing: A$15, renewing on the 30th', mel)
}

console.log('Cancelling, and changing your mind')
{
  const db = world(), stripe = stripeWorld()
  const r = await nb.setNumberCancel(db, stripe, { companyId: CO, phoneNumber: MEL, cancel: true })
  ok(r.ok && stripe.subs.sub_mel.cancel_at_period_end === true, 'cancelled at the end of the month it’s paid for', r)
  ok(r.billing?.cancelAtPeriodEnd === true && r.billing.periodEnd === '2026-12-30T00:00:00.000Z', 'and the page is told when it ends', r.billing)
  ok(db.tables.phone_numbers.find(p => p.id === 'pn-mel').status === 'active', 'the number keeps working until then')
  const k = await nb.setNumberCancel(db, stripe, { companyId: CO, phoneNumber: '0345 140 901', cancel: false })
  ok(k.ok && stripe.subs.sub_mel.cancel_at_period_end === false, 'kept after all (the number written any way)', k)

  const theirs = await nb.setNumberCancel(world(), stripeWorld(), { companyId: CO, phoneNumber: '+61299990000', cancel: true })
  ok(!theirs.ok && theirs.status === 404, 'another business’s number can’t be cancelled from here', theirs)
  const noStripe = await nb.setNumberCancel(world(), null, { companyId: CO, phoneNumber: MEL, cancel: true })
  ok(!noStripe.ok && noStripe.status === 503, 'without billing set up, nothing happens and it says so')
  const s2 = stripeWorld(); s2.subs.sub_mel.metadata.included_in_plan = 'phone'
  const inc = await nb.setNumberCancel(world(), s2, { companyId: CO, phoneNumber: MEL, cancel: true })
  ok(!inc.ok && inc.status === 409 && !s2.updates.length, 'a number that comes with the plan is changed in Billing, not here', inc)
  const s3 = stripeWorld(); s3.subs.sub_mel.metadata.companyId = OTHER
  const forged = await nb.setNumberCancel(world(), s3, { companyId: CO, phoneNumber: MEL, cancel: true })
  ok(!forged.ok && forged.status === 403 && !s3.updates.length, 'a subscription that belongs to another business is refused')
}

console.log('When a cancelled number’s month runs out')
{
  const db = world(), tw = fakeTwilio(), alert = alerts()
  const r = await nb.numberSubscriptionEnded(db, { id: 'sub_mel', status: 'canceled', metadata: { kind: 'phone_number', companyId: CO }, cancellation_details: { reason: 'cancellation_requested' } }, { twilio: tw, alert })
  ok(r === 'released' && tw.released.includes('PNmel'), 'it’s released in Twilio', { r, released: tw.released })
  const mel = db.tables.phone_numbers.find(p => p.id === 'pn-mel')
  ok(mel.status === 'released' && mel.is_primary === false && mel.location_id === null, 'and marked released here', mel)
  ok(db.tables.phone_numbers.find(p => p.id === 'pn-spare').is_primary === true, 'the other number becomes the main one')
  const ti = db.tables.twilio_integrations[0]
  ok(ti.phone_number === SPARE && ti.number_sid === 'PNspare' && ti.stripe_subscription_id === null, 'calls go out from it, and the ended subscription is let go', ti)
  ok(db.tables.company_locations[0].phone_number_id === null, 'its outlet no longer points at it')
  ok(alert.sent.length === 0, 'no alert needed')

  const db2 = world(), tw2 = fakeTwilio(), alert2 = alerts()
  const failed = await nb.numberSubscriptionEnded(db2, { id: 'sub_mel', metadata: { kind: 'phone_number', companyId: CO }, cancellation_details: { reason: 'payment_failed' } }, { twilio: tw2, alert: alert2 })
  ok(failed === 'flagged' && tw2.released.length === 0 && db2.tables.phone_numbers.find(p => p.id === 'pn-mel').status === 'active', 'ended by failed payments: nothing is released', failed)
  ok(alert2.sent.length === 1 && /payment failed/.test(alert2.sent[0].message), 'and the Colvy team is told', alert2.sent)

  const db3 = world(), tw3 = fakeTwilio()
  ok(await nb.numberSubscriptionEnded(db3, { id: 'sub_mel', metadata: { kind: 'phone_number', companyId: CO, included_in_plan: 'phone' }, cancellation_details: { reason: 'cancellation_requested' } }, { twilio: tw3, alert: alerts() }) === 'included' && !tw3.released.length, 'a number the plan took over stays')

  ok(await nb.numberSubscriptionEnded(world(), { id: 'sub_refunded', metadata: { kind: 'phone_number', companyId: CO }, cancellation_details: { reason: 'cancellation_requested' } }, { twilio: fakeTwilio(), alert: alerts() }) === 'unknown', 'refunded before a number was bought: nothing to release')

  const db4 = world(), alert4 = alerts()
  const broke = await nb.numberSubscriptionEnded(db4, { id: 'sub_mel', metadata: { kind: 'phone_number', companyId: CO }, cancellation_details: { reason: 'cancellation_requested' } }, { twilio: fakeTwilio(true), alert: alert4 })
  ok(broke === 'flagged' && db4.tables.phone_numbers.find(p => p.id === 'pn-mel').status === 'active' && alert4.sent.length === 1, 'Twilio won’t release it: kept as it is, and the team is told to', broke)
}

console.log('Starting the Business number plan with a paid number')
{
  const db = world(), stripe = stripeWorld()
  const r = await plan.grantIncludedNumber(db, CO, { stripe })
  ok(r === 'converted', 'the number they pay for becomes the plan’s', r)
  ok(stripe.subs.sub_mel.cancel_at_period_end === true && stripe.subs.sub_mel.metadata.included_in_plan === 'phone', 'its A$15 subscription ends with the month it’s paid for (the main number’s)', stripe.subs.sub_mel)
  ok(stripe.subs.sub_spare.cancel_at_period_end === false, 'a second number keeps its own charge')
  const mel = db.tables.phone_numbers.find(p => p.id === 'pn-mel')
  ok(Number(mel.monthly_cost) === 0 && mel.is_free === true, 'shown as included', mel)
  ok(db.tables.companies[0].free_number_credits === 0, 'no extra free number on top')
  ok((await nb.numberBilling(db, stripe, CO)).find(b => b.phoneNumber === MEL)?.included === true, 'Calls & SMS shows it as included in the plan')
  ok(await plan.grantIncludedNumber(db, CO, { stripe }) === 'already', 'once')

  const db2 = world()
  ok(await plan.grantIncludedNumber(db2, CO) === 'has_number', 'without billing to hand: the number stays as it is, as before')

  const fresh = fakeDb({ companies: [{ id: CO, name: 'New Co', free_number_credits: 0 }], phone_numbers: [], platform_settings: [] })
  ok(await plan.grantIncludedNumber(fresh, CO, { stripe: stripeWorld() }) === 'granted' && fresh.tables.companies[0].free_number_credits === 1, 'no number yet: a free one to pick, as before')

  // The plan ends later: the number the plan took over has nothing paying for it.
  const db3 = world(), s3 = stripeWorld()
  await plan.grantIncludedNumber(db3, CO, { stripe: s3 })
  const quiet = [console.error, console.warn, console.log]; console.error = console.warn = console.log = () => {}
  const ended = await plan.endIncludedNumber(db3, CO)
  ;[console.error, console.warn, console.log] = quiet
  ok(ended === 'flagged', 'when the plan ends, the Colvy team is told about the number', ended)
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)
