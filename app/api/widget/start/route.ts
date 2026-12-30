import { chatKeyFor, stillInChat } from '@/lib/widget-access'
import { liveConversation } from '@/lib/same-customer'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { checkBurst, callerKey } from '@/lib/rate-limit'
import { clickRefFromVisit } from '@/lib/link-channels'
import { attachListingFromPage } from '@/lib/listings-server'
import { stitchLinkClick } from '@/lib/link-stitch'
import { ilikeExact, exactEmailRow } from '@/lib/phone'
import { planAllows } from '@/lib/plan-gate'
import { checkChatDetails } from '@/lib/chat-details'
import { onlyTypedOn } from '@/lib/typed-details'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

const uuid = (v: any): string | null =>
  (typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) ? v : null

/** A real person starts a handful of chats; a script starts hundreds. */
const STARTS_PER_MINUTE = 5

/**
 * POST /api/widget/start
 *
 * Begins (or resumes) a chat from the public widget: finds or creates the
 * contact, then reuses that customer's existing conversation rather than
 * opening a duplicate.
 *
 * This ran in the browser against `contacts` and `conversations` directly,
 * which is what forced both tables to accept writes from anyone holding the
 * public key. The behaviour here is deliberately identical to what it replaces:
 *
 *   • match an existing contact on email, then on the last 8 phone digits
 *   • never overwrite what's on that contact, and only fill in its email or
 *     mobile when this browser's own chat made it (lib/typed-details)
 *   • reuse the most recent conversation this browser started with them,
 *     reopening it if it was closed (never another channel's thread)
 *   • note the reopen on the timeline so the agent sees why it came back
 */
