import { liveConversation } from '@/lib/same-customer'
import { createClient } from '@supabase/supabase-js'
import { sanitizeHtml } from '@/lib/safe-html'
import { publicUrlProblem } from '@/lib/site-crawl'
import { uploadToR2, r2Configured } from '@/lib/r2'
import { emitInboundEvent } from '@/lib/integration-hooks'
import { emailPreview } from '@/lib/email-text'

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

// A valid access token for a Gmail channel, refreshing it if it's expired.
export async function getGmailToken(channel: any): Promise<string | null> {
  const db = admin()
  const stillValid = channel.token_expires_at && new Date(channel.token_expires_at).getTime() > Date.now() + 60_000
  if (stillValid && channel.access_token) return channel.access_token
  if (!channel.refresh_token) return null

  const clientId = process.env.GOOGLE_CLIENT_ID || process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  if (!clientId || !clientSecret) return null

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId, client_secret: clientSecret,
      refresh_token: channel.refresh_token, grant_type: 'refresh_token',
    }),
  })
  const tok = await res.json()
  if (!res.ok || !tok.access_token) {
    await db.from('email_channels')
      .update({ sync_error: 'Google connection expired — please reconnect.' })
      .eq('id', channel.id)
    return null
  }

  const expiresAt = new Date(Date.now() + (tok.expires_in || 3600) * 1000).toISOString()
  // Kept on the channel in hand too, so a second call in this request doesn't
  // refresh again. Saved without waiting: the send needn't wait for it, and a
  // save that's lost only means the next send refreshes once more.
  channel.access_token = tok.access_token
  channel.token_expires_at = expiresAt
  db.from('email_channels')
    .update({ access_token: tok.access_token, token_expires_at: expiresAt, sync_error: null })
    .eq('id', channel.id)
    .then(() => {}, () => {})
  return tok.access_token
}

// Should this sender's email be brought into Colvy?
// Block always beats Allow. If sync_all is off, only Allowed senders come in.
export async function passesRules(db: any, channel: any, fromEmail: string): Promise<boolean> {
  const addr = (fromEmail || '').toLowerCase()
  const domain = addr.split('@')[1] || ''

  const { data: rules } = await db.from('email_rules')
    .select('rule_type, pattern').eq('email_channel_id', channel.id).eq('is_enabled', true)

  const matches = (p: string) => {
    const pat = String(p).toLowerCase().trim()
    return pat === addr || pat === domain
  }

  const blocked = (rules || []).some((r: any) => r.rule_type === 'block' && matches(r.pattern))
  if (blocked) return false

  const allowed = (rules || []).some((r: any) => r.rule_type === 'allow' && matches(r.pattern))
  if (allowed) return true

  // No explicit rule: bring it in only if the mailbox syncs everything.
  return channel.sync_all !== false
}

// Decode a base64url Gmail body part.
function decodeB64(data: string): string {
  try {
    return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8')
  } catch { return '' }
}

// Turn an HTML email into readable text.
//
// The old version did `.replace(/<[^>]+>/g, ' ')` — which removes TAGS but
// leaves the CONTENTS of <style> and <script> behind, so the agent was reading
// raw CSS ("body { width: 100% !important; ... }") instead of the message. Kill
// those blocks entirely first, then unwrap the markup.
export function htmlToText(html: string): string {
  if (!html) return ''
  let t = html
  // Drop anything that isn't prose.
  t = t.replace(/<style[\s\S]*?<\/style>/gi, ' ')
  t = t.replace(/<script[\s\S]*?<\/script>/gi, ' ')
  t = t.replace(/<head[\s\S]*?<\/head>/gi, ' ')
  t = t.replace(/<!--[\s\S]*?-->/g, ' ')
  t = t.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ' ')
  // Keep the shape of the message: block elements become line breaks.
  t = t.replace(/<br\s*\/?>/gi, '\n')
  t = t.replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n')
  t = t.replace(/<li[^>]*>/gi, '• ')
  // Now remove the remaining tags.
  t = t.replace(/<[^>]+>/g, '')
  // Decode the common entities (&amp; was showing up literally in the thread).
  const ENT: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
    lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201C', rdquo: '\u201D',
  }
  t = t.replace(/&([a-z]+);/gi, (m, e) => ENT[String(e).toLowerCase()] ?? m)
  t = t.replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
  t = t.replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCharCode(parseInt(h, 16)))
  // Tidy the whitespace without flattening paragraphs into one blob.
  t = t.replace(/[ \t\u00a0]+/g, ' ')
  t = t.replace(/ ?\n ?/g, '\n')
  t = t.replace(/\n{3,}/g, '\n\n')
  return t.trim()
}

