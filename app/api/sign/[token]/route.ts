import { NextRequest } from 'next/server'
import { audit } from '@/lib/activity-logging'
import { checkBurst, callerKey } from '@/lib/rate-limit'
import { requestIp } from '@/lib/turnstile'
import { hidesPoweredBy } from '@/lib/branding'
import { sendCustomerEmail } from '@/lib/customer-email'
import { agreementEmailHtml } from '@/lib/booking-email'
import { isExternalSendBlocked } from '@/lib/demo-guard'
import { agreementsDb, loadCompany, companyTz, todayIn, json, clip, failed, businessView, agreementUrl, logEvent, noteInConversation, tellTeam } from '@/lib/agreements/server'
import { cleanSignature, isExpired, maskEmail, refOf, whenText } from '@/lib/agreements/core'
import { htmlToText } from '@/lib/safe-html'

export const dynamic = 'force-dynamic'

// The signing link (/sign/<token>). No sign-in: the long random token is the
// key, so only what the person signing needs is returned.
//   GET  ?preview=1   the agreement (marks it opened, unless it's the team looking)
//   POST { action: 'sign', hash, name, signature, checks, agree, email? }
//        { action: 'decline', reason? }
// What's typed here is kept on the agreement and never written to a customer's
// record: the link can be forwarded, so it doesn't prove who typed it.

type Ctx = { params: Promise<{ token: string }> }
const TOKEN = /^[A-Za-z0-9_-]{24,64}$/
const NOT_VALID = 'This link isn’t valid. Ask the business to send it again.'

async function load(db: any, token: string) {
  if (!TOKEN.test(token)) return null
  const { data: a, error } = await db.from('agreements').select('*').eq('token', token).maybeSingle()
  if (error) throw error
  // A draft nobody was sent opens nothing.
  if (!a || (a.status === 'draft' && !a.sent_at)) return null
  const company = await loadCompany(db, a.company_id)
  return company ? { a, company } : null
}

async function emailOf(db: any, a: any): Promise<string> {
  if (a.signer_email) return a.signer_email
  if (!a.contact_id) return ''
  const { data } = await db.from('contacts').select('email').eq('company_id', a.company_id).eq('id', a.contact_id).maybeSingle()
  return data?.email || ''
}

async function view(db: any, a: any, company: any) {
  const tz = companyTz(company), doc = a.sent_doc
  // What was frozen when it was sent, so a signed copy never changes; today's
  // logo and colour are only the page's dress.
  const business = { ...businessView(company), ...(doc?.business || {}), logo_url: company.logo_url || null, accent_color: company.accent_color || null }
  const base = { business, timezone: tz, hideBadge: await hidesPoweredBy(db, a.company_id, company).catch(() => false) }
  if (a.status === 'draft' || !doc) return { ...base, status: 'updating' }
  if (a.status === 'cancelled') return { ...base, status: 'cancelled', title: doc.title }
  const { user_id: _u, ...bs } = a.business_signature || {}
  return {
    ...base, status: a.status, expired: isExpired(a, todayIn(tz)), expiresOn: a.expires_on ? String(a.expires_on).slice(0, 10) : null,
    doc: { title: doc.title, html: doc.html, checks: doc.checks || [] }, hash: a.sent_hash, signer: doc.signer || null, sentAt: a.sent_at, ref: refOf(a.id),
    businessSignature: a.business_signature ? bs : null,
    signed: a.status === 'signed' ? { name: a.signed_name, at: a.signed_at, signature: a.signature } : null,
    copyTo: a.status === 'signed' ? maskEmail(a.copy_email) : a.status === 'sent' ? maskEmail(await emailOf(db, a)) : '',
  }
}

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const { token } = await ctx.params
    if (!checkBurst(`sign-view:${callerKey(req)}`, 60)) return json({ error: 'Too many requests. Please wait a minute.' }, 429)
    const db = agreementsDb()
    const hit = await load(db, token)
    if (!hit) return json({ error: NOT_VALID }, 404)
    const { a, company } = hit
    if (a.status === 'sent' && !a.viewed_at && req.nextUrl.searchParams.get('preview') !== '1') {
      const { data } = await db.from('agreements').update({ viewed_at: new Date().toISOString() }).eq('id', a.id).eq('status', 'sent').is('viewed_at', null).select('id')
      if (data?.length) await logEvent(db, a, 'viewed', 'Opened the link', { type: 'signer' })
    }
    return json(await view(db, a, company))
  } catch (e: any) { return failed(e, 'This agreement couldn’t be loaded. Please try again.') }
}

