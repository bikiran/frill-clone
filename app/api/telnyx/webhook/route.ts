import { telnyxSignatureOk, telnyxSignatureVerified } from '@/lib/telnyx-signature'
import { followMerged, textingConversation } from '@/lib/same-customer'
import { replyNumberFor } from '@/lib/reply-number'
import { scheduleMessageThumbs } from '@/lib/image-thumb'
import { queueMediaUploadReply } from '@/lib/media-upload-reply'
import { smsKeyword, STOP_WORDS, START_WORDS, recordSmsKeyword, textOptOut, assertMayText } from '@/lib/sms-consent'
import { internalHeaders } from '@/lib/internal-call'
import { NextRequest, NextResponse } from 'next/server'
import { log } from '@/lib/log'
import { createClient } from '@supabase/supabase-js'
import { notifyCompany, pushInboundMessage } from '@/lib/notify'
import { parseTapback, matchReactedMessage } from '@/lib/sms-tapback'
import { runKeywordReply } from '@/lib/keyword-reply'
import { handleBookingSmsReply } from '@/lib/booking-replies'
import { TelnyxService } from '@/lib/telnyx-service'
import { logWebhookEvent } from '@/lib/webhook-log'
import { applyDeliveryReceipt } from '@/lib/campaign-receipts'
import { applySmsThreadReceipt } from '@/lib/sms-receipts'
import { ensureCallCard, setCallPreview } from '@/lib/call-card'
import { companyForInboundNumber } from '@/lib/inbound-company'
import { ensureContactByPhone, findContactByPhone } from '@/lib/contact-capture'
import { logEnquiryReopened } from '@/lib/conversation-timeline'
import { emitInboundEvent, emitCallEvent } from '@/lib/integration-hooks'
import { alertCall, transcribeCall } from '@/lib/call-alerts'
import { queueMissedCallText } from '@/lib/missed-call-text'
import { placeByLine } from '@/lib/location-lines'

// Is any of these agent legs still ringing (or talking)? Asked of Telnyx, not
// our own table, so two legs ending at the same moment can't each think the
// other is still up. A leg Telnyx can't find has ended. Checked twice, a
// moment apart, because a leg that ended together with this one can take a
// beat to show as ended.
async function anyLegRinging(svc: TelnyxService, legs: string[]): Promise<boolean> {
  if (!legs.length) return false
  const check = async () => (await Promise.all(legs.map(id =>
    svc.getCall(id).then((d: any) => !!d?.data?.is_alive, () => false)))).some(Boolean)
  if (!(await check())) return false
  await new Promise(r => setTimeout(r, 1500))
  return check()
}


function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

// Resolve the owning company from a Telnyx Voice connection id (the event's
// connection_id). Used to SCOPE the "which call is this leg part of?" fallbacks
// so, under concurrency, a call event for company A can never bridge or
// voicemail company B's ringing call. Returns null when it can't be resolved.
async function companyFromConnection(db: any, connId: string | null | undefined): Promise<string | null> {
  if (!connId) return null
  try {
    const { data } = await db.from('telnyx_integrations')
      .select('company_id')
      .or(`voice_api_application_id.eq.${connId},connection_id.eq.${connId}`)
      .maybeSingle()
    return data?.company_id || null
  } catch { return null }
}

