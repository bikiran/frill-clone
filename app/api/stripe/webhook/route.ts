import { internalHeaders } from '@/lib/internal-call'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { logWebhookEvent } from '@/lib/webhook-log'
import { confirmChatPayment } from '@/lib/chat-payment-confirm'
import { internalPlanForTier } from '@/lib/plan'
import { grantIncludedNumber, endIncludedNumber } from '@/lib/business-number-plan'
import { BRANDING_ADDON, setBrandingAddon } from '@/lib/branding-addon'
import { stripeSecretFor } from '@/lib/company-secrets'
import { recordUnclaimedFailure, type NumberOrder } from '@/lib/number-orders'

const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || ''
// Stripe sends connected-account events (payment links paid on a business's
// connected Stripe account) from a separate endpoint with its own signing
// secret. Both endpoints can point at this URL.
const STRIPE_CONNECT_WEBHOOK_SECRET = process.env.STRIPE_CONNECT_WEBHOOK_SECRET || ''

export async function POST(req: NextRequest) {
  try {
    const body = await req.text()
    const sig = req.headers.get('stripe-signature') || ''

    if (!process.env.STRIPE_SECRET_KEY?.startsWith('sk_')) {
      return NextResponse.json({ error: 'Stripe not configured' }, { status: 400 })
    }

    const Stripe = (await import('stripe')).default
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2024-06-20' as any })

    let event: any
    try {
      // Always verified. Without the secret this used to accept any JSON, so a
      // forged "checkout completed" could mark payments paid or buy numbers.
      if (!STRIPE_WEBHOOK_SECRET) {
        console.error('[stripe/webhook] STRIPE_WEBHOOK_SECRET is not set; rejecting the event')
        return NextResponse.json({ error: 'Webhook secret not configured' }, { status: 500 })
      }
      try {
        event = stripe.webhooks.constructEvent(body, sig, STRIPE_WEBHOOK_SECRET)
      } catch (first) {
        if (!STRIPE_CONNECT_WEBHOOK_SECRET) throw first
        event = stripe.webhooks.constructEvent(body, sig, STRIPE_CONNECT_WEBHOOK_SECRET)
      }
    } catch (err: any) {
      await logWebhookEvent({ source: 'stripe', status: 'rejected', error: 'signature verification failed' })
      return NextResponse.json({ error: 'Webhook signature failed' }, { status: 400 })
    }

    // Record the event for the Super Admin webhook explorer (best-effort).
    logWebhookEvent({ source: 'stripe', eventType: event?.type, companyId: event?.data?.object?.metadata?.companyId || null, payload: event })

    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { autoRefreshToken: false, persistSession: false } }
    )

    // Class packs and memberships (lib/passes): a business's own customers on
    // its connected Stripe account (renewals, failed payments, cancellations).
    // Connected accounts send every invoice and subscription event, not only
    // ours: anything that isn't a pass falls through to the cases below.
    if (event.account && ['invoice.paid', 'invoice.payment_succeeded', 'invoice.payment_failed', 'customer.subscription.updated', 'customer.subscription.deleted'].includes(event.type)) {
      const obj = event.data?.object || {}
      const ours = (obj.metadata?.kind || obj.subscription_details?.metadata?.kind || obj.parent?.subscription_details?.metadata?.kind) === 'pass_purchase'
      try {
        const { handlePassStripeEvent } = await import('@/lib/passes/server')
        if (await handlePassStripeEvent(supabase, event, stripe)) return NextResponse.json({ received: true })
      } catch (e: any) {
        console.error('[webhook] pass event failed', e?.message || e)
        // Ours: Stripe tries again later. Someone else's: nothing to do.
        if (ours) return NextResponse.json({ error: 'Pass not updated; retry' }, { status: 503 })
      }
    }

    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object
        const meta = session.metadata || {}

        // Prepaid SMS credit bought on Billing (lib/sms-credits): credit the
        // wallet once, keyed on the session and its payment intent, and save
        // the card when auto top-up was chosen. Colvy's own account only: a
        // connected account's checkout can never top up a wallet.
        if (meta.kind === 'sms_credit') {
          if (event.account) break
          const { handleSmsCreditCheckout } = await import('@/lib/sms-credits')
          const r = await handleSmsCreditCheckout(supabase, session, { stripe })
          // Not recorded (database unavailable): Stripe retries; crediting is idempotent.
          if (r.retry) return NextResponse.json({ error: 'SMS credit not recorded; retry' }, { status: 503 })
          break
        }

        // Card saved for later (Stripe 'setup' mode) — store the payment method
        // so the business can charge it from the chat. We only ever keep the
        // Stripe ids and the last 4 digits; card data stays with Stripe.
        if (meta.kind === 'save_card' && meta.companyId) {
          try {
            const setupIntentId = session.setup_intent as string
            if (setupIntentId) {
              const { data: company } = await (supabase as any).from('companies').select('*').eq('id', meta.companyId).maybeSingle()
              const ownKey = await stripeSecretFor(company)
              const useOwnKeys = !!ownKey
              const key = ownKey || process.env.STRIPE_SECRET_KEY
              const sc = new (require('stripe'))(String(key).trim(), { apiVersion: '2024-06-20' })
              const opts = useOwnKeys ? undefined : (company?.stripe_account_id ? { stripeAccount: company.stripe_account_id } : undefined)

              const si = await sc.setupIntents.retrieve(setupIntentId, opts)
              const pmId = si.payment_method
              if (pmId) {
                const pm = await sc.paymentMethods.retrieve(pmId, opts)
                const row = {
                  company_id: meta.companyId,
                  contact_id: meta.contactId || null,
                  stripe_customer_id: String(session.customer),
                  stripe_payment_method_id: String(pmId),
                  brand: pm.card?.brand || null,
                  last4: pm.card?.last4 || null,
                  exp_month: pm.card?.exp_month || null,
                  exp_year: pm.card?.exp_year || null,
                  is_default: true,
                }
                const { data: existing } = await (supabase as any).from('saved_cards')
                  .select('id').eq('company_id', meta.companyId).eq('stripe_payment_method_id', String(pmId)).maybeSingle()
                if (!existing) await (supabase as any).from('saved_cards').insert(row)

                if (meta.conversationId) {
                  await (supabase as any).from('messages').insert({
                    conversation_id: meta.conversationId, company_id: meta.companyId,
                    sender_type: 'system',
                    content: `✅ Card saved — ${pm.card?.brand || 'card'} ending ${pm.card?.last4}. You can charge it from the chat.`,
                    metadata: { card_saved: true },
                  })
                }
              }
            }
          } catch (e) { console.error('[webhook] save_card failed', e) }
        }

        // Form payment (no conversation) — confirm the chat_payments row through
        // the shared helper, which is null-safe on conversation_id. The form's
        // return page also verifies, so whichever wins confirms exactly once.
        if (meta.kind === 'form_payment') {
          const { data: pay } = await (supabase as any).from('chat_payments')
            .select('id, company_id, conversation_id, message_id, amount_cents').eq('stripe_session_id', session.id).maybeSingle()
          let cardBrand: string | null = null, cardLast4: string | null = null
          try {
            const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
            if (piId) {
              const acctOpt: any = event.account ? { stripeAccount: event.account } : undefined
              const pi: any = await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] }, acctOpt)
              const card = pi?.latest_charge?.payment_method_details?.card || null
              cardBrand = card?.brand || null; cardLast4 = card?.last4 || null
            }
          } catch {}
          if (pay) {
            await confirmChatPayment(supabase, pay, { receiptUrl: session.receipt_url || null, paymentIntent: (typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id) || null, cardBrand, cardLast4 })
          }
          break
        }

        // Online booking deposit / payment — confirm the booking (calendar,
        // contact, customer confirmation) and the chat_payments row. The
        // manage page's verify does the same; whichever lands first wins.
        if (meta.kind === 'booking_payment' && meta.bookingId) {
          try {
            let s: any = session
            const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
            if (piId) {
              try {
                const acctOpt: any = event.account ? { stripeAccount: event.account } : undefined
                const pi: any = await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] }, acctOpt)
                s = { ...session, payment_intent: pi }
              } catch {}
            }
            if (session.payment_status === 'paid') {
              const { settleBookingPayment } = await import('@/lib/booking')
              await settleBookingPayment(supabase, meta.bookingId, s, req.nextUrl.origin)
            }
          } catch (e) { console.error('[webhook] booking_payment failed', e) }
          break
        }

        // Jobs & quotes: a quote's deposit (lib/jobs/server.ts). Settles once,
        // and only for the Checkout session Colvy made for that quote.
        if (meta.kind === 'quote_deposit' && meta.quoteId) {
          try {
            if (session.payment_status === 'paid') {
              let s: any = session
              const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
              if (piId) {
                try {
                  const acctOpt: any = event.account ? { stripeAccount: event.account } : undefined
                  const pi: any = await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] }, acctOpt)
                  s = { ...session, payment_intent: pi }
                } catch {}
              }
              const { settleQuoteDeposit } = await import('@/lib/jobs/server')
              await settleQuoteDeposit(supabase, String(meta.quoteId), s)
            }
          } catch (e) { console.error('[webhook] quote_deposit failed', e) }
          break
        }

        // A class pack or membership bought on the booking page (lib/passes):
        // the pass goes live once (the return page may have got there first).
        if (meta.kind === 'pass_purchase' && meta.passId) {
          try {
            const acctOpt: any = event.account ? { stripeAccount: event.account } : undefined
            let s: any = session
            if (session.mode === 'payment') {
              const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
              if (piId) { try { s = { ...session, payment_intent: await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] }, acctOpt) } } catch {} }
            }
            const { settlePurchase } = await import('@/lib/passes/server')
            await settlePurchase(supabase, String(meta.passId), s, { stripe: { s: stripe, opts: acctOpt } })
          } catch (e: any) {
            console.error('[webhook] pass_purchase failed', e?.message || e)
            return NextResponse.json({ error: 'Pass not updated; retry' }, { status: 503 })
          }
          break
        }

        // Jobs & quotes: an invoice paid by card (lib/jobs/invoices.ts). Counts
        // once, and only for the Checkout session Colvy made for that invoice.
        if (meta.kind === 'job_invoice' && meta.invoiceId) {
          try {
            if (session.payment_status === 'paid') {
              let s: any = session
              const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
              if (piId) {
                try {
                  const acctOpt: any = event.account ? { stripeAccount: event.account } : undefined
                  const pi: any = await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] }, acctOpt)
                  s = { ...session, payment_intent: pi }
                } catch {}
              }
              const { settleInvoicePayment } = await import('@/lib/jobs/invoices')
              await settleInvoicePayment(supabase, String(meta.invoiceId), s)
            }
          } catch (e) { console.error('[webhook] job_invoice failed', e) }
          break
        }

        // In-chat payment (on a connected account) — mark paid + confirm in chat
        if (meta.kind === 'chat_payment' && meta.conversationId) {
          const receiptUrl = session.receipt_url || null
          // Load the row, then confirm through the shared helper (claims the
          // pending→paid transition once, flips the card, posts the confirmation
          // and pushes a notification). If verify-payment already confirmed it,
          // confirmChatPayment returns confirmed:false and we skip the rest.
          let { data: pay } = await (supabase as any).from('chat_payments')
            .select('id, company_id, conversation_id, message_id, amount_cents').eq('stripe_session_id', session.id).maybeSingle()
          // Paid on an earlier checkout of the link than the one on file
          // (/pay/<id> makes a new one when the last expired): find it by the
          // payment's id, or for older links by conversation and amount.
          if (!pay && session.payment_status === 'paid' && meta.companyId) {
            try {
              const { pendingPaymentForSession } = await import('@/lib/payment-links')
              pay = await pendingPaymentForSession(supabase, String(meta.companyId), session)
            } catch {}
          }
          // Card brand + last-4 for the Payments list (best-effort). Connected
          // accounts need the account context on the retrieve.
          let cardBrand: string | null = null, cardLast4: string | null = null
          try {
            const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
            if (piId) {
              const acctOpt: any = event.account ? { stripeAccount: event.account } : undefined
              const pi: any = await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] }, acctOpt)
              const card = pi?.latest_charge?.payment_method_details?.card || null
              cardBrand = card?.brand || null; cardLast4 = card?.last4 || null
            }
          } catch {}
          const confirmRes = pay
            ? await confirmChatPayment(supabase, pay, { receiptUrl, paymentIntent: (typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id) || null, orderId: meta.orderId || null, orderNumber: meta.orderId ? String(meta.orderId) : null, cardBrand, cardLast4 })
            : { confirmed: false }
          if (!confirmRes.confirmed) break
          // Fill the customer's empty details, keep their address and a card
          // they chose to save (once — only the confirming call gets here).
          try {
            const { captureFromPayLink } = await import('@/lib/paylink-capture')
            if (pay?.company_id) await captureFromPayLink(supabase, { companyId: pay.company_id, sessionId: session.id, paymentId: pay.id })
          } catch (e) { console.error('[webhook] paylink capture failed', e) }
          // If this payment was for a WooCommerce order, mark it processing.
          if (meta.orderId) {
            try {
              let integ: any = null
              if (meta.integrationId) {
                const r = await (supabase as any).from('woocommerce_integrations').select('*').eq('id', meta.integrationId).maybeSingle()
                integ = r.data
              }
              if (!integ) {
                const r = await (supabase as any).from('woocommerce_integrations').select('*').eq('company_id', meta.companyId).eq('is_active', true).order('created_at', { ascending: true }).limit(1)
                integ = r.data?.[0] || null
              }
              if (integ?.store_url) {
                await fetch(`${integ.store_url}/wp-json/wc/v3/orders/${meta.orderId}`, {
                  method: 'PUT',
                  headers: { 'Authorization': `Basic ${Buffer.from(`${integ.consumer_key}:${integ.consumer_secret}`).toString('base64')}`, 'Content-Type': 'application/json' },
                  body: JSON.stringify({ status: 'processing', set_paid: true }),
                })
              }
            } catch {}
          }
          // (Card flip, confirmation message, push notification AND the Link
          // Reports revenue credit are all handled by confirmChatPayment above,
          // so both this webhook and the verify-payment poll attribute the
          // payment identically — whichever confirms it first.)
          break
        }
        // Everything below is a payment to Colvy itself (add-on, plan, number),
        // which only ever happens on Colvy's own account. A connected account's
        // checkout carries metadata Colvy doesn't control, so it never grants them.
        if (event.account) break
        // The branding add-on: grant it and stop. It must never reach the plan
        // code below, which used to overwrite the owner's subscription row and
        // set the workspace's plan to Free (normalizePlan('branding_removal')).
        if (meta.addon === BRANDING_ADDON || meta.tier === BRANDING_ADDON) {
          if (meta.companyId) await setBrandingAddon(supabase, meta.companyId, true)
          // A Free workspace has no subscription row yet; keep the Stripe
          // customer so Billing can open the portal to manage the add-on.
          if (meta.userId && session.customer) {
            try {
              await (supabase as any).from('subscriptions').upsert(
                { user_id: meta.userId, stripe_customer_id: session.customer, tier: 'free', status: 'active' },
                { onConflict: 'user_id', ignoreDuplicates: true })
            } catch {}
          }
          break
        }
        const { userId, tier } = meta
        if (userId && tier) {
          // Fetch the real subscription to capture the actual billed amount.
          let amountCents = 0, currency = 'aud', interval = 'month', periodEnd = new Date(Date.now() + 30 * 86400000).toISOString()
          try {
            if (session.subscription) {
              const sub = await stripe.subscriptions.retrieve(session.subscription as string)
              const item = sub.items?.data?.[0]
              amountCents = item?.price?.unit_amount || 0
              currency = (item?.price?.currency || 'aud')
              interval = (item?.price?.recurring?.interval || 'month')
              if ((sub as any).current_period_end) periodEnd = new Date((sub as any).current_period_end * 1000).toISOString()
            }
          } catch {}
          await (supabase as any).from('subscriptions').upsert({
            user_id: userId,
            stripe_customer_id: session.customer,
            stripe_subscription_id: session.subscription,
            tier,
            status: 'active',
            amount_cents: amountCents,
            currency,
            billing_interval: interval,
            current_period_start: new Date().toISOString(),
            current_period_end: periodEnd,
            synced_at: new Date().toISOString(),
          }, { onConflict: 'user_id' })
          // Reflect the paid plan on the company so the trial ends: clears the
          // in-app trial countdown/wall and counts them as paying in the metrics.
          // Map the marketing tier (feedback/omnichannel/everything/…) to the
          // internal entitlement plan (pro/enterprise) that feature checks and the
          // entitlement matrix understand — the subscription row above keeps the
          // marketing tier for billing/analytics.
          try {
            await (supabase as any).from('companies').update({ plan: internalPlanForTier(tier), trial_ends_at: null }).eq('owner_id', userId)
          } catch {}
          // The Business number plan includes one number (lib/business-number-plan):
          // for the workspace it was bought from, else the owner's first.
          if (internalPlanForTier(tier) === 'phone') {
            try {
              let cid = meta.companyId ? String(meta.companyId) : ''
              if (!cid) {
                const { data: own } = await (supabase as any).from('companies').select('id').eq('owner_id', userId).order('created_at', { ascending: true }).limit(1)
                cid = own?.[0]?.id || ''
              }
              // A number they already pay A$15 for becomes it, and that charge ends (lib/number-billing).
              if (cid) await grantIncludedNumber(supabase, cid, { stripe })
            } catch (e: any) { console.error('[stripe webhook] included number grant failed', e?.message || e) }
          }
        }
        // Phone number purchase — provision the number now that payment is set up
        if (meta.kind === 'phone_number' && meta.companyId) {
          // Provision on whichever carrier this purchase was for. Both endpoints
          // take the same shape; the customer never learns which one ran.
          const prov = meta.provider === 'telnyx' ? 'telnyx' : 'twilio'
          const order: NumberOrder = { sessionId: String(session.id || ''), companyId: String(meta.companyId), provider: prov }
          let unrecorded = false
          try {
            const origin = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
            const res = await fetch(`${origin}/api/${prov}/number`, {
              method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
              body: JSON.stringify({
                companyId: meta.companyId,
                phoneNumber: meta.phoneNumber || undefined,
                numberType: meta.numberType || undefined,
                locationId: meta.locationId || undefined,
                // The city chosen on the buy screen: no number picked, one there.
                locality: meta.locality || undefined,
                areaCode: meta.areaCode || undefined,
                stripeSubscriptionId: session.subscription,
                // The route claims this checkout before buying, so it and the
                // calls page's finalize never both buy a number for it.
                sessionId: session.id,
              }),
            })
            // Once claimed, the route records how it went; turned away before
            // that, the paid checkout is recorded as failed so setup asks for it
            // to be finished (lib/number-orders).
            if (!res.ok) unrecorded = res.status >= 500 && await recordUnclaimedFailure(supabase, order, `HTTP ${res.status}`) === 'error'
          } catch (e: any) {
            console.error('Post-payment number provisioning failed:', e)
            unrecorded = await recordUnclaimedFailure(supabase, order, e?.message) === 'error'
          }
          // The number route failed and not even the failure could be written
          // down (the database is out): nothing would show this checkout was
          // paid. Ask Stripe to send the event again. Safe to repeat: every
          // purchase claims the checkout first, nothing above this in the
          // branch runs for a number purchase, and the event log below is
          // written on the retry instead.
          if (unrecorded) return NextResponse.json({ error: 'Number provisioning unavailable; retry' }, { status: 503 })
        }
        break
      }
      // An SMS credit auto top-up charged off-session (lib/sms-credits
      // maybeAutoTopUp). That request credits the wallet itself; this is the
      // backup for when it couldn't. Same payment intent, so never twice.
      case 'payment_intent.succeeded': {
        const pi = event.data.object
        if (pi?.metadata?.kind !== 'sms_credit_auto' || event.account) break
        const { handleSmsCreditPaymentIntent } = await import('@/lib/sms-credits')
        const r = await handleSmsCreditPaymentIntent(supabase, pi)
        if (r.retry) return NextResponse.json({ error: 'SMS credit not recorded; retry' }, { status: 503 })
        break
      }
      // A subscription invoice was PAID. This is the real "paid their first
      // month" signal (checkout.session.completed fires at trial start, before
      // any money changes hands). When the paying account was referred, mark the
      // referral qualified and credit the referrer $100 in Colvy account credit.
      case 'invoice.paid':
      case 'invoice.payment_succeeded': {
        if (event.account) break   // a business's own customer, not Colvy's
        try {
          const invoice = event.data.object
          const subId = typeof invoice.subscription === 'string' ? invoice.subscription : invoice.subscription?.id
          const custId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id
          if (!subId || (invoice.amount_paid || 0) <= 0) break   // not a real subscription payment

          // Who paid? Resolve the owner via the subscriptions table.
          const ors = [subId ? `stripe_subscription_id.eq.${subId}` : '', custId ? `stripe_customer_id.eq.${custId}` : ''].filter(Boolean).join(',')
          const { data: payerSub } = await (supabase as any).from('subscriptions').select('user_id').or(ors).maybeSingle()
          const payerUserId = payerSub?.user_id
          if (!payerUserId) break

          // A pending referral for this referred owner?
          const { data: ref } = await (supabase as any).from('referrals')
            .select('*').eq('referred_user_id', payerUserId).eq('status', 'pending').maybeSingle()
          if (!ref) break

          // Claim it exactly once (guarded update).
          const { data: claimed } = await (supabase as any).from('referrals')
            .update({ status: 'qualified', qualified_at: new Date().toISOString(), first_invoice_id: invoice.id })
            .eq('id', ref.id).eq('status', 'pending').select('id').maybeSingle()
          if (!claimed) break

          const cents = ref.credit_cents || 10000
          const cur = ref.currency || 'aud'
          // Colvy account-credit ledger (source of truth). Unique index on
          // referral_id makes this idempotent.
          try {
            await (supabase as any).from('account_credits').insert({
              company_id: ref.referrer_company_id, amount_cents: cents, currency: cur,
              reason: 'Referral reward', referral_id: ref.id,
            })
          } catch {}
          // Also apply it to the referrer's Stripe balance so it nets off their
          // next invoice (negative balance = credit). Best-effort.
          try {
            const { data: refSub } = await (supabase as any).from('subscriptions').select('stripe_customer_id').eq('user_id', ref.referrer_user_id).maybeSingle()
            if (refSub?.stripe_customer_id) {
              await stripe.customers.createBalanceTransaction(refSub.stripe_customer_id, {
                amount: -cents, currency: cur, description: 'Colvy referral reward',
              })
            }
          } catch (e: any) { console.error('[referral] stripe balance credit failed', e?.message || e) }
        } catch (e: any) { console.error('[referral] invoice.paid handler failed', e?.message || e) }
        break
      }
      case 'customer.subscription.updated': {
        // Colvy's own subscriptions only (plans, the add-on), never a connected account's.
        if (event.account) break
        const sub = event.data.object
        if (sub.metadata?.addon === BRANDING_ADDON) {
          // Lapsed payments end the add-on; a recovered one restores it.
          const live = ['active', 'trialing', 'past_due'].includes(sub.status)
          if (sub.metadata.companyId) await setBrandingAddon(supabase, sub.metadata.companyId, live)
          break
        }
        const item = sub.items?.data?.[0]
        await (supabase as any).from('subscriptions').update({
          status: sub.status,
          amount_cents: item?.price?.unit_amount || 0,
          currency: item?.price?.currency || 'aud',
          billing_interval: item?.price?.recurring?.interval || 'month',
          current_period_end: new Date(sub.current_period_end * 1000).toISOString(),
          synced_at: new Date().toISOString(),
        }).eq('stripe_subscription_id', sub.id)
        break
      }
      case 'customer.subscription.deleted': {
        if (event.account) break
        const sub = event.data.object
        if (sub.metadata?.addon === BRANDING_ADDON) {
          if (sub.metadata.companyId) await setBrandingAddon(supabase, sub.metadata.companyId, false)
          break
        }
        // A number's own A$15 subscription (lib/number-billing): cancelled by
        // the business (or the Colvy team) → the number is released; ended by
        // failed payments → the Colvy team is told, nothing is released.
        if (sub.metadata?.kind === 'phone_number') {
          const { numberSubscriptionEnded } = await import('@/lib/number-billing')
          const { platformTwilio } = await import('@/lib/twilio-platform')
          const ended = await numberSubscriptionEnded(supabase, sub, { twilio: platformTwilio() })
          console.log('[stripe webhook] number subscription ended', sub.id, ended)
          // Super Admin → Subscriptions lists the owner's row, which "Sync from
          // Stripe" can fill with a number's subscription: show it ended there
          // too. Only the status: it isn't a plan, so the plan stays as it is.
          try { await (supabase as any).from('subscriptions').update({ status: 'canceled' }).eq('stripe_subscription_id', sub.id) } catch {}
          break
        }
        // Which plan ended, read before the row is reset below.
        const { data: endedRow } = await (supabase as any).from('subscriptions').select('user_id, tier').eq('stripe_subscription_id', sub.id).maybeSingle()
        await (supabase as any).from('subscriptions').update({
          status: 'canceled',
          tier: 'free',
        }).eq('stripe_subscription_id', sub.id)
        // Revert the company to free so it stops counting as a paying customer.
        try {
          if (endedRow?.user_id) await (supabase as any).from('companies').update({ plan: 'free' }).eq('owner_id', endedRow.user_id)
        } catch {}
        // The Business number plan's included number: an unused one is taken
        // back, a used one is flagged to the Colvy team (lib/business-number-plan).
        if (internalPlanForTier(endedRow?.tier || sub.metadata?.tier) === 'phone') {
          try {
            const ids: string[] = sub.metadata?.companyId ? [String(sub.metadata.companyId)] : []
            if (!ids.length && endedRow?.user_id) {
              const { data: own } = await (supabase as any).from('companies').select('id').eq('owner_id', endedRow.user_id)
              for (const c of own || []) ids.push(c.id)
            }
            for (const cid of ids) await endIncludedNumber(supabase, cid)
          } catch (e: any) { console.error('[stripe webhook] included number end failed', e?.message || e) }
        }
        break
      }
    }

    // Colvy's own tax invoice for a payment to Colvy (lib/tax-invoices): plans,
    // add-ons, SMS credit and auto top-ups, numbers, porting fees, invoices
    // sent by hand. Issued (and emailed) once per Stripe invoice or payment,
    // after the branches above have done their work. Best effort: it never
    // fails the event, and the business can still open it from Billing.
    // Connected accounts are a business's own customers paying it: never.
    // Refunds and Stripe credit notes on those payments (charge.refunded,
    // refund.created / updated / failed, charge.refund.updated,
    // credit_note.created / updated / voided) get an adjustment note each
    // the same way (lib/tax-credit-notes).
    if (!event.account) {
      try {
        const { issueForEvent } = await import('@/lib/tax-invoices')
        await issueForEvent(supabase, stripe, event)
      } catch (e: any) { console.error('[stripe/webhook] tax invoice failed', e?.message || e) }
    }

    // Colvy's own billing history for Super Admin → Intelligence → Revenue
    // (lib/intel/billing): subscriptions started, plans changed, payments
    // failing, cancellations. Best effort; connected accounts never.
    if (!event.account) {
      try {
        const { recordBillingEvent } = await import('@/lib/intel/billing')
        await recordBillingEvent(supabase, event)
      } catch {}
    }

    // Log event
    try {
      await (supabase as any).from('stripe_events').insert({
        stripe_event_id: event.id,
        event_type: event.type,
        event_data: event.data.object,
        processed: true,
      })
    } catch {}

    return NextResponse.json({ received: true })
  } catch (err: any) {
    await logWebhookEvent({ source: 'stripe', status: 'error', error: err?.message })
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
