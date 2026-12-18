// "Message customers" for orders picked on the Orders page (server only):
// one message, written once with {name}, {order}… in it, sent to the customer
// of each selected order. An order update, not marketing: it goes the way
// Colvy's own order messages do (lib/channel-fallback deliverAutomatedMessage:
// text or email by the shared channel rule, never a text to anyone who replied
// STOP or didn't opt in, texts held to sending hours), into that customer's
// conversation, with a line in each order's history. A customer with several
// of the selected orders gets one message naming them all.
//
//   planBulkMessage()  who gets it and how, and the message each one reads
//                      (nothing is sent: the preview)
//   sendBulkMessage()  sends it; once per customer per batch, so pressing
//                      Send again (or Retry) never sends anyone a second copy

import { deliverAutomatedMessage } from '@/lib/channel-fallback'
import { resolveChannel, readSmsOptIn, smsConsentFor } from '@/lib/channel-choice-server'
import { statusMeta } from '@/lib/orders'
import { SMS_MAX_CHARS } from '@/lib/sms-segments'

export const MAX_BULK_ORDERS = 200
// An email can say this much; a text carries at most SMS_MAX_CHARS (1,600), so a
// customer whose message comes out longer is emailed, or listed as unreachable.
export const MAX_BULK_TEXT = 5000
export type BulkChannel = 'auto' | 'sms' | 'email'

export type BulkOrder = {
  id: string; order_number: string | null; customer_name: string | null; customer_email: string | null
  customer_phone: string | null; contact_id: string | null; conversation_id: string | null
  total: number | null; currency: string | null; status: string | null; tracking_number: string | null
}

export type BulkGroup = {
  key: string
  orders: BulkOrder[]
  name: string
  phone: string | null
  email: string | null
  contactId: string | null
  conversationId: string | null
  /** What they're waiting on: the lines flagged out of stock on these orders ({items}). */
  items: string[]
}

