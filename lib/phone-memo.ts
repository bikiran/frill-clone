// The AI phone agent's memory of a call, carried between turns.
//
// Each time the caller speaks, Colvy needs the call as it stands (what was
// said, what was looked up). Reading it back from the database first made the
// caller wait a database round trip on every reply. Instead Colvy hands it to
// the voice server at the end of each turn, sealed, and gets it back with the
// caller's next words.
//
// Sealed with a key only Colvy has (AES-256-GCM): the voice server can't read
// or change it, so a call's business and customer can't be swapped. The
// database stays the record: it's saved after every turn as before, and is
// read whenever there's no memo (the first words, after an interruption, an
// older voice server).

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto'
import { deflateRawSync, inflateRawSync } from 'zlib'

const MAX_AGE_MS = 2 * 3600_000

function key(): Buffer | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  return secret ? createHash('sha256').update(`colvy phone memo:${secret}`).digest() : null
}

/** Seal a call for the voice server to hold, or null when it can't be (it's then read from the database). */
export function sealCall(call: { id: string; company_id: string; [k: string]: unknown }): string | null {
  const k = key()
  if (!k) return null
  try {
    const iv = randomBytes(12)
    const c = createCipheriv('aes-256-gcm', k, iv)
    const body = Buffer.concat([c.update(deflateRawSync(Buffer.from(JSON.stringify({ at: Date.now(), call })))), c.final()])
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')
  } catch { return null }
}

/** The call a memo holds: only when Colvy sealed it, for this call and business, recently. */
export function openCall<T extends { id: string; company_id: string }>(memo: unknown, want: { callRowId: unknown; companyId: unknown }): T | null {
  const k = key()
  if (!k || typeof memo !== 'string' || !memo) return null
  try {
    const raw = Buffer.from(memo, 'base64url')
    if (raw.length < 29) return null
    const d = createDecipheriv('aes-256-gcm', k, raw.subarray(0, 12))
    d.setAuthTag(raw.subarray(12, 28))
    const { at, call } = JSON.parse(inflateRawSync(Buffer.concat([d.update(raw.subarray(28)), d.final()])).toString())
    if (!call || call.id !== want.callRowId || call.company_id !== want.companyId) return null
    return Date.now() - Number(at) < MAX_AGE_MS ? call : null
  } catch { return null }
}
