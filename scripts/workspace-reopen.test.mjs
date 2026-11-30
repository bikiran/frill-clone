// Runnable tests for closing and reopening a workspace with its numbers
// (lib/account-deletion, lib/number-billing, lib/workspace-reopen):
//
//   • an owner deleting their account stops their numbers' billing after the
//     month paid for, but the numbers are held (not released) for 30 days
//   • the Colvy team can reopen the workspace in those 30 days: the team comes
//     back, the owner is invited to set up a login and is owner again when
//     they accept, and the numbers' billing carries on
//   • after 30 days the numbers are released and billing stopped, then the
//     workspace is erased; a number that can't be released holds the erase
//   • workspaces closed before this get their numbers' billing ended daily
//
//   npx tsx scripts/workspace-reopen.test.mjs
//
// Zero-dependency: a small fake database, Stripe and Twilio. Made-up
// businesses, people and numbers; nothing leaves this machine. Exits non-zero
// if any check fails.

let failures = 0
const ok = (cond, name, got) => { if (cond) console.log('  ok  ', name); else { failures++; console.log('  FAIL', name, got === undefined ? '' : JSON.stringify(got)) } }

function fakeDb(tables, users = {}) {
  let seq = 0
  const from = (table) => {
    const q = { filters: [], op: 'select', patch: null, single: false, order: [], limit: null }
    const rows = () => (tables[table] ||= [])
    const match = r => q.filters.every(f => f(r))
    const run = async () => {
      if (q.op === 'update') { const hit = rows().filter(match); hit.forEach(r => Object.assign(r, q.patch)); return { data: q.single ? (hit[0] || null) : hit, error: null } }
      if (q.op === 'delete') { const hit = rows().filter(match); tables[table] = rows().filter(r => !hit.includes(r)); return { data: hit, error: null } }
      if (q.op === 'insert') {
        const list = (Array.isArray(q.patch) ? q.patch : [q.patch]).map(r => ({ id: r.id || `${table}-${++seq}`, created_at: new Date(Date.now() + seq).toISOString(), ...r }))
        rows().push(...list)
        return { data: q.single ? list[0] : list, error: null }
      }
      let r = rows().filter(match)
      for (const [k, asc] of [...q.order].reverse()) r = r.slice().sort((a, b) => (String(a[k] ?? '') < String(b[k] ?? '') ? -1 : String(a[k] ?? '') > String(b[k] ?? '') ? 1 : 0) * (asc ? 1 : -1))
      if (q.limit != null) r = r.slice(0, q.limit)
      return { data: q.single ? (r[0] || null) : r, error: null }
    }
    const chain = new Proxy({}, {
      get(_, prop) {
        switch (prop) {
          case 'then': return (res, rej) => run().then(res, rej)
          case 'eq': return (k, v) => { q.filters.push(r => r[k] === v); return chain }
          case 'neq': return (k, v) => { q.filters.push(r => r[k] !== v); return chain }
          case 'is': return (k, v) => { q.filters.push(r => v === null ? r[k] == null : r[k] === v); return chain }
          case 'not': return (k, op, v) => { if (op === 'is' && v === null) q.filters.push(r => r[k] != null); return chain }
          case 'in': return (k, vs) => { q.filters.push(r => vs.includes(r[k])); return chain }
          case 'lte': return (k, v) => { q.filters.push(r => r[k] != null && String(r[k]) <= String(v)); return chain }
          case 'gt': return (k, v) => { q.filters.push(r => r[k] != null && String(r[k]) > String(v)); return chain }
          case 'contains': return (k, v) => { q.filters.push(r => Array.isArray(r[k]) && v.every(x => r[k].includes(x))); return chain }
          case 'order': return (k, o) => { q.order.push([k, o?.ascending !== false]); return chain }
          case 'limit': return (n) => { q.limit = n; return chain }
          case 'update': return (patch) => { q.op = 'update'; q.patch = patch; return chain }
          case 'insert': return (patch) => { q.op = 'insert'; q.patch = patch; return chain }
          case 'delete': return () => { q.op = 'delete'; return chain }
          case 'maybeSingle': case 'single': return () => { q.single = true; return run() }
          default: return () => chain   // select…
        }
      },
    })
    return chain
  }
  const auth = {
    admin: {
      deleteUser: async (id) => { delete users[id]; return { error: null } },
      updateUserById: async () => ({ error: null }),
      signOut: async () => ({ error: null }),
      getUserById: async (id) => (users[id] ? { data: { user: users[id] }, error: null } : { data: { user: null }, error: { message: 'User not found' } }),
    },
  }
  return { from, auth, tables, users }
}

