import { guardRefund, guardBody, isRefused } from '@/lib/refund-guard'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { deliverAutomatedMessage } from '@/lib/channel-fallback'
import { customerNumber } from '@/lib/chat-identity'
import { wantsNotify, quietMetaValue, holdCustomerNotice, releaseCustomerNotice, QUIET_META_KEY, QUIET_NOTE } from '@/lib/order-notify'
import { resolveShopifyOrderRef, shopifyRefund, ShopifyActionError } from '@/lib/shopify-order-actions'
import { readStoreJson } from '@/lib/store-response'
import { forgetWooOrders } from '@/lib/woocommerce-service'
import { audit } from '@/lib/activity-logging'

export const dynamic = 'force-dynamic'

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

/**
 * POST — refund a WooCommerce or Shopify order.
 *
 * Creates a real refund against the order via the WooCommerce REST API. With
 * api_refund:true WooCommerce asks the payment gateway to return the money, so
 * this MOVES REAL FUNDS — it's only ever called from an explicit staff action
 * with a confirmation.
 *
 * Body: {
 *   companyId, integrationId?, orderId, conversationId?, reason?,
 *   amount?,        // full refund when nothing itemised is given
 *   lineItems?,     // [{ id, qty, total, tax }]  per-item refund
 *   shipping?,      // shipping amount to refund
 *   restock?,       // put refunded quantities back into stock
 *   refundPin?,     // the workspace's refund PIN, when one is set
 *   actorUserId?,   // server-to-server calls only: the person it acts for
 * }
 *
 * Who may: lib/refund-guard (staff with "Issue refunds", plus the refund PIN
 * when the workspace has one). Nothing else here runs until that passes.
 * Omitting everything but the order refunds the full total.
 *
 * Shopify orders (orderId "shopify-<id>", an `orders` row id, or channel:
 * 'shopify') are refunded through Shopify instead — lib/shopify-order-actions
 * — and get the same customer message and conversation trace.
 */
