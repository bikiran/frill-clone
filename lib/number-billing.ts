// A business number's own monthly subscription (A$15, bought from Settings →
// Calls & SMS through app/api/{twilio,telnyx}/number-checkout): which
// subscription pays for which number, cancelling it, what happens when it
// ends, and folding it into the Business number plan.
//
//   numberSubscriptions   each of a business's numbers with the subscription
//                         that pays for it (phone_numbers.stripe_subscription_id,
//                         V442; before that, the integration row's latest one)
//   numberBilling         the same with Stripe's view: renewing, or ending on
//                         a date, or included in the Business number plan
//   setNumberCancel       the business cancels (at the end of the month it's
//                         paid for; the number works until then) or keeps it
//   numberSubscriptionEnded  Stripe ended a number's subscription: asked for
//                         (the business, or Colvy) → the number is released in
//                         Twilio and here; after failed payments → the Colvy
//                         team is told, and nothing is released (a business
//                         can lose its calls if a number vanishes over a card)
//   foldNumberIntoPlan    the Business number plan started and includes a
//                         number: one they already pay A$15 for becomes it, and
//                         its own subscription ends with the month it's paid for
//   endNumberBillingForClosure / resumeNumberBillingOnReopen
//                         the owner deleted their account: each number's own
//                         subscription ends with the month paid for (no more
//                         charges), and starts again if the workspace is
//                         reopened within its 30 days (lib/workspace-reopen)
//   releaseNumbersAtErase the 30 days are up (lib/account-deletion purge): the
//                         numbers are released and any billing left is stopped.
//                         Until then a closed workspace's numbers are held, so
//                         reopening it keeps them (numberSubscriptionEnded)
//
// Server only.

import { alertColvyTeamOncePerDay } from '@/lib/billing-alert'
import { phoneKey } from '@/lib/phone'

export type NumberSub = { phoneNumber: string; subscriptionId: string; row: any }

/**
 * The number's own subscription, saved on it when it's bought. Best effort,
 * on its own: before V442 there's no column, and a purchase must never fail
 * over it (the integration row keeps the latest one anyway).
 */
export async function recordNumberSubscription(db: any, companyId: string, phoneNumber: string, subscriptionId: string | null | undefined): Promise<void> {
  if (!subscriptionId || !phoneNumber) return
  try { await db.from('phone_numbers').update({ stripe_subscription_id: subscriptionId }).eq('company_id', companyId).eq('phone_number', phoneNumber) } catch {}
}
export type NumberBilling = {
  phoneNumber: string
  /** Has its own monthly subscription. */
  paid: boolean
  /** Included in the Business number plan (its own subscription ends, or has ended). */
  included: boolean
  status: string | null
  cancelAtPeriodEnd: boolean
  /** When the month paid for ends (ISO): it renews then, or ends. */
  periodEnd: string | null
  monthly: number | null
}

const live = (r: any) => String(r?.status || 'active') !== 'released'
// However it's written ("0345 140 901", "+61345140901").
const sameNumber = (a: any, b: any) => { const k = phoneKey(String(a || '')); return k.length >= 9 && k === phoneKey(String(b || '')) }

