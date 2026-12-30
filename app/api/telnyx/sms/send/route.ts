import { NextRequest, NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { toE164 } from '@/lib/telnyx-service'
import { resolveSmsSender, isLandlineRejection, SmsTooLongError, smsParts } from '@/lib/sms-provider'
import { quoteSend } from '@/lib/sms-credits'
import { smsTooLongReason, SMS_MAX_CHARS } from '@/lib/sms-segments'
import { trackLinks, applyTrackedLinks, type TrackedLink } from '@/lib/link-tracking'
import { isExternalSendBlocked, DEMO_BLOCK_MESSAGE, logBlockedSend } from '@/lib/demo-guard'
import { SmsQuotaError } from '@/lib/sms-quota'
import { requireCompanyAccess } from '@/lib/company-access'
import { isInternalCall } from '@/lib/internal-call'
import { assertMayText } from '@/lib/sms-consent'
import { canTextFrom } from '@/lib/missed-call-text-settings'
import { isFromNumberRejection } from '@/lib/missed-call-text'
import { businessNumbers } from '@/lib/business-numbers'
import { phoneKey } from '@/lib/phone'
import { replyLineFor } from '@/lib/location-lines'

// Twilio's limits for one picture message (MMS): 10 media, 5 MB in total.
// A little under 5 MB, for headers and carriers that count slightly differently.
const MMS_MAX_MEDIA = 10
const MMS_MAX_BYTES = 4.5 * 1024 * 1024

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

// Send an SMS to a conversation's visitor and log it in the thread.
// Attachments are sent as short Colvy links (not raw MMS media) so large
// videos aren't rejected and images aren't downscaled by the carrier.
export async function POST(req: NextRequest) {
  // Hoisted so the catch can still see which conversation this was for.
  let conversationId: string | undefined
  try {
    // skipChatMessage: deliver the SMS but DON'T log it as a chat message. Used
    // when the chat already shows a richer version (e.g. a payment card), so the
    // customer doesn't see the same thing twice with a long raw link.
    const body0 = await req.json()
    // checkOptOut: a staff action that sends something on its own (an upload
    // link) asks for the opt-out check that every automated text gets.
    const { companyId, to, text, senderName, attachments, skipChatMessage, checkOptOut, fromPerson } = body0
    // from: send from this business line instead of the usual texting number
    // (a text back comes from the number the customer rang). Honoured only
    // for the business's own lines that can text; anything else is ignored.
    const fromWanted: string = typeof body0.from === 'string' ? body0.from : ''
    // The inbox shows a reply as "Sending…" under an id it picked, and the
    // message is saved under that id, so the bubble becomes the sent message.
    const clientMessageId: string | null = typeof body0.clientMessageId === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body0.clientMessageId) ? body0.clientMessageId : null
    conversationId = body0.conversationId
    if (!companyId) return NextResponse.json({ error: 'Missing companyId' }, { status: 400 })

    const db = admin()
    const internal = isInternalCall(req)
    // Everything a send needs to look up, read at once (an inbox reply used to
    // wait on a dozen reads one after another before the text even left):
    // the conversation (owner, mobile, line, outlet), the demo guard, the
    // provider, and the price check. They only read, and nothing is sent or
    // answered from them until access is confirmed below, so for a signed-in
    // caller they start alongside that check.
    const readConv = async (): Promise<any> => {
      if (!conversationId) return null
      const full = await db.from('conversations')
        .select('company_id, contact_id, sms_number, channel_number, assigned_location_id, location_id')
        .eq('id', conversationId).maybeSingle()
      if (!full.error) return full.data || null
      // A database without one of those columns: the owner check alone, as before.
      const { data } = await db.from('conversations').select('company_id, contact_id').eq('id', conversationId).maybeSingle()
      return data || null
    }
    const startLookups = () => Promise.all([
      readConv(),
      isExternalSendBlocked(companyId, db),
      resolveSmsSender(db, companyId),
    ])
    // The price check for the text as typed; a send whose text changes on the
    // way (attachment or tracked links) is priced afresh.
    const startQuote = () => smsTooLongReason(text) ? null : quoteSend(db, companyId, smsParts(text || '')).catch(() => null)
    const early = internal || /^Bearer\s+\S/i.test(req.headers.get('authorization') || '')
    const lookupsP = early ? startLookups() : null
    const quoteP = early ? startQuote() : null
    // Texts go out on the workspace's own number (and cost money), so only its
    // members (Bearer) or our own server routes may send. A conversation id
    // must belong to the same workspace.
    if (!internal && !(await requireCompanyAccess(req, db, companyId)).ok) {
      lookupsP?.catch(() => {})
      return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
    }
    const [conv, blocked, sender] = await (lookupsP || startLookups())
    const quote = quoteP || startQuote()
    if (conv && conv.company_id !== companyId) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
    const threadContactId: string | null = conv?.contact_id || null
    if (blocked) { logBlockedSend(companyId, 'sms', db); return NextResponse.json({ error: DEMO_BLOCK_MESSAGE }, { status: 403 }) }

    // Longer than one text can carry: say so now, before any link is made or
    // anything charged. The provider refused it with only an error code, so
    // the inbox could say no more than "couldn't be sent".
    const tooLong = smsTooLongReason(text)
    if (tooLong) return NextResponse.json({ error: tooLong, reason: 'too_long', length: String(text || '').length, limit: SMS_MAX_CHARS }, { status: 400 })

    // Whichever provider this company sends SMS through (Telnyx by default,
    // Twilio when selected). One uniform sender — the rest of this route no
    // longer cares which carrier is underneath.
    if (!sender) {
      return NextResponse.json({ error: 'SMS not configured (connect Telnyx or Twilio with a number)' }, { status: 400 })
    }

    // Resolve destination number
    let dest = to
    if (!dest && conversationId) {
      if (conv && 'sms_number' in conv) dest = conv.sms_number
      else {
        const { data: c } = await db.from('conversations').select('sms_number').eq('id', conversationId).maybeSingle()
        dest = c?.sms_number
      }
    }
    const e164 = toE164(dest || '')
    if (!e164) return NextResponse.json({ error: 'No valid destination mobile number' }, { status: 400 })

    // The opt-out guard (lib/sms-consent) for every automated or system text:
    // our own server routes (AI replies, auto-replies, reminders, order
    // updates, campaigns…) and staff actions that ask for it. A message staff
    // type themselves goes as typed; the inbox warns them about an opt-out.
    if (isInternalCall(req) || checkOptOut === true) {
      try { await assertMayText(db, companyId, e164, threadContactId) }
      catch (e: any) {
        if (e?.name !== 'SmsOptOutError') throw e
        // reason: 'opted_out', or 'unknown' when it couldn't be checked (worth a retry later).
        return NextResponse.json({ error: e.message, optedOut: true, reason: e.reason }, { status: 409 })
      }
    }

    // Build the message body — append short links for any attachments.
    // Media goes to /m/<code> (a friendly viewer that renders the image/video on
    // mobile) rather than a raw storage URL, which often just downloads or looks
    // like spam in a text message.
    let body = text || ''
    let trackedLinks: TrackedLink[] = []
    const atts = Array.isArray(attachments) ? attachments : []
    // When the provider carries real MMS (Twilio), photos go as actual picture
    // messages; everything else (and every attachment on Telnyx) still goes as a
    // short /m/ link. Videos/large files stay link-based even on MMS providers so
    // they can't be rejected for exceeding the carrier's MMS size cap.
    const mmsUrls: string[] = []
    const mmsSizes: number[] = []
    const isImageAtt = (a: any) => a?.kind === 'image' || String(a?.type || '').startsWith('image/')
    if (atts.length > 0) {
      // Send media links on the COMPANY's own subdomain (roxyaquarium.colvy.com)
      // rather than the bare Colvy domain — it looks like the business, which
      // matters a lot for trust in an SMS.
      const base = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
      let origin = base
      try {
        const { data: co } = await db.from('companies').select('slug').eq('id', companyId).maybeSingle()
        const u = new URL(base)
        if (co?.slug && u.hostname.endsWith('colvy.com')) {
          origin = `${u.protocol}//${co.slug}.colvy.com`
        }
      } catch {}
      const links: string[] = []
      for (const a of atts) {
        // Photo on an MMS-capable provider → send the real image, no link needed.
        // (A photo too big for one picture message goes as a link instead.)
        const bytes = Number(a?.size) || 0
        if (sender.supportsMms && isImageAtt(a) && a.url && bytes <= MMS_MAX_BYTES) { mmsUrls.push(a.url); mmsSizes.push(bytes); continue }
        try {
          // A per-attachment expiry (set in the composer's media preview) makes
          // the /m/ viewer stop serving the file after the deadline. 'access'
          // mode just revokes access; 'delete' also purges the media via the
          // expire-media cron. Patched separately so a pre-migration DB still
          // creates the link.
          const expiresAt: string | null = a.expires_at || null
          const expiryMode: string = a.expiry_mode === 'delete' ? 'delete' : 'access'
          // Reuse an existing link for this exact file in this conversation,
          // so the same image can't go out as two different links. A fresh
          // expiry choice still updates the existing link's deadline.
          const { data: existing } = await db.from('short_links')
            .select('code').eq('company_id', companyId).eq('target_url', a.url).limit(1)
          if (existing?.[0]?.code) {
            if (expiresAt) {
              try { await db.from('short_links').update({ expires_at: expiresAt, expiry_mode: expiryMode }).eq('code', existing[0].code).eq('company_id', companyId) } catch {}
            }
            links.push(`${origin}/m/${existing[0].code}`)
            continue
          }
          const code = Math.random().toString(36).slice(2, 8)
          await db.from('short_links').insert({
            code, company_id: companyId, target_url: a.url, label: a.name,
            kind: 'media', conversation_id: conversationId || null,
          })
          if (expiresAt) {
            try { await db.from('short_links').update({ expires_at: expiresAt, expiry_mode: expiryMode }).eq('code', code).eq('company_id', companyId) } catch {}
          }
          links.push(`${origin}/m/${code}`)
        } catch {
          links.push(a.url) // fall back to the raw URL if the shortlink insert fails
        }
      }
      // De-dupe in case the same file was passed twice.
      const uniqueLinks = Array.from(new Set(links))
      if (uniqueLinks.length) body = (body ? body + '\n' : '') + uniqueLinks.join('\n')
    }
    // Allow a bare photo (real MMS) with no caption; otherwise require some text.
    if (!body.trim() && mmsUrls.length === 0) return NextResponse.json({ error: 'Nothing to send' }, { status: 400 })

    // Rewrite any URLs in the message to trackable {company}.colvy.com/l/<code>
    // links so we can report on clicks. Fail-safe: on any error the original
    // URL is kept, so tracking can never block the message going out.
    try {
      // Pull the conversation's contact/outlet so clicks can be attributed to a
      // customer, agent and outlet in Link Reports.
      let convMeta: any = conv && 'assigned_location_id' in conv ? conv : null
      if (conversationId && !convMeta && /https?:\/\//i.test(body)) {
        const { data } = await db.from('conversations')
          .select('contact_id, assigned_location_id').eq('id', conversationId).maybeSingle()
        convMeta = data
      }
      const tracked = await trackLinks(body, {
        companyId,
        conversationId: conversationId || undefined,
        contactId: convMeta?.contact_id || undefined,
        locationId: convMeta?.assigned_location_id || undefined,
        sentBy: senderName || undefined,
        channel: 'sms',
      })
      body = tracked.text
      trackedLinks = tracked.links
    } catch {}

    // Twilio delivery receipts (for campaign reporting) come back to the Twilio
    // webhook, so give it a public status-callback URL.
    const statusCallback = sender.provider === 'twilio'
      ? `${(process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com').replace(/\/$/, '')}/api/twilio/webhook`
      : undefined
    // A picture message carries at most 10 images and about 5 MB, so more
    // photos than that went out as one request Twilio rejected — the whole
    // message failed ("couldn't be sent") at around 10 photos. Split them into
    // as many picture messages as needed; the text rides on the first.
    const batches: string[][] = []
    let cur: string[] = [], curBytes = 0
    mmsUrls.forEach((u, i) => {
      const b = mmsSizes[i] || 0
      if (cur.length && (cur.length >= MMS_MAX_MEDIA || curBytes + b > MMS_MAX_BYTES)) { batches.push(cur); cur = []; curBytes = 0 }
      cur.push(u); curBytes += b
    })
    if (cur.length) batches.push(cur)
    let fromLine: string | undefined
    // A reply in a conversation goes out on that shop's own line when it has
    // one: the number the customer texted, else their location's number
    // (lib/location-lines). With one shared number this is the usual number.
    let lineWanted = fromWanted
    if (!lineWanted && conversationId) {
      try { lineWanted = (await replyLineFor(db, companyId, conversationId, conv)) || '' } catch {}
    }
    if (lineWanted) {
      try {
        const f = toE164(lineWanted)
        if (f && canTextFrom(f) && phoneKey(f) !== phoneKey(sender.from) && (await businessNumbers(db, companyId)).lines.has(phoneKey(f))) fromLine = f
      } catch {}
    }
    // A low-balance top-up after the charge waits until the reply is answered.
    const later = (run: () => Promise<unknown>) => { try { after(run) } catch { run().catch(() => {}) } }
    let result
    try {
      result = await sender.send({ to: e164, text: body, mediaUrls: batches[0], statusCallback, quote, later, ...(fromLine ? { from: fromLine } : {}) })
    } catch (e) {
      // That line isn't set up for texting after all: the usual number instead.
      if (!fromLine || !isFromNumberRejection(e)) throw e
      fromLine = undefined
      result = await sender.send({ to: e164, text: body, mediaUrls: batches[0], statusCallback, later })
    }
    const providerMessageId = result.id
    // The rest of the photos. The first message (and its text) already went, so
    // a failure here is reported rather than failing the whole send.
    let mediaNotSent = 0
    for (const batch of batches.slice(1)) {
      try { await sender.send({ to: e164, text: '', mediaUrls: batch, statusCallback, ...(fromLine ? { from: fromLine } : {}) }) }
      catch (e: any) { mediaNotSent += batch.length; console.error('[sms/send] extra MMS batch failed', e?.message || e) }
    }

    // Log into the conversation thread as an agent message sent via SMS
    if (conversationId && !skipChatMessage) {
      // The thread shows the same tracked short links the customer received,
      // so the inbox can show a link card with opens / device / city.
      const threadText = applyTrackedLinks(text || '', trackedLinks)
      // The message and the conversation are written together; the inbox
      // shows the reply from the row handed back.
      const msgRow = {
        conversation_id: conversationId,
        company_id: companyId,
        sender_type: 'agent',
        sender_name: senderName || 'Agent',
        content: threadText || (atts.length ? 'Sent attachment link' : ''),
        attachments: atts,
        delivery_channel: 'sms',
        telnyx_message_id: providerMessageId,
        // Colvy's own (a receipt, a booking, an invoice) is about the customer: not for the website chat.
        metadata: { ...(trackedLinks.length ? { links: trackedLinks } : {}), ...(internal && !fromPerson ? { notice: true } : {}) },
      }
      const insertP = (async () => {
        let r: any = await db.from('messages').insert({ ...msgRow, ...(clientMessageId ? { id: clientMessageId } : {}) }).select('*').maybeSingle()
        // That id is taken (a repeat): the text has gone, so log it under a new one.
        if (r?.error && clientMessageId) r = await db.from('messages').insert(msgRow).select('*').maybeSingle()
        return r
      })().then(async (r: any) => {
        const row = r?.data || null
        if (row?.id && trackedLinks.length) {
          try { await db.from('short_links').update({ message_id: row.id }).in('code', trackedLinks.map(l => l.code)) } catch {}
        }
        return row
      })
      const convP = db.from('conversations').update({
        last_message: applyTrackedLinks(text || '', trackedLinks) || 'Attachment',
        last_message_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        // The conversation has MOVED to SMS. Without this it kept claiming to be
        // a live-chat enquiry forever — so the inbox badge, the sidebar channel
        // and the "Currently on: <page>" banner all showed stale web-widget data
        // for someone who is actually texting.
        channel: 'sms',
        // Record the mobile we texted, so the customer's REPLY fast-path matches
        // back to THIS conversation instead of spawning a new "+61…" thread.
        sms_number: e164,
        sms_enabled: true,
      }).eq('id', conversationId)
      const [inserted] = await Promise.all([insertP, convP])
      return NextResponse.json({ ok: true, id: providerMessageId, ...(inserted ? { message: inserted } : {}), ...(mediaNotSent ? { mediaNotSent } : {}) })
    } else if (!conversationId && dest && !skipChatMessage) {
      // Brand-new outbound message (from the composer) — find or create a
      // conversation for this number so the sent SMS shows as a thread.
      const norm = (p: string) => (p || '').replace(/\D/g, '').slice(-9)
      let convId: string | null = null
      // Try to match an existing contact + their most recent conversation.
      const { data: cts } = await db.from('contacts').select('id, name, phone').eq('company_id', companyId).limit(500)
      const contact = (cts || []).find((c: any) => c.phone && norm(c.phone) === norm(dest))
      if (contact) {
        const { data: existing } = await db.from('conversations')
          .select('id').eq('company_id', companyId).eq('contact_id', contact.id)
          .order('last_message_at', { ascending: false }).limit(1).maybeSingle()
        if (existing?.id) convId = existing.id
      }
      if (!convId) {
        const { data: created } = await db.from('conversations').insert({
          company_id: companyId,
          contact_id: contact?.id || null,
          subject: contact?.name || dest,
          channel: 'sms',
          status: 'open',
          sms_number: e164,
          last_message: body.slice(0, 120),
          last_message_at: new Date().toISOString(),
        }).select('id').maybeSingle()
        convId = created?.id || null
      }
      if (convId) {
        await db.from('messages').insert({
          conversation_id: convId, company_id: companyId, sender_type: 'agent',
          content: body, delivery_channel: 'sms',
          ...(internal && !fromPerson ? { metadata: { notice: true } } : {}),
        })
        await db.from('conversations').update({
          last_message: body.slice(0, 120), last_message_at: new Date().toISOString(),
          channel: 'sms', sms_number: e164, status: 'open',
        }).eq('id', convId)
      }
      return NextResponse.json({ ok: true, id: providerMessageId, conversationId: convId, ...(mediaNotSent ? { mediaNotSent } : {}) })
    }

    return NextResponse.json({ ok: true, id: providerMessageId, ...(mediaNotSent ? { mediaNotSent } : {}) })
  } catch (err: any) {
    // Grew past what one text can carry on the way out (attachment links).
    if (err instanceof SmsTooLongError) {
      return NextResponse.json({ error: err.message, reason: 'too_long', length: err.length, limit: SMS_MAX_CHARS }, { status: 400 })
    }
    // Plan doesn't include SMS, or the monthly allowance is used up — answer
    // 402 with the reason so the composer and campaign runner can surface it
    // as an upgrade/limit message rather than a generic failure.
    if (err instanceof SmsQuotaError) {
      // Fields are only ever added (the mobile app reads error / reason):
      // 'credit' = past the allowance with not enough prepaid credit.
      return NextResponse.json({
        error: err.message, reason: err.reason, limit: err.limit, used: err.used,
        ...(err.shortfallCents != null ? { shortfallCents: err.shortfallCents } : {}),
        ...(err.balanceCents != null ? { balanceCents: err.balanceCents } : {}),
        ...(err.reason !== 'plan' && err.canTopUp !== false ? { topUpUrl: '/admin/billing#sms-credits' } : {}),
      }, { status: 402 })
    }
    // The carrier just told us this number is not a mobile. Remember it on the
    // contact so the next send skips the doomed round trip — the lookup that
    // normally fills this in costs money per number, and a refusal is the same
    // answer for free.
    try {
      if (isLandlineRejection(err) && conversationId) {
        const db2 = admin()
        const { data: conv } = await db2.from('conversations')
          .select('contact_id').eq('id', conversationId).maybeSingle()
        if (conv?.contact_id) {
          await db2.from('contacts')
            .update({ line_type: 'landline', line_type_checked_at: new Date().toISOString() })
            .eq('id', conv.contact_id)
        }
      }
    } catch { /* best-effort; never changes what the caller is told */ }
    return NextResponse.json({ error: err.message }, { status: 500 })
  }
}
