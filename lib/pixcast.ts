// Photos and videos from Pixcast, for "Send from gallery" in the inbox (server only).
//
// The business makes a Colvy key in Pixcast (Connections → Colvy) and pastes it
// under Integrations → Pixcast; it's kept in integration_configs, which only
// the server reads. Pixcast's API (its docs/CONNECTIONS.md):
//
//   GET /api/v1/workspace   { workspace: { name }, app }
//   GET /api/v1/photos      { photos: [{ id, name, url, thumb_url, mime_type, … }], next_before }
//
// Pixcast decides what it shares, newest first; Colvy shows all of it that can be
// sent. `types` says Colvy can take videos too: Pixcast leaves out what it wasn't
// asked for, and ignores the word where it doesn't know it.
//
// A chosen file is copied into Colvy's storage before it's sent: one deleted in
// Pixcast stops loading there, and a customer's link shouldn't. The copy is named
// after what's in it, because an export saved again in Pixcast keeps its id: under
// the id alone it would replace the picture in messages already sent.
//
// The key goes only to Pixcast's own address and files are fetched only from
// its media address; neither follows a redirect.

import { createHash } from 'crypto'
import { uploadToR2, r2Configured } from '@/lib/r2'

const baseUrl = () => (process.env.PIXCAST_URL || 'https://www.pixcast.io').replace(/\/+$/, '')
const mediaHosts = () => (process.env.PIXCAST_MEDIA_HOSTS || 'media.pixcast.io').split(',').map(h => h.trim().toLowerCase()).filter(Boolean)

const MB = 1024 * 1024
export const MAX_PHOTO_BYTES = 15 * MB
export const MAX_VIDEO_BYTES = 100 * MB
export const PHOTO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type PixcastItem = {
  id: string; name: string; kind: 'image' | 'video'; url: string; thumb: string | null
  width: number | null; height: number | null; seconds: number | null; created_at: string | null
}
/** Said where something was left out, or can't be sent. */
export const CAN_SEND = 'Colvy can send JPEG, PNG, WebP and GIF pictures, and MP4, MOV and WebM videos.'

/** A problem with words to show, and the status to answer with. */
export class PixcastError extends Error {
  status: number
  constructor(message: string, status = 502) { super(message); this.name = 'PixcastError'; this.status = status }
}

const RECONNECT = 'Make a new key in Pixcast (Connections → Colvy) and paste it under Integrations → Pixcast.'

async function call(key: string, path: string): Promise<any> {
  let res: Response
  try {
    res = await fetch(`${baseUrl()}${path}`, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(12_000) })
  } catch { throw new PixcastError('Colvy couldn’t reach Pixcast. Try again in a minute.') }
  if (res.status === 401) throw new PixcastError(`Pixcast didn’t accept the key. It may have been revoked. ${RECONNECT}`, 409)
  if (res.status === 403) throw new PixcastError(`That key was made for another app. ${RECONNECT}`, 409)
  const body = await res.json().catch(() => null)
  if (!res.ok || !body || typeof body !== 'object') throw new PixcastError('Pixcast had a problem. Try again in a minute.')
  return body
}

/** Check a key: the Pixcast workspace it belongs to. Throws when it isn't a Colvy key. */
export async function pixcastWorkspace(key: string): Promise<string> {
  const k = String(key || '').trim()
  if (!/^pxc_\S{20,}$/.test(k)) throw new PixcastError('That isn’t a Pixcast key (it starts with pxc_).', 400)
  const d = await call(k, '/api/v1/workspace')
  if (d.app !== 'colvy') throw new PixcastError(`That key was made for ${d.app === 'prexty' ? 'Prexty' : 'another app'}. In Pixcast, open Connections and create one under Colvy.`, 400)
  return String(d.workspace?.name || '').trim() || 'your Pixcast workspace'
}

/** The business's saved key, or null (not connected, or switched off). Throws when it can't be read. */
export async function pixcastKey(db: any, companyId: string): Promise<string | null> {
  const { data, error } = await db.from('integration_configs').select('config, enabled').eq('company_id', companyId).eq('integration_id', 'pixcast').maybeSingle()
  if (error) throw new PixcastError('Colvy couldn’t check your Pixcast connection. Try again in a minute.')
  return data?.enabled && data.config?.api_key ? String(data.config.api_key) : null
}

/** Is this a file on Pixcast's own media address? */
export function pixcastMediaUrl(raw: unknown): string | null {
  try {
    const u = new URL(String(raw || ''))
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && mediaHosts().includes(u.hostname.toLowerCase()) ? u.href : null
  } catch { return null }
}

