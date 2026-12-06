import Stripe from 'stripe'
import { stripeSecretFor } from '@/lib/company-secrets'
import { collectParams, collectMetadata, type PayLinkCollect } from '@/lib/paylink-capture'

// Shared Stripe Checkout logic for customer "pay by link" payments, used by both
// the send endpoint (/api/stripe/chat-payment) and the durable pay resolver
// (/pay/[id]). Kept in one place so the money path can't drift between the two.

export function platformStripe(): Stripe {
  const secret = (process.env.STRIPE_SECRET_KEY || '').trim()
  if (!secret.startsWith('sk_')) throw new Error('Stripe not configured — add STRIPE_SECRET_KEY.')
  return new Stripe(secret, { apiVersion: '2024-06-20' as any })
}

// The Stripe client + Connect options for a company's chat payments. Two modes:
// the business's own keys, or the platform key charging their connected account.
export async function chatStripe(company: any): Promise<{ s: Stripe; connectOpts: Stripe.RequestOptions | undefined; useOwnKeys: boolean }> {
  const ownKey = await stripeSecretFor(company)
  const useOwnKeys = !!ownKey
  const s = ownKey
    ? new Stripe(ownKey, { apiVersion: '2024-06-20' as any })
    : platformStripe()
  const connectOpts = useOwnKeys ? undefined : (company?.stripe_account_id ? { stripeAccount: company.stripe_account_id } : undefined)
  return { s, connectOpts, useOwnKeys }
}

// Always land the customer on OUR own thank-you / cancelled pages. We used to
// redirect verified on-site checkouts back to `https://<merchant>/payment-success`,
// but merchants don't actually have those pages, so Stripe's redirect hit their
// site's 404 and the customer thought the payment had failed. Our /pay/success
// page confirms the charge and tells them they can close the window — which is
// the right ending for a pay-by-link opened from SMS / chat / a DM.
function returnUrls(_originHost: string | null, _originVerified: boolean, colvyBase: string) {
  return { successBase: `${colvyBase}/pay/success`, cancelUrl: `${colvyBase}/pay/cancelled` }
}

export type ChatCheckoutOpts = {
  cents: number
  currency?: string
  description?: string | null
  companyId: string
  conversationId: string
  orderId?: string | null
  integrationId?: string | null
  originHost?: string | null
  originVerified?: boolean
  pageUrl?: string | null
  // A non-chat caller (e.g. a form payment field) can override the metadata
  // `kind`, add extra metadata, and set its own return URLs so the customer
  // lands back where they came from.
  kind?: string
  extraMetadata?: Record<string, string>
  successUrl?: string
  cancelUrl?: string
  // Optional: close the session after this unix time (Stripe allows 30 min – 24 h)
  // and prefill the customer's email — used by booking holds.
  expiresAt?: number
  customerEmail?: string | null
  // Pay links only: what the checkout asks for (address, phone, saving the
  // card). See lib/paylink-capture.
  collect?: PayLinkCollect
  // The chat_payments row this checkout is for. A pay link can have several
  // checkouts over its life (/pay/<id> makes a new one when the last expired);
  // this is how a payment on any of them finds its way back (lib/payment-links).
  paymentId?: string | null
}

// Create a hosted Checkout session on the business's account. Card data stays
// off our servers. Metadata carries everything the webhook and a later
// regeneration need, so a fresh session can always be rebuilt from an old one.
export async function createChatCheckoutSession(company: any, opts: ChatCheckoutOpts): Promise<Stripe.Checkout.Session> {
  const { s, connectOpts, useOwnKeys } = await chatStripe(company)
  const colvyBase = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
  const { successBase, cancelUrl } = returnUrls(opts.originHost || null, !!opts.originVerified, colvyBase)
  // ?c= lets our thank-you / cancelled pages show the business's own name and logo.
  const c = encodeURIComponent(opts.companyId)
  const successUrl = opts.successUrl || `${successBase}?session_id={CHECKOUT_SESSION_ID}&c=${c}`

  const feePct = useOwnKeys ? 0 : parseFloat(process.env.COLVY_PAYMENT_FEE_PCT || '0')
  const applicationFee = feePct > 0 ? Math.round(opts.cents * (feePct / 100)) : 0

  const collect = opts.collect ? collectParams(opts.collect) : {}
  const { payment_intent_data: collectPi, ...collectRest } = collect
  const piData: any = { ...(applicationFee > 0 ? { application_fee_amount: applicationFee } : {}), ...(collectPi || {}) }
  // On the payment too, so it reads as Colvy's pay link in Stripe's dashboard.
  if (opts.paymentId) piData.metadata = { ...(piData.metadata || {}), colvyPaymentId: opts.paymentId, conversationId: opts.conversationId }

  const params: any = {
    mode: 'payment',
    payment_method_types: ['card'],
    line_items: [{
      price_data: {
        currency: opts.currency || 'aud',
        product_data: { name: opts.description || `Payment to ${company.name}` },
        unit_amount: opts.cents,
      },
      quantity: 1,
    }],
    payment_intent_data: Object.keys(piData).length ? piData : undefined,
    success_url: successUrl,
    cancel_url: opts.cancelUrl || `${cancelUrl}?c=${c}`,
    ...(opts.expiresAt ? { expires_at: opts.expiresAt } : {}),
    ...(opts.customerEmail && !collectRest.customer ? { customer_email: opts.customerEmail } : {}),
    ...collectRest,
    metadata: {
      kind: opts.kind || 'chat_payment', companyId: opts.companyId, conversationId: opts.conversationId,
      orderId: opts.orderId ? String(opts.orderId) : '',
      integrationId: opts.integrationId ? String(opts.integrationId) : '',
      originHost: opts.originHost || '', originVerified: opts.originVerified ? '1' : '0',
      pageUrl: (opts.pageUrl || '').slice(0, 400),
      ...(opts.collect ? collectMetadata(opts.collect) : {}),
      ...(opts.paymentId ? { paymentId: opts.paymentId } : {}),
      ...(opts.extraMetadata || {}),
    },
  }
  try {
    return await s.checkout.sessions.create(params, connectOpts)
  } catch (e: any) {
    // The customer's stored Stripe id belongs to another Stripe account (the
    // business switched accounts or modes): start a fresh customer instead.
    if (params.customer && (e?.code === 'resource_missing' || /no such customer/i.test(String(e?.message || '')))) {
      const { customer: _c, ...rest } = params
      return s.checkout.sessions.create({ ...rest, customer_creation: 'always' }, connectOpts)
    }
    throw e
  }
}
