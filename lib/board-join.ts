// Joining a business's board (server only). Someone who signs up on a board's
// own address (acme.colvy.com/signup, app/signup/Join.tsx) becomes one of its
// board members: a team_members row with role 'viewer' (they vote and comment;
// they can't open the admin). Signup notes the board on the account
// (user_metadata.pending_company_id) and in the confirmation link.
//
// The link's confirmation used to send everyone to /onboarding, the business
// owner's setup, so a board member was never added and landed on "Finishing
// your workspace setup". Now the confirm page (and /auth/callback, and
// /onboarding as a backstop) adds them here and opens the board.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The board this account signed up to join, from what signup noted on it. */
export function pendingBoardId(user: { user_metadata?: Record<string, any> } | null | undefined): string | null {
  const id = String(user?.user_metadata?.pending_company_id || '').trim()
  return UUID.test(id) ? id : null
}

/**
 * Make the account one of the board's members (role 'viewer') unless it's
 * already in that business's team in any role, and give the board's address.
 * Null when there's no such board. Never changes an existing membership: a
 * teammate who signs up on their own board stays what they are.
 */
export async function joinBoard(db: any, user: { id: string; email?: string | null }, companyId: string): Promise<{ companyId: string; slug: string; name: string | null } | null> {
  if (!user?.id || !UUID.test(String(companyId || ''))) return null
  const { data: company } = await db.from('companies').select('id, slug, name, owner_id').eq('id', companyId).maybeSingle()
  if (!company?.slug) return null
  if (company.owner_id === user.id) return { companyId: company.id, slug: company.slug, name: company.name || null }
  // This business only: being in some other business's team doesn't count.
  const { data: byUser } = await db.from('team_members').select('id').eq('company_id', company.id).eq('user_id', user.id).limit(1)
  let have = !!byUser?.length
  if (!have && user.email) {
    // Already in the team by email (an invite, say): left as it is, invite and all.
    const exact = String(user.email).replace(/[\\%_]/g, c => `\\${c}`)
    const { data: byEmail } = await db.from('team_members').select('id').eq('company_id', company.id).ilike('email', exact).limit(1)
    have = !!byEmail?.length
  }
  if (!have) {
    const { error } = await db.from('team_members').insert({ email: user.email || null, user_id: user.id, company_id: company.id, role: 'viewer', status: 'active' })
    // Added meanwhile (the confirm page and a second tab, say): still a member.
    if (error && !/duplicate|unique/i.test(String(error.message || ''))) throw new Error(error.message)
  }
  return { companyId: company.id, slug: company.slug, name: company.name || null }
}
