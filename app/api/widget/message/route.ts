import { visitorConversation, WIDGET_CHANNELS } from '@/lib/widget-access'
import { attachListingFromPage } from '@/lib/listings-server'
import { internalHeaders } from '@/lib/internal-call'
import { NextRequest, NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { checkBurst, callerKey } from '@/lib/rate-limit'
import { notifyCompany, pushInboundMessage } from '@/lib/notify'
import { logEnquiryReopened } from '@/lib/conversation-timeline'
import { emitInboundEvent } from '@/lib/integration-hooks'
import { scheduleMessageThumbs } from '@/lib/image-thumb'
import { protectInbound } from '@/lib/conversation-protection'

export const dynamic = 'force-dynamic'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

const uuid = (v: any): string | null =>
  (typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) ? v : null

const MAX_LENGTH = 4000
/** A person types a handful of messages a minute; a script types hundreds. */
const MESSAGES_PER_MINUTE = 12

/**
 * POST /api/widget/message
 *
 * A visitor sending a message from the public chat widget.
 *
 * This used to be an INSERT straight from the browser using the anon key, which
 * meant three things:
 *   • the messages table had to be writable by anyone, so it couldn't be locked
 *   • anyone could post into any conversation, in any company, by id
 *   • there was no limit, so a script could flood an inbox
 *
 * Running it here lets the server check that the conversation genuinely belongs
 * to the company, cap the rate, bound the length, and keep the table itself
 * closed to direct writes.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const companyId = uuid(body.companyId)
    const conversationId = uuid(body.conversationId)
    const content = typeof body.content === 'string' ? body.content.trim() : ''
    // Files the widget uploaded: objects with a web address. The inbox links and
    // shows them, so nothing else (a javascript: link, a bare string) is kept.
    const attachments = (Array.isArray(body.attachments) ? body.attachments : [])
      .filter((a: any) => a && typeof a === 'object' && !Array.isArray(a) && typeof a.url === 'string' && /^https:\/\//i.test(a.url) && a.url.length <= 2000)
      .slice(0, 10)
    // A visitor may only post as themselves or as a system event (e.g. "started
    // a chat"). Anything else — notably 'agent' — is refused, so nobody can
    // impersonate staff in a customer's thread.
    const requested = typeof body.senderType === 'string' ? body.senderType : 'visitor'
    const senderType = requested === 'system' ? 'system' : 'visitor'

    if (!companyId || !conversationId) {
      return NextResponse.json({ error: 'companyId and conversationId are required' }, { status: 400 })
    }
    if (!content && attachments.length === 0) {
      return NextResponse.json({ error: 'Message is empty' }, { status: 400 })
    }
    if (content.length > MAX_LENGTH) {
      return NextResponse.json({ error: 'Message is too long' }, { status: 413 })
    }

    // Rate limit per visitor per conversation.
    if (!checkBurst(`widget:${callerKey(req, conversationId)}`, MESSAGES_PER_MINUTE)) {
      return NextResponse.json(
        { error: 'You are sending messages very quickly. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': '30' } },
      )
    }

    const db = admin()

    // The conversation must exist AND belong to the company being claimed —
    // otherwise a caller could post into another business's inbox by guessing.
    // …and be the thread this visitor started (lib/widget-access.ts).
    const conv = await visitorConversation(req, db, companyId, conversationId)
    if (!conv) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    // Where the team reads it: this chat, or the conversation it was merged into.
    const threadId = conv.id
    // Anything written to the merged chat before this led here.
    if (conv.merged_from) await db.from('messages').update({ conversation_id: threadId }).eq('conversation_id', conv.merged_from)

    // A visitor messaging a closed enquiry from the live-chat widget reopens it
    // — log that before we flip the status below, so the reopen shows on the
    // timeline the same way an SMS/email/social reopen does. Not for the
    // "started a chat" system event, which isn't a customer message.
    if (senderType === 'visitor') {
      await logEnquiryReopened(db, {
        conversationId: threadId, companyId, prevStatus: conv.status,
        actorName: (body.senderName || '').toString().slice(0, 120) || null,
        via: 'live chat message',
      })
    }

    // Marketplace listings: an ongoing chat, now written from a listing's page,
    // is about that listing (a no-op for any other page).
    if (senderType === 'visitor') await attachListingFromPage(db, { companyId, conversationId: threadId, pageUrl: conv.page_url })

    const { data: message, error } = await db.from('messages').insert({
      conversation_id: threadId,
      company_id: companyId,
      sender_type: senderType,
      sender_name: (body.senderName || '').toString().slice(0, 120) || null,
      sender_email: (body.senderEmail || '').toString().slice(0, 200) || null,
      content,
      attachments,
      reply_to: uuid(body.replyTo),
      ...(senderType === 'system' ? { metadata: { for_chat: true } } : {}),
    }).select().maybeSingle()

    if (error) {
      console.error('[widget message] insert failed', error)
      return NextResponse.json({ error: 'Message could not be sent' }, { status: 500 })
    }
    // Small copies of uploaded photos for the inbox tiles (after the response).
    // Visitor-supplied URLs, so only files on our own storage are fetched.
    scheduleMessageThumbs(db, message?.id, attachments, { prefixes: [`/chat-attachments/${companyId}/${conversationId}/`] })

    await db.from('conversations').update({
      last_message: (content || '📎 Attachment').slice(0, 200),
      last_message_at: new Date().toISOString(),
      is_unread: true,
      unread_count: 1,
      status: 'open',
      updated_at: new Date().toISOString(),
      // Someone typing in the chat is on the page: replies stay live.
      ...(senderType === 'visitor' ? { page_seen_at: new Date().toISOString() } : {}),
      // It went on by text or email, or was merged into those: it's a live chat
      // now, as a text makes it SMS (lib/inbound-sms). Otherwise the thank-you is
      // texted to someone sitting in the chat, and the inbox offers to reply by SMS.
      ...(senderType === 'visitor' && (conv.merged_from || !WIDGET_CHANNELS.has(String(conv.channel || '').toLowerCase())) ? { channel: 'widget' } : {}),
    }).eq('id', threadId)

    // Spam and inappropriate messages (lib/conversation-protection): checked
    // before anyone is notified or anything answers it.
    if (senderType === 'visitor') await protectInbound(db, { companyId, conversationId: threadId, messageId: message?.id || null, text: content })

    // A real visitor message (not a "started a chat" system event) alerts the
    // team: the in-app bell plus a phone push carrying conversationId, so the
    // notification gets the Reply / Mark-read quick actions.
    if (senderType === 'visitor') {
      await emitInboundEvent(db, { companyId, conversationId: threadId, text: content || 'Sent an attachment', channel: 'chat', name: (body.senderName || '').toString().slice(0, 120) || null, email: (body.senderEmail || '').toString().slice(0, 200) || null, messageId: message?.id || null })
      const who = (body.senderName || '').toString().slice(0, 120) || 'a visitor'
      const preview = content || '📎 Attachment'
      try {
        await notifyCompany({
          db, companyId, type: 'chat',
          message: `New message from ${who}: ${preview.slice(0, 80)}`,
          actorName: who, conversationId: threadId,
        })
      } catch {}
      try {
        await pushInboundMessage({
          companyId, conversationId: threadId,
          title: `New message from ${who}`,
          body: preview,
        })
      } catch {}
      // Detect language + translate to English (fire-and-forget) for the inbox
      // "Translated · English / View original" toggle.
      if (content && message?.id) {
        const base = (process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin).replace(/\/$/, '')
        fetch(`${base}/api/inbox/translate-message`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ messageId: message.id }) }).catch(() => {})
      }
      // What the widget used to fire from the visitor's browser: smart triggers,
      // keyword replies, Colvy AI and the thank-you auto-reply. They run here,
      // only after the message really landed, with the internal header, so those
      // routes no longer have to accept anonymous calls.
      const site = (process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin).replace(/\/$/, '')
      const post = (path: string, payload: any) => fetch(`${site}${path}`, {
        method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload),
      }).catch(() => {})
      after(async () => {
        await Promise.all([
          content ? post('/api/inbox/smart-trigger', { conversationId: threadId, text: content, name: (body.senderName || '').toString().slice(0, 120) }) : null,
          content ? post('/api/inbox/keyword-reply', { conversationId: threadId, text: content, companyId }) : null,
          post('/api/ai/reply', { conversationId: threadId, companyId }),
          post('/api/inbox/auto-reply', { conversationId: threadId }),
        ])
      })
    }

    return NextResponse.json({ ok: true, message })
  } catch (e: any) {
    console.error('[widget message] failed', e)
    return NextResponse.json({ error: 'Message could not be sent' }, { status: 500 })
  }
}
