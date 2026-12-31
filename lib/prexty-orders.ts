// Prexty online store orders (server only): event "online_order" on the
// business's Prexty webhook (app/api/webhooks/prexty), sent by Prexty each time
// an order is paid (or placed to pay in store, by bank transfer or on
// account), dispatched or collected, cancelled or refunded, or gets tracking.
// Treated like a WooCommerce or Shopify order:
//
//   1. the Orders board (orders + order_items, sales_channel 'prexty'), with
//      Slack / webhook / Zapier events, like lib/shopify-orders;
//   2. the customer's abandoned carts are marked bought (lib/abandoned-carts);
//   3. the shared order automation (lib/order-automation): the customer and
//      their conversation, the order's line in it, one alert for the team, and
//      the Order Automation message for the status (thank you, dispatched or
//      collected, cancelled, refunded), with its throttles and opt-outs, and
//      the step messages for `stage` (ready for collection, delivered).
//
// Prexty's statuses arrive already in WooCommerce's words (processing,
// on-hold, completed, cancelled, failed, refunded); `prexty` carries Prexty's
// own, and `fulfilment` whether it's delivered or collected.
//
// Refunds: Prexty sends the order again for each refund, a part refund too,
// with `refunded_total` (what has come back so far) and `refunds` (each one,
// `exchange` for items swapped at a till). The board keeps them (the panels'
// "Partially refunded"); each new part refund or exchange goes in the order's
// history and as a note in the customer's conversation. The customer isn't
// messaged for a part refund, as for WooCommerce and Shopify (Prexty can email
// them itself); a full refund is the "refunded" status and its message.
//
// `board` is the order's row on Prexty's own Online Orders page (where it goes
// out from, what to pack, the next step), kept for Colvy's (lib/order-work).
// `quiet`: only that row changed (or Prexty is sending its orders again): the
// board is brought up to date and no customer hears anything.

import { recoverAbandonedCarts } from '@/lib/abandoned-carts'
import { runOrderAutomation, type NormalOrder, type OrderStatusWord } from '@/lib/order-automation'
import { insertResilient, updateResilient, loadLocations, matchOutletId, orderEvent, phoneNorm } from '@/lib/orders-sync'
import { prextyLineExtras } from '@/lib/prexty-lines'
import { statusMeta } from '@/lib/orders'
import { cleanBoard, boardToKeep, statusForStage, type WorkBoard } from '@/lib/order-work'
import { outletRouting, locationForOutlet } from '@/lib/prexty-outlets'
import { emitIntegrationEvent } from '@/lib/integration-events'

