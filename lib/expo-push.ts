// Sending notifications to phones through Expo's push service.
//
// Expo takes at most 100 messages in a request, and refuses the whole request
// when there are more: one team going past 100 registered phones used to mean
// nobody on it got a single notification. So they go in batches, and one
// batch being refused doesn't stop the others.
// https://docs.expo.dev/push-notifications/sending-notifications/

const URL_SEND = 'https://exp.host/--/api/v2/push/send'
const BATCH = 100
const AT_ONCE = 6                  // requests in flight together (what Expo's own library uses)
const RETRY_AFTER_MS = [1000, 3000]
const TRY_AGAIN = [429, 500, 502, 503]   // not 504: that one may have got through

export type ExpoMessage = { to: string; [k: string]: unknown }
/** How many Expo accepted, and why the others weren't (Expo's reason → how many). */
export type ExpoResult = { sent: number; failures: Record<string, number> }

const chunk = <T,>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n))

/** Send them all. Phones Expo says are gone (app removed) are forgotten. Never throws. */
export async function sendExpoPush(db: any, messages: ExpoMessage[], retryAfterMs = RETRY_AFTER_MS): Promise<ExpoResult> {
  const out: ExpoResult = { sent: 0, failures: {} }
  const fail = (why: string, n: number) => { out.failures[why] = (out.failures[why] || 0) + n }

  async function send(batch: ExpoMessage[], regrouped = false): Promise<void> {
    let res!: Response, body: any
    for (let attempt = 0; ; attempt++) {
      try {
        res = await fetch(URL_SEND, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(batch),
        })
        body = await res.json().catch(() => ({}))
      } catch {
        // It may have got there: trying again could notify everyone twice.
        return fail('no answer', batch.length)
      }
      // Busy or down, and nothing was sent: Expo asks for another go shortly.
      if (!TRY_AGAIN.includes(res.status) || attempt >= retryAfterMs.length) break
      await new Promise(r => setTimeout(r, retryAfterMs[attempt]))
    }

    const tickets = body?.data
    if (!res.ok || !Array.isArray(tickets)) {
      const error = body?.errors?.[0]
      // Phones from different builds of the app (different Expo projects)
      // can't share a request. Expo says which is which: one request each.
      if (error?.code === 'PUSH_TOO_MANY_EXPERIENCE_IDS' && !regrouped && error.details && typeof error.details === 'object') {
        const project = new Map<string, string>()
        for (const [name, tokens] of Object.entries(error.details)) if (Array.isArray(tokens)) for (const t of tokens) project.set(String(t), name)
        const groups = new Map<string, ExpoMessage[]>()
        for (const m of batch) { const k = project.get(m.to) || ''; groups.set(k, [...(groups.get(k) || []), m]) }
        if (groups.size > 1) { await Promise.all(Array.from(groups.values()).map(g => send(g, true))); return }
      }
      return fail(String(error?.code || `http ${res.status}`), batch.length)
    }

    // One answer per message, in order.
    const gone: string[] = []
    batch.forEach((m, i) => {
      const t = tickets[i]
      if (t?.status !== 'error') { out.sent++; return }
      const why = String(t.details?.error || t.message || 'unknown')
      fail(why, 1)
      if (why === 'DeviceNotRegistered') gone.push(m.to)
    })
    if (gone.length) { try { await db.from('push_tokens').delete().in('expo_token', gone) } catch {} }
  }

  for (const wave of chunk(chunk(messages, BATCH), AT_ONCE)) await Promise.all(wave.map(b => send(b)))
  return out
}