function fakeStripe(subs) {
  const calls = []
  return {
    calls, subs,
    subscriptions: {
      retrieve: async (id) => { const s = subs[id]; if (!s) throw new Error(`No such subscription: ${id}`); return JSON.parse(JSON.stringify(s)) },
      update: async (id, patch) => {
        calls.push(['update', id, patch])
        const s = subs[id]
        if ('cancel_at_period_end' in patch) s.cancel_at_period_end = patch.cancel_at_period_end
        if (patch.metadata) { s.metadata = { ...(s.metadata || {}), ...patch.metadata }; for (const [k, v] of Object.entries(s.metadata)) if (v === '') delete s.metadata[k] }
        return s
      },
      cancel: async (id) => { calls.push(['cancel', id]); subs[id].status = 'canceled'; return subs[id] },
    },
  }
}
const fakeTwilio = (fail = false) => {
  const released = []
  return { released, releaseNumber: async (sid) => { if (fail) throw new Error('Twilio is down'); released.push(sid) }, getPhoneNumberSid: async () => null }
}

const { deleteAccount, purgeClosedCompanies, stopClosedWorkspaceBilling } = await import('../lib/account-deletion.ts')
const { numberSubscriptionEnded } = await import('../lib/number-billing.ts')
const { reopenWorkspace, closedWorkspace, claimReopenedOwnership } = await import('../lib/workspace-reopen.ts')
const { workspaceReopenedEmail } = await import('../lib/colvy-account-emails.ts')

const OWNER = 'u-owner', MATE = 'u-mate', CO = 'co-1'
const PERIOD_END = Math.floor(Date.parse('2026-12-28T00:00:00Z') / 1000)
const world = () => {
  const db = fakeDb({
    companies: [{ id: CO, name: 'Harbour Health Test', slug: 'harbour-health-test', owner_id: OWNER, closed_at: null, purge_after: null, plan: 'trial' }],
    team_members: [
      { id: 'tm-owner', company_id: CO, user_id: OWNER, email: 'owner@example.test', role: 'owner', status: 'active' },
      { id: 'tm-mate', company_id: CO, user_id: MATE, email: 'mate@example.test', role: 'editor', status: 'active' },
      { id: 'tm-gone', company_id: CO, user_id: 'u-gone', email: 'gone@example.test', role: 'viewer', status: 'removed' },
    ],
    phone_numbers: [
      { id: 'pn-1', company_id: CO, phone_number: '+61390001111', provider: 'twilio', twilio_sid: 'PN111', status: 'active', is_primary: true, stripe_subscription_id: 'sub_num' },
      { id: 'pn-2', company_id: CO, phone_number: '+61390002222', provider: 'twilio', twilio_sid: 'PN222', status: 'active', is_primary: false, stripe_subscription_id: 'sub_own' },
    ],
    subscriptions: [{ id: 's-1', user_id: OWNER, stripe_subscription_id: 'sub_plan', status: 'active', tier: 'phone' }],
    account_deletions: [],
  }, { [OWNER]: { id: OWNER, email: 'owner@example.test' }, [MATE]: { id: MATE, email: 'mate@example.test' } })
  const stripe = fakeStripe({
    sub_num: { id: 'sub_num', status: 'active', cancel_at_period_end: false, current_period_end: PERIOD_END, metadata: { kind: 'phone_number', companyId: CO } },
    // Cancelled by the business itself before the account was deleted.
    sub_own: { id: 'sub_own', status: 'active', cancel_at_period_end: true, current_period_end: PERIOD_END, metadata: { kind: 'phone_number', companyId: CO } },
    sub_plan: { id: 'sub_plan', status: 'active', cancel_at_period_end: false, metadata: { tier: 'phone' } },
  })
  return { db, stripe }
}
const co = db => db.tables.companies.find(c => c.id === CO)
const tm = (db, id) => db.tables.team_members.find(r => r.id === id)

console.log('The owner deletes their account')
{
  const { db, stripe } = world()
  await deleteAccount(db, { id: OWNER, email: 'owner@example.test' }, undefined, { stripe })
  ok(co(db).closed_at && co(db).purge_after && co(db).closed_reason === 'owner deleted account', 'the workspace is closed, to be erased in 30 days', co(db))
  ok(stripe.subs.sub_plan.status === 'canceled', 'the plan is cancelled', stripe.subs.sub_plan)
  ok(stripe.subs.sub_num.status === 'active' && stripe.subs.sub_num.cancel_at_period_end === true && stripe.subs.sub_num.metadata.ended_by === 'account_deleted', 'the number’s billing ends with the month paid for: nothing more is charged', stripe.subs.sub_num)
  ok(!stripe.subs.sub_own.metadata.ended_by, 'a number the business had already cancelled is left as it was', stripe.subs.sub_own)
  ok(db.tables.phone_numbers.every(n => n.status === 'active'), 'the numbers are held, not released', db.tables.phone_numbers)
  const del = db.tables.account_deletions[0]
  ok(del?.meta?.numbers?.some(n => n.phoneNumber === '+61390001111' && n.result === 'ends'), 'and it’s on the record', del?.meta?.numbers)

  // Stripe ends the number's subscription while the workspace is closed.
  const twilio = fakeTwilio()
  const r = await numberSubscriptionEnded(db, { ...stripe.subs.sub_num, status: 'canceled', cancellation_details: { reason: 'cancellation_requested' } }, { twilio, alert: async () => true })
  ok(r === 'held' && twilio.released.length === 0 && db.tables.phone_numbers[0].status === 'active', 'when its month ends, the number is still held (reopening keeps it)', { r, released: twilio.released })
}

