import { internalHeaders } from '@/lib/internal-call'
// Back-in-stock waitlists ("Notify me when it arrives").
//
// Server-only helpers shared by the /api/waitlist routes, the WooCommerce and
// Shopify product webhooks, the Shopify storefront proxy and the waitlist cron.
// Requires stock_waitlist + companies.waitlist_settings (V321; Shopify ids V342).

import { isWithinSendingHours } from '@/lib/campaign-sender'
import { sendCustomerEmail } from '@/lib/customer-email'
import { backInStockEmailHtml } from '@/lib/booking-email'
import { hidesPoweredBy } from '@/lib/branding'
import { shortenUrl } from '@/lib/short-link'
import { phoneKey } from '@/lib/phone'
import { emailTaken, formConversation } from '@/lib/form-contact'
import { notSaved } from '@/lib/typed-details'
export { requireCompanyAccess } from '@/lib/company-access'

export const DEFAULT_WAITLIST_TEMPLATE =
  'Hi {name}, good news — {item} is back in stock at {business}! {link} Reply STOP to opt out.'

export type WaitlistSettings = { auto_notify: boolean; template: string; timezone: string }

export function resolveWaitlistSettings(raw: any): WaitlistSettings {
  const s = raw || {}
  return {
    auto_notify: s.auto_notify !== false,
    template: String(s.template || '').trim() || DEFAULT_WAITLIST_TEMPLATE,
    timezone: String(s.timezone || '').trim() || 'Australia/Melbourne',
  }
}

export const isMissingTable = (e: any) => /does not exist|schema cache|PGRST205/i.test(String(e?.message || e || ''))

