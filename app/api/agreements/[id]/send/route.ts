import { NextRequest } from 'next/server'
import { audit } from '@/lib/activity-logging'
import { internalHeaders } from '@/lib/internal-call'
import { sendCustomerEmail } from '@/lib/customer-email'
import { agreementEmailHtml } from '@/lib/booking-email'
import { hidesPoweredBy } from '@/lib/branding'
import { isExternalSendBlocked } from '@/lib/demo-guard'
import {
  agreementsDb, agreementsAccess, loadAgreement, loadCompany, companyTz, todayIn, newPublicToken, json, clip, failed,
  documentOf, hashOf, businessView, signerOf, agreementUrl, logEvent, noteInConversation, logName,
} from '@/lib/agreements/server'
import { dayText, isEmptyDoc, unfilled } from '@/lib/agreements/core'

export const dynamic = 'force-dynamic'

// POST { companyId, channel: 'sms' | 'email' | 'link', to?, message?, subject?, preview?, allowBlanks? }
// Send an agreement to be signed. The first send freezes the wording they'll
// read; sending again is a reminder with the same wording and the same link.
// preview: the message and where it would go, sending nothing.

type Ctx = { params: Promise<{ id: string }> }

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const { id } = await ctx.params
    const db = agreementsDb()
    const b = await req.json().catch(() => ({}))
    const companyId = String(b.companyId || '')
    const me = await agreementsAccess(req, db, companyId)
    if (!me.ok) return me.response
    const a = await loadAgreement(db, companyId, id, me.manager)
    if (!a) return json({ error: 'Agreement not found.' }, 404)
    if (a.status !== 'draft' && a.status !== 'sent') return json({ error: `This agreement is ${a.status}, so it can’t be sent.` }, 409)
    const channel: 'sms' | 'email' | 'link' = ['sms', 'email', 'link'].includes(b.channel) ? b.channel : 'link'
    // A text shows in the Inbox with its link, where the whole team could open it.
    if (channel === 'sms' && a.admins_only) return json({ error: 'This agreement is only for owners and admins, and texts show in the team’s Inbox. Email it or copy the link instead.' }, 400)

    const company = await loadCompany(db, companyId)
    const today = todayIn(companyTz(company))
    const { data: contact } = a.contact_id ? await db.from('contacts').select('id, name, email, phone').eq('company_id', companyId).eq('id', a.contact_id).maybeSingle() : { data: null }
    const draft = a.status === 'draft', signer = signerOf(a, contact)
    const { final } = documentOf(a, company, contact)
    const doc = draft ? final : a.sent_doc
    if (draft) {
      if (isEmptyDoc(a.body)) return json({ error: 'Write the agreement before sending it.' }, 400)
      const blanks = unfilled(final)
      if (blanks.length && b.allowBlanks !== true) return json({ error: `Fill in ${blanks.length === 1 ? 'this blank' : 'these blanks'} first: ${blanks.slice(0, 6).join(', ')}${blanks.length > 6 ? '…' : ''}`, blanks }, 400)
    }
    if (a.expires_on && String(a.expires_on).slice(0, 10) < today) return json({ error: `The “sign by” date (${dayText(String(a.expires_on).slice(0, 10))}) has passed. ${draft ? 'Change it' : 'Press “Change it” to move it'} before sending.` }, 400)

    // The link is made once and kept, so the message previewed is the one that goes.
    let token = a.token as string | null
    if (!token) {
      await db.from('agreements').update({ token: newPublicToken() }).eq('company_id', companyId).eq('id', id).is('token', null)
      token = (await db.from('agreements').select('token').eq('company_id', companyId).eq('id', id).maybeSingle()).data?.token || null
      if (!token) return json({ error: 'Couldn’t make the link. Please try again.' }, 500)
    }
    const url = agreementUrl(company, token), first = String(signer.name || '').trim().split(/\s+/)[0]
    const to = clip(b.to, 200) || (channel === 'sms' ? signer.phone : channel === 'email' ? signer.email : '') || ''
    const message = clip(b.message, 1500) || `Hi${first ? ` ${first}` : ''}, ${draft ? '' : 'a reminder that '}${company?.name || 'we'} ${draft ? 'has sent you' : 'is waiting for you to sign'} “${doc.title}”${draft ? ' to read and sign' : ''}. Open it here: ${url}`
    const subject = clip(b.subject, 200) || `${draft ? 'Please sign' : 'Reminder to sign'}: ${doc.title}`
    if (b.preview) return json({ to, message, subject, url })

    if (channel !== 'link') {
      if (!to) return json({ error: channel === 'sms' ? 'Add their mobile number first.' : 'Add their email address first.' }, 400)
      if (channel === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return json({ error: 'That email address doesn’t look right.' }, 400)
      if (!message.includes(url)) return json({ error: 'Keep the link in the message so they can open it.' }, 400)
      if (await isExternalSendBlocked(companyId, db)) return json({ error: 'Sending is switched off in this demo workspace. Copy the link instead.' }, 403)
    }

    // 1. Freeze the wording and open the link, then deliver: they never get a
    //    link that isn't ready. Only if nothing changed since it was read above.
    const now = new Date().toISOString()
    const patch: any = { updated_at: now, sent_via: channel }
    if (draft) Object.assign(patch, { status: 'sent', sent_at: now, viewed_at: null, sent_doc: { ...final, business: businessView(company), signer: signer.name || null }, sent_hash: hashOf(final) })
    // An address typed here is kept on this agreement (their signed copy goes there), never on the customer.
    if (channel === 'email' && to.toLowerCase() !== signer.email.toLowerCase()) patch.signer_email = to
    if (channel === 'sms' && to.replace(/\D/g, '') !== signer.phone.replace(/\D/g, '')) patch.signer_phone = to
    const { data: rows, error } = await db.from('agreements').update(patch).eq('company_id', companyId).eq('id', id).eq('status', a.status).eq('updated_at', a.updated_at).select('*')
    if (error) throw error
    if (!rows?.length) return json({ error: 'This agreement just changed. Refresh, check it, and send it again.' }, 409)

    // 2. Deliver it.
    let delivered = channel === 'link', warning = ''
    if (channel === 'sms') {
      try {
        const r = await fetch(`${req.nextUrl.origin}/api/telnyx/sms/send`, {
          method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ companyId, conversationId: a.conversation_id || undefined, to, text: message, senderName: me.name }),
        })
        const d: any = await r.json().catch(() => ({}))
        delivered = r.ok && d?.ok !== false
        if (!delivered) warning = d?.optedOut ? 'They’ve opted out of texts. Email it or copy the link.' : (d?.error || 'The text didn’t send. Copy the link instead.')
        else if (d.conversationId && !a.conversation_id) await db.from('agreements').update({ conversation_id: d.conversationId }).eq('company_id', companyId).eq('id', id)
      } catch { warning = 'The text didn’t send. Copy the link instead.' }
    } else if (channel === 'email') {
      const words = message.split(url).join('').replace(/\s*(open it here|sign it here|read and sign it here|here it is)\s*:?\s*$/i, '').replace(/[\s:]+$/, '').trim()
      delivered = await sendCustomerEmail(db, company, {
        to, subject, text: message,
        html: agreementEmailHtml({
          kind: 'sign', business: company?.name || 'us', logoUrl: company?.logo_url, accent: company?.accent_color, hideBadge: await hidesPoweredBy(db, companyId, company).catch(() => false),
          title: doc.title, url, message: words, resent: !draft, expires: a.expires_on ? dayText(String(a.expires_on).slice(0, 10)) : null,
        }),
      })
      if (!delivered) warning = 'The email didn’t send. Copy the link instead.'
    }

    const how = channel === 'sms' ? `by text to ${to}` : channel === 'email' ? `by email to ${to}` : 'as a link'
    await logEvent(db, a, draft ? 'sent' : 'reminded', `${draft ? 'Sent' : 'Sent again'} ${how}${delivered ? '' : ' (it didn’t go through)'}`, { id: me.userId, name: me.name })
    if (delivered && channel === 'email') await noteInConversation(db, rows[0], `Emailed “${doc.title}” to ${to} to sign`)
    await audit(req, db, companyId, 'agreement_sent', `${draft ? 'Sent' : 'Re-sent'} ${logName(a, doc.title)}${a.admins_only ? '' : ` ${how}`}`, { agreement_id: id, channel })
    return json({ ok: true, url, delivered, warning: warning || null })
  } catch (e: any) { return failed(e, 'The agreement couldn’t be sent. Please try again.') }
}