export async function POST(req: NextRequest) {
  try {
    const b = await req.json()
    const companyId = uuid(b.companyId)
    if (!companyId) {
      return NextResponse.json({ error: 'companyId is required' }, { status: 400 })
    }

    if (!checkBurst(`widget-start:${callerKey(req, companyId)}`, STARTS_PER_MINUTE)) {
      return NextResponse.json(
        { error: 'Too many attempts. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': '60' } },
      )
    }

    const db = admin()
    // Live chat is on the Inbox plans (lib/plan-gate).
    if (!(await planAllows(db, companyId, 'inbox'))) {
      return NextResponse.json({ error: 'Chat isn’t available right now. Please contact the business another way.', chatOff: true }, { status: 403 })
    }

    // The same checks as the widget's form (lib/chat-details), against the
    // business's own required fields: an old copy of the widget, or a script,
    // can't start a chat as name "g", email "g" and phone "+61".
    const { data: co } = await db.from('companies').select('widget_config').eq('id', companyId).maybeSingle()
    const details = checkChatDetails(
      { name: String(b.name ?? ''), email: String(b.email ?? ''), mobile: String(b.phone ?? '') },
      (co as any)?.widget_config?.chat_form_fields,
    )
    if (!details.ok) return NextResponse.json({ error: details.error, field: details.field }, { status: 400 })
    const { name, email, phone } = details
    const smsOptIn = !!b.smsOptIn
    const page = b.page || {}
    const pageHistory = Array.isArray(b.pageHistory) ? b.pageHistory.slice(0, 30) : []

    const last8 = phone ? phone.replace(/\D/g, '').slice(-8) : ''
    // A stable id the widget keeps in the visitor's browser. It is the only
    // thing that identifies someone who gave neither an email nor a phone.
    const visitorKey = String(b.visitorId || '').trim().slice(0, 80) || null

    // ── Contact: find, or create ────────────────────────────────────────────
    let contactId: string | null = null
    let existing: any = null

    if (email) {
      const { data } = await db.from('contacts')
        .select('id, name, email, phone, created_at').eq('company_id', companyId)
        .ilike('email', ilikeExact(email)).limit(10)
      existing = exactEmailRow(data, email)
    }
    if (!existing && last8) {
      // Match on the last 8 digits so 0405… and +61405… are the same person.
      const { data } = await db.from('contacts')
        .select('id, name, email, phone, created_at').eq('company_id', companyId)
        .ilike('phone', `%${last8}%`).limit(20)
      existing = (data || []).find((c: any) =>
        (c.phone || '').replace(/\D/g, '').slice(-8) === last8) || null
    }

    let contactCreated = false
    if (existing) {
      contactId = existing.id
      if (!existing.name && name) await db.from('contacts').update({ name }).eq('id', existing.id)
    } else if (email || phone) {
      const { data: created } = await db.from('contacts').insert({
        company_id: companyId, name, email, phone, source: 'widget',
      }).select('id').maybeSingle()
      contactId = created?.id || null
      contactCreated = !!contactId
    }

    // ── Conversation: reuse, or create ──────────────────────────────────────
    let conv: any = null
    let reopened = false
    let thread: string | null = null   // the conversation the team reads, when it isn't conv (merged)

    // Only a conversation THIS browser started is resumed. Matching on the
    // contact alone let anyone who typed a customer's email (or phone) open that
    // customer's latest thread in any channel, read it, and point its SMS replies
    // at their own number. Otherwise a new chat is opened on the same contact.
    if (contactId && visitorKey) {
      const { data: prior } = await db.from('conversations')
        .select('*').eq('company_id', companyId).eq('contact_id', contactId).eq('visitor_id', visitorKey)
        .order('last_message_at', { ascending: false }).limit(1)
      if (prior?.[0]?.id) {
        const p = prior[0]
        if (existing && !onlyTypedOn(p, existing)) {
          const patch: any = {}
          if (!existing.email && email) patch.email = email
          if (!existing.phone && phone) patch.phone = phone
          if (Object.keys(patch).length) await db.from('contacts').update(patch).eq('id', existing.id)
        }
        // Where the team reads it now, if this chat was merged. The visitor keeps
        // their own chat id and key (lib/widget-access leads on from it), and that
        // conversation keeps its own texting number.
        const live = await liveConversation(db, companyId, p)
        const merged = live.id !== p.id
        thread = live.id
        const update: any = {
          status: 'open',
          is_unread: true,
          ...(merged ? {} : { sms_enabled: !!(phone && smsOptIn) }),
          page_url: page.url || null,
          page_title: page.title || null,
          last_message_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          // On the page right now: replies stay in the live chat. Not while their
          // latest message is a text or an email; writing in the chat does it then.
          ...(await stillInChat(db, live.id) ? { page_seen_at: new Date().toISOString() } : {}),
        }
        if (phone && !merged) update.sms_number = phone
        if (pageHistory.length) update.page_history = pageHistory
        await db.from('conversations').update(update).eq('id', live.id)

        if (['closed', 'resolved'].includes((live.status || '').toLowerCase())) {
          reopened = true
          try {
            await db.from('conversation_events').insert({
              conversation_id: live.id, company_id: companyId,
              event_type: 'status', actor_name: name || 'Customer',
              detail: 'Customer started chatting again — reopened',
            })
          } catch { /* the timeline note is a nicety */ }
        }
        conv = p
      }
    }

    // No contact to match on — the pre-chat form only requires ONE of name,
    // email or phone, so a visitor who types just a name creates no contact at
    // all, and every chat they start opens a brand-new conversation. Two
    // "James Thompson" threads a minute apart, one of them empty.
    //
    // The browser remembers who they are even when they told us nothing, so
    // fall back to that.
    if (!conv && !contactId && visitorKey) {
      const { data: prior } = await db.from('conversations')
        .select('*').eq('company_id', companyId).eq('visitor_id', visitorKey)
        .order('last_message_at', { ascending: false }).limit(1)
      if (prior?.[0]?.id) {
        thread = (await liveConversation(db, companyId, prior[0])).id
        await db.from('conversations').update({
          status: 'open', is_unread: true,
          page_url: page.url || null, page_title: page.title || null,
          last_message_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          ...(await stillInChat(db, thread!) ? { page_seen_at: new Date().toISOString() } : {}),
        }).eq('id', thread)
        conv = prior[0]
      }
    }

    if (!conv) {
      const visitorId = visitorKey || `widget-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const { data: created, error: convErr } = await db.from('conversations').insert({
        company_id: companyId,
        contact_id: contactId,
        channel: 'widget',
        status: 'open',
        subject: name,
        visitor_id: visitorId,
        sms_number: phone,
        sms_enabled: !!(phone && smsOptIn),
        // Only ever the real parent page — inside the iframe the widget's own
        // URL is useless to an agent.
        page_url: page.url || null,
        page_title: page.title || null,
        page_history: pageHistory.length
          ? pageHistory
          : (page.url ? [{ url: page.url, title: page.title || null, ts: new Date().toISOString() }] : []),
        last_message_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        // They're on the page this moment: replies stay in the live chat
        // (the widget's heartbeat keeps this fresh while they're there).
        page_seen_at: new Date().toISOString(),
      }).select('id').maybeSingle()
      if (convErr) {
        console.error('[widget start] conversation insert failed', convErr)
        return NextResponse.json({ error: `Could not start the chat: ${convErr.message}` }, { status: 500 })
      }
      conv = created
    }

    if (!conv?.id) {
      return NextResponse.json({ error: 'Could not start the chat (no conversation was created)' }, { status: 500 })
    }

    // Smart links: if the visitor arrived through a Reel / QR / social link
    // (?clv= on the page, or remembered by widget.js), credit this chat — and a
    // brand-new contact — to that link, and put the contact on the click.
    // Only a click belonging to this company counts (lib/link-stitch.ts).
    const clickRef = clickRefFromVisit({ ref: b.clv, pageUrl: page.url, history: pageHistory })
    if (clickRef) {
      await stitchLinkClick(db, { companyId, clickRef, contactId, conversationId: thread || conv.id, contactIsNew: contactCreated })
    }
    // Marketplace listings: a chat started on a listing's page is about that
    // listing (lib/listings-server.ts). Only this company's listings count.
    await attachListingFromPage(db, { companyId, conversationId: thread || conv.id, pageUrl: page.url, contactId })

    return NextResponse.json({
      ok: true,
      conversationId: conv.id,
      // Proves this browser started the thread (lib/widget-access.ts).
      chatKey: chatKeyFor(conv.id),
      contactId,
      reopened,
    })
  } catch (e: any) {
    console.error('[widget start] failed', e)
    return NextResponse.json({ error: `Could not start the chat: ${e?.message || 'unexpected error'}` }, { status: 500 })
  }
}
