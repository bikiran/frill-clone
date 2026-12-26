// A Prexty webhook link with no business behind it ("texting only"), for Prexty's
// own support workspace. Prexty admin pastes it into Integrated apps → Colvy →
// Texting link, and Prexty sends `member.code` there to text a new business its
// sign-up code from this workspace's number (app/api/webhooks/prexty).
//
// It is a prexty_integrations row with an empty api_key: the webhook finds the
// workspace by its token as usual, and everything that needs to call Prexty
// (customer lookups, catalogue, product images, shops) already skips a row with
// no key. Pasting a real Prexty API key later turns it into a normal connection
// and keeps the same link.

export const TEXTING_ONLY_NAME = 'Prexty admin (texting only)'
const DEFAULT_BASE = 'https://prexty.com'
const COLUMNS = 'id, company_id, base_url, store_name, is_active, webhook_token, last_synced_at, created_at, updated_at'

/** A connection row with no Prexty API key is texting only. */
export function isTextingOnly(row: { api_key?: string | null } | null | undefined): boolean {
  return !!row && !String(row.api_key || '').trim()
}

/** The row as the page may see it: never the key, plus whether it's texting only. */
export function publicRow(row: any): any {
  if (!row) return null
  const { api_key, webhook_secret, ...rest } = row
  return { ...rest, texting_only: isTextingOnly(row) }
}

/**
 * Create the texting-only link for a workspace, or return the one it already has.
 * An existing connection (with or without a key) is never changed: its link already
 * works for texting. A switched-off connection is switched back on.
 */
export async function createTextingLink(db: any, companyId: string): Promise<{ data: any; created: boolean; error?: string }> {
  const { data: existing } = await db.from('prexty_integrations')
    .select(`${COLUMNS}, api_key`).eq('company_id', companyId).maybeSingle()
  if (existing) {
    if (existing.is_active === false) {
      await db.from('prexty_integrations').update({ is_active: true, updated_at: new Date().toISOString() }).eq('company_id', companyId)
      existing.is_active = true
    }
    return { data: publicRow(existing), created: false }
  }

  const { data, error } = await db.from('prexty_integrations')
    .insert({
      company_id: companyId,
      base_url: DEFAULT_BASE,
      api_key: '',
      store_name: TEXTING_ONLY_NAME,
      is_active: true,
      updated_at: new Date().toISOString(),
    })
    .select(`${COLUMNS}, api_key`)
    .single()
  if (error || !data) return { data: null, created: false, error: 'Failed to create the texting link' }
  return { data: publicRow(data), created: true }
}
