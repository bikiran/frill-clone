import { requireCompanyAccess } from '@/lib/company-access'
import { shopifyChargeBlock } from '@/lib/shopify-billing'
import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '@supabase/supabase-js'
import { billingUnavailableCopy } from '@/lib/billing-config'
import { alertBillingNotConfigured } from '@/lib/billing-alert'
import { cleanNumberKind, monthlyPriceAud } from '@/lib/number-types'
import { checkoutTaxParams } from '@/lib/tax-invoice-core'

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

// Creates the monthly subscription checkout for a Twilio-backed business number.
// Provisioning happens after payment (finalize route / Stripe webhook). Mirrors
// /api/telnyx/number-checkout so the "Get a business number" UI is provider-
// agnostic — the customer never learns which carrier is underneath.
export async function POST(req: NextRequest) {
  try {
    const { companyId, email, phoneNumber, numberType, locationId, locality, areaCode } = await req.json()
    if (!companyId) return NextResponse.json({ error: 'Missing companyId' }, { status: 400 })

    // Workspace members only.
    if (!(await requireCompanyAccess(req, admin(), companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

    // Free number credit granted by a platform admin? Skip payment entirely —
    // the finalize route consumes the credit and provisions directly. The credit
    // is authoritatively checked+decremented there, so this is only a fast path.
    try {
      const { data: co } = await admin().from('companies').select('free_number_credits').eq('id', companyId).maybeSingle()
      if ((co?.free_number_credits || 0) > 0) return NextResponse.json({ free: true })
    } catch {}

    // Using Colvy through the Shopify app: no card charges (App Store rule 1.2.1).
    const viaShopify = await shopifyChargeBlock(admin(), companyId, 'number')
    if (viaShopify) return NextResponse.json(viaShopify, { status: 409 })

    const secret = (process.env.STRIPE_SECRET_KEY || '').trim()
    if (!secret.startsWith('sk_')) {
      // Never an env var name to a customer: plain words, and the Colvy team hears about it.
      console.error('[number-checkout] STRIPE_SECRET_KEY is missing or invalid')
      const { data: co } = await admin().from('companies').select('name').eq('id', companyId).maybeSingle()
      await alertBillingNotConfigured(admin(), { companyId, companyName: co?.name || null, tier: 'phone_number', missing: ['STRIPE_SECRET_KEY'] })
      const copy = billingUnavailableCopy()
      return NextResponse.json({ error: `Buying a number online isn’t available just yet. ${copy.message}`, setup: true }, { status: 503 })
    }
    const stripe = new Stripe(secret, { apiVersion: '2024-06-20' as any })
    const origin = req.headers.get('origin') || 'https://colvy.com'
    // 1800 numbers have their own (higher) monthly price and take calls only.
    const kind = cleanNumberKind(numberType)
    const product = kind === 'tollfree'
      ? { name: 'Colvy 1800 Number', description: 'Australian 1800 number: callers ring free. Calls only. Billed monthly from today, separately from your Colvy plan or trial. Cancel anytime in Settings → Calls & SMS.' }
      : { name: 'Colvy Business Number', description: 'Australian phone number. Billed monthly from today, separately from your Colvy plan or trial. Cancel anytime in Settings → Calls & SMS.' }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      payment_method_types: ['card'],
      customer_email: email || undefined,
      line_items: [{
        price_data: {
          currency: 'aud',
          product_data: product,
          unit_amount: Math.round(monthlyPriceAud(kind) * 100),
          recurring: { interval: 'month' },
        },
        quantity: 1,
      }],
      metadata: {
        kind: 'phone_number',
        provider: 'twilio',
        companyId,
        phoneNumber: phoneNumber || '',
        numberType: kind,
        locationId: locationId || '',
        locality: locality || '',
        areaCode: areaCode || '',
      },
      // Whose number it is on every renewal's tax invoice (lib/tax-invoices).
      subscription_data: { metadata: { kind: 'phone_number', companyId } },
      success_url: `${origin}/admin/crm-settings/channels/calls?provisioning=1&provider=twilio&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/admin/crm-settings/channels/calls`,
      ...checkoutTaxParams(process.env, { mode: 'subscription' }),
    } as any)

    return NextResponse.json({ url: session.url })
  } catch (err: any) {
    console.error('Twilio number checkout error:', err)
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