// Make an email's HTML safe to show in the inbox. This was a regex filter
// (strip <script>, on*="…", "javascript:") that let <img onerror=…>, <svg
// onload>, iframe srcdoc and encoded javascript: URLs through. Now it's the
// shared allow-list sanitizer (lib/safe-html) with its email profile: tables,
// legacy layout attributes, inline styles and data: pictures kept; anything
// that runs, loads a script or frames another page dropped. The inbox also
// sanitises again on display and shows the full email in a sandboxed frame.
export function sanitizeEmailHtml(html: string): string {
  if (!html) return ''
  return sanitizeHtml(String(html), { profile: 'email' })
}

// Collect attachment metadata (name, mime, size, and the Gmail attachment id
// needed to fetch it) from a payload tree.
function collectAttachments(payload: any, out: any[] = []): any[] {
  if (!payload) return out
  const filename = payload.filename
  const attId = payload.body?.attachmentId
  if (filename && attId) {
    out.push({ name: filename, mime: payload.mimeType || 'application/octet-stream', size: payload.body?.size || 0, attachmentId: attId })
  } else if (filename && payload.body?.data) {
    // A small file Gmail put straight in the message (no attachment id to
    // fetch it by later): keep its bytes for storeEmbeddedFiles below.
    out.push({ name: filename, mime: payload.mimeType || 'application/octet-stream', size: payload.body?.size || 0, _data: payload.body.data })
  }
  for (const part of payload.parts || []) collectAttachments(part, out)
  return out
}

// Files that came with their bytes in the message (collectAttachments' _data):
// store them and keep a URL instead, as there is no attachment id to stream
// them by. One that can't be stored is left out rather than kept broken.
async function storeEmbeddedFiles(db: any, messageId: string, atts: any[], companyId: string): Promise<any[]> {
  const out: any[] = []
  for (const a of atts) {
    if (!a._data) { out.push(a); continue }
    try {
      const bytes = Buffer.from(String(a._data).replace(/-/g, '+').replace(/_/g, '/'), 'base64')
      const safe = String(a.name || 'file').replace(/[^\w.\-]/g, '_')
      const key = `email-files/${companyId}/${messageId}-${out.length}-${safe}`
      const url = await storeInlineImage(db, key, bytes, a.mime || 'application/octet-stream')
      if (url) out.push({ name: a.name, mime: a.mime, size: a.size || bytes.length, url })
    } catch { /* leave this one out; never fail the sync */ }
  }
  return out
}

// Collect inline images embedded in the body (e.g. Apple Mail photos referenced
// as <img src="cid:...">). These carry a Content-ID and an attachmentId but
// usually NO filename, so the filename-gated collectAttachments() above skips
// them and they render broken. We resolve them to stored URLs during ingestion.
const MAX_INLINE_BYTES = 15 * 1024 * 1024

function collectInlineImages(payload: any, out: any[] = []): any[] {
  if (!payload) return out
  const hdrs = payload.headers || []
  const cid = header(hdrs, 'Content-ID').replace(/^<|>$/g, '').trim()
  const disp = header(hdrs, 'Content-Disposition').toLowerCase()
  const mime = payload.mimeType || ''
  const attId = payload.body?.attachmentId
  if (attId && mime.startsWith('image/') && (cid || disp.startsWith('inline'))) {
    out.push({ cid, mime, attachmentId: attId, size: payload.body?.size || 0, filename: payload.filename || '' })
  }
  for (const part of payload.parts || []) collectInlineImages(part, out)
  return out
}