const WORDS: OrderStatusWord[] = ['pending', 'processing', 'on-hold', 'completed', 'cancelled', 'refunded', 'failed']
const str = (v: any, n = 200) => (v == null ? '' : String(v)).trim().slice(0, n)
const num = (v: any): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100)
const httpUrl = (v: any): string | null => { const s = str(v, 600); return /^https?:\/\//i.test(s) ? s : null }
const posId = (v: any): string => { const s = str(v, 40); return /^\d+$/.test(s) && Number(s) > 0 ? s : '' }

/** Prexty's order as the shared automation reads it, or null when it isn't one. */
export function toNormalOrder(body: any): NormalOrder | null {
  const externalId = posId(body?.id)
  const status = str(body?.status, 20).toLowerCase() as OrderStatusWord
  if (!externalId || !WORDS.includes(status)) return null
  const c = body?.customer && typeof body.customer === 'object' ? body.customer : {}
  const a = body?.address && typeof body.address === 'object' ? body.address : null
  const tracking = str(body?.tracking, 255)
  return {
    channel: 'prexty',
    externalId,
    number: str(body?.number, 40) || externalId,
    status,
    total: num(body?.total) ?? 0,
    currency: str(body?.currency, 3).toUpperCase() || 'AUD',
    refundedTotal: num(body?.refunded_total),
    email: str(c.email, 190).toLowerCase() || null,
    phone: str(c.mobile ?? c.phone, 40) || null,
    firstName: str(c.first_name, 80),
    lastName: str(c.last_name, 80),
    address: a && (a.address_1 || a.city) ? { address_1: str(a.address_1), address_2: str(a.address_2), city: str(a.city, 120), state: str(a.state, 120), postcode: str(a.postcode, 30), country: str(a.country, 120) } : null,
    isPos: false,
    shippingMethod: str(body?.shipping_method, 120) || (body?.fulfilment === 'collection' ? 'Click & Collect' : 'Delivery'),
    createdAt: str(body?.created_at, 40) || null,
    // Prexty's step (ready for collection, out for delivery, delivered,
    // collected) for the step messages, and the store it's collected from.
    stage: (['ready_for_collection', 'out_for_delivery', 'delivered', 'collected'] as const).find(k => k === str(body?.stage, 30)) || null,
    storeName: body?.fulfilment === 'collection' ? (str(body?.collection_outlet, 120) || null) : null,
    // A tracking link the team typed in Prexty goes out with "dispatched".
    tracking: tracking ? [{ carrier: null, number: httpUrl(tracking) ? null : tracking, url: httpUrl(tracking.match(/https?:\/\/\S+/)?.[0]) }] : null,
  }
}

// The Orders board's status for it (lib/orders): staff move it on in Colvy
// until Prexty reaches an end (dispatched or collected, cancelled, refunded).
export function boardStatus(n: NormalOrder, body: any): string {
  if (n.status === 'cancelled' || n.status === 'failed') return 'cancelled'
  if (n.status === 'refunded') return 'refunded'
  if (n.status === 'completed') return 'shipped'
  if (n.status === 'on-hold') return 'on_hold'
  return body?.fulfilment === 'collection' ? 'click_and_collect' : 'awaiting_shipment'
}

const payment = (n: NormalOrder, body: any): string =>
  n.status === 'refunded' ? 'refunded'
    : n.status === 'failed' ? 'failed'
    : Number(body?.prexty?.payment_state) === 2 || body?.paid_at ? 'paid'
    : 'pending'

export type PrextyRefund = { key: string; at: string | null; amount: number; exchange: boolean; till: boolean; items: { name: string; qty: number }[] }

/** Each refund Prexty sent with the order (its refund log), oldest first. */
export function refundsOf(body: any): PrextyRefund[] {
  return (Array.isArray(body?.refunds) ? body.refunds : []).slice(-50).map((r: any) => ({
    key: str(r?.key, 60),
    at: str(r?.at, 40) || null,
    amount: Math.abs(num(r?.amount) ?? 0),
    exchange: !!r?.exchange,
    till: !!r?.till,
    items: (Array.isArray(r?.items) ? r.items : []).slice(0, 30).map((i: any) => ({ name: str(i?.name, 120) || 'Item', qty: Number(i?.qty) || 0 })),
  })).filter((r: PrextyRefund) => r.key)
}

export const money2 = (n: number) => `$${(Number(n) || 0).toFixed(2)}`
export const itemList = (r: PrextyRefund) => r.items.map(i => `${i.name} ×${Number.isInteger(i.qty) ? i.qty : Number(i.qty.toFixed(3))}`).join(', ')

/** The thread note for a part refund or a till exchange: an online order's, or (inStore) a register sale's. */
export function refundNote(n: Pick<NormalOrder, 'number' | 'total'>, r: PrextyRefund, refundedSoFar: number, opts: { inStore?: boolean } = {}): string {
  const items = itemList(r)
  const what = opts.inStore ? `In-store sale ${n.number}` : `Order #${n.number}`
  if (r.exchange) return `🔄 ${what}: ${items || money2(r.amount)} exchanged ${opts.inStore ? 'at the register' : 'in store'}${items ? ` (${money2(r.amount)})` : ''}.`
  return `↩️ ${what}: ${money2(r.amount)} refunded ${opts.inStore ? 'at the register' : 'in Prexty'}${items ? ` (${items})` : ''}. ${money2(refundedSoFar)} of ${money2(n.total)} refunded so far.`
}

/** Prexty's row for the order, each outlet matched to its Colvy location, and the location it goes out from. */
async function readBoard(db: any, companyId: string, body: any): Promise<{ board: WorkBoard | null; home: string | null; was: (name: any) => string | null }> {
  const board = cleanBoard(body?.board)
  const none = { board, home: null, was: () => null }
  if (!board?.outlets.length) return none
  try {
    const { locations, map } = await outletRouting(db, companyId)
    for (const o of board.outlets) o.loc = locationForOutlet(o.name, locations, map)
    const main = board.outlets.find(o => !o.bring) || board.outlets[0]
    return { board, home: main.loc, was: name => locationForOutlet(name, locations, map) }
  } catch { return none }
}

/** Did the team put it on hold in Colvy (its history says so), rather than it having waited for its payment? */
async function heldByTeam(db: any, orderId: string): Promise<boolean> {
  try {
    const { data } = await db.from('order_events').select('detail').eq('order_id', orderId).limit(500)
    return (data || []).some((e: any) => /\bon hold\b/i.test(String(e?.detail || '')))
  } catch { return true }
}

/** Insert or refresh the order on the Orders board. Returns the orders.id. */
export async function upsertPrextyOrder(db: any, companyId: string, n: NormalOrder, body: any): Promise<string | null> {
  const items: any[] = (Array.isArray(body?.items) ? body.items : []).slice(0, 200)
  const name = `${n.firstName} ${n.lastName}`.trim() || n.email || 'Customer'
  let contactId: string | null = null
  try {
    if (n.email) {
      const { data } = await db.from('contacts').select('id').eq('company_id', companyId).eq('email', n.email).limit(1)
      contactId = data?.[0]?.id || null
    }
    const pn = phoneNorm(n.phone)
    if (!contactId && pn) {
      const { data } = await db.from('contacts').select('id').eq('company_id', companyId).eq('phone_norm', pn).limit(1)
      contactId = data?.[0]?.id || null
    }
  } catch {}

  const src: any = {
    company_id: companyId,
    ...(contactId ? { contact_id: contactId } : {}),
    external_order_id: n.externalId,
    order_number: n.number,
    sales_channel: 'prexty',
    payment_status: payment(n, body),
    shipping_method: n.shippingMethod || null,
    primary_sku: str(items[0]?.sku, 80) || null,
    subtotal: num(body?.subtotal),
    shipping_total: num(body?.shipping_total),
    tax_total: num(body?.tax),
    discount_total: num(body?.discount),
    total: n.total,
    currency: n.currency,
    item_count: items.reduce((s, it) => s + (Number(it?.qty) || 0), 0),
    customer_name: name,
    customer_email: n.email,
    customer_phone: n.phone,
    customer_phone_norm: phoneNorm(n.phone),
    customer_note: str(body?.note, 1000) || null,
    shipping_address: n.address ? { first_name: n.firstName, last_name: n.lastName, ...n.address, phone: n.phone || '', ...(n.email ? { email: n.email } : {}) } : null,
    order_date: n.createdAt,
    updated_at: new Date().toISOString(),
  }
  const { board, home, was } = await readBoard(db, companyId, body)
  const stage = str(body?.prexty?.stage, 40) || null
  const st = boardStatus(n, body)
  const over = ['shipped', 'cancelled', 'refunded'].includes(st) && stage !== 'dispatched'
  const meta: { prexty: Record<string, any> } = {
    prexty: {
      order_url: httpUrl(body?.order_url), admin_url: httpUrl(body?.admin_url),
      refunded: num(body?.refunded_total) || 0, ready: !!body?.prexty?.ready,
      collection_outlet: str(body?.collection_outlet, 120) || null,
      // Each refund (part refunds too), so a new one is told apart from one already noted.
      refunds: refundsOf(body).map(r => ({ key: r.key, at: r.at, amount: r.amount, exchange: r.exchange })),
      // Prexty's stage and the ones it can move to next ("Mark completed" shows
      // when "completed" is one); null from a Prexty that doesn't send them.
      stage,
      next_stages: Array.isArray(body?.prexty?.next_stages) ? body.prexty.next_stages.map((s: any) => str(s, 40)).filter(Boolean).slice(0, 8) : null,
      // The row of Prexty's own orders page, and the outlet Colvy gave the order from it.
      board: boardToKeep(board, over),
      auto_outlet: home,
      packed_by: null,
    },
  }

  const { data: prev } = await db.from('orders').select('id, status, shipped_at, metadata, tracking_number, store_location_id')
    .eq('company_id', companyId).eq('sales_channel', 'prexty').eq('external_order_id', n.externalId).maybeSingle()
  let orderId: string
  if (prev?.id) {
    const before = prev.metadata?.prexty || {}
    // Started from Colvy: Prexty can't name who is packing it, so Colvy's own note of it stays.
    if (stage === 'processing' && !board?.packer) meta.prexty.packed_by = before.packed_by || null
    const patch: any = { ...src, metadata: { ...(prev.metadata || {}), ...meta } }
    // The outlet follows Prexty (another store can take an order on there), until the team picks one here.
    const auto = before.auto_outlet || (before.collection_outlet ? was(before.collection_outlet) : null)
    if (home && prev.store_location_id !== home && (!prev.store_location_id || prev.store_location_id === auto)) patch.store_location_id = home
    const tracking = str(body?.tracking, 255)
    if (tracking && !prev.tracking_number) patch.tracking_number = tracking
    // Prexty's ends win; before that the team moves it on in Colvy.
    if (['cancelled', 'refunded'].includes(st) && prev.status !== st) patch.status = st
    else if (st === 'shipped' && !['shipped', 'delivered', 'cancelled', 'refunded'].includes(prev.status)) {
      patch.status = 'shipped'; patch.fulfilment_status = 'fulfilled'; patch.flagged = false
      if (!prev.shipped_at) patch.shipped_at = new Date().toISOString()
    } else {
      // Paid at last: no longer on hold, unless it's the team that holds it.
      const now = prev.status === 'on_hold' && st !== 'on_hold' && stage && stage !== 'pending_payment' && !(await heldByTeam(db, prev.id)) ? st : prev.status
      const next = statusForStage(stage, now) || now
      if (next !== prev.status) patch.status = next
    }
    await updateResilient(db, 'orders', patch, prev.id)
    orderId = prev.id
    if (patch.status && ['shipped', 'cancelled', 'refunded'].includes(patch.status) && patch.status !== prev.status) {
      const label = statusMeta(patch.status).label
      emitIntegrationEvent(companyId, 'order.status_changed', {
        ...orderEvent(src, orderId, `Order #${src.order_number} is now ${label}`, { 'Old status': statusMeta(prev.status).label, 'New status': label }),
        dedupeKey: `order.status:${orderId}:${patch.status}`,
      }, { db })
    }
  } else {
    let outletId: string | null = home
    if (!outletId && st === 'click_and_collect') outletId = matchOutletId(await loadLocations(db, companyId), body?.collection_outlet || n.shippingMethod)
    const ins = await insertResilient(db, 'orders', [{
      ...src, status: statusForStage(stage, st) || st,
      ...(outletId ? { store_location_id: outletId } : {}),
      fulfilment_status: st === 'shipped' ? 'fulfilled' : 'unfulfilled',
      flagged: false,
      ...(st === 'shipped' ? { shipped_at: new Date().toISOString() } : {}),
      ...(str(body?.tracking, 255) ? { tracking_number: str(body?.tracking, 255) } : {}),
      metadata: meta,
    }], 'id')
    if (!ins[0]?.id) return null
    orderId = ins[0].id
    try { await insertResilient(db, 'order_events', [{ order_id: orderId, company_id: companyId, type: 'created', detail: 'Order from the Prexty online store', actor_name: 'Prexty' }]) } catch {}
    // Sent again later, or first heard of long after: not news for the team's other tools.
    if (!body?.quiet || Date.now() - (Date.parse(n.createdAt || '') || 0) < 24 * 60 * 60 * 1000) emitIntegrationEvent(companyId, 'order.created', {
      ...orderEvent(src, orderId, `New order #${src.order_number}${src.total ? ` · $${Number(src.total).toFixed(2)}` : ''} · ${src.customer_name}`, { Status: statusMeta(st).label },
        items.map(it => ({ name: it?.name, sku: it?.sku, quantity: it?.qty, total: it?.total }))),
      dedupeKey: `order.created:${orderId}`,
    }, { db })
  }

  try {
    await db.from('order_items').delete().eq('order_id', orderId)
    const rows = items.map(it => {
      const qty = Number(it?.qty) || 1
      return {
        order_id: orderId, company_id: companyId,
        product_id: posId(it?.product_id) || null,
        product_name: str(it?.name) || 'Item', sku: str(it?.sku, 80) || null,
        quantity: qty, unit_price: num(it?.price), total_price: num(it?.total),
        image_url: httpUrl(it?.image),
        // Options and unit (shown as the line's variation), price before a reduction, a bundle's parts.
        metadata: { prexty_variant_id: posId(it?.variant_id) || null, ...prextyLineExtras(it) },
      }
    })
    if (rows.length) await insertResilient(db, 'order_items', rows)
  } catch {}
  return orderId
}

/** event "online_order": the board, carts, and the order automation (the board alone when `quiet`). */
export async function prextyOnlineOrder(db: any, companyId: string, body: any) {
  const n = toNormalOrder(body)
  if (!n) return { ok: true, handled: false, reason: 'Not an order Colvy can read (no id or status)' }

  // The refunds Colvy already knows of, before the board takes the new ones.
  let knownRefunds: Set<string> | null = null
  // When it was placed: Prexty's time, but never later than when Colvy first
  // heard of it (a store's local time can come marked as UTC, hours ahead).
  let placed = Math.min(Date.parse(n.createdAt || '') || Infinity, Date.now())
  try {
    const { data: prev } = await db.from('orders').select('metadata, created_at')
      .eq('company_id', companyId).eq('sales_channel', 'prexty').eq('external_order_id', n.externalId).maybeSingle()
    knownRefunds = new Set(((prev?.metadata?.prexty?.refunds || []) as any[]).map(r => String(r?.key || '')).filter(Boolean))
    placed = Math.min(placed, Date.parse(prev?.created_at || '') || Infinity)
  } catch {}

  let orderId: string | null = null
  try { orderId = await upsertPrextyOrder(db, companyId, n, body) } catch (e: any) { console.error('[prexty order] board', e?.message || e) }

  const quiet = body?.quiet === true || body?.quiet === 1

  // They bought: their abandoned carts are done.
  if (!quiet && !['cancelled', 'failed', 'refunded'].includes(n.status)) {
    try {
      await recoverAbandonedCarts(db, companyId, {
        id: n.externalId, number: n.number, total: n.total.toFixed(2),
        status: n.status === 'on-hold' ? 'on-hold' : n.status === 'completed' ? 'completed' : 'processing',
        placed_at: new Date(placed).toISOString(),
        billing: { email: n.email, phone: n.phone },
      })
    } catch (e: any) { console.error('[prexty order] cart recovery', e?.message || e) }
  }

  if (!quiet) await runOrderAutomation(db, companyId, n, {
    priorConversationId: async (d, cid, o) => {
      const { data } = await d.from('orders').select('conversation_id').eq('company_id', cid).eq('sales_channel', 'prexty').eq('external_order_id', o.externalId).maybeSingle()
      return data?.conversation_id || null
    },
    // Prexty sends the order as it is now, so a cancelled status is real.
    persist: async (d, cid, o, r) => {
      const patch: any = { conversation_id: r.conversationId, attribution: r.attribution, attributed_at: r.attribution ? new Date().toISOString() : null }
      if (r.contactId) patch.contact_id = r.contactId
      await d.from('orders').update(patch).eq('company_id', cid).eq('sales_channel', 'prexty').eq('external_order_id', o.externalId)
    },
  })

  if (orderId && knownRefunds) {
    try { await noteNewRefunds(db, companyId, n, body, orderId, knownRefunds) } catch (e: any) { console.error('[prexty order] refunds', e?.message || e) }
  }
  return { ok: true, handled: true, order: orderId, status: n.status, ...(quiet ? { quiet: true } : {}) }
}

// A refund Colvy first hears of long after it was made (an order it had never
// seen) goes in the history, without a note in the conversation.
const NOTE_WITHIN_MS = 3 * 24 * 60 * 60 * 1000

/**
 * New refunds on the order: each in the order's history, and a note in the
 * customer's conversation for a part refund or an exchange (a full refund is
 * the "refunded" status: its line and message say it). Once per refund.
 */
async function noteNewRefunds(db: any, companyId: string, n: NormalOrder, body: any, orderId: string, known: Set<string>) {
  const all = refundsOf(body)
  const fresh = all.filter(r => !known.has(r.key))
  if (!fresh.length) return
  const { data: row } = await db.from('orders').select('conversation_id').eq('id', orderId).maybeSingle()
  const convId: string | null = row?.conversation_id || null
  let soFar = all.filter(r => !r.exchange && !fresh.includes(r)).reduce((s, r) => s + r.amount, 0)
  for (const r of fresh) {
    if (!r.exchange) soFar += r.amount
    const text = refundNote(n, r, soFar)
    try {
      await db.from('order_events').insert({
        order_id: orderId, company_id: companyId, type: r.exchange ? 'exchanged' : 'refunded', actor_name: 'Prexty',
        detail: r.exchange ? `Exchanged in store · ${itemList(r) || money2(r.amount)}` : `Refunded ${money2(r.amount)} in Prexty${itemList(r) ? ` · ${itemList(r)}` : ''} · ${r.key}`,
      })
    } catch {}
    const at = Date.parse(r.at || '')
    const recent = !Number.isFinite(at) || Date.now() - at < NOTE_WITHIN_MS
    const fullRefund = n.status === 'refunded' && !r.exchange
    if (!convId || !recent || fullRefund) continue
    try {
      const { data: dup } = await db.from('messages').select('id').eq('conversation_id', convId).eq('metadata->>prexty_refund', r.key).limit(1)
      if (dup?.length) continue
      await db.from('messages').insert({
        conversation_id: convId, company_id: companyId, sender_type: 'system', content: text, is_read: true,
        metadata: { prexty_refund: r.key, order_id: n.externalId, amount: r.amount, exchange: r.exchange },
      })
    } catch {}
  }
}