/** Can Colvy send it, going by what Pixcast says it is? The bytes are checked when it's copied. */
export function pixcastKind(mime: unknown, url: string): 'image' | 'video' | null {
  const m = String(mime || '').split(';')[0].trim().toLowerCase()
  if (/^image\/(jpe?g|pjpeg|png|webp|gif)$/.test(m)) return 'image'
  if (/^video\/(mp4|x-m4v|quicktime|webm)$/.test(m)) return 'video'
  if (m && m !== 'application/octet-stream') return null
  const path = new URL(url).pathname
  return /\.(jpe?g|png|webp|gif)$/i.test(path) ? 'image' : /\.(mp4|m4v|mov|webm)$/i.test(path) ? 'video' : null
}

/** One page, newest first. leftOut: how many Pixcast listed that Colvy can't send. */
export async function listPixcast(key: string, o: { search?: string; before?: string | null; limit?: number } = {}): Promise<{ photos: PixcastItem[]; nextBefore: string | null; leftOut: number }> {
  const q = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, o.limit || 40))), types: 'image,video' })
  const search = String(o.search || '').trim().slice(0, 100)
  if (search) q.set('search', search)
  if (o.before) q.set('before', o.before)
  const d = await call(key, `/api/v1/photos?${q}`)
  if (!Array.isArray(d.photos)) throw new PixcastError('Pixcast had a problem. Try again in a minute.')
  const photos = d.photos.flatMap((p: any): PixcastItem[] => {
    const url = pixcastMediaUrl(p?.url)
    const kind = url && pixcastKind(p.mime_type, url)
    return url && kind && PHOTO_ID.test(String(p.id || ''))
      ? [{
          id: String(p.id), name: String(p.name || '').slice(0, 200) || (kind === 'video' ? 'Video' : 'Photo'), kind, url, thumb: pixcastMediaUrl(p.thumb_url),
          width: Number(p.width) || null, height: Number(p.height) || null, seconds: Number(p.duration_seconds) || null, created_at: p.created_at || null,
        }]
      : []
  })
  return { photos, nextBefore: typeof d.next_before === 'string' && d.next_before ? d.next_before : null, leftOut: d.photos.length - photos.length }
}

type FileType = { kind: 'image' | 'video'; type: string; ext: string }
/** Enough of a file to tell what it is. */
const HEAD = 64

/** What the bytes really are, not what the server calls them. */
export function mediaType(b: Uint8Array): FileType | null {
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x)
  const text = (from: number, to: number) => String.fromCharCode(...b.slice(from, to))
  if (at(0, 0xff, 0xd8, 0xff)) return { kind: 'image', type: 'image/jpeg', ext: 'jpg' }
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { kind: 'image', type: 'image/png', ext: 'png' }
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return { kind: 'image', type: 'image/webp', ext: 'webp' }
  if (/^GIF8[79]a$/.test(text(0, 6))) return { kind: 'image', type: 'image/gif', ext: 'gif' }
  if (text(4, 8) === 'ftyp') {
    // The same wrapper holds HEIC and AVIF photos, audio and old phone clips.
    const brand = text(8, 12)
    if (brand === 'qt  ') return { kind: 'video', type: 'video/quicktime', ext: 'mov' }
    return /^(isom|iso\d|mp4\d|avc1|M4V |M4VP|MSNV|dash|f4v )$/.test(brand) ? { kind: 'video', type: 'video/mp4', ext: 'mp4' } : null
  }
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3) && text(4, HEAD).includes('webm')) return { kind: 'video', type: 'video/webm', ext: 'webm' }
  return null
}

const mb = (bytes: number) => `${Math.max(1, Math.ceil(bytes / MB))} MB`

/** Why this channel won't take the file, or null. Texts, email and website chat send a link or show it, so they take any. */
export function channelProblem(channel: string, f: FileType, bytes: number): string | null {
  if (channel === 'whatsapp') {
    if (f.type === 'image/gif') return 'is a GIF, and WhatsApp doesn’t take those. Send it by text instead.'
    if (f.kind === 'video' && f.ext !== 'mp4') return `is a ${f.ext === 'mov' ? 'MOV' : 'WebM'} video, and WhatsApp only takes MP4. Send it by text instead.`
    if (f.kind === 'video' && bytes > 16 * MB) return `is ${mb(bytes)}, and WhatsApp takes videos up to 16 MB. Send it by text instead.`
  }
  if ((channel === 'facebook' || channel === 'instagram') && f.kind === 'video' && bytes > 25 * MB) {
    return `is ${mb(bytes)}, and ${channel === 'facebook' ? 'Messenger' : 'Instagram'} takes videos up to 25 MB. Send it by text instead.`
  }
  return null
}