// Fetch one Gmail attachment's raw bytes (the same call the attachment proxy
// route uses).
async function fetchGmailAttachment(messageId: string, attachmentId: string, auth: any): Promise<Buffer | null> {
  const res = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}/attachments/${attachmentId}`,
    { headers: auth }
  )
  if (!res.ok) return null
  const data = await res.json()
  const b64 = String(data.data || '').replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(b64, 'base64')
}

// Store bytes to R2 (preferred) or Supabase storage, returning a public URL.
// Mirrors app/api/storage/put/route.ts.
async function storeInlineImage(db: any, key: string, bytes: Buffer, contentType: string): Promise<string | null> {
  if (r2Configured()) {
    try { return await uploadToR2(key, bytes, contentType) } catch { /* fall through */ }
  }
  const bucket = 'chat-attachments'
  try {
    const { data: bks } = await db.storage.listBuckets()
    if (!bks?.some((b: any) => b.id === bucket)) await db.storage.createBucket(bucket, { public: true })
  } catch {}
  const { error } = await db.storage.from(bucket).upload(key, bytes, { contentType, upsert: true })
  if (error) return null
  return db.storage.from(bucket).getPublicUrl(key).data.publicUrl
}

// Resolve every inline (cid:) image referenced in an email's HTML: download the
// bytes from Gmail, store them, rewrite the cid: reference to the stored URL, and
// surface them as viewable attachments. Returns the rewritten HTML and the
// attachment list to persist. Never throws — a failed image just stays as-is.
async function resolveInlineImages(
  db: any, messageId: string, payload: any, html: string, attachments: any[], companyId: string, auth: any
): Promise<{ html: string; attachments: any[] }> {
  const inlines = collectInlineImages(payload)
  if (!inlines.length || !html) return { html, attachments }
  let out = html
  const extra: any[] = []
  for (const img of inlines) {
    if (!img.cid || img.size > MAX_INLINE_BYTES) continue
    const cidRe = new RegExp('cid:' + img.cid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    if (!cidRe.test(out)) continue                 // not referenced in the body
    try {
      const bytes = await fetchGmailAttachment(messageId, img.attachmentId, auth)
      if (!bytes) continue
      const ext = (img.mime.split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '')
      const key = `email-inline/${companyId}/${messageId}-${String(img.attachmentId).slice(-10)}.${ext}`
      const url = await storeInlineImage(db, key, bytes, img.mime)
      if (!url) continue
      out = out.replace(cidRe, url)
      extra.push({ name: img.filename || `photo.${ext}`, mime: img.mime, size: img.size, url, inline: true })
    } catch { /* leave this image unresolved */ }
  }
  return { html: out, attachments: [...attachments, ...extra] }
}

// Fetch a Gmail message's file attachments and store them to R2, returning
// hosted [{ url, name, type }]. Used for ticket replies so a customer's file
// (photo, PDF, receipt) is captured on the ticket with a real URL the ticket
// page can render — the inbox serves Gmail attachments via a proxy using the
// attachmentId, but the ticket thread has no such context.
async function hostGmailAttachments(db: any, messageId: string, atts: any[], companyId: string, auth: any): Promise<any[]> {
  const out: any[] = []
  for (const a of atts || []) {
    try {
      if (a.url) { out.push({ url: a.url, name: a.name || 'file', type: a.mime || a.type || 'application/octet-stream' }); continue }
      if (!a.attachmentId || (a.size && a.size > MAX_INLINE_BYTES)) continue
      const bytes = await fetchGmailAttachment(messageId, a.attachmentId, auth)
      if (!bytes) continue
      const safe = String(a.name || 'file').replace(/[^\w.\-]/g, '_')
      const key = `ticket-attachments/${companyId}/${messageId}-${String(a.attachmentId).slice(-10)}-${safe}`
      const url = await storeInlineImage(db, key, bytes, a.mime || 'application/octet-stream')
      if (url) out.push({ url, name: a.name || 'file', type: a.mime || 'application/octet-stream' })
    } catch { /* skip a bad attachment, never fail the sync */ }
  }
  return out
}

// One-off backfill: re-process already-ingested emails whose body still holds
// unresolved cid: images, resolving them the same way new mail is. Idempotent —
// a fully-resolved message no longer matches the cid: filter, and the
// deterministic storage key means a re-run never duplicates. Call repeatedly
// (it processes `limit` at a time) until `updated` is 0.
export async function backfillInlineImages(
  companyId?: string, limit = 100
): Promise<{ scanned: number; updated: number; errors: number }> {
  const db = admin()
  let q = db.from('messages')
    .select('id, conversation_id, company_id, gmail_message_id, email_html, email_attachments')
    .not('gmail_message_id', 'is', null)
    .ilike('email_html', '%cid:%')
    .order('created_at', { ascending: false })
    .limit(limit)
  if (companyId) q = q.eq('company_id', companyId)
  const { data: rows } = await q

  let scanned = 0, updated = 0, errors = 0
  const tokenByChannel = new Map<string, string | null>()   // avoid re-refreshing per message

  for (const msg of rows || []) {
    scanned++
    try {
      const { data: conv } = await db.from('conversations')
        .select('email_channel_id, company_id').eq('id', msg.conversation_id).maybeSingle()
      if (!conv) continue

      let channel: any = null
      if (conv.email_channel_id) {
        const { data } = await db.from('email_channels').select('*').eq('id', conv.email_channel_id).maybeSingle()
        channel = data
      }
      if (!channel) {
        const { data: chs } = await db.from('email_channels').select('*')
          .eq('company_id', conv.company_id).eq('provider', 'gmail').limit(1)
        channel = chs?.[0]
      }
      if (!channel) continue

      let token = tokenByChannel.get(channel.id)
      if (token === undefined) { token = await getGmailToken(channel); tokenByChannel.set(channel.id, token) }
      if (!token) continue
      const auth = { Authorization: `Bearer ${token}` }

      const res = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.gmail_message_id}?format=full`,
        { headers: auth }
      )
      if (!res.ok) continue
      const full = await res.json()

      const existing = Array.isArray(msg.email_attachments) ? msg.email_attachments : []
      const resolved = await resolveInlineImages(db, msg.gmail_message_id, full.payload, msg.email_html || '', existing, msg.company_id, auth)
      if (resolved.html !== msg.email_html || resolved.attachments.length !== existing.length) {
        await db.from('messages')
          .update({ email_html: resolved.html || null, email_attachments: resolved.attachments })
          .eq('id', msg.id)
        updated++
      }
    } catch { errors++ }
  }
  return { scanned, updated, errors }
}