export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const { token } = await ctx.params
    if (!checkBurst(`sign-act:${callerKey(req)}`, 12)) return json({ error: 'Too many tries. Please wait a minute.' }, 429)
    const b = await req.json().catch(() => ({}))
    const db = agreementsDb()
    const hit = await load(db, token)
    if (!hit) return json({ error: NOT_VALID }, 404)
    const { a, company } = hit, business = company.name || 'the business'
    const closed = () => json({ error: a.status === 'signed' ? 'This is already signed.' : a.status === 'draft' ? `${business} is updating this agreement and will send it again.` : `This agreement is no longer open. Ask ${business} to send it again.`, reload: true }, 409)
    if (a.status !== 'sent') return closed()
    const now = new Date().toISOString(), tz = companyTz(company), title = a.sent_doc?.title || a.title

    if (b.action === 'decline') {
      const reason = clip(b.reason, 1000) || null
      const { data, error } = await db.from('agreements').update({ status: 'declined', declined_at: now, declined_reason: reason, updated_at: now }).eq('id', a.id).eq('status', 'sent').select('*')
      if (error) throw error
      if (!data?.length) return json({ error: 'This agreement just changed. Refresh the page.', reload: true }, 409)
      const person = a.sent_doc?.signer || 'They'
      await logEvent(db, a, 'declined', `Said no${reason ? `: “${reason.slice(0, 200)}”` : ''}`, { type: 'signer', name: a.sent_doc?.signer })
      await noteInConversation(db, data[0], `Didn’t agree to “${title}”${reason ? `: “${reason.slice(0, 300)}”` : ''}`)
      await tellTeam(db, data[0], 'Agreement declined', `${person} didn’t agree to “${title}”`)
      return json(await view(db, data[0], company))
    }
    if (b.action !== 'sign') return json({ error: 'Unknown action.' }, 400)

    if (isExpired(a, todayIn(tz))) return json({ error: `The time to sign this has passed. Ask ${business} to send it again.`, reload: true }, 409)
    // Signed against exactly what was on their screen.
    if (!a.sent_hash || String(b.hash || '') !== a.sent_hash) return json({ error: 'This agreement was updated while you had it open. Please read it again before signing.', reload: true }, 409)
    const name = clip(b.name, 120).replace(/[\p{Cc}\p{Cf}]/gu, ''), signature = cleanSignature(b.signature)
    const need: string[] = a.sent_doc?.checks || []
    if (name.length < 2) return json({ error: 'Please type your full name.' }, 400)
    if (need.length && !(Array.isArray(b.checks) && need.every((_, i) => b.checks[i] === true))) return json({ error: 'Please tick each point to say you agree to it.' }, 400)
    if (!signature) return json({ error: 'Please add your signature.' }, 400)
    if (b.agree !== true) return json({ error: 'Please tick the box to say you’ve read this and agree to it.' }, 400)
    const typed = clip(b.email, 200), known = await emailOf(db, a)
    if (!known && typed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) return json({ error: 'That email address doesn’t look right.' }, 400)
    const copyTo = known || typed

    const { data, error } = await db.from('agreements').update({
      status: 'signed', signature, signed_name: name, signed_at: now, signed_ip: requestIp(req.headers) || null, signed_user_agent: clip(req.headers.get('user-agent'), 300) || null,
      copy_email: copyTo || null, updated_at: now,
    }).eq('id', a.id).eq('status', 'sent').eq('sent_hash', a.sent_hash).select('*')
    if (error) throw error
    if (!data?.length) return json({ error: 'This agreement just changed. Please read it again before signing.', reload: true }, 409)
    const done = data[0]

    await logEvent(db, a, 'signed', `Signed by ${name}`, { type: 'signer', name })
    await noteInConversation(db, done, `Signed “${title}” (${name})`)
    await audit(req, db, a.company_id, 'agreement_signed', a.admins_only ? 'An owners-only agreement was signed' : `Agreement “${title}” signed by ${name}`, { agreement_id: a.id })
    // Their copy, with the whole wording in it.
    let copied = false
    if (copyTo && !(await isExternalSendBlocked(a.company_id, db))) {
      const url = agreementUrl(company, token), when = whenText(now, tz)
      copied = await sendCustomerEmail(db, company, {
        to: copyTo, subject: `Your signed copy: ${title}`,
        text: `You signed “${title}” with ${business} on ${when}.\n\nView or print it: ${url}\n\n${htmlToText(a.sent_doc.html)}${need.map(c => `\n[x] ${c}`).join('')}`,
        html: agreementEmailHtml({
          kind: 'signed', business, logoUrl: company.logo_url, accent: company.accent_color, hideBadge: await hidesPoweredBy(db, a.company_id, company).catch(() => false),
          title, url, signedName: name, signedWhen: when, ref: refOf(a.id), html: a.sent_doc.html, checks: need,
        }),
      })
    }
    if (!copied && done.copy_email) { done.copy_email = null; await db.from('agreements').update({ copy_email: null }).eq('id', a.id) }
    if (copied) await logEvent(db, a, 'copied', 'Emailed them their signed copy', { type: 'signer', name })
    await tellTeam(db, done, 'Agreement signed', `${name} signed “${title}”`)
    return json(await view(db, done, company))
  } catch (e: any) { return failed(e, 'Something went wrong and it wasn’t signed. Please try again.') }
}