// Single webhook endpoint for Telnyx — handles inbound SMS and call status events.
// Configure this URL in the Telnyx Messaging Profile and Voice Connection:
//   https://<your-domain>/api/telnyx/webhook
export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text()
    // Only Telnyx (Ed25519-signed; see lib/telnyx-signature.ts).
    if (!telnyxSignatureOk(req, rawBody)) return NextResponse.json({ error: 'Invalid signature' }, { status: 403 })
    // Payload URLs are only fetched server-side when the signature really
    // checked out (not when verification is switched to log/off).
    const sigVerified = telnyxSignatureVerified(req, rawBody)
    const body = JSON.parse(rawBody || '{}')
    const event = body?.data
    const eventType: string = event?.event_type || ''
    const db = admin()

    // Record the event for the Super Admin webhook explorer (best-effort).
    logWebhookEvent({ source: 'telnyx', eventType, payload: body })

    // ── Delivery receipts ────────────────────────────────────────────────────
    // Telnyx reports the outcome of an outbound message with message.finalized
    // (and message.sent for the initial hand-off). Without this, campaign
    // recipients stayed on "sent" forever and the delivered figure in reports
    // was really just a count of messages accepted by the carrier.
    if (eventType === 'message.finalized' || eventType === 'message.sent') {
      try {
        const providerId = event?.payload?.id || event?.id
        const to = event?.payload?.to
        const status = Array.isArray(to) && to.length
          ? String(to[0]?.status || '').toLowerCase()
          : ''
        if (providerId && status) {
          const delivered = status === 'delivered'
          const failed = ['delivery_failed', 'failed', 'undelivered', 'expired'].includes(status)
          const errText = event?.payload?.errors?.[0]?.detail
            || event?.payload?.errors?.[0]?.title
            || null
          let campaign = null
          if (delivered || failed) {
            // The recipient's own change moves the campaign's counters — no
            // COUNT over every recipient on each receipt.
            campaign = await applyDeliveryReceipt(db, String(providerId), delivered ? 'delivered' : 'failed', errText || status)
          }
          // Not a campaign text: an inbox reply, an upload link or an automatic
          // text. Its receipt goes on its thread row (metadata.sms), so a text
          // the carrier accepted and then couldn't deliver no longer reads as
          // sent for ever. Only a row of the business that owns the sending
          // number.
          if (!campaign && (delivered || failed || status === 'sent')) {
            await applySmsThreadReceipt(db, {
              providerId: String(providerId), provider: 'telnyx', ourNumber: event?.payload?.from?.phone_number,
              status: delivered ? 'delivered' : failed ? 'failed' : 'sent',
              error: failed ? String(errText || status) : null,
            })
          }
        }
      } catch (e) {
        console.error('[telnyx] delivery receipt handling failed', e)
      }
      return NextResponse.json({ ok: true })
    }

    // ── Inbound SMS ──────────────────────────────────────────────────────────
    if (eventType === 'message.received') {
      const payload = event.payload
      const from = payload?.from?.phone_number
      const to = Array.isArray(payload?.to) ? payload.to[0]?.phone_number : payload?.to?.phone_number
      const text = payload?.text || ''

      // Inbound MMS media. Telnyx puts each attachment in payload.media
      // [{ url, content_type, size }]. Carriers rarely deliver MMS on Australian
      // numbers, but when they DO (or on a US/CA number), capture it so the
      // customer's photo appears in the thread instead of being silently dropped.
      const inboundMedia = (Array.isArray(payload?.media) ? payload.media : [])
        .map((m: any) => {
          const url = m?.url
          if (!url) return null
          const ct = String(m?.content_type || '')
          const kind = ct.startsWith('image/') ? 'image'
            : ct.startsWith('video/') ? 'video'
            : ct.startsWith('audio/') ? 'audio' : 'file'
          return { url, kind, type: ct || undefined, name: (kind === 'file' ? 'attachment' : kind) }
        })
        .filter(Boolean)
      const mediaPreview = inboundMedia.length
        ? (inboundMedia[0].kind === 'image' ? '📷 Photo'
          : inboundMedia[0].kind === 'video' ? '🎥 Video'
          : inboundMedia[0].kind === 'audio' ? '🎤 Voice message' : '📎 Attachment')
        : ''

      // The customer TRIED to send media but the carrier couldn't hand it to us
      // (common on Australian numbers, which don't carry MMS). Telnyx still marks
      // the message as MMS, or includes media metadata with no fetchable url — so
      // when we see that signal but captured nothing usable, flag the attempt so
      // the agent can one-tap back a secure upload link instead of the photo
      // silently vanishing.
      const rawMediaCount = Array.isArray(payload?.media) ? payload.media.length : 0
      const isMmsType = String(payload?.type || '').toUpperCase() === 'MMS'
      const mediaAttemptFailed = (isMmsType || rawMediaCount > 0) && inboundMedia.length === 0

      // What the conversation list / notifications show when there's no caption.
      const summary = text || mediaPreview || (mediaAttemptFailed ? '📷 Tried to send media' : '')

      // Which company owns the receiving number? Authoritative lookup via
      // phone_numbers (the integrations.phone_number column goes stale and leaked
      // SMS to the wrong tenant).
      const companyId = await companyForInboundNumber(db, to, 'telnyx')
      if (!companyId) return NextResponse.json({ ok: true }) // not ours

      // Idempotency: Telnyx retries a webhook (with backoff, sometimes hours
      // later) whenever it doesn't get a fast 2xx — so a slow or erroring handler
      // could ingest the SAME inbound message twice (the "double SMS / duplicate
      // photos" bug). Skip if we've already stored this provider message id.
      if (payload?.id) {
        try {
          const { data: dupe } = await db.from('messages')
            .select('id').eq('company_id', companyId).eq('telnyx_message_id', payload.id).limit(1)
          if (dupe && dupe.length) return NextResponse.json({ ok: true, deduped: true })
        } catch {}
      }

      // Normalise phone numbers to their last 9 digits so E.164 (+61407207207)
      // and local (0407207207) forms match.
      const digits = (s: string) => (s || '').replace(/\D/g, '').slice(-9)
      const fromDigits = digits(from)

      // ── Opt-out / opt-in keywords ────────────────────────────────────────
      // Honouring STOP is a legal requirement for marketing SMS, and it has to
      // work regardless of what else happens to the message. Handled here,
      // before any conversation routing, so a malformed thread can't swallow it.
      // Recorded on every contact with the number; a STOP from a new number
      // saves it as a contact first, so the opt-out is remembered
      // (lib/sms-consent).
      const keyword = smsKeyword(text)
      const optingOut = STOP_WORDS.includes(keyword)
      if (fromDigits && (optingOut || START_WORDS.includes(keyword))) {
        await recordSmsKeyword(db, companyId, from, keyword)
        // The message still falls through to be stored in the thread, so staff
        // can see the opt-out happened rather than it vanishing silently.
      }

      // 1) Exact sms_number match (fast path).
      let { data: conv } = await db.from('conversations')
        .select('*').eq('company_id', companyId).eq('sms_number', from)
        .order('last_message_at', { ascending: false }).limit(1).maybeSingle()
      // A conversation merged into the customer's own (a second mobile confirmed
      // as theirs, lib/same-customer): the text goes where it was merged. And
      // an older thread still holding this number (replies moved to their
      // other mobile) hands over to the conversation they're in now.
      if (conv) conv = await textingConversation(db, companyId, conv, from)

      // 2) Match the sender to an existing CONTACT by phone, then reuse that
      //    contact's most recent conversation — so a reply to an order,
      //    abandoned-cart or any prior thread lands there instead of spawning a
      //    "+61…" chat.
      //
      //    This used to pull the first 1000 contacts and scan them in memory,
      //    which silently failed for any company with more contacts than that —
      //    the customer simply wasn't in the page we fetched. Ask the database
      //    for the number instead. Phones are stored in mixed formats
      //    (0455…, +61455…), so match on the last 9 digits and then confirm.
      let matchedContactId: string | null = conv?.contact_id || null
      let matchedContactName: string | null = null
      if (!conv && fromDigits && fromDigits.length >= 8) {
        // Matches however the number was saved ("0455 123 456", "+61455…").
        const contact = await findContactByPhone(db, companyId, from)
        if (contact) {
          matchedContactId = contact.id
          matchedContactName = contact.name || null
          const { data: contactConv } = await db.from('conversations')
            .select('*').eq('company_id', companyId).eq('contact_id', contact.id)
            .order('last_message_at', { ascending: false }).limit(1).maybeSingle()
          // Their latest conversation (or the one it was merged into). The
          // number is stamped on it below, so the fast path catches the next
          // text without this lookup.
          if (contactConv) conv = contactConv.merged_into ? await followMerged(db, companyId, contactConv) : contactConv
        }
      }

      // 3) A number we've never seen becomes a contact straight away (as an
      //    inbound call already does), so the thread and CRM have them; Colvy AI
      //    fills their name in from the message when it can. Also links a
      //    contact to an older SMS thread that never had one.
      if (!matchedContactId && fromDigits && fromDigits.length >= 8) {
        try { matchedContactId = await ensureContactByPhone(db, companyId, from, { source: 'sms' }) } catch {}
      }

      if (!conv) {
        const { data: newConv } = await db.from('conversations').insert({
          company_id: companyId,
          channel: 'sms',
          // Show who it is when we recognise the number, rather than a bare "+61…".
          subject: matchedContactName || from,
          sms_number: from,
          sms_enabled: !optingOut,
          channel_number: to,
          contact_id: matchedContactId,
          status: 'open',
          // A shop's own number places the thread under that shop (lib/location-lines).
          ...(await placeByLine(db, companyId, to)),
          is_unread: true,
          unread_count: 1,
          last_message: summary,
          last_message_at: new Date().toISOString(),
        }).select().maybeSingle()
        conv = newConv
        // Auto-reply for brand-new SMS conversations (not one that opened with a STOP)
        if (newConv && !optingOut) {
          try {
            const origin = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
            fetch(`${origin}/api/inbox/auto-reply`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ conversationId: newConv.id }) })
          } catch {}
        }
      } else {
        // We reused an existing conversation: it carries the number that
        // texted last (replies go there, and the fast path matches the next
        // text; lib/reply-number) and the contact link. A STOP doesn't switch
        // texting on, or move replies onto the phone that sent it.
        const number = replyNumberFor(conv, from, { optingOut })
        if (number || conv.contact_id !== matchedContactId) {
          await db.from('conversations').update({
            ...(number ? { sms_number: number } : {}),
            ...(optingOut ? {} : { sms_enabled: true }),
            channel_number: conv.channel_number || to,
            ...(matchedContactId && !conv.contact_id ? { contact_id: matchedContactId } : {}),
          }).eq('id', conv.id)
          if (number) conv = { ...conv, sms_number: number }
        }
      }

      if (conv) {
        // An iPhone tapback arrives as a whole new SMS ("Loved \u201c…\u201d"), so a
        // handful of taps would otherwise bury the thread and ring the phone
        // for each one. Attach it to the message it refers to instead.
        const tap = parseTapback(text)
        if (tap) {
          const { data: recent } = await db.from('messages')
            .select('id, content, reactions')
            .eq('conversation_id', conv.id)
            .order('created_at', { ascending: false })
            .limit(40)
          const target = matchReactedMessage(tap.quoted, (recent || []) as any[])
          if (target) {
            const who = matchedContactName || from
            const existing = Array.isArray((target as any).reactions) ? (target as any).reactions : []
            // One reaction per person per message, so re-tapping replaces
            // rather than stacks.
            const others = existing.filter((r: any) => r?.by !== who)
            await db.from('messages').update({
              reactions: [...others, { emoji: tap.emoji, by: who, at: new Date().toISOString() }],
            }).eq('id', (target as any).id)
            // Surface it in the thread list without a bell or a push — a
            // reaction is not a message waiting for an answer.
            await db.from('conversations').update({
              last_message_at: new Date().toISOString(),
              status: 'open',
            }).eq('id', conv.id)
            return NextResponse.json({ ok: true, reaction: true })
          }
          // No match — fall through and keep it as an ordinary message. Losing
          // a customer's words to a failed guess is far worse than a stray
          // \u201cLoved …\u201d in the thread.
        }

        // Customer texted a closed enquiry — log the reopen before we flip it.
        await logEnquiryReopened(db, { conversationId: conv.id, companyId, prevStatus: conv.status, actorName: matchedContactName || null, via: 'SMS' })
        const { data: insertedSms } = await db.from('messages').insert({
          conversation_id: conv.id,
          company_id: companyId,
          sender_type: 'visitor',
          sender_name: from,
          content: text,
          ...(inboundMedia.length ? { attachments: inboundMedia } : {}),
          ...(mediaAttemptFailed ? { metadata: { media_attempt: true } } : {}),
          delivery_channel: 'sms',
          telnyx_message_id: payload?.id || null,
        }).select('id').maybeSingle()
        // Small copies of any photos for the inbox tiles, after we've answered
        // Telnyx. Its media URLs are fetched only from a verified payload.
        scheduleMessageThumbs(db, insertedSms?.id, inboundMedia, { trusted: sigVerified })
        await emitInboundEvent(db, { companyId, conversationId: conv.id, text, channel: 'sms', phone: from })
        await db.from('conversations').update({
          last_message: summary,
          last_message_at: new Date().toISOString(),
          is_unread: true,
          // Inbound text ⇒ this is an SMS conversation now, whatever it started as.
          channel: 'sms',
          // And replies go by text, even with a website chat still open: the
          // number is only what its visitor typed (lib/chat-visible).
          page_seen_at: null,
          // And it continues by text: texting goes on (upload links and the like
          // are texted), replacing a "continue by text" box the customer left
          // unticked in a web chat. Not for a STOP, and only when the thread's
          // number is the one texting in: a thread found through the contact
          // can hold another number, which must not start getting texts.
          ...(!optingOut && (!conv.sms_number || digits(conv.sms_number) === fromDigits) ? { sms_enabled: true } : {}),
          // An inbound message reopens a closed enquiry — the customer is back,
          // so they shouldn't stay buried in the Closed tab.
          status: 'open',
          unread_count: (conv.unread_count || 0) + 1,
          updated_at: new Date().toISOString(),
        }).eq('id', conv.id)
        // Alert agents' phones
        try {
          const origin = req.headers.get('host') ? `${req.headers.get('x-forwarded-proto') || 'https'}://${req.headers.get('host')}` : (process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com')
          fetch(`${origin}/api/push/send`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ companyId, title: `New SMS from ${from}`, body: summary, conversationId: conv.id }) })
          fetch(`${origin}/api/inbox/smart-trigger`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ conversationId: conv.id, text }) })
          // Colvy AI: extract the sender's name/suburb and create/link their
          // contact (fire-and-forget — never delays ingestion).
          if (text) fetch(`${origin}/api/inbox/capture-contact`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ companyId, conversationId: conv.id, from, text }) })
        } catch {}

        // "C" / "R" answering a booking reminder takes priority over keyword rules.
        let bookingHandled = false
        try { bookingHandled = await handleBookingSmsReply({ db, companyId, conversationId: conv.id, from, text, origin: req.nextUrl.origin }) } catch {}

        // Answer common questions automatically — and TEXT the answer back, so
        // an SMS customer actually receives it (not just the chat thread).
        // Never in answer to a STOP, and only to a number that may be texted.
        let keywordAnswered = false
        if (!bookingHandled && !optingOut) try {
          const { data: integ } = await db.from('telnyx_integrations')
            .select('api_key, phone_number, messaging_profile_id')
            .eq('company_id', companyId).maybeSingle()

          keywordAnswered = !!(await runKeywordReply({
            conversationId: conv.id, text, companyId, channel: 'sms',
            deliver: async (reply) => {
              // Nothing to send it with: not answered, so Colvy AI or a person picks it up.
              if (!integ?.api_key || !integ.phone_number) throw new Error('SMS is not set up')
              await assertMayText(db, companyId, from, conv.contact_id || matchedContactId || null)
              const svc = new TelnyxService(integ.api_key)
              await svc.sendSMS({
                from: integ.phone_number,
                to: from,
                text: reply,
                messaging_profile_id: integ.messaging_profile_id || undefined,
              })
            },
          }))?.matched
        } catch (e) { console.error('[sms keyword reply]', e) }

        // Nothing canned answered it → Colvy AI (only if switched on for SMS;
        // the agent checks). It shows live in the inbox with a countdown.
        // Not for a STOP.
        // Not for a customer who opted out (or can't be checked): no AI run at all.
        if (!bookingHandled && !keywordAnswered && !optingOut && text
          && (await textOptOut(db, companyId, from, conv.contact_id || matchedContactId || null)).state === 'ok') {
          try { fetch(`${req.nextUrl.origin}/api/ai/reply`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ conversationId: conv.id, companyId }) }) } catch {}
        }

        // A video (or photo, if the business asked) came through squeezed by the
        // carrier: offer an upload link for the original (Automatic replies).
        // Never in answer to a STOP.
        if (!optingOut && !mediaAttemptFailed && inboundMedia.length) {
          queueMediaUploadReply({ db, companyId, conversationId: conv.id, contactId: conv.contact_id || matchedContactId || null, phone: from, media: inboundMedia as any[], origin: process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com' })
        }

        // Auto-reply to a failed media attempt: text the customer a secure upload
        // link so their photo isn't lost. Throttled to once per conversation per
        // 6h (checks recent media_request messages) so repeated failed MMS don't
        // spam them. Never in answer to a STOP, or to a customer who opted out
        // or is blocked.
        if (!optingOut && mediaAttemptFailed && (await textOptOut(db, companyId, from, conv.contact_id || matchedContactId || null)).state === 'ok') {
          try {
            const sixHoursAgo = new Date(Date.now() - 6 * 3600 * 1000).toISOString()
            const { data: recentReq } = await db.from('messages')
              .select('id').eq('conversation_id', conv.id)
              .eq('message_type', 'media_request').gte('created_at', sixHoursAgo).limit(1)
            if (!recentReq || recentReq.length === 0) {
              const origin = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
              const mr = await fetch(`${origin}/api/media-requests`, {
                method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({
                  companyId, conversationId: conv.id, contactId: conv.contact_id || matchedContactId || null,
                  prompt: 'It looks like you tried to send us a photo or video. Please upload it here.',
                  accept: ['image', 'video'], maxFiles: 10, expiryHours: null, createdBy: 'Auto-reply',
                }),
              })
              const mrData = await mr.json().catch(() => ({}))
              // The request route already texts the link when it can; don't send it twice.
              if (mr.ok && mrData.link && !mrData.texted && !mrData.optedOut) {
                const { data: integ2 } = await db.from('telnyx_integrations')
                  .select('api_key, phone_number, messaging_profile_id')
                  .eq('company_id', companyId).maybeSingle()
                if (integ2?.api_key && integ2.phone_number) {
                  await assertMayText(db, companyId, from, conv.contact_id || matchedContactId || null)
                  const svc = new TelnyxService(integ2.api_key)
                  await svc.sendSMS({
                    from: integ2.phone_number, to: from,
                    text: `It looks like you tried to send a photo — our number can't receive picture messages. Please upload it here: ${mrData.link}`,
                    messaging_profile_id: integ2.messaging_profile_id || undefined,
                  })
                }
              }
            }
          } catch (e) { console.error('[media attempt auto-reply]', e) }
        }

        try { await notifyCompany({ db, companyId, type: 'sms', message: `New SMS from ${from}: ${summary.slice(0, 80)}`, actorName: from, conversationId: conv.id }) } catch {}
        // notifyCompany only writes the in-app bell row — it does NOT push. The
        // Meta webhook has always called this too; this path never did, so an
        // inbound text appeared in Activity and on the web while the phone
        // stayed silent.
        try {
          await pushInboundMessage({
            companyId,
            conversationId: conv.id,
            title: `New SMS from ${from}`,
            body: summary,
            route: `/conversation/${conv.id}`,
          })
        } catch {}
      }
      return NextResponse.json({ ok: true })
    }

    // ── Call status events ───────────────────────────────────────────────────
    if (eventType.startsWith('call.')) {
      const payload = event.payload
      const callControlId = payload?.call_control_id
      const sessionId = payload?.call_session_id
      const direction = payload?.direction // Telnyx: 'incoming' | 'outgoing' (sometimes 'inbound'/'outbound')
      const fromNum = payload?.from
      const toNum = payload?.to
      // The connection_id ON THE INBOUND EVENT is the Voice API (Call Control)
      // App the call arrived through — which is the ONLY valid connection_id to
      // originate the child call to the browser. Using integ.connection_id
      // (which may hold the WebRTC/credential connection) makes Telnyx reject
      // the dial with "requested connection_id is invalid or does not exist".
      const eventConnectionId = payload?.connection_id
      const isInbound = direction === 'incoming' || direction === 'inbound'
      const isOutbound = direction === 'outgoing' || direction === 'outbound'

      log.info('[telnyx call event]', { eventType, direction, from: fromNum, to: toNum, hasCC: !!callControlId })

      // ── Server-bridged OUTBOUND calls ────────────────────────────────────────
      // These legs are tagged with client_state {t:'ob'} by /api/telnyx/outbound-
      // start. Handled here, before the inbound logic, so an outbound leg never
      // trips the inbound ring/bridge/voicemail paths. See outbound-start for the
      // full flow; in short: agent answers → dial customer → customer answers →
      // bridge + record. Everything downstream (hold/transfer) then works because
      // the row ends up in the same shape an inbound call produces.
      const obState = TelnyxService.decodeClientState(payload?.client_state)
      if (obState?.t === 'ob' && obState.callId) {
        try {
          const { data: obRow } = await db.from('calls').select('*').eq('id', obState.callId).maybeSingle()
          const { data: obInteg } = obRow?.company_id
            ? await db.from('telnyx_integrations').select('api_key').eq('company_id', obRow.company_id).maybeSingle()
            : { data: null as any }
          const svc = obInteg?.api_key ? new TelnyxService(obInteg.api_key) : null
          const webhookUrl = `${new URL(req.url).origin}/api/telnyx/webhook`

          // Agent's browser answered — now dial the customer.
          if (eventType === 'call.answered' && obState.role === 'agent' && svc && obRow) {
            // Guard against a duplicate answer event placing two customer legs.
            if (!obRow.telnyx_call_control_id && obRow.status === 'dialing_agent') {
              const dialConnectionId = (payload as any)?.connection_id || null
              // Prefer the connection the agent leg came through; fall back to the
              // integration's Voice API app.
              let connId = dialConnectionId
              if (!connId) {
                const { data: ci } = await db.from('telnyx_integrations').select('voice_api_application_id, connection_id').eq('company_id', obRow.company_id).maybeSingle()
                connId = (ci as any)?.voice_api_application_id || (ci as any)?.connection_id
              }
              try {
                const custLeg: any = await svc.dial({
                  connection_id: connId,
                  to: obRow.to_number,
                  from: obRow.from_number,
                  webhook_url: webhookUrl,
                  client_state: JSON.stringify({ t: 'ob', callId: obRow.id, role: 'customer' }),
                })
                const custLegId = custLeg?.data?.call_control_id || custLeg?.call_control_id || null
                await db.from('calls').update({
                  telnyx_call_control_id: custLegId,
                  status: 'dialing_customer',
                }).eq('id', obRow.id)
                log.info('[telnyx outbound] agent answered, dialing customer', { callId: obRow.id, custLegId })
              } catch (e: any) {
                // Couldn't reach the customer — hang up the agent leg so their
                // browser doesn't sit connected to silence.
                console.error('[telnyx outbound] customer dial failed', e?.message || e)
                try { await svc.hangupCall(callControlId) } catch {}
                await db.from('calls').update({ status: 'failed', cause: 'customer_dial_failed', ended_at: new Date().toISOString() }).eq('id', obRow.id)
              }
            }
            return NextResponse.json({ ok: true })
          }

          // Customer answered — bridge them to the agent and start recording.
          if (eventType === 'call.answered' && obState.role === 'customer' && svc && obRow?.agent_call_control_id) {
            try {
              await svc.bridgeCalls(callControlId, obRow.agent_call_control_id)
              await db.from('calls').update({
                status: 'in_progress',
                telnyx_call_control_id: callControlId,
              }).eq('id', obRow.id)
              // answered_at separately (best-effort) — it stops the agent's
              // outbound ringback; keeping it out of the update above means a
              // missing column can't also drop the status / control-id write.
              try { await db.from('calls').update({ answered_at: new Date().toISOString() }).eq('id', obRow.id) } catch {}
              try { await svc.recordStart(callControlId) } catch (e: any) { console.error('[telnyx outbound] record start failed', e?.message || e) }
              log.info('[telnyx outbound] bridged customer to agent', { callId: obRow.id })
            } catch (e: any) {
              console.error('[telnyx outbound] bridge failed', e?.message || e)
            }
            return NextResponse.json({ ok: true })
          }

          // Either leg hung up — tear down its partner so nothing is left live.
          if (eventType === 'call.hangup' && svc && obRow) {
            const partner = callControlId === obRow.telnyx_call_control_id
              ? obRow.agent_call_control_id
              : (callControlId === obRow.agent_call_control_id ? obRow.telnyx_call_control_id : null)
            if (partner) { try { await svc.hangupCall(partner) } catch {} }
            const dur = payload?.call_duration_secs || payload?.duration_secs || 0
            // Only stamp the final status once (on the first leg's hangup).
            if (!['completed', 'failed', 'missed'].includes(String(obRow.status || ''))) {
              await db.from('calls').update({
                status: dur > 0 || obRow.status === 'in_progress' ? 'completed' : 'failed',
                ended_at: new Date().toISOString(),
                ...(dur ? { duration_seconds: dur } : {}),
              }).eq('id', obRow.id)
            }
            log.info('[telnyx outbound] leg hung up, tore down partner', { callId: obRow.id })
            return NextResponse.json({ ok: true })
          }

          // Recording events must reach the shared recording handler below (it
          // saves the URL, posts the call card, and kicks off transcription + AI
          // summary — matching by call_control_id, provider-agnostic). Let those
          // fall through. Every OTHER event on an outbound leg (ringing,
          // initiated, …) is fully handled here — acknowledge and stop so it can
          // never trip the inbound ring/bridge/voicemail logic.
          if (!eventType.startsWith('call.recording')) {
            return NextResponse.json({ ok: true })
          }
        } catch (e) {
          console.error('[telnyx outbound] handler failed', e)
          return NextResponse.json({ ok: true })
        }
      }

      // Inbound call just started — answer it and ring the online agents.
      if (eventType === 'call.initiated' && isInbound) {
        // Authoritative owner of the dialled number (phone_numbers), then load
        // that company's Telnyx settings — resolving by the stale
        // integrations.phone_number column leaked calls into the wrong inbox.
        const companyId = await companyForInboundNumber(db, toNum, 'telnyx')
        let integ: any = null
        if (companyId) {
          const { data } = await db.from('telnyx_integrations').select('*').eq('company_id', companyId).maybeSingle()
          integ = data
        }
        if (companyId && integ) {
          // Match caller to a contact by phone. Query by the last-9-digit tail
          // in the DB rather than scanning a capped page of contacts — a big
          // contact list would otherwise leave a saved caller unmatched (and
          // then unnamed on the call log / card / voicemail alert).
          let contactId: string | null = null
          let callerName: string | null = null
          const digitsOf = (s: string) => (s || '').replace(/\D/g, '').slice(-9)
          const fromTail = digitsOf(fromNum)
          if (fromTail) {
            // However the number was saved, and a number the team confirmed as
            // a customer's other mobile is theirs (lib/same-customer), as for
            // texts and Twilio calls.
            const match = await findContactByPhone(db, companyId, fromNum)
            if (match) { contactId = match.id; callerName = match.name }
          }

          // No saved contact — fall back to WooCommerce so a shopper still shows
          // a name on the call log, card and voicemail alert.
          if (!callerName) {
            const t = digitsOf(fromNum)
            try {
              const { data: wooC } = await db.from('woocommerce_customers')
                .select('first_name, last_name, phone').eq('company_id', companyId).not('phone', 'is', null).limit(1000)
              const c = (wooC || []).find((x: any) => digitsOf(x.phone) === t)
              if (c) callerName = `${c.first_name || ''} ${c.last_name || ''}`.trim() || null
            } catch {}
            if (!callerName) {
              try {
                const { data: wooO } = await db.from('woocommerce_orders')
                  .select('billing').eq('company_id', companyId).eq('billing_phone_norm', t)
                  .order('created_at', { ascending: false }).limit(1)
                const b = (wooO || [])[0]?.billing
                if (b) callerName = `${b.first_name || ''} ${b.last_name || ''}`.trim() || null
              } catch {}
            }
            // Shopify customers (phone_norm is the last nine digits, indexed).
            if (!callerName && t.length >= 8) {
              try {
                const { data: shopC } = await db.from('shopify_customers')
                  .select('first_name, last_name').eq('company_id', companyId).eq('phone_norm', t.slice(-9)).limit(1)
                const c = (shopC || [])[0]
                if (c) callerName = `${c.first_name || ''} ${c.last_name || ''}`.trim() || null
              } catch {}
            }
          }

          // Unknown caller → save the number as a contact now (with any name we
          // resolved from WooCommerce), so it's in the CRM and future calls/texts
          // resolve to the same person.
          if (!contactId && fromNum) {
            contactId = await ensureContactByPhone(db, companyId, fromNum, { name: callerName, source: 'phone' })
          }

          // Remember which Voice API App the number rings through, so other code
          // paths (and the diag) know the valid Call Control connection.
          if (eventConnectionId && (integ as any).voice_api_application_id !== eventConnectionId) {
            try { await db.from('telnyx_integrations').update({ voice_api_application_id: eventConnectionId }).eq('company_id', companyId) } catch {}
          }

          // Bump the caller's conversation to the top of the inbox — an incoming
          // call is a fresh, notable event.
          let conversationId: string | null = null
          if (contactId) {
            try {
              const { data: latest } = await db.from('conversations')
                // '*': a column list naming merged_into fails wherever that
                // column doesn't exist yet (COLVY_V443).
                .select('*').eq('company_id', companyId).eq('contact_id', contactId)
                .order('last_message_at', { ascending: false }).limit(1).maybeSingle()
              // One merged away leads to the conversation it was merged into.
              const conv = latest?.merged_into ? await followMerged(db, companyId, latest) : latest
              conversationId = conv?.id || null
              if (conv?.id) {
                await db.from('conversations').update({
                  last_message: `📞 Incoming call`,
                  last_message_at: new Date().toISOString(),
                  is_unread: true,
                }).eq('id', conv.id)
              }
            } catch {}
          }
          // A first-time caller gets a thread too, so a missed call or voicemail
          // from them shows in the inbox (not only on the Calls page) and can be
          // followed up there. Same as the Twilio inbound route.
          if (!conversationId && fromNum) {
            try {
              const { data: created } = await db.from('conversations').insert({
                company_id: companyId, contact_id: contactId || null, channel: 'phone',
                sms_number: fromNum, status: 'open', subject: callerName || fromNum,
                last_message: '📞 Incoming call', last_message_at: new Date().toISOString(), is_unread: true,
              }).select('id').maybeSingle()
              conversationId = created?.id || null
            } catch (e: any) { console.error('[telnyx inbound] conversation create failed', e?.message || e) }
          }

          // Create the call row.
          //
          // Nothing in this webhook ever INSERTED one — every other path only
          // updates — so inbound calls had no row at all. That's why they never
          // appeared in the call logs, why the bridge reported
          // "missing parent" (parentId: null), and why recordings had nothing
          // to attach to.
          try {
            const { data: already } = await db.from('calls')
              .select('id').eq('telnyx_call_control_id', callControlId).maybeSingle()

            if (!already) {
              const { error: insErr } = await db.from('calls').insert({
                company_id: companyId,
                direction: 'inbound',
                from_number: fromNum,
                to_number: toNum,
                caller_name: callerName,
                contact_id: contactId,
                conversation_id: conversationId,
                status: 'ringing',
                telnyx_call_control_id: callControlId,
                telnyx_call_session_id: (payload as any)?.call_session_id || null,
                created_at: new Date().toISOString(),
              })
              if (insErr) console.error('[telnyx inbound] could not create call row', insErr.message)
              else log.info('[telnyx inbound] call row created', { callControlId })
            }
          } catch (e: any) {
            console.error('[telnyx inbound] call row insert threw', e?.message || e)
          }

          try {
            const svc = new TelnyxService(integ.api_key)

            // Who's online right now? (heartbeat in the last 2 minutes.) We do
            // NOT require available=true — a recent heartbeat means the browser
            // is connected and can receive the call. Requiring available=true
            // silently sent every call to voicemail because the heartbeat never
            // set that column.
            const cutoff = new Date(Date.now() - 120000).toISOString()
            const { data: online } = await db.from('agent_presence')
              .select('sip_username').eq('company_id', companyId)
              .gte('last_seen_at', cutoff)
              .neq('available', false)

            // Build the FULL set of SIP identities to ring.
            //
            // Every client — the browser AND the mobile app — now logs in with
            // its own per-user credential (both pass `userId` to
            // /api/telnyx/token), so each device is reachable at
            // sip:<per-user sip_username>@sip.telnyx.com. The shared
            // integ.sip_username is only used by a client that logged in WITHOUT
            // a userId, which in practice is nobody.
            //
            // The old code dialled ONLY the shared credential as its "primary"
            // leg and gated the entire ring decision on it (`&& !!sipUser`). Once
            // agents moved to per-user credentials the shared one went stale/empty,
            // so `anyOnline` was false and every inbound call went straight to
            // voicemail without ringing a single device. Ring every per-user
            // credential AND the shared one, de-duplicated, and gate on having
            // ANY target rather than on the shared credential specifically.
            const { data: userCreds, error: credsErr } = await db.from('telnyx_user_credentials')
              .select('sip_username, user_id')
              .eq('company_id', companyId)
              .not('sip_username', 'is', null)

            if (credsErr) {
              // Migration V190 not applied — we can still ring the shared
              // credential, but say so plainly rather than failing silently.
              console.error('[telnyx inbound] telnyx_user_credentials unavailable (run migration V190):', credsErr.message)
            }

            // Don't ring an agent who's already on a call — they report
            // available:false while busy, so the call rings the OTHERS instead of
            // interrupting them. (Their client also rejects a second leg as a
            // backstop, but skipping the dial entirely is cleaner.)
            const { data: busy } = await db.from('agent_presence')
              .select('user_id').eq('company_id', companyId)
              .gte('last_seen_at', cutoff).eq('available', false)
            const busyUsers = new Set<string>(((busy || []).map((b: any) => b.user_id)).filter(Boolean))

            const sharedSip = integ.sip_username || (integ as any).sip_conn_username || null
            const sipUsernames = Array.from(new Set([
              ...((userCreds || []).filter((c: any) => !busyUsers.has(c.user_id)).map((c: any) => c.sip_username).filter(Boolean)),
              ...(sharedSip ? [sharedSip] : []),
            ]))
            const sipTargets = sipUsernames.map((u: string) => `sip:${u}@sip.telnyx.com`)

            const onlineCount = (online || []).length

            // A phone running the app can be woken by Telnyx's own VoIP push
            // even with no heartbeat — the heartbeat only exists while the app
            // is open. Gating purely on it sent every call to voicemail the
            // moment the last browser tab closed, without so much as ringing.
            const { data: mobileDevices } = await db.from('push_tokens')
              .select('id').eq('company_id', companyId).limit(1)
            const anyMobile = (mobileDevices || []).length > 0

            // Ring whenever we have at least one SIP identity to dial and anyone
            // plausibly reachable (a live browser heartbeat, or a registered
            // mobile device Telnyx can wake by push).
            const anyOnline = (onlineCount > 0 || anyMobile) && sipTargets.length > 0

            log.info('[telnyx inbound] routing decision', {
              companyId, onlineAgents: onlineCount, mobileDevices: anyMobile,
              sipTargetCount: sipTargets.length,
              perUserCreds: (userCreds || []).length,
              hasShared: !!sharedSip,
              willRing: anyOnline,
            })

            // Do NOT answer the caller here. In Call Control, answering the
            // caller and THEN dialing the agent means the caller is "connected"
            // to a leg that plays either dead air or ringback we control — and
            // playing media on that leg held its audio path, causing ONE-WAY
            // audio after bridge. Instead we leave the caller RINGING on the
            // network (they hear real ringback) and dial the agents. The bridge
            // (on agent answer) auto-answers the caller and connects both ways.
            if (anyOnline) {
              // Floor the agent ring at 20s. A low/misconfigured ring_seconds was
              // diverting inbound calls to voicemail after ~1 ring — the browser
              // popup appeared then vanished before the agent could answer (every
              // call landing on "Voicemail 0:00"). 20s is the minimum realistic
              // window to pick up.
              const ring = Math.max(Number(integ.ring_seconds || 25), 20)
              const dialConnectionId = eventConnectionId || (integ as any).voice_api_application_id || integ.connection_id

              // Preferred-agent priority ring: if the caller's contact has a
              // preferred agent who is reachable now, ring ONLY them first (a
              // short window); on no answer the call.hangup handler fans out to
              // everyone else. If anything is unset, we fall straight through to
              // the normal ring-everyone below — never worse than today.
              let stage1Targets = sipTargets
              let fanoutTargets: string[] = []
              let priorityRing = ring
              try {
                if (contactId) {
                  const { data: cRow } = await db.from('contacts').select('preferred_agent_user_id').eq('id', contactId).maybeSingle()
                  const prefUid = cRow?.preferred_agent_user_id || null
                  if (prefUid) {
                    const prefCred = (userCreds || []).find((c: any) => c.user_id === prefUid && !busyUsers.has(c.user_id))
                    const prefSip = prefCred?.sip_username ? `sip:${prefCred.sip_username}@sip.telnyx.com` : null
                    if (prefSip && sipTargets.includes(prefSip) && sipTargets.length > 1) {
                      stage1Targets = [prefSip]
                      fanoutTargets = sipTargets.filter(t => t !== prefSip)
                      priorityRing = Math.min(ring, 15)
                      log.info('[telnyx inbound] priority ring — preferred agent first', { prefSip, fanout: fanoutTargets.length, priorityRing })
                    }
                  }
                }
              } catch (e: any) { console.error('[telnyx inbound] preferred-agent lookup failed', e?.message || e) }

              // Dial the stage-1 targets as sibling child legs. Whichever answers
              // first gets bridged; the rest are hung up (see call.answered).
              const legIds: string[] = []
              for (const sipTarget of stage1Targets) {
                try {
                  const child = await svc.createChildCall({
                    connection_id: dialConnectionId,
                    to: sipTarget,
                    from: fromNum,
                    timeout_secs: priorityRing,
                    link_to: callControlId,
                    webhook_url: `${new URL(req.url).origin}/api/telnyx/webhook`,
                  })
                  const legId = (child as any)?.data?.call_control_id || null
                  if (legId) legIds.push(legId)
                  log.info('[telnyx inbound] dialing agent', { sipTarget, legId })
                } catch (e: any) {
                  console.error('[telnyx inbound] dial leg failed', sipTarget, e?.message || e)
                }
              }

              if (legIds.length > 0) {
                // agent_call_control_id keeps the first leg for backwards-compat
                // with the bridge's primary lookup; ringing_leg_ids holds ALL of
                // them so any leg that answers can be matched and the losers
                // cancelled. routing_state carries the fan-out for stage 2.
                const upd: any = {
                  status: 'ringing_agents',
                  transcription: `[ringing ${legIds.length} device(s)]`,
                  agent_call_control_id: legIds[0],
                  ringing_leg_ids: legIds,
                }
                if (fanoutTargets.length) upd.routing_state = { pending: true, targets: fanoutTargets, ring, connId: dialConnectionId, from: fromNum }
                const { error: updErr } = await db.from('calls').update(upd).eq('telnyx_call_control_id', callControlId)
                if (updErr) console.error('[telnyx inbound] could not store ringing legs', updErr.message)
                // Remember how to dial one more agent into this call, so an agent
                // who was busy can be rung once they hang up (/api/telnyx/ring-me).
                // Separate write: never put the ringing legs above at risk.
                if (!fanoutTargets.length) {
                  try { await db.from('calls').update({ routing_state: { pending: false, ring, connId: dialConnectionId, from: fromNum } }).eq('telnyx_call_control_id', callControlId) } catch {}
                }
                log.info('[telnyx inbound] ringing devices', { count: legIds.length, priority: fanoutTargets.length > 0 })
              } else {
                // Every dial attempt failed — fall back to voicemail so the
                // caller isn't left hanging on dead air.
                console.error('[telnyx inbound] all dial attempts failed, going to voicemail')
                if (integ.voicemail_enabled !== false) {
                  try { await svc.answerCall(callControlId) } catch {}
                  await svc.speak(callControlId, integ.voicemail_greeting || 'Please leave a message after the tone.')
                  // Reason on `cause` (shown as "Hangup cause" in Call Diagnostics)
                  // — transcription gets overwritten by the voicemail recording's
                  // own transcript, so it can't hold the routing reason.
                  await db.from('calls').update({ status: 'voicemail_greeting', is_voicemail: true, cause: 'ring_failed: all dial attempts failed' })
                    .eq('telnyx_call_control_id', callControlId)
                } else {
                  try { await svc.hangupCall(callControlId) } catch {}
                }
              }
            } else {
              // No SIP identity to ring, or nobody reachable — straight to voicemail.
              const reason = sipTargets.length === 0
                ? 'no SIP credential to ring (open Colvy or the mobile app to provision one)'
                : `no agents reachable — browser heartbeats: ${onlineCount}, mobile devices: ${anyMobile ? 'yes' : 'none registered'}`
              log.info('[telnyx inbound] going to voicemail —', reason)
              if (integ.voicemail_enabled !== false) {
                try { await svc.answerCall(callControlId) } catch {}
                await svc.speak(callControlId, integ.voicemail_greeting || 'Please leave a message after the tone.')
                await db.from('calls').update({ status: 'voicemail_greeting', is_voicemail: true, cause: `no_agent: ${reason}`.slice(0, 250) })
                  .eq('telnyx_call_control_id', callControlId)
              } else {
                await svc.hangupCall(callControlId)
              }
            }
          } catch (e) {
            console.error('[telnyx inbound] call control failed', e)
          }
        }
        return NextResponse.json({ ok: true })
      }

      // A child (agent) leg was answered — bridge it to the caller. Fire on ANY
      // call.answered whose call_control_id is NOT the caller's own leg, because
      // the browser-answered SIP leg's direction can be reported as inbound OR
      // outbound depending on Telnyx's perspective — gating on isOutbound made
      // the bridge silently never run when the browser answered.
      if (eventType === 'call.answered') {
        log.info('[telnyx call.answered]', { callControlId, direction, isOutbound })
        // Is this the caller's own leg being answered by our bridge? If so, skip.
        const { data: selfRow } = await db.from('calls')
          .select('id, status').eq('telnyx_call_control_id', callControlId).maybeSingle()
        const isCallerLeg = !!selfRow && selfRow.status !== 'ringing_agents'
        if (isCallerLeg) {
          log.info('[telnyx call.answered] this is the caller leg, not bridging')
          return NextResponse.json({ ok: true })
        }
        try {
          // Find the caller leg to bridge to.
          //
          // The reliable link is agent_call_control_id: when the child leg was
          // created we stored ITS id on the parent row, so this is an exact
          // match rather than a guess.
          //
          // The old lookup took the most recent 'ringing_agents' row across ALL
          // companies with no time bound — so it found nothing whenever the
          // status had already moved on (timeout, voicemail, a second call),
          // leaving the caller connected to silence. It could also have bridged
          // a different company's call.
          let parentRow: any = null

          const { data: linked } = await db.from('calls')
            .select('*').eq('agent_call_control_id', callControlId).limit(1)
          parentRow = linked?.[0] || null

          if (!parentRow) {
            // With several devices ringing, the answering leg is usually one of
            // the extra ones rather than the first agent leg.
            const { data: byFanout } = await db.from('calls')
              .select('*').contains('ringing_leg_ids', [callControlId]).limit(1)
            parentRow = byFanout?.[0] || null
            if (parentRow) log.info('[telnyx bridge] matched parent via fan-out leg')
          }

          if (!parentRow) {
            // Fallback: a recent ringing leg, scoped to the last two minutes AND
            // to this connection's company — so a concurrent call from another
            // tenant can never be picked up as the parent.
            const since = new Date(Date.now() - 2 * 60 * 1000).toISOString()
            const cid = await companyFromConnection(db, eventConnectionId)
            let q = db.from('calls')
              .select('*')
              .in('status', ['ringing_agents', 'ringing'])
              .gte('created_at', since)
            if (cid) q = q.eq('company_id', cid)
            const { data: recent } = await q.order('created_at', { ascending: false }).limit(1)
            parentRow = recent?.[0] || null
            if (parentRow) {
              log.info('[telnyx bridge] matched parent by recency', { callId: parentRow.id, scopedToCompany: !!cid })
            }
          }
          // Get the api_key from that call's company (reliable), not client_state.
          let apiKey: string | null = null
          if (parentRow?.company_id) {
            const { data: integRow } = await db.from('telnyx_integrations')
              .select('api_key').eq('company_id', parentRow.company_id).maybeSingle()
            apiKey = integRow?.api_key || null
          }
          if (parentRow?.telnyx_call_control_id && apiKey) {
            const svc = new TelnyxService(apiKey)
            // Bridge the agent leg to the caller. This auto-answers the caller
            // (who was ringing on the network) and connects two-way audio.
            await svc.bridgeCalls(callControlId, parentRow.telnyx_call_control_id)
            // Remember BOTH leg ids on the call so a hangup from either side can
            // tear down the other.
            await db.from('calls').update({
              status: 'in_progress',
              answered_at: new Date().toISOString(),
              agent_call_control_id: callControlId,
            }).eq('id', parentRow.id)

            // Move the inbox list off "Incoming call" now that it's answered.
            try { await setCallPreview(db as any, parentRow.conversation_id, '📞 Call answered') } catch {}

            // Record the answered call. Until now recordStart only ran for
            // voicemail greetings, so real conversations produced no audio —
            // and therefore no transcript, summary, sentiment or action items.
            // Dual channels keep agent and caller on separate tracks, which
            // makes the transcript read as a dialogue.
            try {
              await svc.recordStart(parentRow.telnyx_call_control_id, {
                format: 'mp3',
                channels: 'dual',
              })
              log.info('[telnyx record] started for answered call', { callId: parentRow.id })
            } catch (e: any) {
              console.error('[telnyx record] could not start', e?.message || e)
            }
            log.info('[telnyx bridge] bridged agent leg to caller', { agent: callControlId, caller: parentRow.telnyx_call_control_id })

            // First answer wins: stop the other devices ringing. Without this
            // every other phone keeps ringing for the full timeout after a
            // colleague has already picked up.
            try {
              const legs: string[] = Array.isArray((parentRow as any).ringing_leg_ids)
                ? (parentRow as any).ringing_leg_ids
                : []
              const losers = [
                ...legs,
                (parentRow as any).agent_call_control_id,
              ].filter((id: string) => id && id !== callControlId)

              for (const legId of losers) {
                try { await svc.hangupCall(legId) } catch {}
              }
              if (losers.length > 0) {
                log.info('[telnyx bridge] cancelled other ringing devices', { count: losers.length })
              }
            } catch (e: any) {
              console.error('[telnyx bridge] could not cancel other legs', e?.message || e)
            }
          } else {
            console.error('[telnyx bridge] could not bridge — missing parent or api_key', {
              hasParent: !!parentRow,
              hasKey: !!apiKey,
              agentLeg: callControlId,
              parentId: parentRow?.id || null,
              parentStatus: parentRow?.status || null,
            })
          }
        } catch (e) { console.error('[telnyx bridge] failed', e) }
        return NextResponse.json({ ok: true })
      }

      // A leg hung up. What that means depends on which leg and what phase the
      // call is in:
      //   • Caller hung up  → tear down EVERY agent leg (the answered/first one
      //     AND every other device still ringing). Only cancelling
      //     agent_call_control_id left all the other fanned-out phones ringing.
      //   • Answered agent hung up (call already bridged) → drop the caller.
      //   • A ringing agent declined/timed out before anyone answered → just let
      //     that leg die; the caller must keep ringing the others. Previously,
      //     declining the FIRST agent leg (which is agent_call_control_id) tore
      //     down the caller and killed the call for everyone.
      if (eventType === 'call.hangup') {
        try {
          const { data: rows } = await db.from('calls')
            .select('*').or(`telnyx_call_control_id.eq.${callControlId},agent_call_control_id.eq.${callControlId}`)
            .order('created_at', { ascending: false }).limit(1)
          const row = rows?.[0]
          if (row?.company_id) {
            const { data: integRow } = await db.from('telnyx_integrations').select('api_key').eq('company_id', row.company_id).maybeSingle()
            if (integRow?.api_key) {
              const svc = new TelnyxService(integRow.api_key)
              const isCallerLeg = row.telnyx_call_control_id === callControlId
              const legs: string[] = Array.isArray(row.ringing_leg_ids) ? row.ringing_leg_ids : []
              const bridged = ['in_progress', 'answered'].includes(String(row.status || ''))

              if (isCallerLeg) {
                // Cancel the answered/first agent leg plus every device still ringing.
                const targets = Array.from(new Set([row.agent_call_control_id, ...legs].filter(Boolean)))
                for (const t of targets) { try { await svc.hangupCall(t) } catch {} }
                if (targets.length) log.info('[telnyx hangup] caller gone — cancelled all agent legs', { count: targets.length })
              } else {
                // An agent leg hung up. Drop the caller only if this leg was the
                // one that had answered (a bridged call ending), not a decline
                // during ringing.
                const isAnsweredLeg = row.agent_call_control_id === callControlId && bridged
                if (isAnsweredLeg && row.telnyx_call_control_id) {
                  try { await svc.hangupCall(row.telnyx_call_control_id) } catch {}
                  log.info('[telnyx hangup] answered agent ended — dropped caller')
                } else {
                  log.info('[telnyx hangup] a ringing agent leg ended — leaving the call up', { callControlId })
                }
              }
            }
          }
        } catch (e) { console.error('[telnyx hangup teardown] failed', e) }
        // Fall through to the normal hangup status handling below.
      }


      // The greeting finished playing — start recording the voicemail.
      if (eventType === 'call.speak.ended') {
        try {
          const { data: row } = await db.from('calls')
            .select('*, telnyx_integrations!inner(api_key)').eq('telnyx_call_control_id', callControlId).maybeSingle()
          const { data: c } = await db.from('calls').select('company_id, status').eq('telnyx_call_control_id', callControlId).maybeSingle()
          if (c?.status === 'voicemail_greeting') {
            const { data: integ2 } = await db.from('telnyx_integrations').select('api_key').eq('company_id', c.company_id).maybeSingle()
            if (integ2?.api_key) {
              const svc = new TelnyxService(integ2.api_key)
              await svc.recordStart(callControlId, { max_length_secs: 180 })
              await db.from('calls').update({ status: 'recording_voicemail' }).eq('telnyx_call_control_id', callControlId)
            }
          }
        } catch (e) { console.error('[telnyx voicemail record] failed', e) }
        return NextResponse.json({ ok: true })
      }

      // Voicemail recording is ready — attach it to the call.
      if (eventType === 'call.recording.saved') {
        try {
          const url = event.payload?.recording_urls?.mp3 || event.payload?.recording_urls?.wav || event.payload?.public_recording_urls?.mp3

          // A recording can now belong to either a voicemail or an answered
          // call, so check before marking it as voicemail — otherwise every
          // recorded conversation would be filed as one.
          const { data: recRow } = await db.from('calls')
            .select('id, company_id, conversation_id, status, is_voicemail')
            .or(`telnyx_call_control_id.eq.${callControlId},agent_call_control_id.eq.${callControlId}`)
            .maybeSingle()

          const isVoicemail = recRow?.is_voicemail ||
            ['voicemail_greeting', 'recording_voicemail'].includes(String(recRow?.status || ''))

          if (url && recRow && !isVoicemail) {
            await db.from('calls').update({ recording_url: url }).eq('id', recRow.id)

            // A recording proves the call connected — post its thread card now
            // (idempotent) so answered inbound calls appear in the inbox even
            // when the browser never posted one and the row's duration is 0.
            await ensureCallCard(db, recRow.id)

            // Transcribe, then summarise. Fire-and-forget: the recording is
            // already saved, and transcription can take a while.
            try {
              fetch(`${req.nextUrl.origin}/api/telnyx/transcribe`, {
                method: 'POST',
                headers: internalHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({
                  callId: recRow.id,
                  companyId: recRow.company_id,
                  conversationId: recRow.conversation_id,
                }),
              }).catch(() => {})
            } catch {}

            log.info('[telnyx record] saved for answered call', { callId: recRow.id })
            return NextResponse.json({ ok: true })
          }

          if (url) {
            await db.from('calls').update({
              recording_url: url,
              status: 'voicemail',
              is_voicemail: true,
            }).eq('telnyx_call_control_id', callControlId)
            try { await setCallPreview(db as any, recRow?.conversation_id, '📞 Voicemail') } catch {}
            // Tell the team (bell + phone), and transcribe it so the message
            // can be read without playing it.
            const { data: c } = await db.from('calls').select('id, company_id, conversation_id, from_number, caller_name, contact_id').eq('telnyx_call_control_id', callControlId).maybeSingle()
            if (c?.company_id) {
              await alertCall(db, c.company_id, c.conversation_id, 'New voicemail', c.caller_name || c.from_number || 'a caller')
              await emitCallEvent(db, 'voicemail.received', c.id)
              transcribeCall(req.nextUrl.origin, c.id, c.company_id, c.conversation_id)
            }
          }
        } catch (e) { console.error('[telnyx voicemail save] failed', e) }
        return NextResponse.json({ ok: true })
      }

      // No agent answered in time — Telnyx sends call.hangup on the child leg.
      // If the parent is still ringing agents, fall through to voicemail.
      if (eventType === 'call.hangup' && isOutbound) {
        try {
          // Find the parent this child (agent) leg belonged to. Match by the
          // exact leg relationship first (company-safe); only then fall back to a
          // recency guess — scoped to the last two minutes AND this connection's
          // company, so a hangup on one tenant's leg can never send another
          // tenant's still-ringing call to voicemail.
          let parentRow: any = null
          const { data: byLeg } = await db.from('calls')
            .select('*').contains('ringing_leg_ids', [callControlId]).limit(1)
          parentRow = byLeg?.[0] || null
          if (!parentRow) {
            const since = new Date(Date.now() - 2 * 60 * 1000).toISOString()
            const cid = await companyFromConnection(db, eventConnectionId)
            let q = db.from('calls')
              .select('*').eq('status', 'ringing_agents').gte('created_at', since)
            if (cid) q = q.eq('company_id', cid)
            const { data: parent } = await q.order('created_at', { ascending: false }).limit(1)
            parentRow = parent?.[0] || null
          }
          if (parentRow) {
            const { data: integ3 } = await db.from('telnyx_integrations').select('*').eq('company_id', parentRow.company_id).maybeSingle()
            if (integ3?.api_key && parentRow.telnyx_call_control_id) {
              const svc = new TelnyxService(integ3.api_key)

              // Stage 2 of the priority ring: the preferred agent didn't answer,
              // so fan out to everyone else BEFORE falling back to voicemail. Only
              // while the call is still ringing (not bridged) and a fan-out is
              // pending — otherwise this is a normal no-answer → voicemail.
              const rs: any = (parentRow as any).routing_state
              // An agent who came free mid-ring was dialled in late
              // (/api/telnyx/ring-me). While that leg is still ringing, another
              // leg ending must NOT send the caller to voicemail.
              const late: any[] = Array.isArray(rs?.late_legs) ? rs.late_legs : []
              if (late.length) {
                const mine = late.find(l => l.leg === callControlId)
                const othersRinging = late.some(l => l.leg !== callControlId && !l.ended)
                if (mine) {
                  try { await db.from('calls').update({ routing_state: { ...rs, late_legs: late.map(l => l.leg === callControlId ? { ...l, ended: true } : l) } }).eq('id', parentRow.id) } catch {}
                }
                if (othersRinging && parentRow.status === 'ringing_agents') {
                  log.info('[telnyx hangup] a leg ended but a late agent is still ringing — keeping the caller', { callControlId })
                  return NextResponse.json({ ok: true })
                }
              }
              if (rs?.pending && parentRow.status === 'ringing_agents' && Array.isArray(rs.targets) && rs.targets.length) {
                const newLegs: string[] = []
                for (const sipTarget of rs.targets) {
                  try {
                    const child = await svc.createChildCall({
                      connection_id: rs.connId,
                      to: sipTarget,
                      from: rs.from || parentRow.from_number,
                      timeout_secs: Number(rs.ring) || 25,
                      link_to: parentRow.telnyx_call_control_id,
                      webhook_url: `${new URL(req.url).origin}/api/telnyx/webhook`,
                    })
                    const legId = (child as any)?.data?.call_control_id || null
                    if (legId) newLegs.push(legId)
                  } catch (e: any) { console.error('[telnyx priority fanout] dial failed', sipTarget, e?.message || e) }
                }
                // Clear the flag either way so this only fans out once.
                if (newLegs.length) {
                  const existingLegs: string[] = Array.isArray(parentRow.ringing_leg_ids) ? parentRow.ringing_leg_ids : []
                  await db.from('calls').update({
                    ringing_leg_ids: Array.from(new Set([...existingLegs, ...newLegs])),
                    routing_state: { ...rs, pending: false },
                  }).eq('id', parentRow.id)
                  log.info('[telnyx priority fanout] rang remaining agents', { count: newLegs.length })
                  return NextResponse.json({ ok: true })
                }
                try { await db.from('calls').update({ routing_state: { ...rs, pending: false } }).eq('id', parentRow.id) } catch {}
              }

              // Voicemail is only for a call nobody answered. A leg also ends
              // when a colleague answered (we hang up the other phones) or when
              // one person declines while others are still ringing — sending
              // the caller to voicemail then played the greeting over a live
              // conversation, or cut off phones that were still ringing.
              if (parentRow.status !== 'ringing_agents') {
                log.info('[telnyx hangup] leg ended on a call that is no longer ringing — no voicemail', { callControlId, status: parentRow.status })
                return NextResponse.json({ ok: true })
              }
              const otherLegs = [
                ...(Array.isArray(parentRow.ringing_leg_ids) ? parentRow.ringing_leg_ids : []),
                parentRow.agent_call_control_id,
              ].filter((id: string) => id && id !== callControlId)
              if (await anyLegRinging(svc, otherLegs)) {
                log.info('[telnyx hangup] a leg ended but other phones are still ringing — keeping the caller', { callControlId })
                return NextResponse.json({ ok: true })
              }

              // Record WHY the agent leg ended so Call Diagnostics can tell a
              // real no-answer (normal_clearing / timeout after ringing the full
              // window) apart from an agent leg that failed instantly — a
              // call_rejected / SIP error means the browser's SIP endpoint
              // wasn't reachable, which is the usual "rings once → voicemail".
              const legCause = payload?.hangup_cause || payload?.hangup_source || 'no_answer'
              const rungCount = Array.isArray(parentRow.ringing_leg_ids) ? parentRow.ringing_leg_ids.length : 0
              const voicemailOn = integ3.voicemail_enabled !== false
              // Claim the call: only the first leg to get here moves it on, so
              // legs ending together can't play the greeting twice.
              const { data: claimed } = await db.from('calls').update({
                ...(voicemailOn ? { status: 'voicemail_greeting', is_voicemail: true } : { status: 'no_answer' }),
                // On `cause` (not transcription — that's overwritten by the
                // voicemail recording's transcript) so it survives to show in
                // Call Diagnostics' "Hangup cause".
                cause: `agent_leg_ended: ${legCause} (rung ${rungCount})`,
                routing_state: { ...(rs || {}), no_answer: true },
              }).eq('id', parentRow.id).eq('status', 'ringing_agents').select('id')
              if (!claimed?.length) return NextResponse.json({ ok: true })

              if (voicemailOn) {
                await svc.speak(parentRow.telnyx_call_control_id, integ3.voicemail_greeting || 'Please leave a message after the tone.')
              } else {
                await svc.hangupCall(parentRow.telnyx_call_control_id)
              }
            }
          }
        } catch (e) { console.error('[telnyx no-answer voicemail] failed', e) }
        return NextResponse.json({ ok: true })
      }

      if (callControlId || sessionId) {
        const statusMap: Record<string, string> = {
          'call.initiated': 'initiated',
          'call.ringing': 'ringing',
          'call.answered': 'answered',
          'call.hangup': 'completed',
        }
        const status = statusMap[eventType] || eventType.replace('call.', '')
        const update: any = { status }
        let hangupCallRowId = ''
        let hangupRow: any = null
        if (eventType === 'call.hangup') {
          update.ended_at = new Date().toISOString()
          const dur = payload?.call_duration_secs || payload?.duration_secs || 0
          if (dur) update.duration_seconds = dur
          // A hangup with no talk time and that was never answered is a MISSED
          // call, not "completed". Telnyx sends hangup_cause / hangup_source we
          // can lean on, but duration 0 + not-answered is the reliable signal.
          const answered = payload?.hangup_cause === 'normal_clearing' && dur > 0
          // Only downgrade to missed for inbound calls that never connected;
          // don't clobber a voicemail state the inbound flow already set.
          const { data: existing } = await db.from('calls')
            .select('id, company_id, status, is_voicemail, conversation_id, ended_at, caller_name, from_number').or(`telnyx_call_control_id.eq.${callControlId},telnyx_call_session_id.eq.${sessionId}`).maybeSingle()
          if (isInbound && existing?.status === 'voicemail_greeting') {
            // Hung up during the greeting: no message was left, so it's a
            // missed call (and gets the missed-call alert), not a voicemail.
            update.status = 'missed'
            update.is_voicemail = false
          } else if (existing?.is_voicemail || String(existing?.status || '').startsWith('voicemail')) {
            update.status = 'voicemail'
          } else if (isInbound && !answered && !dur) {
            update.status = 'missed'
          } else if (dur > 0) {
            update.status = 'completed'
          }
          hangupCallRowId = existing?.id || ''
          hangupRow = existing
          // Reflect the outcome in the inbox list. A voicemail hangup shows
          // "Missed call" provisionally; call.recording.saved upgrades it to
          // "Voicemail" if the caller actually left a message.
          if (isInbound && existing?.conversation_id) {
            const preview = update.status === 'completed'
              ? (dur ? `📞 Call ended · ${Math.floor(dur / 60)}:${String(dur % 60).padStart(2, '0')}` : '📞 Call ended')
              : '📞 Missed call'
            try { await setCallPreview(db as any, existing.conversation_id, preview) } catch {}
          }
        }
        await db.from('calls').update(update).or(`telnyx_call_control_id.eq.${callControlId},telnyx_call_session_id.eq.${sessionId}`)
        // On hangup, ensure a connected call has its thread card (idempotent).
        // ensureCallCard re-reads the freshly-updated row, so it sees the final
        // status/duration. Skipped internally for voicemail/missed/unconnected.
        if (hangupCallRowId) await ensureCallCard(db, hangupCallRowId)
        if (hangupCallRowId && update.status === 'missed') {
          await emitCallEvent(db, 'call.missed', hangupCallRowId)
          // Only on the first hangup for this call (a retried webhook finds
          // ended_at already set), so nobody gets the alert twice.
          if (!hangupRow?.ended_at && hangupRow?.company_id) {
            await alertCall(db, hangupRow.company_id, hangupRow.conversation_id, 'Missed call', hangupRow.caller_name || hangupRow.from_number || 'a caller')
          }
        }
        // The caller has hung up on a call nobody answered (rang out, hung up
        // at the greeting, or left a voicemail): text them back if switched on.
        // Once per call — a retried webhook finds ended_at already set.
        if (hangupCallRowId && isInbound && !hangupRow?.ended_at && hangupRow?.company_id && (update.status === 'missed' || update.status === 'voicemail')) {
          queueMissedCallText({ db, companyId: hangupRow.company_id, callId: hangupCallRowId })
        }
      }
      return NextResponse.json({ ok: true })
    }

    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('Telnyx webhook error:', err)
    await logWebhookEvent({ source: 'telnyx', status: 'error', error: err?.message })
    // Always 200 so Telnyx doesn't retry-storm us
    return NextResponse.json({ ok: true })
  }
}