// Pull the readable body out of a Gmail payload.
// Prefers text/plain ANYWHERE in the tree before falling back to HTML — the old
// code walked parts in order and could grab an HTML part even when a clean
// plain-text alternative existed further along.
export function findPart(payload: any, mime: string): string {
  if (!payload) return ''
  if (payload.mimeType === mime && payload.body?.data) return decodeB64(payload.body.data)
  for (const p of payload.parts || []) {
    const found = findPart(p, mime)
    if (found) return found
  }
  return ''
}

export function extractBody(payload: any): string {
  const plain = findPart(payload, 'text/plain')
  if (plain.trim()) return plain
  const html = findPart(payload, 'text/html')
  if (html.trim()) return htmlToText(html)
  return ''
}

function header(headers: any[], name: string): string {
  const h = (headers || []).find((x: any) => (x.name || '').toLowerCase() === name.toLowerCase())
  return h?.value || ''
}

function parseAddress(raw: string): { name: string | null; email: string } {
  const m = String(raw).match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/)
  if (m) return { name: m[1].trim() || null, email: m[2].trim().toLowerCase() }
  return { name: null, email: String(raw).trim().toLowerCase() }
}

// Strip quoted history so the thread shows only what's new.
export function stripQuoted(text: string): string {
  if (!text) return ''
  const out: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(On .+ wrote:|-{2,}\s*Original Message|_{5,}|From:\s)/i.test(line)) break
    if (/^\s*>/.test(line)) continue
    out.push(line)
  }
  return out.join('\n').trim() || text.trim()
}

// ── Is this a real customer email, or bulk noise? ───────────────────────────
// A shared mailbox is mostly newsletters, receipts from vendors, shipping
// notices and auto-replies. Pulling all of it into the inbox buries the actual
// enquiries. This filters on the SAME signals a mail client uses — the standard
// bulk-mail headers, which marketing senders are obliged to set — rather than
// guessing from wording.
//
// Returns a reason string when the mail should be skipped, or null to keep it.
export function junkReason(headers: any[], fromEmail: string, subject: string, opts: any = {}): string | null {
  const h = (n: string) => header(headers, n).toLowerCase()
  const addr = (fromEmail || '').toLowerCase()
  const local = addr.split('@')[0] || ''
  const subj = (subject || '').toLowerCase()

  // Automated senders that can't receive a reply anyway.
  if (opts.ignore_noreply !== false) {
    if (/^(no-?reply|do-?not-?reply|donotreply|bounce|mailer-daemon|postmaster|notifications?|alerts?)/.test(local)) {
      return 'no-reply sender'
    }
  }

  // Auto-replies / out-of-office / vacation responders.
  if (opts.ignore_autoreply !== false) {
    const autoSubmitted = h('auto-submitted')          // RFC 3834
    if (autoSubmitted && autoSubmitted !== 'no') return 'auto-reply'
    if (h('x-autoreply') || h('x-autorespond') || h('x-auto-response-suppress')) return 'auto-reply'
    if (/^(auto(matic)?[ -]?(reply|response)|out of (the )?office|away from|vacation|thank you for (contacting|your email))/i.test(subj)) {
      return 'auto-reply'
    }
  }

  // Newsletters and marketing. List-Unsubscribe is the giveaway: transactional
  // mail a customer actually needs (order confirmations, shipping) does not
  // carry it, but every legitimate bulk sender must.
  if (opts.ignore_newsletters !== false) {
    if (h('list-unsubscribe') || h('list-id')) return 'newsletter / bulk mail'
    const prec = h('precedence')
    if (prec === 'bulk' || prec === 'list' || prec === 'junk') return 'bulk mail'
    if (h('x-campaign-id') || h('x-mailer-campaign') || h('feedback-id')) return 'marketing campaign'
  }

  if (opts.ignore_marketing !== false) {
    if (/^(marketing|newsletter|promo|promotions?|offers?|deals?|news|updates?|info|hello|hi|team)@/.test(addr + '@')) {
      // only when combined with a bulk signal above; a plain info@ can be a real
      // customer, so this alone is NOT enough to bin it.
    }
    if (/(unsubscribe|% off|sale ends|limited time|black friday|newsletter)/i.test(subj)) return 'marketing'
  }

  return null
}

/**
 * Pull new mail from a connected Gmail mailbox into Colvy.
 * Only inbound messages are imported (never our own sent mail), and each Gmail
 * message id is recorded so nothing is imported twice.
 */