/** Each of the business's numbers with the subscription paying for it. */
export async function numberSubscriptions(db: any, companyId: string): Promise<NumberSub[]> {
  const out: NumberSub[] = []
  const [{ data: rows }, twilio, telnyx] = await Promise.all([
    db.from('phone_numbers').select('*').eq('company_id', companyId),
    Promise.resolve(db.from('twilio_integrations').select('*').eq('company_id', companyId).maybeSingle()).then((r: any) => r?.data || null, () => null),
    Promise.resolve(db.from('telnyx_integrations').select('*').eq('company_id', companyId).maybeSingle()).then((r: any) => r?.data || null, () => null),
  ])
  const mine = (rows || []).filter(live)
  for (const r of mine) if (r.stripe_subscription_id) out.push({ phoneNumber: r.phone_number, subscriptionId: String(r.stripe_subscription_id), row: r })
  // Before V442 (or a number bought before it): the integration row keeps the
  // latest purchase's subscription beside that number's id (lib/number-orders).
  const taken = new Set(out.map(o => o.subscriptionId))
  const fromInteg = (integ: any, idCol: string, rowCol: string) => {
    const sub = integ?.stripe_subscription_id ? String(integ.stripe_subscription_id) : ''
    if (!sub || taken.has(sub)) return
    const row = (integ[idCol] && mine.find((r: any) => r[rowCol] && r[rowCol] === integ[idCol]))
      || mine.find((r: any) => sameNumber(r.phone_number, integ.phone_number))
    if (row && !out.some(o => sameNumber(o.phoneNumber, row.phone_number))) { out.push({ phoneNumber: row.phone_number, subscriptionId: sub, row }); taken.add(sub) }
  }
  fromInteg(twilio, 'number_sid', 'twilio_sid')
  fromInteg(telnyx, 'number_order_id', 'telnyx_number_id')
  return out
}

const periodEndOf = (sub: any): string | null => {
  const s = Number(sub?.current_period_end || sub?.items?.data?.[0]?.current_period_end || 0)
  return s > 0 ? new Date(s * 1000).toISOString() : null
}
const monthlyOf = (sub: any): number | null => {
  const c = Number(sub?.items?.data?.[0]?.price?.unit_amount ?? sub?.plan?.amount ?? NaN)
  return Number.isFinite(c) ? c / 100 : null
}

/** Every live number, with whether it renews, ends (and when), or is in the plan. */
export async function numberBilling(db: any, stripe: any | null, companyId: string): Promise<NumberBilling[]> {
  const [subs, { data: rows }] = await Promise.all([numberSubscriptions(db, companyId), db.from('phone_numbers').select('*').eq('company_id', companyId)])
  const list: NumberBilling[] = []
  for (const r of (rows || []).filter(live)) {
    const s = subs.find(x => sameNumber(x.phoneNumber, r.phone_number))
    const base: NumberBilling = { phoneNumber: r.phone_number, paid: false, included: false, status: null, cancelAtPeriodEnd: false, periodEnd: null, monthly: r.monthly_cost != null ? Number(r.monthly_cost) : null }
    if (!s) { list.push(base); continue }
    let sub: any = null
    if (stripe) { try { sub = await stripe.subscriptions.retrieve(s.subscriptionId) } catch {} }
    const included = !!sub?.metadata?.included_in_plan
    const ended = sub && ['canceled', 'incomplete_expired'].includes(String(sub.status))
    list.push({
      ...base,
      paid: !included && !ended,
      included,
      status: sub ? String(sub.status) : null,
      cancelAtPeriodEnd: !!sub?.cancel_at_period_end,
      periodEnd: sub ? periodEndOf(sub) : null,
      monthly: included ? 0 : (monthlyOf(sub) ?? base.monthly),
    })
  }
  return list
}

/**
 * The business cancels one of its numbers (at the end of the month it's paid
 * for: it keeps working until then) or changes its mind before then.
 */
