// Agreements (contracts, waivers, anything to sign): the rules shared by the
// admin page, the signing page and the API. Pure, so it can be tested without a
// database (scripts/agreements.test.mjs).

import { sanitizeHtml, textToHtml, looksLikeHtml, htmlToText, escapeHtml } from '@/lib/safe-html'

export type AgreementStatus = 'draft' | 'sent' | 'signed' | 'declined' | 'cancelled'

export const STATUS_LABEL: Record<AgreementStatus, string> = {
  draft: 'Draft', sent: 'Waiting for signature', signed: 'Signed', declined: 'Declined', cancelled: 'Cancelled',
}
export const STATUS_TONE: Record<AgreementStatus, string> = { draft: '', sent: 'amber', signed: 'green', declined: 'red', cancelled: '' }

export const MAX_BODY = 200_000
export const MAX_CHECKS = 12
export const MAX_FIELDS = 60

const oneLine = (v: any, n: number) => String(v ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, n)

export const cleanTitle = (v: any) => oneLine(v, 160)

/**
 * The document's wording as safe HTML: text formatting, lists, tables and links.
 * No pictures or video: those load from somewhere else and could change after
 * it's signed.
 */
export function cleanBody(raw: any): string {
  const s = String(raw ?? '').slice(0, MAX_BODY)
  if (!s.trim()) return ''
  const html = looksLikeHtml(s) ? sanitizeHtml(s) : textToHtml(s)
  return html.replace(/<\/?(?:img|video|source|figure|figcaption)\b[^>]*>/gi, '')
}

/** The same wording, however the browser or the cleaner happens to write quotes and spaces. */
export const sameBody = (a: any, b: any) => {
  const n = (s: any) => String(s || '').replace(/&quot;|&#34;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;|&#160;|\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  return n(a) === n(b)
}

export const cleanChecks = (raw: any): string[] => (Array.isArray(raw) ? raw : []).map(c => oneLine(c, 400)).filter(Boolean).slice(0, MAX_CHECKS)

// ── Blanks: "[Installation address]" in the wording ────────────────────────
// They stay in the wording, so it can be saved as a template or used again, and
// what goes in each is kept beside it (agreements.fields).

const BLANK = /\[([^\[\]<>\n]{2,80})\]/g
/** How a blank's name is compared: "[Job address]" and "[job  address]" are one blank. */
export const blankKey = (label: string) => htmlToText(label).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase()

export type Known = { signer?: string | null; business?: string | null; abn?: string | null; address?: string | null; phone?: string | null; email?: string | null; date?: string | null }
const KNOWN: Record<string, keyof Known> = {
  'customer name': 'signer', 'client name': 'signer', 'employee name': 'signer', 'contractor name': 'signer', 'participant name': 'signer', 'signer name': 'signer', 'full name': 'signer', 'name': 'signer',
  'business name': 'business', 'company name': 'business', 'employer name': 'business',
  'business abn': 'abn', 'abn': 'abn', 'business address': 'address', 'business phone': 'phone', 'business email': 'email',
  'date': 'date', "today's date": 'date', 'agreement date': 'date',
}
export const KNOWN_LABEL: Record<keyof Known, string> = {
  signer: 'their name', business: 'your business name', abn: 'your ABN', address: 'your business address', phone: 'your phone', email: 'your email', date: 'the day you send it',
}

export function cleanFields(raw: any): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw).slice(0, MAX_FIELDS)) {
    const key = blankKey(k).slice(0, 80), val = oneLine(v, 400)
    // "__proto__" and friends are never a blank's name.
    if (key && val && !key.startsWith('__')) out[key] = val
  }
  return out
}

export type Blank = { key: string; label: string; value: string; auto: keyof Known | null }

/** Every blank in the document, in reading order, with what goes in it so far. */
export function blanksOf(doc: { title: string; body: string; checks: string[] }, fields: Record<string, string>, known: Known): Blank[] {
  const seen = new Map<string, Blank>()
  for (const text of [escapeHtml(doc.title), doc.body, ...doc.checks.map(escapeHtml)]) {
    for (const m of String(text || '').matchAll(BLANK)) {
      const key = blankKey(m[1])
      if (!key || seen.has(key)) continue
      const auto = Object.prototype.hasOwnProperty.call(KNOWN, key) ? KNOWN[key] : null
      const own = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : ''
      seen.set(key, { key, label: htmlToText(m[1]).trim(), value: own || (auto ? String(known[auto] || '').trim() : ''), auto })
    }
  }
  return Array.from(seen.values())
}

export type FinalDoc = { title: string; html: string; checks: string[] }

