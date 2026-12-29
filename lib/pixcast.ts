// Pixcast's edited photos, for "Send from gallery" in the inbox (server only).
//
// The business makes a Colvy key in Pixcast (Connections → Colvy) and pastes it
// under Integrations → Pixcast; it's kept in integration_configs, which only
// the server reads. Pixcast's API (its docs/CONNECTIONS.md):
//
//   GET /api/v1/workspace   { workspace: { name }, app }
//   GET /api/v1/photos      { photos: [{ id, name, url, mime_type, … }], next_before }
//
// It lists images made in Pixcast's photo editor, newest first; other media is
// never listed. A chosen photo is copied into Colvy's storage before it's sent:
// one deleted in Pixcast stops loading there, and a customer's link shouldn't.
//
// The key goes only to Pixcast's own address and photos are fetched only from
// its media address; neither follows a redirect.

import { uploadToR2, r2Configured } from '@/lib/r2'

const baseUrl = () => (process.env.PIXCAST_URL || 'https://www.pixcast.io').replace(/\/+$/, '')
const mediaHosts = () => (process.env.PIXCAST_MEDIA_HOSTS || 'media.pixcast.io').split(',').map(h => h.trim().toLowerCase()).filter(Boolean)

export const MAX_PHOTO_BYTES = 15 * 1024 * 1024
export const PHOTO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type PixcastPhoto = { id: string; name: string; url: string; width: number | null; height: number | null; created_at: string | null }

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

/** The business's saved key, or null (not connected, or switched off). */
export async function pixcastKey(db: any, companyId: string): Promise<string | null> {
  const { data, error } = await db.from('integration_configs').select('config, enabled').eq('company_id', companyId).eq('integration_id', 'pixcast').maybeSingle()
  if (error) return null
  return data?.enabled && data.config?.api_key ? String(data.config.api_key) : null
}

/** Is this a photo on Pixcast's own media address? */
export function pixcastMediaUrl(raw: unknown): string | null {
  try {
    const u = new URL(String(raw || ''))
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && mediaHosts().includes(u.hostname.toLowerCase()) ? u.href : null
  } catch { return null }
}

export async function listPixcastPhotos(key: string, o: { search?: string; before?: string | null; limit?: number } = {}): Promise<{ photos: PixcastPhoto[]; nextBefore: string | null }> {
  const q = new URLSearchParams({ limit: String(Math.min(100, Math.max(1, o.limit || 40))) })
  const search = String(o.search || '').trim().slice(0, 100)
  if (search) q.set('search', search)
  if (o.before) q.set('before', o.before)
  const d = await call(key, `/api/v1/photos?${q}`)
  const photos = (Array.isArray(d.photos) ? d.photos : []).flatMap((p: any): PixcastPhoto[] => {
    const url = pixcastMediaUrl(p?.url)
    return url && PHOTO_ID.test(String(p?.id || ''))
      ? [{ id: String(p.id), name: String(p.name || '').slice(0, 200) || 'Photo', url, width: Number(p.width) || null, height: Number(p.height) || null, created_at: p.created_at || null }]
      : []
  })
  return { photos, nextBefore: typeof d.next_before === 'string' && d.next_before ? d.next_before : null }
}

/** What the bytes really are, not what the server calls them. */
export function photoType(b: Uint8Array): { type: string; ext: string } | null {
  const at = (i: number, ...v: number[]) => v.every((x, j) => b[i + j] === x)
  if (at(0, 0xff, 0xd8, 0xff)) return { type: 'image/jpeg', ext: 'jpg' }
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { type: 'image/png', ext: 'png' }
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return { type: 'image/webp', ext: 'webp' }
  return null
}

async function download(url: string): Promise<Uint8Array> {
  let res: Response
  try { res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) }) } catch { throw new PixcastError('A photo couldn’t be fetched from Pixcast. Try again.') }
  if (res.status === 404 || res.status === 410) throw new PixcastError('That photo was deleted in Pixcast.', 404)
  if (!res.ok || !res.body) throw new PixcastError('A photo couldn’t be fetched from Pixcast. Try again.')
  const tooBig = () => new PixcastError('That photo is over 15 MB, so it can’t be sent.', 413)
  if (Number(res.headers.get('content-length')) > MAX_PHOTO_BYTES) throw tooBig()
  const parts: Uint8Array[] = []
  let size = 0
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_PHOTO_BYTES) { reader.cancel().catch(() => {}); throw tooBig() }
    parts.push(value)
  }
  return new Uint8Array(Buffer.concat(parts))
}

/** Copy a photo into Colvy's storage and give its address there. The same photo is kept once per business. */
export async function copyPixcastPhoto(db: any, companyId: string, photo: { id: string; url: string }): Promise<string> {
  const url = pixcastMediaUrl(photo?.url)
  if (!url || !PHOTO_ID.test(String(photo?.id || ''))) throw new PixcastError('That isn’t a Pixcast photo.', 400)
  const bytes = await download(url)
  const kind = photoType(bytes)
  if (!kind) throw new PixcastError('That photo isn’t a JPEG, PNG or WebP, so it can’t be sent.', 415)
  const path = `${companyId}/pixcast/${photo.id.toLowerCase()}.${kind.ext}`
  if (r2Configured()) {
    try { return await uploadToR2(`media-gallery/${path}`, bytes, kind.type) } catch (e: any) { console.warn('[pixcast] R2 upload failed, using Supabase:', e?.message) }
  }
  try {
    const { data: buckets } = await db.storage.listBuckets()
    if (buckets && !buckets.some((b: any) => b.id === 'media-gallery')) await db.storage.createBucket('media-gallery', { public: true })
  } catch {}
  const { error } = await db.storage.from('media-gallery').upload(path, bytes, { contentType: kind.type, upsert: true })
  if (error) throw new PixcastError('Colvy couldn’t save the photo. Try again.', 500)
  return db.storage.from('media-gallery').getPublicUrl(path).data.publicUrl
}