export async function setNumberCancel(db: any, stripe: any, o: { companyId: string; phoneNumber: string; cancel: boolean }): Promise<{ ok: true; billing: NumberBilling | null } | { ok: false; error: string; status: number }> {
  if (!stripe) return { ok: false, error: 'Billing isn’t available right now. Try again later, or contact support.', status: 503 }
  const s = (await numberSubscriptions(db, o.companyId)).find(x => sameNumber(x.phoneNumber, o.phoneNumber))
  if (!s) return { ok: false, error: 'This number has no monthly charge of its own to cancel. Contact support to remove it.', status: 404 }
  let sub: any
  try { sub = await stripe.subscriptions.retrieve(s.subscriptionId) } catch { return { ok: false, error: 'Couldn’t reach billing just now. Try again in a moment.', status: 502 } }
  // Only a number subscription of this business's (never another one named here).
  if (sub?.metadata?.kind && sub.metadata.kind !== 'phone_number') return { ok: false, error: 'That isn’t a number subscription.', status: 400 }
  if (sub?.metadata?.companyId && sub.metadata.companyId !== o.companyId) return { ok: false, error: 'Not authorized', status: 403 }
  if (sub?.metadata?.included_in_plan) return { ok: false, error: 'This number comes with your Business number plan. Change your plan in Billing instead.', status: 409 }
  if (['canceled', 'incomplete_expired'].includes(String(sub?.status))) return { ok: false, error: 'This number’s subscription has already ended.', status: 409 }
  try { await stripe.subscriptions.update(s.subscriptionId, { cancel_at_period_end: !!o.cancel }) }
  catch (e: any) { return { ok: false, error: e?.message || 'Couldn’t change it just now. Try again.', status: 502 } }
  const billing = (await numberBilling(db, stripe, o.companyId)).find(b => sameNumber(b.phoneNumber, o.phoneNumber)) || null
  return { ok: true, billing }
}

/** The business's number this subscription paid for, if any. */
async function numberForSubscription(db: any, companyId: string, subscriptionId: string): Promise<NumberSub | null> {
  return (await numberSubscriptions(db, companyId)).find(x => x.subscriptionId === subscriptionId) || null
}

/** The number is gone: off the company, its outlet and the integration's caller ID (another live number takes over). */
async function markReleased(db: any, companyId: string, row: any, subscriptionId: string) {
  const now = new Date().toISOString()
  await db.from('phone_numbers').update({ status: 'released', is_primary: false, location_id: null, updated_at: now }).eq('id', row.id)
  try { await db.from('company_locations').update({ phone_number_id: null }).eq('company_id', companyId).eq('phone_number_id', row.id) } catch {}
  const { data: rest } = await db.from('phone_numbers').select('*').eq('company_id', companyId)
  const left = (rest || []).filter((r: any) => live(r) && r.id !== row.id)
  const next = left.find((r: any) => r.is_primary) || left[0] || null
  if (next && !next.is_primary) { try { await db.from('phone_numbers').update({ is_primary: true }).eq('id', next.id) } catch {} }
  for (const table of ['twilio_integrations', 'telnyx_integrations']) {
    try {
      const { data: integ } = await db.from(table).select('*').eq('company_id', companyId).maybeSingle()
      if (!integ) continue
      const patch: any = {}
      // Its ended subscription isn't the next number's.
      if (integ.stripe_subscription_id && String(integ.stripe_subscription_id) === subscriptionId) patch.stripe_subscription_id = null
      if (sameNumber(integ.phone_number, row.phone_number)) {
        patch.phone_number = next?.phone_number || null
        if (table === 'twilio_integrations') patch.number_sid = next?.twilio_sid || null
      }
      if (Object.keys(patch).length) await db.from(table).update({ ...patch, updated_at: now }).eq('company_id', companyId)
    } catch {}
  }
}

export type EndedDeps = {
  /** Colvy's platform Twilio account (lib/twilio-platform), to release the number. */
  twilio?: { releaseNumber: (sid: string) => Promise<void>; getPhoneNumberSid?: (n: string) => Promise<string | null> } | null
  alert?: typeof alertColvyTeamOncePerDay
}

/**
 * Stripe ended a number's own subscription (customer.subscription.deleted,
 * metadata kind 'phone_number'). Asked for (the business cancelled it, or the
 * Colvy team did in Stripe): the number is released in Twilio and marked
 * released here. Ended any other way (payments failed): the Colvy team is
 * told and the number stays, to be sorted out with the business.
 */