/** The document as they'll read it: blanks filled in, anything still empty left as "[Blank]". */
export function finalDoc(doc: { title: string; body: string; checks: string[] }, fields: Record<string, string>, known: Known): FinalDoc {
  const values = new Map(blanksOf(doc, fields, known).filter(b => b.value).map(b => [b.key, b.value]))
  const plain = (s: string) => String(s || '').replace(BLANK, (all, label) => values.get(blankKey(escapeHtml(label))) ?? all)
  return {
    title: plain(doc.title),
    html: String(doc.body || '').replace(BLANK, (all, label) => { const v = values.get(blankKey(label)); return v == null ? all : escapeHtml(v) }),
    checks: doc.checks.map(plain),
  }
}

/** Blanks still showing in the finished document, however they're formatted. */
export function unfilled(doc: FinalDoc): string[] {
  const text = [doc.title, htmlToText(doc.html), ...doc.checks].join('\n')
  return Array.from(new Set(Array.from(text.matchAll(/\[([^\[\]\n]{2,80})\]/g), m => m[1].trim())))
}

export const isEmptyDoc = (body: string) => htmlToText(body).replace(/\s/g, '').length < 10

// ── Signatures ──────────────────────────────────────────────────────────────
// Kept as pen strokes on a fixed pad, not a picture: sharp at any size, small
// enough for the database, and never a file with a public address.

export const PAD_W = 1000
export const PAD_H = 340
export type Signature = { kind: 'drawn'; strokes: number[][] } | { kind: 'typed'; text: string }

/** A signature we can draw, or null when it's missing, malformed or only a dot. */
export function cleanSignature(raw: any): Signature | null {
  if (!raw || typeof raw !== 'object') return null
  if (raw.kind === 'typed') { const text = oneLine(raw.text, 80); return text.length >= 2 ? { kind: 'typed', text } : null }
  if (raw.kind !== 'drawn' || !Array.isArray(raw.strokes)) return null
  const strokes: number[][] = []
  let points = 0, ink = 0
  for (const s of raw.strokes.slice(0, 200)) {
    if (!Array.isArray(s)) return null
    const flat: number[] = []
    for (let i = 0; i + 1 < s.length && points < 6000; i += 2) {
      const x = Number(s[i]), y = Number(s[i + 1])
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null
      flat.push(Math.round(Math.max(0, Math.min(PAD_W, x))), Math.round(Math.max(0, Math.min(PAD_H, y))))
      points++
      const n = flat.length
      if (n >= 4) ink += Math.hypot(flat[n - 2] - flat[n - 4], flat[n - 1] - flat[n - 3])
    }
    if (flat.length) strokes.push(flat)
  }
  return ink >= 60 ? { kind: 'drawn', strokes } : null
}

/** One pen stroke as a smooth SVG path. */
export function strokePath(s: number[]): string {
  if (s.length < 2) return ''
  if (s.length < 4) return `M${s[0]} ${s[1]}h.1`
  let d = `M${s[0]} ${s[1]}`
  for (let i = 2; i + 3 < s.length; i += 2) d += `Q${s[i]} ${s[i + 1]} ${(s[i] + s[i + 2]) / 2} ${(s[i + 1] + s[i + 3]) / 2}`
  return `${d}L${s[s.length - 2]} ${s[s.length - 1]}`
}

// ── Dates ───────────────────────────────────────────────────────────────────

export const isDay = (v: any): v is string => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && Number.isFinite(Date.parse(`${v}T00:00:00Z`))
/** "2026-12-30" as "30 December 2026". */
export const dayText = (ymd: string | null | undefined) => (isDay(ymd) ? new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }) : '')
export function whenText(iso: string | null | undefined, tz: string): string {
  if (!iso) return ''
  try { return new Intl.DateTimeFormat('en-AU', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(iso)) } catch { return '' }
}
export function dayOf(iso: string | null | undefined, tz: string): string {
  if (!iso) return ''
  try { return new Intl.DateTimeFormat('en-AU', { timeZone: tz, day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso)) } catch { return '' }
}
export const isExpired = (a: { status: string; expires_on?: string | null }, today: string) => a.status === 'sent' && !!a.expires_on && String(a.expires_on).slice(0, 10) < today

/**
 * The business's colour, and the text that goes on it: white, as on its quotes
 * and invoices, unless the colour is too light for white to be read.
 */
export function brandOf(accent: string | null | undefined): { color: string; on: string } {
  const color = /^#[0-9a-f]{6}$/i.test(accent || '') ? String(accent) : '#18181b'
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  const againstWhite = 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)
  return { color, on: againstWhite >= 2.6 ? '#ffffff' : '#18181b' }
}

/** The short reference on a signed copy. */
export const refOf = (id: string) => String(id || '').replace(/-/g, '').slice(0, 8).toUpperCase()

/** "sam@example.com" as "s•••@example.com", for a page anyone holding the link can open. */
export const maskEmail = (e: string | null | undefined) => { const m = /^([^@\s])[^@\s]*(@[^@\s]+)$/.exec(String(e || '').trim()); return m ? `${m[1]}•••${m[2]}` : '' }