function fillTemplate(tpl: string, v: { name: string; item: string; business: string; link: string }) {
  return tpl
    .replace(/\{name\}/g, v.name)
    .replace(/\{item\}/g, v.item)
    .replace(/\{business\}/g, v.business)
    .replace(/\{link\}/g, v.link)
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/** Did the customer type this entry's details themselves (a store's sign-up form, a chat with the AI), or did the team? */
const typedByThem = (row: any) => !['inbox', 'widget', 'manual'].includes(row.source)

// The customer's most recent conversation, or a new SMS thread, so the
// notification (and any reply) lands in the inbox against the right person.
async function ensureConversation(db: any, companyId: string, row: any, contact: any, phone: string | null): Promise<string | null> {
  return row.conversation_id || formConversation(db, companyId, {
    contact, typed: typedByThem(row), name: contact?.name || row.customer_name, phone, email: row.email, fallback: 'Waitlist',
  })
}

/**
 * The inbox conversation for a waitlist entry, creating what's missing.
 *
 * Website sign-ups arrive with just a name and a mobile/email, so there's no
 * thread to open. This finds their contact (by mobile, then email) or creates
 * one, reuses their latest conversation or starts an SMS/email thread, links
 * the entry to both, and leaves a staff-only note saying what they're waiting
 * for. Nothing is sent to the customer.
 */
export async function openWaitlistConversation(db: any, companyId: string, entryId: string): Promise<{ conversationId?: string; error?: string }> {
  const { data: row } = await db.from('stock_waitlist').select('*').eq('id', entryId).eq('company_id', companyId).maybeSingle()
  if (!row) return { error: 'That waitlist entry no longer exists.' }

  if (row.conversation_id) {
    const { data: cv } = await db.from('conversations').select('id').eq('id', row.conversation_id).eq('company_id', companyId).maybeSingle()
    if (cv?.id) return { conversationId: cv.id }
  }

  // Their contact: the one already linked, else match by mobile, then email.
  let contact: any = null
  if (row.contact_id) {
    const { data } = await db.from('contacts').select('id, name, phone, email').eq('id', row.contact_id).eq('company_id', companyId).maybeSingle()
    contact = data
  }
  if (!contact && row.phone) {
    // Match on the last 9 digits, however the number was saved ("0431 562 737",
    // "+61431562737"…): the indexed phone_norm first, then a digits check.
    const key = phoneKey(row.phone)
    if (key.length >= 8) {
      try {
        const { data } = await db.from('contacts').select('id, name, phone, email').eq('company_id', companyId).eq('phone_norm', key).limit(1)
        contact = data?.[0] || null
      } catch {}
      if (!contact) {
        const { data: cands } = await db.from('contacts').select('id, name, phone, email').eq('company_id', companyId).ilike('phone', `%${key.slice(-3)}`).limit(200)
        contact = (cands || []).find((c: any) => phoneKey(c.phone) === key) || null
      }
    }
    if (!contact) {
      const email = typedByThem(row) && await emailTaken(db, companyId, row.email) ? null : row.email || null
      const base = { company_id: companyId, name: row.customer_name || null, phone: row.phone, email, source: 'waitlist' }
      let { data: created, error } = await db.from('contacts').insert({ ...base, phone_norm: key || null }).select('id, name, phone, email').maybeSingle()
      if (error) ({ data: created } = await db.from('contacts').insert(base).select('id, name, phone, email').maybeSingle())
      contact = created
    }
  }
  if (!contact && row.email) {
    const { data: hit } = await db.from('contacts').select('id, name, phone, email').eq('company_id', companyId).ilike('email', String(row.email).trim()).limit(1)
    contact = hit?.[0] || null
    if (!contact) {
      const { data: created } = await db.from('contacts').insert({ company_id: companyId, name: row.customer_name || null, email: row.email, source: 'waitlist' }).select('id, name, phone, email').maybeSingle()
      contact = created
    }
  }
  if (!contact) return { error: 'This customer has no mobile or email to chat on.' }

  // Fill gaps on the contact only, never overwrite what's saved. What they typed
  // themselves isn't saved on a customer the business already had
  // (lib/typed-details): the note below has it for the team.
  const fill: any = {}
  if (!contact.name && row.customer_name) fill.name = row.customer_name
  if (!typedByThem(row)) {
    if (!contact.email && row.email) fill.email = row.email
    if (!contact.phone && row.phone) fill.phone = row.phone
  }
  const left = notSaved({ ...contact, ...fill }, row)
  if (Object.keys(fill).length) { try { await db.from('contacts').update(fill).eq('id', contact.id) } catch {} }

  const phone = row.phone || contact.phone || null
  const conversationId = await ensureConversation(db, companyId, { ...row, conversation_id: null }, { ...contact, ...fill }, phone)
  if (!conversationId) return { error: 'Could not start a conversation.' }

  // Link the entry. If linking the contact would clash with another open
  // entry for the same person and item, link just the conversation.
  const { error: linkErr } = await db.from('stock_waitlist').update({ contact_id: contact.id, conversation_id: conversationId }).eq('id', row.id)
  if (linkErr) { try { await db.from('stock_waitlist').update({ conversation_id: conversationId }).eq('id', row.id) } catch {} }

  // A staff-only note so the thread says why it exists.
  try {
    const { data: prior } = await db.from('messages').select('id').eq('conversation_id', conversationId).contains('metadata', { waitlist_id: row.id }).limit(1)
    if (!prior?.length) {
      const when = new Date(row.created_at).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })
      await db.from('messages').insert({
        conversation_id: conversationId, company_id: companyId, sender_type: 'system', is_internal: true,
        content: `Waiting for ${row.item_name} — joined the back-in-stock waitlist${row.source === 'website' ? ' on your website' : ''} on ${when}.${left ? ` ${left.text}` : ''}`,
        metadata: { internal: true, waitlist: true, waitlist_id: row.id, waitlist_href: `/admin/waitlists?entry=${row.id}`, item_name: row.item_name, ...left?.metadata },
      })
    }
  } catch {}
  return { conversationId }
}