export async function numberSubscriptionEnded(db: any, sub: any, deps: EndedDeps = {}): Promise<'released' | 'included' | 'flagged' | 'held' | 'unknown' | 'error'> {
  const alert = deps.alert || alertColvyTeamOncePerDay
  const companyId = String(sub?.metadata?.companyId || '')
  if (!companyId || !sub?.id) return 'unknown'
  // Paid for by the Business number plan now (foldNumberIntoPlan).
  if (sub.metadata?.included_in_plan) return 'included'
  try {
    const found = await numberForSubscription(db, companyId, String(sub.id))
    // Refunded before a number was bought (lib/number-orders 'cancelled'): nothing to release.
    if (!found) return 'unknown'
    const { data: co } = await db.from('companies').select('name').eq('id', companyId).maybeSingle()
    const who = co?.name || 'A business'
    // The workspace was closed (its owner deleted their account): the number is
    // held until the workspace is erased (releaseNumbersAtErase), so reopening
    // it within the 30 days keeps its number.
    if (await isClosedWorkspace(db, companyId)) return 'held'
    const reason = String(sub.cancellation_details?.reason || '')
    if (reason && reason !== 'cancellation_requested') {
      await alert(db, {
        key: `alert:number-sub-ended:${sub.id}`,
        subject: 'A number’s subscription ended without being cancelled',
        message: `${who}’s number ${found.phoneNumber} stopped being paid for (${reason.replace(/_/g, ' ')}), but it’s still live on Colvy’s account. Sort it out with them, then release it in Twilio if it’s not wanted.`,
      })
      return 'flagged'
    }
    const provider = String(found.row.provider || 'twilio')
    if (provider === 'twilio') {
      const sid = found.row.twilio_sid || (deps.twilio?.getPhoneNumberSid ? await deps.twilio.getPhoneNumberSid(found.phoneNumber) : null)
      if (!deps.twilio || !sid) {
        await alert(db, { key: `alert:number-release:${sub.id}`, subject: 'Release a cancelled number', message: `${who} cancelled ${found.phoneNumber}. It couldn’t be released automatically: release it in Twilio.` })
        return 'flagged'
      }
      try { await deps.twilio.releaseNumber(String(sid)) }
      catch (e: any) {
        await alert(db, { key: `alert:number-release:${sub.id}`, subject: 'Release a cancelled number', message: `${who} cancelled ${found.phoneNumber}, but Twilio didn’t release it (${e?.message || 'error'}). Release it in Twilio.` })
        return 'flagged'
      }
    } else {
      await alert(db, { key: `alert:number-release:${sub.id}`, subject: 'Release a cancelled number', message: `${who} cancelled ${found.phoneNumber} (${provider}). Release it with the carrier.` })
    }
    await markReleased(db, companyId, found.row, String(sub.id))
    return 'released'
  } catch { return 'error' }
}

/**
 * The Business number plan started and includes a number. A number the
 * business already pays A$15 a month for becomes that number: its own
 * subscription ends with the month it's paid for (no charge after it), and
 * when it ends the number stays (numberSubscriptionEnded, included_in_plan).
 */
export async function foldNumberIntoPlan(db: any, stripe: any, companyId: string): Promise<{ phoneNumber: string; subscriptionId: string } | null> {
  if (!stripe) return null
  const subs = await numberSubscriptions(db, companyId)
  const ordered = [...subs.filter(s => s.row?.is_primary), ...subs.filter(s => !s.row?.is_primary)]
  for (const s of ordered) {
    let sub: any
    try { sub = await stripe.subscriptions.retrieve(s.subscriptionId) } catch { continue }
    if (!['active', 'trialing', 'past_due'].includes(String(sub?.status))) continue
    if (sub?.metadata?.included_in_plan) return { phoneNumber: s.phoneNumber, subscriptionId: s.subscriptionId }
    await stripe.subscriptions.update(s.subscriptionId, { cancel_at_period_end: true, metadata: { ...(sub.metadata || {}), included_in_plan: 'phone' } })
    try { await db.from('phone_numbers').update({ monthly_cost: 0, is_free: true, updated_at: new Date().toISOString() }).eq('id', s.row.id) } catch {}
    return { phoneNumber: s.phoneNumber, subscriptionId: s.subscriptionId }
  }
  return null
}