console.log('A number subscription “Sync from Stripe” put in the owner’s row')
{
  const { db, stripe } = world()
  db.tables.subscriptions[0].stripe_subscription_id = 'sub_num'
  await deleteAccount(db, { id: OWNER, email: 'owner@example.test' }, undefined, { stripe })
  ok(stripe.subs.sub_num.status === 'active' && stripe.subs.sub_num.cancel_at_period_end, 'isn’t cancelled on the spot (which would release the number): it ends with its month', stripe.subs.sub_num)
}

console.log('An open workspace’s number, cancelled by the business (as before)')
{
  const { db } = world()
  const twilio = fakeTwilio()
  const r = await numberSubscriptionEnded(db, { id: 'sub_num', status: 'canceled', metadata: { kind: 'phone_number', companyId: CO }, cancellation_details: { reason: 'cancellation_requested' } }, { twilio, alert: async () => true })
  ok(r === 'released' && twilio.released.includes('PN111'), 'is released', { r, released: twilio.released })
}

console.log('Reopening it')
{
  const { db, stripe } = world()
  await deleteAccount(db, { id: OWNER, email: 'owner@example.test' }, undefined, { stripe })
  const info = await closedWorkspace(db, CO)
  ok(info?.ownerEmail === 'owner@example.test' && info.members === 2 && info.purgeAfter, 'the closed workspace shows the owner’s email and who’ll come back', info)

  const r = await reopenWorkspace(db, { stripe }, { companyId: CO, email: 'Owner@Example.test', by: 'admin@example.test' })
  ok(r.ok && r.email === 'owner@example.test' && r.token, 'reopened', r)
  ok(co(db).closed_at === null && co(db).purge_after === null && co(db).closed_reason === null, 'open again, and off the erase list', co(db))
  ok(tm(db, 'tm-mate').status === 'active', 'the teammate is back', tm(db, 'tm-mate'))
  ok(tm(db, 'tm-gone').status === 'removed', 'someone removed before the closure stays removed', tm(db, 'tm-gone'))
  const owner = tm(db, 'tm-owner')
  ok(owner.status === 'invited' && owner.role === 'owner' && owner.user_id === null && owner.invite_token_hash && owner.email === 'owner@example.test', 'the owner is invited to set up a login', owner)
  ok(stripe.subs.sub_num.cancel_at_period_end === false && !stripe.subs.sub_num.metadata.ended_by, 'the number’s billing carries on', stripe.subs.sub_num)
  ok(stripe.subs.sub_own.cancel_at_period_end === true, 'one the business cancelled itself stays cancelled', stripe.subs.sub_own)
  ok(r.numbers.find(n => n.phoneNumber === '+61390001111')?.billing === 'resumed' && r.numbers.find(n => n.phoneNumber === '+61390002222')?.billing === 'ending', 'and each number’s billing is reported', r.numbers)
  ok(db.tables.account_deletions[0].status === 'reopened' && db.tables.account_deletions[0].meta.reopened.email === 'owner@example.test', 'on the record', db.tables.account_deletions[0])

  // The owner accepts: owner again, once.
  const NEW = 'u-new'
  ok(await claimReopenedOwnership(db, { ...owner, company_id: CO }, NEW) && co(db).owner_id === NEW, 'accepting makes them the owner again', co(db))
  ok(!(await claimReopenedOwnership(db, { ...owner, company_id: CO }, 'u-other')) && co(db).owner_id === NEW, 'only once', co(db))
  ok(!(await claimReopenedOwnership(db, { company_id: CO, role: 'admin', email: 'owner@example.test' }, 'u-other')), 'never through another kind of invite')

  ok((await reopenWorkspace(db, { stripe }, { companyId: CO, email: 'owner@example.test' })).status === 409, 'an open workspace can’t be “reopened”')
  ok((await reopenWorkspace(db, { stripe }, { companyId: 'co-missing', email: 'owner@example.test' })).status === 404, 'nor one already erased')
  ok((await reopenWorkspace(db, { stripe }, { companyId: CO, email: 'not an email' })).status === 400, 'and the email must look right')
}