/** The file and what it is. Stops as soon as it's clear it can't be sent. */
async function download(url: string, name: string, channel: string, slow: boolean): Promise<{ bytes: Buffer; type: FileType }> {
  const unreachable = () => new PixcastError(`${name} couldn’t be fetched from Pixcast. Try again.`)
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), slow ? 60_000 : 20_000)
  try {
    let res: Response
    try { res = await fetch(url, { redirect: 'error', signal: stop.signal }) } catch { throw unreachable() }
    if (res.status === 404 || res.status === 410) throw new PixcastError(`${name} was deleted in Pixcast.`, 404)
    if (!res.ok || !res.body) throw unreachable()
    const said = Number(res.headers.get('content-length')) || 0
    const parts: Uint8Array[] = []
    let size = 0
    let type: FileType | null = null
    const check = () => {
      if (!type) {
        type = mediaType(Buffer.concat(parts).subarray(0, HEAD))
        if (!type) throw new PixcastError(`${name} can’t be sent. ${CAN_SEND}`, 415)
      }
      const max = type.kind === 'video' ? MAX_VIDEO_BYTES : MAX_PHOTO_BYTES
      const bytes = Math.max(size, said)
      const why = channelProblem(channel, type, bytes)
      if (why) throw new PixcastError(`${name} ${why}`, 413)
      if (bytes > max) throw new PixcastError(`${name} is over ${mb(max)}, so it can’t be sent.`, 413)
    }
    const reader = res.body.getReader()
    for (;;) {
      let next: ReadableStreamReadResult<Uint8Array>
      try { next = await reader.read() } catch { throw unreachable() }
      if (next.done) break
      parts.push(next.value)
      size += next.value.length
      if (size >= HEAD) check()
    }
    check()
    return { bytes: Buffer.concat(parts), type: type! }
  } finally {
    clearTimeout(timer)
    stop.abort()   // nothing more is wanted from it, finished or not
  }
}

/** WhatsApp and Instagram don't take WebP pictures: send those as a PNG or JPEG. */
async function withoutWebp(f: { bytes: Buffer; type: FileType }): Promise<{ bytes: Buffer; type: FileType }> {
  if (f.type.type !== 'image/webp') return f
  try {
    const sharp = (await import('sharp')).default
    const { hasAlpha } = await sharp(f.bytes).metadata()
    return hasAlpha
      ? { bytes: await sharp(f.bytes).png().toBuffer(), type: { kind: 'image', type: 'image/png', ext: 'png' } }
      : { bytes: await sharp(f.bytes).jpeg({ quality: 90 }).toBuffer(), type: { kind: 'image', type: 'image/jpeg', ext: 'jpg' } }
  } catch (e: any) { console.warn('[pixcast] WebP kept as it is:', e?.message); return f }
}

/** Copy a file into Colvy's storage: its address there and what it is. The same file is kept once per business. */
export async function copyPixcast(db: any, companyId: string, item: { id: string; url: string; name?: string; kind?: string }, channel = ''): Promise<{ url: string; kind: 'image' | 'video'; type: string }> {
  const from = pixcastMediaUrl(item?.url)
  if (!from || !PHOTO_ID.test(String(item?.id || ''))) throw new PixcastError('That isn’t a file from Pixcast.', 400)
  const video = item.kind === 'video'
  const { bytes, type } = await withoutWebp(await download(from, `“${String(item.name || '').slice(0, 60) || (video ? 'Video' : 'Photo')}”`, channel, video))
  const path = `${companyId}/pixcast/${item.id.toLowerCase()}-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${type.ext}`
  const saved = (url: string) => ({ url, kind: type.kind, type: type.type })
  if (r2Configured()) {
    try { return saved(await uploadToR2(`media-gallery/${path}`, bytes, type.type)) } catch (e: any) { console.warn('[pixcast] R2 upload failed, using Supabase:', e?.message) }
  }
  try {
    const { data: buckets } = await db.storage.listBuckets()
    if (buckets && !buckets.some((b: any) => b.id === 'media-gallery')) await db.storage.createBucket('media-gallery', { public: true })
  } catch {}
  const { error } = await db.storage.from('media-gallery').upload(path, bytes, { contentType: type.type, upsert: true })
  if (error) throw new PixcastError(`Colvy couldn’t save the ${type.kind === 'video' ? 'video' : 'photo'}. Try again.`, 500)
  return saved(db.storage.from('media-gallery').getPublicUrl(path).data.publicUrl)
}