// ── A closed workspace (its owner deleted their account) ─────────────────────

const LIVE_SUB = ['active', 'trialing', 'past_due', 'unpaid']
/** Marks a number subscription set to end because its workspace was closed (undone on reopen). */
export const CLOSED_MARK = 'account_deleted'

async function isClosedWorkspace(db: any, companyId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('companies').select('closed_at').eq('id', companyId).maybeSingle()
    return !error && !!data?.closed_at
  } catch { return false }
}

export type ClosureResult = { phoneNumber: string; subscriptionId: string; result: 'ends' | 'already-ending' | 'ended' | 'included' | 'error'; periodEnd?: string | null; error?: string }

/**
 * The owner deleted their account: each number's own subscription ends with
 * the month it's paid for, so nothing more is charged. Marked, so reopening
 * the workspace starts exactly these again (not one the business cancelled
 * itself). Safe to run again.
 */
export async function endNumberBillingForClosure(db: any, stripe: any | null, companyId: string): Promise<ClosureResult[]> {
  const out: ClosureResult[] = []
  for (const s of await numberSubscriptions(db, companyId)) {
    const base = { phoneNumber: s.phoneNumber, subscriptionId: s.subscriptionId }
    if (!stripe) { out.push({ ...base, result: 'error', error: 'billing isn’t configured' }); continue }
    try {
      const sub = await stripe.subscriptions.retrieve(s.subscriptionId)
      if (sub?.metadata?.included_in_plan) { out.push({ ...base, result: 'included' }); continue }
      if (!LIVE_SUB.includes(String(sub?.status))) { out.push({ ...base, result: 'ended' }); continue }
      if (sub.cancel_at_period_end) { out.push({ ...base, result: 'already-ending', periodEnd: periodEndOf(sub) }); continue }
      await stripe.subscriptions.update(s.subscriptionId, { cancel_at_period_end: true, metadata: { ...(sub.metadata || {}), ended_by: CLOSED_MARK } })
      out.push({ ...base, result: 'ends', periodEnd: periodEndOf(sub) })
    } catch (e: any) { out.push({ ...base, result: 'error', error: e?.message || 'Stripe error' }) }
  }
  return out
}

export type ReopenBilling = { phoneNumber: string; billing: 'resumed' | 'renewing' | 'ending' | 'ended' | 'included' | 'none' | 'unknown' }

/**
 * The workspace is reopened: the number subscriptions its closure set to end
 * carry on again. Reports each number's billing, so the Colvy team knows of
 * one whose subscription already ended (it's still theirs, unbilled).
 */
export async function resumeNumberBillingOnReopen(db: any, stripe: any | null, companyId: string): Promise<ReopenBilling[]> {
  const subs = await numberSubscriptions(db, companyId)
  const { data: rows } = await db.from('phone_numbers').select('*').eq('company_id', companyId)
  const out: ReopenBilling[] = []
  for (const r of (rows || []).filter(live)) {
    const s = subs.find(x => sameNumber(x.phoneNumber, r.phone_number))
    if (!s) { out.push({ phoneNumber: r.phone_number, billing: 'none' }); continue }
    if (!stripe) { out.push({ phoneNumber: r.phone_number, billing: 'unknown' }); continue }
    try {
      const sub = await stripe.subscriptions.retrieve(s.subscriptionId)
      if (sub?.metadata?.included_in_plan) { out.push({ phoneNumber: r.phone_number, billing: 'included' }); continue }
      if (!LIVE_SUB.includes(String(sub?.status))) { out.push({ phoneNumber: r.phone_number, billing: 'ended' }); continue }
      if (sub.cancel_at_period_end && sub.metadata?.ended_by === CLOSED_MARK) {
        // Stripe drops a metadata key set to ''.
        await stripe.subscriptions.update(s.subscriptionId, { cancel_at_period_end: false, metadata: { ended_by: '' } })
        out.push({ phoneNumber: r.phone_number, billing: 'resumed' }); continue
      }
      out.push({ phoneNumber: r.phone_number, billing: sub.cancel_at_period_end ? 'ending' : 'renewing' })
    } catch { out.push({ phoneNumber: r.phone_number, billing: 'unknown' }) }
  }
  return out
}