export type NotifyResult = { sent: number; failed: number; queued: number; skipped: number }

/**
 * Notify everyone waiting on an item.
 *
 * Select rows by explicit ids, by WooCommerce product id(s), by Shopify
 * variant/product ids, or by a free-text item name. `respectHours` is used for AUTOMATIC triggers (a stock update at
 * 11pm queues the texts until the next 9am window); a manual "Notify now" press
 * sends immediately.
 */
export async function notifyWaitlist(db: any, opts: {
  companyId: string
  ids?: string[]
  wooProductIds?: (string | number)[]
  // Shopify: entries for these variants, plus "any option" entries (no
  // variant) for these products.
  shopifyVariantIds?: (string | number)[]
  shopifyProductIds?: (string | number)[]
  // Prexty's online store, the same way (lib/prexty-store).
  prextyVariantIds?: (string | number)[]
  prextyProductIds?: (string | number)[]
  itemName?: string
  respectHours: boolean
}): Promise<NotifyResult> {
  const result: NotifyResult = { sent: 0, failed: 0, queued: 0, skipped: 0 }
  const { companyId } = opts
  const { data: co } = await db.from('companies').select('id, name, slug, waitlist_settings, logo_url, accent_color, plan, trial_ends_at').eq('id', companyId).maybeSingle()
  const settings = resolveWaitlistSettings(co?.waitlist_settings)
  const business = co?.name || 'us'

  const ids = (xs?: (string | number)[]) => (xs || []).map(Number).filter(n => Number.isFinite(n) && n > 0)
  const open = () => db.from('stock_waitlist').select('*').eq('company_id', companyId).in('status', ['waiting', 'queued'])
  let rows: any[] = []
  if (opts.ids?.length || opts.wooProductIds?.length || opts.itemName) {
    let q = open()
    if (opts.ids?.length) q = q.in('id', opts.ids)
    else if (opts.wooProductIds?.length) q = q.in('woo_product_id', ids(opts.wooProductIds))
    else q = q.is('woo_product_id', null).ilike('item_name', opts.itemName)
    const { data, error } = await q.limit(500)
    if (error) return result
    rows = data || []
  } else if (opts.shopifyVariantIds?.length || opts.shopifyProductIds?.length) {
    const vids = ids(opts.shopifyVariantIds), pids = ids(opts.shopifyProductIds)
    const [a, b] = await Promise.all([
      vids.length ? open().in('shopify_variant_id', vids).limit(500) : Promise.resolve({ data: [] }),
      pids.length ? open().is('shopify_variant_id', null).in('shopify_product_id', pids).limit(500) : Promise.resolve({ data: [] }),
    ])
    const seen = new Set<string>()
    for (const r of [...((a as any).data || []), ...((b as any).data || [])]) if (!seen.has(r.id)) { seen.add(r.id); rows.push(r) }
  } else if (opts.prextyVariantIds?.length || opts.prextyProductIds?.length) {
    const vids = ids(opts.prextyVariantIds), pids = ids(opts.prextyProductIds)
    const [a, b] = await Promise.all([
      vids.length ? open().in('prexty_variant_id', vids).limit(500) : Promise.resolve({ data: [] }),
      pids.length ? open().is('prexty_variant_id', null).in('prexty_product_id', pids).limit(500) : Promise.resolve({ data: [] }),
    ])
    const seen = new Set<string>()
    for (const r of [...((a as any).data || []), ...((b as any).data || [])]) if (!seen.has(r.id)) { seen.add(r.id); rows.push(r) }
  } else return result
  if (!rows.length) return result

  // Outside sending hours → hold them until the next window (the cron sends).
  if (opts.respectHours && !isWithinSendingHours(new Date(), settings.timezone)) {
    const waiting = rows.filter((r: any) => r.status === 'waiting').map((r: any) => r.id)
    if (waiting.length) await db.from('stock_waitlist').update({ status: 'queued', queued_at: new Date().toISOString() }).in('id', waiting)
    result.queued = rows.length
    return result
  }

  const origin = (process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com').replace(/\/$/, '')

  for (const row of rows) {
    // Claim the row first so a burst of stock webhooks can't text someone twice.
    const { data: claimed } = await db.from('stock_waitlist')
      .update({ status: 'sending', queued_at: new Date().toISOString() })
      .eq('id', row.id).in('status', ['waiting', 'queued']).select('id')
    if (!claimed?.length) continue

    try {
      let contact: any = null
      if (row.contact_id) {
        const { data } = await db.from('contacts').select('id, name, phone, email, is_blocked, unsubscribed_at').eq('id', row.contact_id).eq('company_id', companyId).maybeSingle()
        contact = data
      }
      // Blocked, or replied STOP after joining the list → don't text them.
      const optedOut = !!contact && (contact.is_blocked || (contact.unsubscribed_at && new Date(contact.unsubscribed_at) > new Date(row.created_at)))
      if (optedOut) {
        await db.from('stock_waitlist').update({ status: 'cancelled', error: 'Customer opted out' }).eq('id', row.id)
        result.skipped++
        continue
      }

      const phone = row.phone || contact?.phone || null
      const email = row.email || contact?.email || null
      if (!phone && !email) {
        await db.from('stock_waitlist').update({ status: 'failed', error: 'No phone or email' }).eq('id', row.id)
        result.failed++
        continue
      }

      const first = String(row.customer_name || contact?.name || '').trim().split(/\s+/)[0] || 'there'
      const conversationId = await ensureConversation(db, companyId, row, contact, phone)
      // The product link goes out as a tracked short link (SMS and email alike).
      let link = row.item_url || ''
      if (link) {
        try {
          const s = await shortenUrl(link, { companyId, conversationId: conversationId || undefined, kind: 'waitlist' })
          const code = s && s !== link ? (s.split('/l/')[1] || '') : ''
          if (code) { link = s; await db.from('short_links').update({ link_type: 'product', contact_id: contact?.id || row.contact_id || null, conversation_id: conversationId || null, channel: 'waitlist' }).eq('code', code) }
        } catch {}
      }
      const text = fillTemplate(settings.template, { name: first, item: row.item_name, business, link })

      let ok = false, via: 'sms' | 'email' = phone ? 'sms' : 'email', err = ''
      if (phone) {
        const res = await fetch(`${origin}/api/telnyx/sms/send`, {
          method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ companyId, conversationId, to: phone, text, senderName: business }),
        })
        const d = await res.json().catch(() => ({}))
        ok = res.ok && d?.ok !== false
        if (!ok) err = d?.error || `SMS failed (${res.status})`
      }
      if (!ok && email) {
        via = 'email'
        const html = backInStockEmailHtml({
          business, logoUrl: co?.logo_url || null, accent: co?.accent_color || null, hideBadge: await hidesPoweredBy(db, companyId, co || undefined).catch(() => false),
          item: row.item_name, image: row.item_image || null, link: link || null, message: link ? text.split(link).join('').replace(/[\s:]+$/, '').trim() : text,
        })
        ok = await sendCustomerEmail(db, co || { id: companyId, name: business }, { to: email, subject: `${row.item_name} is back in stock`, text, html })
        if (!ok) err = err || 'Email failed'
      }

      await db.from('stock_waitlist').update(ok
        ? { status: 'notified', notified_at: new Date().toISOString(), notified_via: via, conversation_id: conversationId, error: null }
        : { status: 'failed', error: err || 'Send failed', conversation_id: conversationId }
      ).eq('id', row.id)
      if (ok) result.sent++; else result.failed++
    } catch (e: any) {
      await db.from('stock_waitlist').update({ status: 'failed', error: String(e?.message || e).slice(0, 300) }).eq('id', row.id)
      result.failed++
    }
  }
  return result
}
