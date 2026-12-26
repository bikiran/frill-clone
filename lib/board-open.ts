'use client'

// Opening a workspace or board signed in, from colvy.com (client only). Each
// workspace lives on its own subdomain with its own sign-in, so the session is
// handed over the way the sign-in page does (/auth/handoff, which only forwards
// to a same-site path).

import { supabase } from '@/lib/supabase'
import { authFetch } from '@/lib/auth-fetch'
import { boardUrl, RESERVED_SUBDOMAINS } from '@/lib/redirect'

/** Open a page of the workspace at slug.colvy.com, signed in. */
export async function openInWorkspace(slug: string | undefined, path: string) {
  const host = window.location.hostname
  const sameOrigin = !slug || host.includes('localhost') || host.includes('vercel.app') || !host.endsWith('colvy.com') || host === `${slug}.colvy.com`
  if (sameOrigin) { window.location.href = path; return }
  if (RESERVED_SUBDOMAINS.has(slug)) { window.location.href = boardUrl(slug, path); return }
  const { data: { session } } = await supabase.auth.getSession()
  if (session?.access_token && session?.refresh_token) {
    window.location.href = `https://${slug}.colvy.com/auth/handoff#access_token=${encodeURIComponent(session.access_token)}&refresh_token=${encodeURIComponent(session.refresh_token)}&next=${encodeURIComponent(path)}`
    return
  }
  window.location.href = boardUrl(slug, path)
}

/**
 * After signing up on a business's board (lib/board-join): become one of its
 * members and open the board. False when there's no board to join or it
 * couldn't be done, so the caller carries on as before.
 */
export async function joinAndOpenBoard(): Promise<boolean> {
  try {
    const res = await authFetch('/api/auth/join-board', { method: 'POST' })
    const d = await res.json().catch(() => ({}))
    if (!res.ok || !d?.slug) return false
    await openInWorkspace(String(d.slug), '/')
    return true
  } catch { return false }
}
