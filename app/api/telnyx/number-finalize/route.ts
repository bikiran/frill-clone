import { requireCompanyAccess } from '@/lib/company-access'
import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '@supabase/supabase-js'
import { TelnyxService } from '@/lib/telnyx-service'
import { consumeFreeCredit, refundFreeCredit } from '@/lib/free-number-credits'
import { startNumberPurchase, finishNumberOrderFrom, cancelNumberOrder, LIVE_SUBSCRIPTION, CANCELLED_CHECKOUT, type HeldOrder } from '@/lib/number-orders'
import { sameAreaPrefix, ndcFor } from '@/lib/number-types'
import { recordNumberSubscription } from '@/lib/number-billing'

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

const PLATFORM_KEY = process.env.TELNYX_MASTER_API_KEY
const PLATFORM_MESSAGING_PROFILE = process.env.TELNYX_MESSAGING_PROFILE_ID
const PLATFORM_CONNECTION = process.env.TELNYX_CONNECTION_ID

// Called by the Telnyx settings page after returning from Stripe checkout.
// Verifies the checkout session is paid, then provisions the number DIRECTLY
// (does not depend on the Stripe webhook being configured). Idempotent.
//
// A paid checkout is claimed (lib/number-orders) before anything is bought, so
// this call and the Stripe webhook never both buy a number for it; how the
// purchase ended is recorded against the claim. That record is also what the
// setup checklist reads for "setting up your number" / "needs attention".
export async function POST(req: NextRequest) {
  const track: { held: HeldOrder | null } = { held: null }
  const res = await finalize(req, track)
  if (track.held) await finishNumberOrderFrom(admin(), track.held, res)
  return res
}