export async function syncGmailChannel(
  channelId: string,
  opts: { lookbackDays?: number; deadline?: number } = {},
): Promise<{ imported: number; skipped?: number; error?: string; more?: boolean }> {
  const db = admin()
  const { data: channel } = await db.from('email_channels').select('*').eq('id', channelId).maybeSingle()
  if (!channel || channel.provider !== 'gmail') return { imported: 0, error: 'Not a Gmail channel' }

  const token = await getGmailToken(channel)
  if (!token) return { imported: 0, error: 'Google connection expired — reconnect the account.' }

  const auth = { Authorization: `Bearer ${token}` }

  // Only look at the inbox, since the last sync (default: last 7 days).
  //
  // This used to read just the newest 25 messages and then move last_synced_at
  // to "now" — on a busy inbox anything older in that window was skipped for
  // good (an enquiry to info@ that Gmail had filed among dozens of others never
  // arrived). Now: page through EVERY new message, import oldest first within
  // a time budget, and only move the watermark as far as we actually got. Each
  // run also overlaps the last by 10 minutes (messages are de-duplicated by
  // Gmail id), so mail that lands mid-sync isn't missed either.
  // "Sync now" passes lookbackDays to sweep back over recent days and recover
  // anything earlier syncs missed.
  const runStartedAt = Date.now()
  const deadline = opts.deadline ?? runStartedAt + 40_000
  const OVERLAP_S = 10 * 60
  const since = opts.lookbackDays
    ? Math.floor((Date.now() - opts.lookbackDays * 24 * 3600 * 1000) / 1000)
    : channel.last_synced_at
      ? Math.floor(new Date(channel.last_synced_at).getTime() / 1000) - OVERLAP_S
      : Math.floor((Date.now() - 7 * 24 * 3600 * 1000) / 1000)

  const ids: string[] = []
  let pageToken = ''
  for (let page = 0; page < 10; page++) {
    const listRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(`in:inbox after:${since}`)}&maxResults=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
      { headers: auth }
    )
    const list = await listRes.json()
    if (!listRes.ok) {
      const msg = list?.error?.message || 'Gmail list failed'
      await db.from('email_channels').update({ sync_error: msg }).eq('id', channelId)
      return { imported: 0, error: msg }
    }
    for (const m of list.messages || []) if (m?.id) ids.push(m.id)
    pageToken = list.nextPageToken || ''
    if (!pageToken) break
  }
  // Gmail lists newest first. Regular syncs import oldest first so a run that
  // runs out of time can pick up exactly where it stopped; a look-back sweep
  // goes newest first, so the most recent missed mail is recovered first.
  if (!opts.lookbackDays) ids.reverse()

  // Which of these are already in Colvy (one query instead of one per message).
  const seenIds = new Set<string>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data: seenRows } = await db.from('messages').select('gmail_message_id').in('gmail_message_id', ids.slice(i, i + 200))
    for (const r of seenRows || []) if (r.gmail_message_id) seenIds.add(r.gmail_message_id)
  }

  let imported = 0
  let skipped = 0
  let lastProcessedAt = 0     // internalDate (ms) of the newest message handled
  let ranOut = false

  for (const m of ids.map(id => ({ id }))) {
    // Skip anything we already have.
    if (seenIds.has(m.id)) continue
    if (Date.now() > deadline) { ranOut = true; break }

    const msgRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${m.id}?format=full`, { headers: auth })
    if (!msgRes.ok) continue
    const full = await msgRes.json()
    const internal = Number(full.internalDate) || 0
    if (internal > lastProcessedAt) lastProcessedAt = internal

    const headers = full.payload?.headers || []
    const from = parseAddress(header(headers, 'From'))
    const subject = header(headers, 'Subject') || '(no subject)'
    const messageId = header(headers, 'Message-ID') || null
    const inReplyTo = header(headers, 'In-Reply-To') || null

    // Never import our own outgoing mail back in as a customer message.
    if (from.email === String(channel.inbound_address).toLowerCase()) continue

    // Respect the mailbox's allow/block rules.
    if (!(await passesRules(db, channel, from.email))) continue

    // Bin the bulk noise — unless an explicit ALLOW rule named this sender, in
    // which case the business has said they want it.
    const { data: allowRules } = await db.from('email_rules')
      .select('pattern').eq('email_channel_id', channel.id).eq('rule_type', 'allow').eq('is_enabled', true)
    const explicitlyAllowed = (allowRules || []).some((r: any) => {
      const pat = String(r.pattern).toLowerCase().trim()
      return pat === from.email || pat === (from.email.split('@')[1] || '')
    })
    if (!explicitlyAllowed) {
      const reason = junkReason(headers, from.email, subject, channel.filter_settings || {})
      if (reason) {
        skipped++
        continue
      }
    }

    const rawBody = extractBody(full.payload)
    const content = stripQuoted(rawBody) || full.snippet || ''
    const quoted = rawBody.length > content.length ? rawBody.slice(content.length).trim() : ''
    const htmlPart = findPart(full.payload, 'text/html')
    const emailHtml = htmlPart ? sanitizeEmailHtml(htmlPart) : ''
    const toHeader = header(headers, 'To')
    const ccHeader = header(headers, 'Cc')
    const companyId = channel.company_id
    const attachments = await storeEmbeddedFiles(db, m.id, collectAttachments(full.payload), companyId)
    // The list's preview: the text, else the files ("📎 Jeb Order Labels.pdf"), else the subject.
    const preview = emailPreview(content, attachments, subject)

    // Pull inline (cid:) images out of the body into stored URLs so they render
    // on web and mobile instead of showing broken.
    const { html: emailHtmlResolved, attachments: attachmentsResolved } =
      await resolveInlineImages(db, m.id, full.payload, emailHtml, attachments, companyId, auth)

    // Find-or-create the contact.
    let contact: any = null
    const { data: existingContacts } = await db.from('contacts').select('*')
      .eq('company_id', companyId).ilike('email', from.email).limit(1)
    contact = existingContacts?.[0] || null
    if (!contact) {
      const { data: created } = await db.from('contacts').insert({
        company_id: companyId, name: from.name || from.email, email: from.email, source: 'email',
      }).select().maybeSingle()
      contact = created
    }

    // Thread into an existing conversation where possible.
    let conv: any = null
    if (full.threadId) {
      const { data: byThread } = await db.from('conversations').select('*')
        .eq('company_id', companyId).eq('email_message_id', full.threadId).limit(1)
      conv = byThread?.[0] || null
    }
    if (!conv) {
      // A reply to an email we sent from another conversation (an automated
      // order update goes out from the order's conversation): its In-Reply-To /
      // References name our sent message, or its subject matches it.
      try {
        const { findEmailThread, parseMessageIds, authVerdict } = await import('@/lib/inbound-email')
        // Subject alone only for a sender Gmail verified (DKIM/DMARC pass).
        const verified = authVerdict(header(headers, 'Authentication-Results') || null) === 'pass'
        const found = await findEmailThread(db, {
          companyId, contactId: contact?.id || null,
          ids: parseMessageIds(inReplyTo, header(headers, 'References') || null),
          subject: verified && /^\s*re\s*:/i.test(subject) ? subject : null,
        })
        if (found?.conv) conv = found.conv
      } catch { /* fall through */ }
    }
    if (!conv && contact?.id) {
      // Same SENDER does not mean same thread. Automated senders — invoice
      // reminders, booking platforms, ticketing systems — mail about completely
      // different businesses from one address, so every one of them resolved to
      // the same contact and this fallback appended them all to whichever
      // conversation happened to be newest. That is how an invoice for Clear
      // Seas Aquatic Services ended up inside a conversation headed Packware
      // Accounts.
      //
      // Gmail's threadId above is authoritative; this only exists for rows that
      // predate it being stored. So require the subject to match as well, and
      // fall through to a new conversation when it doesn't. A genuine reply
      // still threads — its subject differs only by a Re:/Fwd: prefix.
      const norm = (v: unknown) =>
        String(v || '').replace(/^\s*((re|fwd?|fw)\s*:\s*)+/i, '').trim().toLowerCase()
      const want = norm(subject)
      const { data: recent } = await db.from('conversations').select('*')
        .eq('company_id', companyId).eq('contact_id', contact.id).eq('channel', 'email')
        .order('last_message_at', { ascending: false }).limit(20)
      conv = want
        ? (recent || []).find((c: any) => norm(c.email_subject || c.subject) === want) || null
        : null
    }
    // Merged into another conversation since: it goes where the team reads it.
    conv = await liveConversation(db, companyId, conv)
    if (!conv) {
      const { data: newConv } = await db.from('conversations').insert({
        company_id: companyId, channel: 'email', subject,
        email_subject: subject,
        email_message_id: full.threadId || messageId,
        email_channel_id: channel.id,
        assigned_location_id: channel.location_id || null,
        contact_id: contact?.id || null, status: 'open',
        is_unread: true, unread_count: 1,
        last_message: preview, last_message_at: new Date().toISOString(),
      }).select().maybeSingle()
      conv = newConv
    } else {
      await db.from('conversations').update({
        status: 'open', is_unread: true,
        email_channel_id: channel.id,
        // Replies go by email, even with a website chat still open (lib/chat-visible).
        page_seen_at: null,
        unread_count: (conv.unread_count || 0) + 1,
        last_message: preview, last_message_at: new Date().toISOString(),
      }).eq('id', conv.id)
    }
    if (!conv) continue

    const { data: gmailMsg } = await db.from('messages').insert({
      conversation_id: conv.id, company_id: companyId,
      sender_type: 'visitor',
      sender_name: from.name || from.email,
      sender_email: from.email,
      content,
      delivery_channel: 'email',
      email_message_id: messageId,
      email_in_reply_to: inReplyTo,
      gmail_message_id: m.id,
      email_from: header(headers, 'From') || from.email,
      email_to: toHeader || null,
      email_cc: ccHeader || null,
      email_subject: subject,
      email_html: emailHtmlResolved || null,
      email_quoted: quoted || null,
      email_attachments: attachmentsResolved,
    }).select('id').maybeSingle()
    // Spam and inappropriate emails (lib/conversation-protection), before the agents answer.
    try { const { protectInbound } = await import('@/lib/conversation-protection'); await protectInbound(db, { companyId, conversationId: conv.id, messageId: gmailMsg?.id || null, contactId: contact?.id || null, text: `${subject || ''}\n${content || ''}` }) } catch {}
    await emitInboundEvent(db, { companyId, conversationId: conv.id, text: content, channel: 'email', name: from.name || null, email: from.email || null })

    // The Support / Reception Agent, if switched on for email: queued here, run
    // by the agent worker within a minute. Ticket replies stay with the ticket.
    // The business's automations go first; one that replied or paused Colvy AI keeps the agent out.
    if (!/\[TICK-\d+\]/i.test(subject || '')) {
      let standDown: string | null = null
      try { const { runMessageAutomations, aiStandsDown } = await import('@/lib/automations/engine'); standDown = aiStandsDown(await runMessageAutomations(db, conv.id, { channel: 'email' })) } catch (e) { console.warn('[automations] gmail inbound', e) }
      if (!standDown) {
        try { const { startSupportAgentForConversation } = await import('@/lib/agent/inbound'); await startSupportAgentForConversation(db, conv.id, { debounceMs: 0, run: false, channel: 'email' }) } catch (e) { console.warn('[agent] gmail inbound', e) }
      }
    }

    // Route ticket replies back onto the ticket. Agent ticket replies carry
    // "[TICK-######]" in the subject; the customer's "Re:" keeps it, so when the
    // reply lands in the connected mailbox we can thread it straight onto the
    // ticket thread (not just the inbox conversation). Mirrors the inbound-email
    // webhook — best-effort, never breaks the sync.
    try {
      const tm = /\[(TICK-\d+)\]/i.exec(subject || '')
      if (tm) {
        const ticketNumber = tm[1].toUpperCase()
        const { data: ticket } = await db.from('support_tickets')
          .select('id, status, conversation_id').eq('company_id', companyId).eq('ticket_number', ticketNumber).maybeSingle()
        if (ticket?.id) {
          // Keep any files the customer attached, hosted so the ticket renders them.
          const ticketAtts = await hostGmailAttachments(db, m.id, attachmentsResolved, companyId, auth)
          await db.from('ticket_messages').insert({
            ticket_id: ticket.id, company_id: companyId,
            kind: 'reply', direction: 'in', body: content,
            author_name: from.name || from.email, emailed: false,
            attachments: ticketAtts,
          })
          const patch: any = { updated_at: new Date().toISOString() }
          if (['resolved', 'closed'].includes(String(ticket.status || ''))) { patch.status = 'open'; patch.resolved_at = null }
          if (!ticket.conversation_id) patch.conversation_id = conv.id
          { const { error: tuErr } = await db.from('support_tickets').update(patch).eq('id', ticket.id)
            // Before migration V322 resolved_at doesn't exist — reopen anyway.
            if (tuErr && 'resolved_at' in patch) { delete patch.resolved_at; await db.from('support_tickets').update(patch).eq('id', ticket.id) } }
        }
      }
    } catch (e) { console.error('[gmail sync ticket route]', e) }

    imported++
  }

  // Move the watermark only as far as this run really got. A finished run
  // covers everything up to when it started; one that ran out of time covers
  // up to the last message it handled, and the next run carries on from there.
  // A look-back sweep that didn't finish leaves the watermark alone.
  const watermark = !ranOut ? runStartedAt : (!opts.lookbackDays && lastProcessedAt ? lastProcessedAt : 0)
  const patch: any = { sync_error: null }
  if (watermark && (!channel.last_synced_at || watermark > new Date(channel.last_synced_at).getTime() || !ranOut)) {
    patch.last_synced_at = new Date(watermark).toISOString()
  }
  await db.from('email_channels').update(patch).eq('id', channelId)

  return { imported, skipped, more: ranOut }
}

// Send a reply through Gmail (so it appears in the business's Sent folder and
// threads correctly on the customer's side).
// Fetch an attachment's bytes from its (storage) URL and encode it as a base64
// MIME body part, wrapped at 76 chars per RFC 2045. Returns null on any failure
// or if the file is too large — a bad attachment must never fail the whole send.
async function attachmentPart(a: { url: string; name?: string; type?: string }): Promise<string | null> {
  try {
    // The URL comes with the reply: never fetch (and mail out) our own network.
    if (await publicUrlProblem(a.url)) return null
    const res = await fetch(a.url, { redirect: 'manual' })
    if (!res.ok) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length || buf.length > 20 * 1024 * 1024) return null   // skip empty / >20MB
    const name = (a.name || 'attachment').replace(/["\r\n]/g, '')
    const type = a.type || res.headers.get('content-type') || 'application/octet-stream'
    const b64 = buf.toString('base64').replace(/(.{76})/g, '$1\r\n')
    return [
      `Content-Type: ${type}; name="${name}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${name}"`,
      '',
      b64,
    ].join('\r\n')
  } catch { return null }
}

export async function sendGmail(channel: any, opts: {
  to: string
  cc?: string | null
  bcc?: string | null
  subject: string
  body: string
  html?: string | null
  inReplyTo?: string | null
  threadId?: string | null
  replyTo?: string | null
  attachments?: { url: string; name?: string; type?: string }[]
  /** Don't read the sent email's Message-ID back now (gmailMessageId later): the reply needn't wait for it. */
  skipMessageId?: boolean
}): Promise<{ id?: string; threadId?: string; messageId?: string | null; error?: string }> {
  const token = await getGmailToken(channel)
  if (!token) return { error: 'Google connection expired — reconnect the account.' }

  const fromHeader = channel.from_name ? `${channel.from_name} <${channel.inbound_address}>` : channel.inbound_address
  const headerLines = [
    `To: ${opts.to}`,
    ...(opts.cc ? [`Cc: ${opts.cc}`] : []),
    ...(opts.bcc ? [`Bcc: ${opts.bcc}`] : []),
    `From: ${fromHeader}`,
    ...(opts.replyTo ? [`Reply-To: ${opts.replyTo}`] : []),
    `Subject: ${opts.subject}`,
  ]
  if (opts.inReplyTo) {
    headerLines.push(`In-Reply-To: ${opts.inReplyTo}`)
    headerLines.push(`References: ${opts.inReplyTo}`)
  }

  // The message body — plain + HTML as a multipart/alternative, or just plain.
  const altBoundary = `colvy_alt_${Math.random().toString(36).slice(2)}`
  const bodyBlock = opts.html
    ? [
        `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        '',
        `--${altBoundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        '',
        opts.body,
        `--${altBoundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        '',
        opts.html,
        `--${altBoundary}--`,
      ].join('\r\n')
    : ['Content-Type: text/plain; charset="UTF-8"', '', opts.body].join('\r\n')

  // Build the attachment parts (fetched + base64-encoded). Failed ones are
  // dropped rather than aborting the send.
  // Fetched together, kept in order.
  const attParts: string[] = (await Promise.all((opts.attachments || []).filter(a => a?.url).map(a => attachmentPart(a))))
    .filter((p): p is string => !!p)

  let mime: string
  if (attParts.length) {
    // Wrap the body + attachments in multipart/mixed.
    const mixed = `colvy_mix_${Math.random().toString(36).slice(2)}`
    mime = [
      ...headerLines,
      `Content-Type: multipart/mixed; boundary="${mixed}"`,
      '',
      `--${mixed}`,
      bodyBlock,
      ...attParts.map(p => `--${mixed}\r\n${p}`),
      `--${mixed}--`,
    ].join('\r\n')
  } else {
    mime = [...headerLines, bodyBlock].join('\r\n')
  }

  const raw = Buffer.from(mime)
    .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw, ...(opts.threadId ? { threadId: opts.threadId } : {}) }),
  })
  const data = await res.json()
  if (!res.ok) return { error: data?.error?.message || 'Gmail send failed' }
  if (opts.skipMessageId) return { id: data.id, threadId: data.threadId, messageId: null }
  const messageId = data.id ? await readMessageId(token, data.id) : null
  return { id: data.id, threadId: data.threadId, messageId }
}

// Gmail writes its own Message-ID. Read it back so the customer's reply (its
// In-Reply-To names this id) threads onto the right conversation. Best-effort.
async function readMessageId(token: string, gmailId: string): Promise<string | null> {
  try {
    const meta = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(gmailId)}?format=metadata&metadataHeaders=Message-ID`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!meta.ok) return null
    const m = await meta.json()
    return header(m?.payload?.headers || [], 'Message-ID') || null
  } catch { return null /* threading falls back to the subject */ }
}

/** The Message-ID of an email sent with sendGmail(…, { skipMessageId: true }), read afterwards. */
export async function gmailMessageId(channel: any, gmailId: string): Promise<string | null> {
  const token = await getGmailToken(channel)
  return token && gmailId ? readMessageId(token, gmailId) : null
}