export async function POST(req: NextRequest) {
  try {
    const { companyId, integrationId, orderId, amount, reason, conversationId,
            lineItems, shipping, restock, channel, orderRowId, idempotencyKey, refundPin, actorUserId, notifyCustomer } = await req.json()
    if (!companyId || !orderId) {
      return NextResponse.json({ error: 'Missing companyId or orderId' }, { status: 400 })
    }
    // "Notify customer" unticked: no refund message from Colvy, none from the
    // store's webhook that follows, and (with the Colvy plugin) no WooCommerce
    // "Refunded order" email. See lib/order-notify.
    const notify = wantsNotify(notifyCustomer)

    const db = admin()
    // Staff with "Issue refunds", and the refund PIN when one is set.
    const guard = await guardRefund(req, db, companyId, { pin: refundPin, actorUserId })
    if (isRefused(guard)) return NextResponse.json(guardBody(guard), { status: guard.status })
    const okGuard = guard as Extract<typeof guard, { ok: true }>
    if (conversationId) {
      const { data: owner } = await db.from('conversations').select('company_id').eq('id', conversationId).maybeSingle()
      if (!owner || owner.company_id !== companyId) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
    }
    // What was refunded, for the customer message and the trace below.
    let refundAmount: any = null
    let refreshedStatus: string | null = null
    let data: any = null
    let orderLabel = String(orderId)
    let dedupeOrderId: any = orderId
    // How the "notify customer" message really went. Stays null when none was
    // attempted here: unticked, or no conversation to post it in.
    let notice: { channel: string; sent: boolean; error: string | null; deferredUntil: string | null } | null = null

    let shop = null
    try { shop = await resolveShopifyOrderRef(db, companyId, { orderId, channel, orderRowId }) }
    catch (e: any) { return NextResponse.json({ error: e.message }, { status: e instanceof ShopifyActionError ? e.status : 500 }) }
    if (shop) {
      const shopId = Number(shop.externalId)
      if (notify) await releaseCustomerNotice(db, companyId, shopId, ['refunded'])
      else await holdCustomerNotice(db, companyId, shopId, ['refunded'])
      try {
        const r = await shopifyRefund(db, shop, {
          amount: (Array.isArray(lineItems) && lineItems.length) || Number(shipping) > 0 ? null : (Number(amount) || null),
          reason, restock: !!restock, idempotencyKey: idempotencyKey ? String(idempotencyKey).slice(0, 64) : undefined,
          lineItems: (lineItems || []).map((li: any) => ({ id: li.id, qty: Number(li.qty) || 0 })),
          shipping: Number(shipping) || null,
        })
        refundAmount = r.amount.toFixed(2)
        refreshedStatus = r.fullyRefunded ? 'refunded' : r.status
        orderLabel = r.number || shop.externalId
        dedupeOrderId = Number(shop.externalId)
        data = { id: r.refundId, amount: r.amount, currency: r.currency, total_refunded: r.totalRefunded, channel: 'shopify' }
      } catch (e: any) {
        if (!notify) await releaseCustomerNotice(db, companyId, shopId, ['refunded'])
        return NextResponse.json({ error: e.message || 'Shopify rejected the refund' }, { status: e instanceof ShopifyActionError ? e.status : 502 })
      }
    } else {
      let integ: any = null
      if (integrationId) {
        const r = await db.from('woocommerce_integrations').select('*').eq('id', integrationId).eq('company_id', companyId).maybeSingle()
        integ = r.data
      }
      if (!integ) {
        const r = await db.from('woocommerce_integrations').select('*')
          .eq('company_id', companyId).eq('is_active', true)
          .order('created_at', { ascending: true }).limit(1)
        integ = r.data?.[0] || null
      }
      if (!integ?.store_url) {
        return NextResponse.json({ error: 'No WooCommerce store connected' }, { status: 404 })
      }

      const auth = `Basic ${Buffer.from(`${integ.consumer_key}:${integ.consumer_secret}`).toString('base64')}`

      // Build the WooCommerce refund payload. Three shapes:
      //   itemised  — specific line items (and optionally shipping), with restock
      //   amount    — a flat partial refund
      //   neither   — full order total
      const hasItems = Array.isArray(lineItems) && lineItems.length > 0
      const shippingNum = Number(shipping) || 0

      // Compute the total so it's recorded and shown consistently.
      refundAmount = amount
      if (hasItems || shippingNum > 0) {
        const itemsTotal = (lineItems || []).reduce(
          (s: number, li: any) => s + (Number(li.total) || 0) + (Number(li.tax) || 0), 0)
        refundAmount = (itemsTotal + shippingNum).toFixed(2)
      }
      if (!refundAmount) {
        const oRes = await fetch(`${integ.store_url}/wp-json/wc/v3/orders/${orderId}`, {
          headers: { 'Authorization': auth, 'Content-Type': 'application/json' },
        })
        let readErr = ''
        const order = await readStoreJson(oRes, { provider: 'woocommerce', store: integ.store_url }).catch((e: any) => { readErr = e?.message || ''; return null })
        if (!oRes.ok || !order?.total) {
          return NextResponse.json({ error: readErr || 'Could not read the order total' }, { status: 400 })
        }
        refundAmount = order.total
      }

      if (Number(refundAmount) <= 0) {
        return NextResponse.json({ error: 'Nothing selected to refund' }, { status: 400 })
      }

      const payload: any = {
        amount: String(refundAmount),
        reason: reason || 'Refunded from Colvy',
        api_refund: true,
        // Restock only when asked. Quantities are always sent (below) so the
        // refund records how many of each item came back, which the order
        // drawer shows; api_restock decides whether stock goes back up.
        api_restock: !!restock,
      }

      // The order's own tax rate ids and shipping line id, which WooCommerce
      // needs to put the refund against the right lines (callers rarely know
      // them). Best-effort: without them the money is still refunded.
      const taxIdByLine = new Map<string, any>()
      let shippingLineId: any = null
      if (hasItems || shippingNum > 0) {
        try {
          const oRes = await fetch(`${integ.store_url}/wp-json/wc/v3/orders/${orderId}`, { headers: { 'Authorization': auth } })
          const o = oRes.ok ? await readStoreJson(oRes, { provider: 'woocommerce', store: integ.store_url }).catch(() => null) : null
          for (const li of o?.line_items || []) if (li?.taxes?.[0]?.id != null) taxIdByLine.set(String(li.id), li.taxes[0].id)
          shippingLineId = o?.shipping_lines?.[0]?.id ?? null
        } catch {}
      }

      if (hasItems) {
        // WooCommerce expects per-line refund_total and refund_tax keyed by tax id.
        payload.line_items = (lineItems || []).map((li: any) => {
          const taxId = li.taxId ?? taxIdByLine.get(String(li.id)) ?? null
          return {
            id: li.id,
            quantity: Number(li.qty) || 0,
            refund_total: Number(li.total) || 0,
            refund_tax: taxId != null && Number(li.tax) > 0
              ? [{ id: taxId, refund_total: Number(li.tax) || 0 }]
              : undefined,
          }
        })
      }

      if (shippingNum > 0) {
        payload.shipping_lines = [{ id: shippingLineId ?? 0, refund_total: shippingNum }]
      }

      // A second tap (or a retry after a slow response) must not refund twice:
      // WooCommerce has no idempotency key, so refuse when the same amount was
      // refunded on this order in the last two minutes.
      try {
        const rr = await fetch(`${integ.store_url}/wp-json/wc/v3/orders/${orderId}/refunds?per_page=5`, { headers: { 'Authorization': auth } })
        const recent = rr.ok ? await readStoreJson(rr, { provider: 'woocommerce', store: integ.store_url }).catch(() => null) : null
        const dupe = Array.isArray(recent) && recent.some((r: any) => {
          const at = new Date(r?.date_created_gmt ? `${r.date_created_gmt}Z` : r?.date_created || 0).getTime()
          return Math.abs(Math.abs(parseFloat(r?.amount || r?.total || 0)) - Number(refundAmount)) < 0.005 && Date.now() - at < 120000
        })
        if (dupe) return NextResponse.json({ error: `A refund of $${Number(refundAmount).toFixed(2)} was just made on this order. Check the order before refunding again.`, code: 'refund_duplicate' }, { status: 409 })
      } catch {}

      // Quiet: hold the webhook's refund message, and mark the order so the
      // Colvy plugin holds WooCommerce's "Refunded order" email (a refund
      // can't carry order meta itself, so it's its own small update first).
      const wooId = Number(orderId)
      if (notify) await releaseCustomerNotice(db, companyId, wooId, ['refunded'])
      else {
        await holdCustomerNotice(db, companyId, wooId, ['refunded'])
        try {
          await fetch(`${integ.store_url}/wp-json/wc/v3/orders/${orderId}`, {
            method: 'PUT', headers: { 'Authorization': auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ meta_data: [{ key: QUIET_META_KEY, value: quietMetaValue(['refunded']) }] }),
          })
        } catch {}
      }

      const res = await fetch(`${integ.store_url}/wp-json/wc/v3/orders/${orderId}/refunds`, {
        method: 'POST',
        headers: { 'Authorization': auth, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      // A web page back (security plugin, firewall…) isn't a refund we can confirm.
      let refundReadErr = ''
      data = await readStoreJson(res, { provider: 'woocommerce', store: integ.store_url }).catch((e: any) => { refundReadErr = e?.message || 'WooCommerce sent back something Colvy can’t read.'; return {} })
      forgetWooOrders(integ.store_url)
      if (!res.ok || refundReadErr) {
        if (!notify) await releaseCustomerNotice(db, companyId, wooId, ['refunded'])
        return NextResponse.json(
          { error: data?.message || (refundReadErr ? `${refundReadErr} Check the order in WooCommerce before trying again — the refund may or may not have gone through.` : 'WooCommerce rejected the refund') },
          { status: 400 }
        )
      }

      // Keep our copy of the order in step — using WooCommerce's authoritative
      // status (a PARTIAL refund stays "completed" in Woo; only a FULL refund flips
      // to "refunded") and the running refunded total, so the panel shows the right
      // "Partially refunded / Refunded" state instead of a hardcoded guess.
      try {
        const freshRes = await fetch(`${integ.store_url}/wp-json/wc/v3/orders/${orderId}`, {
          headers: { 'Authorization': auth, 'Content-Type': 'application/json' },
        })
        const fresh = await readStoreJson(freshRes, { provider: 'woocommerce', store: integ.store_url }).catch(() => null)
        if (fresh) {
          refreshedStatus = fresh.status || null
          const refundedTotal = (fresh.refunds || []).reduce((s: number, r: any) => s + Math.abs(parseFloat(r.total || 0)), 0)
          const up = await db.from('woocommerce_orders')
            .update({ status: fresh.status, total_refunded: refundedTotal })
            .eq('company_id', companyId).eq('woo_order_id', orderId)
          if (up.error) await db.from('woocommerce_orders').update({ status: fresh.status }).eq('company_id', companyId).eq('woo_order_id', orderId)
        }
      } catch {}
    }

    // Leave a trace in the conversation.
    if (conversationId) {
      try {
        await db.from('conversation_events').insert({
          conversation_id: conversationId, company_id: companyId,
          event_type: 'order_refunded',
          detail: `Refunded $${Number(refundAmount).toFixed(2)} on order #${orderLabel}${notify ? '' : `. ${QUIET_NOTE}`}`,
        })
      } catch {}
    }

    // Tell the customer, using the business's "Refunded" template, over whatever
    // channel reaches them (live chat → SMS → email). This mirrors the
    // WooCommerce order-automation but fires on the explicit staff refund, so the
    // customer is notified immediately instead of relying on (or missing) the
    // store's order.updated webhook. The team-only internal note is posted
    // separately by the inbox and remains the audit record. Best-effort — a
    // delivery failure never affects the refund itself. Unticked "Notify
    // customer" skips it all.
    if (conversationId && notify) {
      try {
        const [{ data: company }, { data: conv }] = await Promise.all([
          db.from('companies').select('name, order_chat_automation').eq('id', companyId).maybeSingle(),
          db.from('conversations').select('id, company_id, contact_id, sms_number, visitor_id, created_at').eq('id', conversationId).maybeSingle(),
        ])
        let contact: any = null
        if (conv?.contact_id) {
          const { data: c } = await db.from('contacts').select('id, name, phone, email, created_at').eq('id', conv.contact_id).maybeSingle()
          contact = c
        }

        const cfg: any = company?.order_chat_automation || {}
        const businessName = company?.name || 'us'
        const template: string = (cfg.messages && cfg.messages.refunded)
          || 'Your order has been refunded. The refund of {amount} has been processed and should appear shortly.'
        const amountStr = `$${Number(refundAmount).toFixed(2)}`
        const body = template
          .replace(/\{business\}/g, businessName)
          .replace(/\{name\}/g, contact?.name || 'there')
          .replace(/\{order\}/g, orderLabel)
          .replace(/\{amount\}/g, amountStr)
          .replace(/\{total\}/g, amountStr)

        // Post the customer-facing line into the thread (NOT internal).
        const { data: refundMsg } = await db.from('messages').insert({
          conversation_id: conversationId, company_id: companyId,
          sender_type: 'agent', sender_name: businessName, content: body,
          message_type: 'text', is_read: true,
          metadata: { auto: true, order_automation: 'refunded', order_id: shop ? shop.externalId : orderId, agent_refund: true },
        }).select('id').maybeSingle()
        await db.from('conversations')
          .update({ last_message: body, last_message_at: new Date().toISOString() })
          .eq('id', conversationId)

        // Reach them off live chat too (SMS → email); the thread message is
        // already written, so those routes skip re-posting it.
        const origin = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
        const d = await deliverAutomatedMessage({
          companyId, conversationId, text: body,
          phone: contact?.phone || await customerNumber(db, conv, contact),
          email: contact?.email || null,
          senderName: businessName,
          subject: `Update on your order #${orderLabel}`,
          preferChannel: 'auto', threadMessageId: refundMsg?.id || null, newCustomerDefault: 'email', sendingHours: true,
          origin, db,
        })
        notice = { channel: d.channel, sent: d.sent, error: d.error || null, deferredUntil: d.deferredUntil || null }
        // How it really went, on the row. In metadata, not delivery_channel:
        // the composers (web and app) read the newest delivery_channel in a
        // thread to choose how the next reply goes out, so relabelling this
        // row would change where replies are sent. `sent_via` is read by
        // nothing but the stamp under the message. Merged into the row's
        // metadata, which other features read.
        const flags = d.deferredUntil ? { deferred_until: d.deferredUntil }
          : !d.sent ? { delivery_failed: true, delivery_error: d.error || null }
          : d.channel === 'sms' || d.channel === 'email' ? { sent_via: d.channel } : null
        if (refundMsg?.id && flags) {
          try {
            const { data: row } = await db.from('messages').select('metadata').eq('id', refundMsg.id).maybeSingle()
            if (row) await db.from('messages').update({ metadata: { ...(row.metadata || {}), ...flags } }).eq('id', refundMsg.id)
          } catch {}
        }

        // A FULL refund flips WooCommerce to "refunded"; if the store's
        // order.updated webhook is wired up, it would send the same template
        // again. Claim the (order, refunded) dedup marker the webhook checks so
        // the customer isn't messaged twice, and keep the thread's status badge
        // in step. Partial refunds leave Woo "completed", so there's nothing to
        // suppress.
        if (String(refreshedStatus).toLowerCase() === 'refunded') {
          try {
            await db.from('order_chat_events')
              .insert({ company_id: companyId, order_id: dedupeOrderId, status: 'refunded', conversation_id: conversationId })
          } catch {}
          try {
            await db.from('conversations').update({ order_status: 'refunded' }).eq('id', conversationId)
          } catch {}
        }
      } catch (e) {
        console.error('[Refund] customer notify failed', e)
        if (!notice) notice = { channel: 'none', sent: false, error: 'The refund message couldn’t be sent.', deferredUntil: null }
      }
    }
    // Quiet refunds still keep the thread's status badge in step.
    if (conversationId && !notify && String(refreshedStatus).toLowerCase() === 'refunded') {
      try { await db.from('conversations').update({ order_status: 'refunded' }).eq('id', conversationId) } catch {}
    }

    await audit(req, db, companyId, 'refund_issued', `${okGuard.actor.name ? `${okGuard.actor.name} refunded` : 'Refunded'} ${refundAmount ? `$${refundAmount}` : 'an amount'} on ${shop ? 'Shopify ' : ''}order #${orderLabel}${okGuard.pinRequired ? ' (PIN checked)' : ''}${reason ? ` — ${String(reason).slice(0, 120)}` : ''}`, { order_id: String(orderId), amount: refundAmount, conversation_id: conversationId || null, by: okGuard.actor.userId })
    // `notified` still repeats the tick box; `notice` is what happened to the message.
    return NextResponse.json({ ok: true, refund: data, amount: refundAmount, notified: notify, notice })
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}