export type EraseDeps = EndedDeps & { stripe?: any | null }

/**
 * The closed workspace's 30 days are up: release its numbers (Twilio; another
 * carrier's are flagged to the Colvy team to release) and stop any number
 * billing still running. False when a number couldn't be released: the Colvy
 * team is told, and the erase waits for the next run, so the number isn't
 * lost track of while still costing money.
 */
export async function releaseNumbersAtErase(db: any, companyId: string, deps: EraseDeps = {}): Promise<{ ok: boolean; released: string[]; flagged: string[]; stopped: string[] }> {
  const alert = deps.alert || alertColvyTeamOncePerDay
  const out = { ok: true, released: [] as string[], flagged: [] as string[], stopped: [] as string[] }
  const { data: co } = await db.from('companies').select('name').eq('id', companyId).maybeSingle()
  const who = co?.name || 'A closed workspace'
  const subs = await numberSubscriptions(db, companyId)
  const { data: rows } = await db.from('phone_numbers').select('*').eq('company_id', companyId)
  for (const r of (rows || []).filter(live)) {
    const provider = String(r.provider || 'twilio')
    if (provider !== 'twilio') {
      await alert(db, { key: `alert:erase-release:${r.id}`, subject: 'Release a closed workspace’s number', message: `${who} was erased (its owner deleted their account). Release ${r.phone_number} with ${provider}.` })
      out.flagged.push(r.phone_number); continue
    }
    try {
      const sid = r.twilio_sid || (deps.twilio?.getPhoneNumberSid ? await deps.twilio.getPhoneNumberSid(r.phone_number) : null)
      if (!deps.twilio || !sid) throw new Error(deps.twilio ? 'not found in Twilio' : 'Twilio isn’t configured')
      await deps.twilio.releaseNumber(String(sid))
      out.released.push(r.phone_number)
      try { await db.from('phone_numbers').update({ status: 'released', is_primary: false, updated_at: new Date().toISOString() }).eq('id', r.id) } catch {}
    } catch (e: any) {
      if (/not found|20404/i.test(String(e?.message || '')) && r.twilio_sid) { out.released.push(r.phone_number); continue }   // already gone from Twilio
      await alert(db, { key: `alert:erase-release:${r.id}`, subject: 'Release a closed workspace’s number', message: `${who} is due to be erased (its owner deleted their account), but ${r.phone_number} couldn’t be released (${e?.message || 'error'}). Release it in Twilio; the erase waits until it’s gone.` })
      out.ok = false
    }
  }
  for (const s of subs) {
    if (!deps.stripe) break
    try {
      const sub = await deps.stripe.subscriptions.retrieve(s.subscriptionId)
      if (LIVE_SUB.includes(String(sub?.status))) { await deps.stripe.subscriptions.cancel(s.subscriptionId); out.stopped.push(s.phoneNumber) }
    } catch (e: any) {
      await alert(db, { key: `alert:erase-billing:${s.subscriptionId}`, subject: 'Stop a closed workspace’s number billing', message: `${who} is due to be erased, but the subscription for ${s.phoneNumber} (${s.subscriptionId}) couldn’t be cancelled (${e?.message || 'error'}). Cancel it in Stripe.` })
      out.ok = false
    }
  }
  return out
}