const ORDER_COLS = 'id, order_number, customer_name, customer_email, customer_phone, contact_id, conversation_id, total, currency, status, tracking_number'
const digits9 = (p: unknown) => String(p ?? '').replace(/\D/g, '').slice(-9)
const money = (n: number) => `$${(Math.round(n * 100) / 100).toFixed(2)}`
const list = (xs: string[]) => xs.length <= 1 ? (xs[0] || '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`

/** One group per customer: the same contact, else the same email, else the same mobile. */
export function groupOrders(orders: BulkOrder[]): BulkGroup[] {
  const groups = new Map<string, BulkGroup>()
  for (const o of orders) {
    const email = String(o.customer_email || '').trim().toLowerCase() || null
    const phone = String(o.customer_phone || '').trim() || null
    const key = o.contact_id ? `c:${o.contact_id}` : email ? `e:${email}` : digits9(phone).length >= 8 ? `p:${digits9(phone)}` : `o:${o.id}`
    const g = groups.get(key)
    if (g) {
      g.orders.push(o)
      g.phone ||= phone; g.email ||= email; g.conversationId ||= o.conversation_id || null; g.contactId ||= o.contact_id || null
      if (!g.name && o.customer_name) g.name = o.customer_name
    } else {
      groups.set(key, { key, orders: [o], name: String(o.customer_name || '').trim(), phone, email, contactId: o.contact_id || null, conversationId: o.conversation_id || null, items: [] })
    }
  }
  return Array.from(groups.values())
}

/**
 * The message as this customer reads it. {name} first name, {full_name},
 * {order} the order number(s) ("#{order}" gives "#1150 and #1164"), {total}
 * what the orders came to, {status} where the first one is, {tracking} its
 * tracking number(s), {items} what's out of stock on them ("2 x Fluval 307
 * and API Stress Coat"; "your items" when nothing is flagged), {business}
 * the business's name.
 */
export function renderBulkText(template: string, g: BulkGroup, businessName: string): string {
  const numbers = g.orders.map(o => String(o.order_number || '').replace(/^#/, '').trim()).filter(Boolean)
  const full = g.name && !/walk-?in/i.test(g.name) ? g.name : ''
  const first = full.split(/\s+/)[0] || 'there'
  const total = g.orders.reduce((s, o) => s + (Number(o.total) || 0), 0)
  const status = statusMeta(String(g.orders[0]?.status || '')).label.toLowerCase()
  const tracking = list(g.orders.map(o => String(o.tracking_number || '').trim()).filter(Boolean))
  return String(template || '')
    .replace(/#\{order\}/g, list(numbers.map(n => `#${n}`)))
    .replace(/\{order\}/g, list(numbers))
    .replace(/\{full_name\}/g, full || first)
    .replace(/\{name\}/g, first)
    .replace(/\{total\}/g, money(total))
    .replace(/\{status\}/g, status)
    .replace(/\{tracking\}/g, tracking)
    .replace(/\{items\}/g, list(g.items || []) || 'your items')
    .replace(/\{business\}/g, businessName)
    .replace(/[ \t]+\n/g, '\n').trim()
}

/**
 * What each order is waiting on, for {items}: its lines flagged out of stock
 * (the Out of Stock List), the ones still open, else all of them (a message
 * sent just after they were resolved, "it's arrived"). "2 x Fluval 307".
 */
async function stockItems(db: any, companyId: string, groups: BulkGroup[]): Promise<void> {
  const ids = groups.flatMap(g => g.orders.map(o => o.id))
  let rows: any[] = []
  try {
    const { data } = await db.from('order_stock_alerts').select('order_id, product_name, quantity, status')
      .eq('company_id', companyId).in('order_id', ids)
    rows = data || []
  } catch { return }
  for (const g of groups) {
    const qty = new Map<string, number>()
    for (const o of g.orders) {
      const mine = rows.filter(r => r.order_id === o.id && String(r.product_name || '').trim())
      const open = mine.filter(r => r.status !== 'resolved')
      for (const r of (open.length ? open : mine)) {
        const name = String(r.product_name).trim()
        qty.set(name, (qty.get(name) || 0) + Math.max(1, Number(r.quantity) || 1))
      }
    }
    // A plain "x": "×" would make the text Unicode, with shorter SMS parts.
    g.items = Array.from(qty, ([name, n]) => n > 1 ? `${n} x ${name}` : name)
  }
}

/** The selected orders of this business, grouped by customer, with what each one's conversation adds. */
async function loadGroups(db: any, companyId: string, orderIds: string[], template = ''): Promise<BulkGroup[]> {
  const ids = Array.from(new Set(orderIds.map(String).filter(Boolean))).slice(0, MAX_BULK_ORDERS)
  if (!ids.length) return []
  const { data } = await db.from('orders').select(ORDER_COLS).eq('company_id', companyId).in('id', ids)
  const groups = groupOrders(((data || []) as BulkOrder[]).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)))
  if (/\{items\}/.test(template)) await stockItems(db, companyId, groups)

  // What an order lacks, from its conversation, as Send tracking does: the
  // thread's number (only if they may be texted on it) and the contact's email.
  for (const g of groups) {
    if ((g.phone && g.email) || !g.conversationId) continue
    try {
      const { data: cv } = await db.from('conversations').select('*').eq('id', g.conversationId).eq('company_id', companyId).maybeSingle()
      if (!cv || (g.contactId && cv.contact_id && cv.contact_id !== g.contactId)) continue
      const ct = cv.contact_id ? (await db.from('contacts').select('*').eq('id', cv.contact_id).eq('company_id', companyId).maybeSingle()).data : null
      g.contactId ||= cv.contact_id || null
      if (!g.email && ct?.email) g.email = String(ct.email).trim().toLowerCase()
      if (!g.phone) {
        const websiteChat = !!cv.visitor_id || ['widget', 'live_chat'].includes(String(cv.channel || '').toLowerCase())
        const noOptIn = websiteChat && !!cv.sms_number && cv.sms_enabled === false
        const n: string | null = !noOptIn ? cv.sms_number || ct?.phone || null : null
        if (n && (await smsConsentFor(db, companyId, n, g.contactId)) === 'ok'
          && (await readSmsOptIn(db, { companyId, conv: cv, contact: ct, phone: n })) !== false) g.phone = n
      }
    } catch { /* nothing from the thread */ }
  }
  return groups
}

async function businessName(db: any, companyId: string): Promise<string> {
  try {
    const { data } = await db.from('companies').select('name').eq('id', companyId).maybeSingle()
    return String(data?.name || '').trim() || 'us'
  } catch { return 'us' }
}

/**
 * How this customer would be reached (the shared channel rule, as the send
 * will apply it), or 'none' and why. The preview shows it; the send skips a
 * 'none' before opening a conversation or writing anything. `text` is their
 * message: one too long for a text goes by email, when they have one.
 */
async function reachFor(db: any, companyId: string, g: BulkGroup, channel: BulkChannel, text: string): Promise<{ channel: 'sms' | 'email' | 'none'; reason: string }> {
  if (!g.phone && !g.email) return { channel: 'none', reason: 'No mobile or email on the order.' }
  const r = await reachBy(db, companyId, g, channel)
  if (r.channel !== 'sms' || text.length <= SMS_MAX_CHARS) return r
  return g.email
    ? { channel: 'email', reason: `Too long for a text (over ${SMS_MAX_CHARS.toLocaleString('en-AU')} characters), so by email.` }
    : { channel: 'none', reason: `Too long for a text (over ${SMS_MAX_CHARS.toLocaleString('en-AU')} characters), and no email to send it to.` }
}

async function reachBy(db: any, companyId: string, g: BulkGroup, channel: BulkChannel): Promise<{ channel: 'sms' | 'email' | 'none'; reason: string }> {
  try {
    const pick = await resolveChannel(db, {
      companyId, conversationId: g.conversationId, contactId: g.contactId, phone: g.phone, email: g.email,
      setting: channel === 'auto' ? null : channel, newCustomerDefault: 'email',
    }, { reachOnly: true })
    const ch = pick.channel === 'sms' && pick.canSms ? 'sms' : pick.channel === 'email' && pick.canEmail ? 'email'
      : pick.canSms ? 'sms' : pick.canEmail ? 'email' : 'none'
    return { channel: ch, reason: ch === 'none' ? (pick.reason || 'They can’t be texted and have no email.') : pick.reason || '' }
  } catch {
    // The rule couldn't be read: the send decides (it checks opt-outs itself).
    return { channel: g.phone ? 'sms' : 'email', reason: '' }
  }
}

export type PlannedRecipient = {
  key: string; name: string; orderIds: string[]; orderNumbers: string[]
  channel: 'sms' | 'email' | 'none'; reason: string; text: string
}

/** Who gets the message, how, and what each one reads. Nothing is sent. */
export async function planBulkMessage(db: any, companyId: string, orderIds: string[], template: string, channel: BulkChannel = 'auto'): Promise<PlannedRecipient[]> {
  const groups = await loadGroups(db, companyId, orderIds, template)
  const biz = await businessName(db, companyId)
  const out: PlannedRecipient[] = []
  for (const g of groups) {
    const base = {
      key: g.key, name: g.name || g.email || g.phone || 'Customer',
      orderIds: g.orders.map(o => o.id), orderNumbers: g.orders.map(o => String(o.order_number || '')),
      text: renderBulkText(template, g, biz),
    }
    out.push({ ...base, ...(await reachFor(db, companyId, g, channel, base.text)) })
  }
  return out
}

export type SentResult = {
  key: string; name: string; orderNumbers: string[]
  status: 'sent' | 'held' | 'failed' | 'skipped' | 'already'
  channel: string | null; error: string | null; heldUntil: string | null
}

/**
 * Sends the message to the customer of each of `orderIds` (one per customer).
 * `batchId` makes it safe to send again: a customer whose conversation already
 * has this batch's message is left alone ("already").
 */
export async function sendBulkMessage(db: any, o: {
  companyId: string; orderIds: string[]; template: string; channel?: BulkChannel
  batchId: string; senderName?: string | null; uid?: string | null; origin: string
}): Promise<SentResult[]> {
  const groups = await loadGroups(db, o.companyId, o.orderIds, o.template)
  const biz = await businessName(db, o.companyId)
  const results: SentResult[] = []

  for (const g of groups) {
    const base = { key: g.key, name: g.name || g.email || g.phone || 'Customer', orderNumbers: g.orders.map(x => String(x.order_number || '')), heldUntil: null }
    const text = renderBulkText(o.template, g, biz)
    // As the preview says: no way to reach them (no mobile or email, or they replied STOP and have no email).
    const reach = await reachFor(db, o.companyId, g, o.channel || 'auto', text)
    if (reach.channel === 'none') { results.push({ ...base, status: 'skipped', channel: null, error: reach.reason }); continue }

    // Their conversation: the order's, else their latest, else a new one for the order.
    let convId = g.conversationId
    if (!convId && g.contactId) {
      try {
        const { data } = await db.from('conversations').select('id').eq('company_id', o.companyId).eq('contact_id', g.contactId)
          .order('last_message_at', { ascending: false }).limit(1)
        convId = data?.[0]?.id || null
      } catch {}
    }
    if (!convId) {
      try {
        const { data: cv } = await db.from('conversations').insert({
          company_id: o.companyId, contact_id: g.contactId, status: 'open',
          channel: g.phone ? 'sms' : 'email', sms_number: g.phone, subject: `Order ${g.orders[0]?.order_number || ''}`.trim(),
          last_message: text.slice(0, 200), last_message_at: new Date().toISOString(),
        }).select('id').maybeSingle()
        convId = cv?.id || null
      } catch {}
    }
    if (!convId) { results.push({ ...base, status: 'failed', channel: null, error: 'Couldn’t open a conversation to send on.' }); continue }
    const unlinked = g.orders.filter(x => !x.conversation_id).map(x => x.id)
    if (unlinked.length) { try { await db.from('orders').update({ conversation_id: convId }).in('id', unlinked) } catch {} }

    // Sent (or held for the morning) already in this batch: Send pressed twice,
    // or a retry. One that failed is tried again, and its row in the thread is
    // brought up to date rather than written a second time.
    let failedRowId: string | null = null
    try {
      const { data: prior } = await db.from('messages').select('id, metadata').eq('conversation_id', convId).eq('metadata->>bulk_batch', o.batchId).limit(5)
      if ((prior || []).some((m: any) => !m?.metadata?.delivery_failed)) { results.push({ ...base, status: 'already', channel: null, error: null }); continue }
      failedRowId = prior?.[0]?.id || null
    } catch {}

    const sent = await deliverAutomatedMessage({
      companyId: o.companyId, conversationId: convId, text, phone: g.phone, email: g.email,
      senderName: o.senderName || 'Team', subject: g.orders.length > 1 ? `About your orders` : `About your order ${g.orders[0]?.order_number || ''}`.trim(),
      origin: o.origin, preferChannel: 'auto',
      // Too long for a text: by email (reachFor only lets this through when they have one).
      channelSetting: text.length > SMS_MAX_CHARS ? 'email' : o.channel && o.channel !== 'auto' ? o.channel : null,
      newCustomerDefault: 'email', sendingHours: true, db,
    }).catch((e: any) => ({ onLiveChat: false, channel: 'none' as const, sent: false, error: e?.message || 'It didn’t send.' }))
    const held = !sent.sent && !!(sent as any).deferredUntil
    const failed = !sent.sent && !held
    // A text held for the morning goes to the thread's number (lib/scheduled-send),
    // so a thread without one takes the order's, as order updates do (lib/order-automation).
    if (held && g.phone) {
      try { await db.from('conversations').update({ sms_number: g.phone }).eq('id', convId).is('sms_number', null) } catch {}
    }

    // Into their conversation (the send itself skips writing it), and each order's history.
    try {
      const row = {
        sender_name: o.senderName || 'Team', content: text,
        delivery_channel: sent.channel === 'email' ? 'email' : sent.channel === 'sms' ? 'sms' : 'chat',
        metadata: {
          bulk_batch: o.batchId, order_ids: g.orders.map(x => x.id),
          ...(held ? { deferred_until: (sent as any).deferredUntil } : {}),
          ...(failed ? { delivery_failed: true, delivery_error: sent.error || null } : {}),
        },
      }
      if (failedRowId) await db.from('messages').update(row).eq('id', failedRowId)
      else await db.from('messages').insert({ conversation_id: convId, company_id: o.companyId, sender_type: 'agent', message_type: 'text', is_read: true, ...row })
      await db.from('conversations').update({ last_message: text.slice(0, 200), last_message_at: new Date().toISOString() }).eq('id', convId)
    } catch {}
    const how = sent.channel === 'email' ? 'by email' : sent.channel === 'sms' ? 'by text' : sent.channel === 'live_chat' ? 'in the website chat' : ''
    const detail = failed ? `Message not sent to the customer${sent.error ? ` · ${sent.error}` : ''}`
      : held ? 'Message to the customer held until sending hours (9am–8pm)' : `Message sent to the customer ${how}`.trim()
    try {
      await db.from('order_events').insert(g.orders.map(x => ({
        order_id: x.id, company_id: o.companyId, type: 'message_sent', actor_id: o.uid || null, actor_name: o.senderName || null,
        detail: `${detail}: “${text.length > 80 ? `${text.slice(0, 77)}…` : text}”`,
      })))
    } catch {}

    results.push({
      ...base, status: failed ? 'failed' : held ? 'held' : 'sent', channel: sent.channel,
      error: failed ? (sent.error || 'It didn’t send.') : null, heldUntil: held ? (sent as any).deferredUntil : null,
    })
  }
  return results
}
