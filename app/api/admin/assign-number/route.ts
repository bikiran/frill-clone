import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { platformTwilio, platformTwilioConfigured, TWILIO_MASTER, colvyBaseUrl, numberStatusCallbackUrl } from '@/lib/twilio-platform'
import { phoneKey } from '@/lib/phone'
import { SUPER_ADMIN } from '@/lib/company-access'
import { recordNumberSubscription } from '@/lib/number-billing'

export const dynamic = 'force-dynamic'


function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

async function requireSuperAdmin(req: NextRequest, db: any): Promise<boolean> {
  try {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    if (!token) return false
    const { data } = await db.auth.getUser(token)
    return (data?.user?.email || '').toLowerCase() === SUPER_ADMIN
  } catch { return false }
}

// GET: list the numbers currently on a company, so the edit drawer can show
// what's assigned (the POST field is an action input and doesn't reflect state).
export async function GET(req: NextRequest) {
  try {
    const db = admin()
    if (!(await requireSuperAdmin(req, db))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const companyId = new URL(req.url).searchParams.get('companyId')
    if (!companyId) return NextResponse.json({ error: 'companyId required' }, { status: 400 })
    const { data: numbers } = await db.from('phone_numbers')
      .select('phone_number, provider, number_type, is_primary, status, is_free, monthly_cost')
      .eq('company_id', companyId)
      .order('is_primary', { ascending: false })
    return NextResponse.json({ numbers: numbers || [] })
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}

// Super-admin only: attach a number that ALREADY exists in Colvy's platform
// Twilio account to a company — no purchase, no Stripe. Used to hand a company a
// number that was bought manually in the Twilio console. Points the number's
// webhooks at Colvy and records it exactly like a provisioned number, so calls
// and SMS to it route to that company. As the primary number it's also the one
// calls and texts go out from (twilio_integrations.phone_number).
//
// replaces: one of the company's numbers this one takes over (a customer sold
// the wrong area's number). The new number gets its primary flag, outlet,
// label, call settings and monthly price, conversations on the old line move
// to it, and the old one is marked released here. Its subscription carries on
// unchanged. The old number itself is released in Twilio by hand, once the new
// one is confirmed working.
export async function POST(req: NextRequest) {
  try {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const db = admin()
    const { data: auth } = await db.auth.getUser(token)
    if ((auth?.user?.email || '').toLowerCase() !== SUPER_ADMIN) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { companyId, phoneNumber, makePrimary, replaces } = await req.json()
    if (!companyId || !phoneNumber) return NextResponse.json({ error: 'companyId and phoneNumber are required' }, { status: 400 })

    const number = String(phoneNumber).trim().replace(/\s+/g, '')
    if (!/^\+[1-9]\d{6,15}$/.test(number)) {
      return NextResponse.json({ error: 'Enter the number in E.164 format, e.g. +61468012345.' }, { status: 400 })
    }

    if (!platformTwilioConfigured()) {
      return NextResponse.json({ error: 'Twilio platform account not configured (TWILIO_MASTER_ACCOUNT_SID / TWILIO_MASTER_AUTH_TOKEN).' }, { status: 503 })
    }
    const svc = platformTwilio()!
    const base = colvyBaseUrl()

    // The number it takes over, when replacing one: this company's, still in use.
    let old: any = null
    if (replaces) {
      const { data: mine } = await db.from('phone_numbers').select('*').eq('company_id', companyId)
      old = (mine || []).find((r: any) => phoneKey(r.phone_number) === phoneKey(String(replaces)) && String(r.status || 'active') !== 'released') || null
      if (!old) return NextResponse.json({ error: `${replaces} isn't one of this business's numbers.` }, { status: 400 })
      if (phoneKey(old.phone_number) === phoneKey(number)) return NextResponse.json({ error: 'That’s the same number.' }, { status: 400 })
    }

    // The number must live in Colvy's platform account, or we can't route it.
    const sid = await svc.getPhoneNumberSid(number)
    if (!sid) {
      return NextResponse.json({ error: `${number} isn't in Colvy's Twilio account. Buy it in the account whose credentials are configured (TWILIO_MASTER_*), then assign it here.` }, { status: 404 })
    }

    // Point its inbound webhooks at us so texts/calls reach this company.
    try {
      await svc.configureNumberWebhooks({
        phoneNumberSid: sid,
        smsUrl: `${base}/api/twilio/webhook`,
        voiceUrl: `${base}/api/twilio/voice/inbound`,
        statusCallback: numberStatusCallbackUrl(),
      })
    } catch (e: any) {
      return NextResponse.json({ error: `Found the number but could not configure its webhooks: ${e.message}` }, { status: 502 })
    }

    // Record account-level config (first number lives on the integration row too).
    const { data: integ } = await db.from('twilio_integrations').select('id, phone_number').eq('company_id', companyId).maybeSingle()
    const isFirst = !integ?.phone_number
    const payload: any = {
      company_id: companyId,
      account_sid: TWILIO_MASTER.accountSid, auth_token: TWILIO_MASTER.authToken,
      api_key_sid: TWILIO_MASTER.apiKeySid || null, api_key_secret: TWILIO_MASTER.apiKeySecret || null,
      twiml_app_sid: TWILIO_MASTER.twimlAppSid || null, messaging_service_sid: TWILIO_MASTER.messagingServiceSid || null,
      number_sid: sid, provisioned_by_colvy: true, is_active: true, updated_at: new Date().toISOString(),
    }
    // The primary number is the one calls and texts go out from: replacing the
    // one they went out from, or made primary, it becomes this number. (Made
    // primary used to leave the old number there, so releasing that number
    // broke the business's calls out.)
    const wasOutgoing = !!old && phoneKey(integ?.phone_number || '') === phoneKey(old.phone_number)
    const primaryNow = makePrimary || isFirst || !!old?.is_primary
    if (isFirst || primaryNow || wasOutgoing) payload.phone_number = number
    else delete payload.number_sid
    if (integ) await db.from('twilio_integrations').update(payload).eq('company_id', companyId)
    else await db.from('twilio_integrations').insert(payload)

    // Route this company's SMS + calls through Twilio.
    try { await db.from('companies').update({ sms_provider: 'twilio', voice_provider: 'twilio', number_provider: 'twilio' }).eq('id', companyId) } catch {}

    const numberType = number.replace(/^\+61/, '').startsWith('4') ? 'mobile' : 'local'
    const primary = primaryNow

    // Multi-number table — update if we already track this number, else insert.
    const { data: existing } = await db.from('phone_numbers').select('id').eq('phone_number', number).maybeSingle()
    const pnRow: any = {
      company_id: companyId, phone_number: number, provider: 'twilio', twilio_sid: sid,
      number_type: numberType, is_primary: primary, status: 'active',
      provisioned_by_colvy: true, monthly_cost: 0,
      // Taking over a number: its outlet, label and price come with it.
      ...(old ? {
        location_id: old.location_id || null, monthly_cost: Number(old.monthly_cost) || 0,
        ...(old.label ? { label: old.label } : {}),
        ...(old.is_free != null ? { is_free: old.is_free } : {}),
      } : {}),
    }
    if (existing) await db.from('phone_numbers').update(pnRow).eq('id', existing.id)
    else await db.from('phone_numbers').insert(pnRow)

    if (old) {
      const now = new Date().toISOString()
      await db.from('phone_numbers').update({ status: 'released', is_primary: false, location_id: null, updated_at: now }).eq('id', old.id)
      const { data: fresh } = await db.from('phone_numbers').select('id').eq('company_id', companyId).eq('phone_number', number).maybeSingle()
      // Its outlet points at the new number.
      if (fresh?.id) { try { await db.from('company_locations').update({ phone_number_id: fresh.id }).eq('company_id', companyId).eq('phone_number_id', old.id) } catch {} }
      // Its call settings (who it rings, hours, menu) carry over, unless the
      // new number already has its own.
      try {
        const { data: rules } = await db.from('call_routing').select('config').eq('company_id', companyId).eq('phone_number', old.phone_number).limit(1)
        const { data: mine } = await db.from('call_routing').select('config').eq('company_id', companyId).eq('phone_number', number).limit(1)
        if (rules?.[0] && !mine?.length) await db.from('call_routing').insert({ company_id: companyId, phone_number: number, phone_number_id: fresh?.id || null, config: rules[0].config })
      } catch {}
      // Its subscription now pays for the new number (lib/number-billing).
      if (old.stripe_subscription_id) await recordNumberSubscription(db, companyId, number, old.stripe_subscription_id)
      // Conversations that came in on the old line carry on from the new one.
      try { await db.from('conversations').update({ channel_number: number }).eq('company_id', companyId).eq('channel_number', old.phone_number) } catch {}
    }

    // Only one primary per company.
    if (primary) {
      try { await db.from('phone_numbers').update({ is_primary: false }).eq('company_id', companyId).neq('phone_number', number) } catch {}
    }

    return NextResponse.json({ ok: true, phoneNumber: number, sid, isPrimary: primary, ...(old ? { replaced: old.phone_number } : {}) })
  } catch (err: any) {
    console.error('Assign number error:', err)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
