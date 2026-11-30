// A number a visitor chose on /business-phone-number-australia before signing
// up, carried to the buy screen (Settings → Calls & SMS) so they get that one.
//
//   landing page  saves it (this browser, colvy.com) and passes it to /signup
//   onboarding    (colvy.com) reads it, then opens the workspace's Calls & SMS
//                 with it in the address (the workspace is on its own
//                 subdomain, which can't read colvy.com's storage)
//   Calls & SMS   reads it from the address and offers it first
//
// With the Business number plan chosen (plan=phone), Calls & SMS starts that
// plan (14 days free) and the number comes with it. Client-safe: no imports.

export type PickedNumber = { number: string; type: 'local' | 'mobile'; city?: string; at: number }

export const PICK_KEY = 'pending_number'
const MAX_AGE_MS = 3 * 86_400_000

const LOCAL = /^\+61[2378]\d{8}$/
const MOBILE = /^\+614\d{8}$/
const CITY = /^[A-Za-z][A-Za-z ]{1,30}$/

/** A complete Australian landline or mobile number, the kind matching it. */
export function cleanPick(o: { number?: unknown; type?: unknown; city?: unknown; at?: unknown }): PickedNumber | null {
  const number = String(o?.number || '').replace(/\s+/g, '')
  const type = MOBILE.test(number) ? 'mobile' : LOCAL.test(number) ? 'local' : null
  if (!type) return null
  const city = type === 'local' && CITY.test(String(o?.city || '')) ? String(o.city) : undefined
  const at = Number(o?.at) || Date.now()
  return { number, type, ...(city ? { city } : {}), at }
}

export function savePick(p: PickedNumber): void {
  try { localStorage.setItem(PICK_KEY, JSON.stringify(p)) } catch {}
}

/** The number picked in this browser in the last few days, if any. */
export function readPick(now = Date.now()): PickedNumber | null {
  try {
    const p = cleanPick(JSON.parse(localStorage.getItem(PICK_KEY) || 'null') || {})
    return p && now - p.at < MAX_AGE_MS ? p : null
  } catch { return null }
}

export function clearPick(): void {
  try { localStorage.removeItem(PICK_KEY) } catch {}
}

/** Address parameters for Calls & SMS: pick, ptype, pcity, and plan=phone when the Business number plan was chosen. */
export function pickQuery(p: PickedNumber | null, plan?: boolean): string {
  const q = new URLSearchParams()
  if (p) { q.set('pick', p.number); q.set('ptype', p.type); if (p.city) q.set('pcity', p.city) }
  if (plan) q.set('plan', 'phone')
  return q.toString()
}

/** The picked number from Calls & SMS's address, if it's a real one. */
export function pickFromParams(q: { get(key: string): string | null }): PickedNumber | null {
  return cleanPick({ number: q.get('pick'), city: q.get('pcity') })
}

/** (03) 9123 4567 / 0412 345 678. */
export function formatPick(e164: string): string {
  const d = String(e164 || '').replace(/^\+61/, '')
  if (/^4\d{8}$/.test(d)) return `0${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`
  if (/^[2378]\d{8}$/.test(d)) return `(0${d[0]}) ${d.slice(1, 5)} ${d.slice(5)}`
  return e164
}