async function finalize(req: NextRequest, track: { held: HeldOrder | null }) {
  let freeConsumed = false
  let freeCompanyId: string | undefined
  try {
    const body = await req.json()
    const { companyId, sessionId, free } = body
    if (!companyId) return NextResponse.json({ error: 'Missing companyId' }, { status: 400 })

    const db = admin()
    // Workspace members only.
    if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

    // Note: we NO LONGER block when a number already exists — a company can own
    // several numbers now. We only skip if THIS specific checkout session was
    // already finalized (idempotency), tracked by the number itself below.

    // Verify payment if a session id was provided
    let paid = false
    let phoneNumberWanted: string | undefined
    let subscriptionId: string | undefined
    let locationId: string | undefined
    let numberType: string | undefined
    let locality: string | undefined
    let areaCode: string | undefined

    // Free path: an admin granted this company a free number. Consume a credit
    // (authoritative check) instead of verifying a Stripe payment.
    if (free && !sessionId) {
      const ok = await consumeFreeCredit(db, companyId)
      if (!ok) return NextResponse.json({ error: 'No free number credits available for this business.' }, { status: 403 })
      freeConsumed = true
      freeCompanyId = companyId
      phoneNumberWanted = body.phoneNumber || undefined
      numberType = body.numberType || 'local'
      locationId = body.locationId || undefined
      locality = body.locality || undefined
      areaCode = body.areaCode || undefined
    }

    if (sessionId) {
      const secret = (process.env.STRIPE_SECRET_KEY || '').trim()
      if (secret.startsWith('sk_')) {
        const stripe = new Stripe(secret, { apiVersion: '2024-06-20' as any })
        const session = await stripe.checkout.sessions.retrieve(sessionId)
        paid = session.payment_status === 'paid' || session.status === 'complete'
        phoneNumberWanted = (session.metadata?.phoneNumber as string) || undefined
        locationId = (session.metadata?.locationId as string) || undefined
        numberType = (session.metadata?.numberType as string) || 'local'
        locality = (session.metadata?.locality as string) || undefined
        areaCode = (session.metadata?.areaCode as string) || undefined
        subscriptionId = (session.subscription as string) || undefined
        if (!paid) return NextResponse.json({ error: 'Payment not completed yet', pending: true }, { status: 202 })
        // The checkout must be this workspace's own number purchase…
        if (session.metadata?.kind !== 'phone_number' || session.metadata?.companyId !== companyId) {
          return NextResponse.json({ error: 'This payment is for a different purchase.' }, { status: 403 })
        }
        // …and each paid checkout buys one number, once — even with the Stripe
        // webhook provisioning it at the same moment.
        const start = await startNumberPurchase(db, { sessionId, companyId, provider: 'telnyx' }, subscriptionId)
        track.held = start.held
        if (start.answer) return NextResponse.json(start.answer.body, { status: start.answer.status })
        // A checkout support has since refunded still reads as paid; its
        // subscription says otherwise. Nothing is bought for it, and setup
        // stops asking for it to be finished.
        if (subscriptionId) {
          const sub = await stripe.subscriptions.retrieve(subscriptionId)
          if (!LIVE_SUBSCRIPTION.includes(String(sub?.status))) {
            if (track.held) await cancelNumberOrder(db, track.held, `Subscription ${sub?.status || 'gone'}`)
            track.held = null
            return NextResponse.json({ error: CANCELLED_CHECKOUT, cancelled: true }, { status: 409 })
          }
        }
      } else {
        return NextResponse.json({ error: 'Payments are not configured on the server.' }, { status: 500 })
      }
    }

    // A number is only provisioned against a verified payment or a free credit.
    // (paid used to start as true, so a request with neither bought one free.)
    if (!freeConsumed && !paid) {
      return NextResponse.json({ error: 'Payment required.' }, { status: 402 })
    }

    // Idempotency: if we already provisioned the requested number, return it.
    // This workspace's own only: another workspace holding it isn't this purchase
    // done (buying it fails, and an equivalent number is bought instead).
    if (phoneNumberWanted) {
      const { data: dupe } = await db.from('phone_numbers').select('id, phone_number').eq('company_id', companyId).eq('phone_number', phoneNumberWanted).maybeSingle()
      if (dupe) {
        if (freeConsumed) { await refundFreeCredit(db, companyId); freeConsumed = false } // nothing was provisioned
        return NextResponse.json({ ok: true, phoneNumber: dupe.phone_number, alreadyDone: true })
      }
    }

    if (!PLATFORM_KEY) {
      if (freeConsumed) { await refundFreeCredit(db, companyId); freeConsumed = false }
      return NextResponse.json({ error: 'Provisioning not configured: TELNYX_MASTER_API_KEY missing on the server.' }, { status: 503 })
    }

    // Provision the number now
    const svc = new TelnyxService(PLATFORM_KEY)

    // What kind of number was the customer buying? (used if we must substitute)
    const wantedType: any = (numberType === 'mobile' ? 'mobile' : 'local')
    // A stand-in for a picked number stays in its area (an 03 for an 03), and
    // with none picked the number comes from the city chosen.
    const pickedArea = phoneNumberWanted ? (sameAreaPrefix(phoneNumberWanted) || '').replace(/^\+61/, '') : ''
    const searchParams = { country: 'AU', type: wantedType, locality: locality || undefined, areaCode: (/^[2378]$/.test(pickedArea) ? pickedArea : '') || ndcFor(locality, areaCode) || undefined }

    let numberToBuy = phoneNumberWanted
    let substituted = false
    let order: any = null

    if (!numberToBuy) {
      const available = await svc.searchAvailableNumbers({ ...searchParams, limit: 1 })
      numberToBuy = available?.[0]?.phone_number
      if (!numberToBuy) {
        if (freeConsumed) { await refundFreeCredit(db, companyId); freeConsumed = false }
        return NextResponse.json({ error: 'No Australian numbers available right now — please contact support; your payment is safe.' }, { status: 502 })
      }
      order = await svc.orderNumber(numberToBuy, {
        messaging_profile_id: PLATFORM_MESSAGING_PROFILE,
        connection_id: PLATFORM_CONNECTION,
      })
    } else {
      // Telnyx requires the number to have been seen in a recent availability
      // search, and it may have been taken while the customer paid. This
      // re-validates and substitutes an equivalent number if needed, so a paid
      // customer always ends up with a working number.
      try {
        const res = await svc.orderNumberWithFallback(numberToBuy, searchParams, {
          messaging_profile_id: PLATFORM_MESSAGING_PROFILE,
          connection_id: PLATFORM_CONNECTION,
        })
        order = res.order
        numberToBuy = res.phoneNumber
        substituted = res.substituted
      } catch (e: any) {
        if (freeConsumed) { await refundFreeCredit(db, companyId); freeConsumed = false }
        return NextResponse.json({ error: e.message }, { status: 502 })
      }
    }

    const orderId = order?.data?.id

    try {
      const pnId = await svc.getPhoneNumberId(numberToBuy)
      if (pnId) await svc.configureNumber(pnId, { messaging_profile_id: PLATFORM_MESSAGING_PROFILE, connection_id: PLATFORM_CONNECTION })
    } catch (e) { console.warn('Number config warning:', e) }

    // telnyx_integrations holds ACCOUNT-level config (api key, connection). Keep
    // the company's first number there for backward compatibility, but every
    // purchased number now lives in phone_numbers so a company can own many.
    const { data: integ } = await db.from('telnyx_integrations').select('id, phone_number').eq('company_id', companyId).maybeSingle()
    const isFirst = !integ?.phone_number
    const payload: any = {
      company_id: companyId, api_key: PLATFORM_KEY,
      messaging_profile_id: PLATFORM_MESSAGING_PROFILE || null, connection_id: PLATFORM_CONNECTION || null,
      provisioned_by_colvy: true, number_order_id: orderId || null,
      provisioned_at: new Date().toISOString(), is_active: true, updated_at: new Date().toISOString(),
    }
    if (isFirst) payload.phone_number = numberToBuy
    if (subscriptionId) payload.stripe_subscription_id = subscriptionId

    if (integ) await db.from('telnyx_integrations').update(payload).eq('company_id', companyId)
    else await db.from('telnyx_integrations').insert(payload)

    // Add the number to the multi-number table
    const priceAud = freeConsumed ? 0 : parseFloat(process.env.COLVY_NUMBER_PRICE_AUD || '15')
    await db.from('phone_numbers').insert({
      company_id: companyId,
      phone_number: numberToBuy,
      number_type: (phoneNumberWanted && phoneNumberWanted.replace(/^\+61/, '').startsWith('4')) ? 'mobile' : 'local',
      location_id: locationId || null,
      is_primary: isFirst,
      status: 'active',
      provisioned_by_colvy: true,
      monthly_cost: priceAud,
      is_free: freeConsumed,
      telnyx_number_id: orderId || null,
    })
    // Which subscription pays for it (lib/number-billing).
    await recordNumberSubscription(db, companyId, numberToBuy!, subscriptionId)

    // If assigned to a location, sync the back-reference
    if (locationId) {
      try {
        const { data: pn } = await db.from('phone_numbers').select('id').eq('phone_number', numberToBuy).maybeSingle()
        if (pn) await db.from('company_locations').update({ phone_number_id: pn.id }).eq('id', locationId)
      } catch {}
    }

    return NextResponse.json({
      ok: true,
      phoneNumber: numberToBuy,
      substituted,
      ...(substituted ? { notice: `The number you picked was taken while payment completed, so we provisioned ${numberToBuy} for you instead.` } : {}),
    })
  } catch (err: any) {
    console.error('Number finalize error:', err)
    // Don't let an unexpected failure eat a granted credit.
    if (freeConsumed && freeCompanyId) { try { await refundFreeCredit(admin(), freeCompanyId) } catch {} }
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