console.log('Ownership only goes to the reopened workspace’s own invite')
{
  const { db, stripe } = world()
  await deleteAccount(db, { id: OWNER, email: 'owner@example.test' }, undefined, { stripe })
  await reopenWorkspace(db, { stripe }, { companyId: CO, email: 'owner@example.test' })
  ok(!(await claimReopenedOwnership(db, { company_id: CO, role: 'owner', email: 'someone.else@example.test' }, 'u-x')) && co(db).owner_id === OWNER, 'not for a different email', co(db))
}

console.log('After 30 days')
{
  const { db, stripe } = world()
  await deleteAccount(db, { id: OWNER, email: 'owner@example.test' }, undefined, { stripe })
  co(db).purge_after = new Date(Date.now() - 1000).toISOString()

  const down = fakeTwilio(true)
  const alerts = []
  let purged = await purgeClosedCompanies(db, 5, { stripe, twilio: down, alert: async (_db, a) => { alerts.push(a); return true } })
  ok(purged.length === 0 && co(db), 'a number Twilio won’t release holds the erase back…', purged)
  ok(alerts.some(a => /\+61390001111/.test(a.message) && /couldn’t be released/.test(a.message)), '…and the Colvy team is told which number', alerts.map(a => a.message))

  const twilio = fakeTwilio()
  purged = await purgeClosedCompanies(db, 5, { stripe, twilio, alert: async () => true })
  ok(purged.includes(CO) && !co(db), 'then the workspace is erased', purged)
  ok(twilio.released.includes('PN111') && twilio.released.includes('PN222'), 'its numbers released first', twilio.released)
  ok(stripe.subs.sub_num.status === 'canceled' && stripe.subs.sub_own.status === 'canceled', 'and no billing left running', [stripe.subs.sub_num.status, stripe.subs.sub_own.status])
}

console.log('Another carrier’s number at the erase')
{
  const { db, stripe } = world()
  db.tables.phone_numbers.push({ id: 'pn-3', company_id: CO, phone_number: '+61390003333', provider: 'telnyx', status: 'active' })
  await deleteAccount(db, { id: OWNER, email: 'owner@example.test' }, undefined, { stripe })
  co(db).purge_after = new Date(Date.now() - 1000).toISOString()
  const alerts = []
  const purged = await purgeClosedCompanies(db, 5, { stripe, twilio: fakeTwilio(), alert: async (_db, a) => { alerts.push(a); return true } })
  ok(purged.includes(CO) && alerts.some(a => /\+61390003333/.test(a.message) && /telnyx/.test(a.message)), 'the team is told to release it with the carrier', alerts.map(a => a.message))
}

console.log('Workspaces closed before this change')
{
  const { db, stripe } = world()
  co(db).closed_at = new Date(Date.now() - 86_400_000).toISOString()
  co(db).purge_after = new Date(Date.now() + 29 * 86_400_000).toISOString()
  const open = { id: 'co-2', name: 'Open Test Co', owner_id: 'u-2', closed_at: null }
  db.tables.companies.push(open)
  db.tables.phone_numbers.push({ id: 'pn-9', company_id: 'co-2', phone_number: '+61390009999', provider: 'twilio', status: 'active', stripe_subscription_id: 'sub_open' })
  stripe.subs.sub_open = { id: 'sub_open', status: 'active', cancel_at_period_end: false, metadata: { kind: 'phone_number', companyId: 'co-2' } }

  const r = await stopClosedWorkspaceBilling(db, { stripe })
  ok(r.ending.includes('+61390001111') && stripe.subs.sub_num.cancel_at_period_end && stripe.subs.sub_num.metadata.ended_by === 'account_deleted', 'a closed workspace’s number billing ends with its month', r)
  ok(!stripe.subs.sub_open.cancel_at_period_end, 'an open workspace’s is left alone', stripe.subs.sub_open)
  const again = await stopClosedWorkspaceBilling(db, { stripe })
  ok(again.ending.length === 0 && stripe.calls.filter(c => c[1] === 'sub_num').length === 1, 'running it again changes nothing', again)
}

console.log('The email to the owner')
{
  const mail = workspaceReopenedEmail({ companyName: 'Harbour Health Test', inviteLink: 'https://colvy.com/team/join?company=harbour-health-test&email=owner%40example.test&role=owner&token=abc', email: 'owner@example.test', numbers: ['+61390001111'] })
  ok(/Harbour Health Test is open again/.test(mail.subject), 'says the workspace is open again', mail.subject)
  ok(mail.html.includes('token=abc') && mail.text.includes('token=abc'), 'carries the link to set up a login')
  ok(mail.text.includes('+61390001111') && /Owner/.test(mail.text), 'with their number and role')
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
