// Reopening a workspace its owner closed by deleting their account
// (lib/account-deletion), within the 30 days before it's erased. Super Admin →
// Companies → the company → Reopen workspace.
//
// Everything in it is still there (conversations, contacts, settings, its
// numbers); only the owner's login is gone. Reopening:
//   • takes the closure off (no erase), so its numbers route calls and texts again
//   • puts the rest of the team back as they were
//   • invites the owner, by email, to set up a login: accepting makes them the
//     owner again (claimReopenedOwnership, from the invite routes)
//   • starts again the number subscriptions the closure set to end
//     (lib/number-billing), and reports any that already ended
// Recorded on the account_deletions row (status 'reopened').
//
// Server only.

import { newInviteToken } from '@/lib/invite-token'
import { cleanEmail, sameEmail } from '@/lib/team-management'
import { resumeNumberBillingOnReopen, type ReopenBilling } from '@/lib/number-billing'

export type ClosedWorkspace = {
  id: string; name: string | null; slug: string | null
  closedAt: string; purgeAfter: string | null; reason: string | null
  ownerEmail: string | null
  members: number
}

async function deletionFor(db: any, companyId: string): Promise<any | null> {
  try {
    const { data } = await db.from('account_deletions').select('*').contains('company_ids', [companyId]).order('created_at', { ascending: false }).limit(1)
    return data?.[0] || null
  } catch { return null }
}

/** A closed workspace, with the owner's email as it was when they deleted their account. Null when it isn't closed. */
export async function closedWorkspace(db: any, companyId: string): Promise<ClosedWorkspace | null> {
  const { data: co } = await db.from('companies').select('id, name, slug, closed_at, purge_after, closed_reason').eq('id', companyId).maybeSingle()
  if (!co?.closed_at) return null
  const del = await deletionFor(db, companyId)
  const before = (del?.meta?.closed || []).find((c: any) => c?.id === companyId)
  return {
    id: co.id, name: co.name || null, slug: co.slug || null,
    closedAt: co.closed_at, purgeAfter: co.purge_after || null, reason: co.closed_reason || null,
    ownerEmail: del?.email && !/@deleted\.colvy\.com$/i.test(del.email) ? del.email : null,
    members: (before?.members || []).filter((m: any) => String(m?.status || 'active') !== 'removed').length,
  }
}

export type ReopenResult =
  | { ok: true; company: { id: string; name: string | null; slug: string | null }; email: string; token: string; restored: number; numbers: ReopenBilling[] }
  | { ok: false; error: string; status: number }

export async function reopenWorkspace(db: any, deps: { stripe?: any | null }, o: { companyId: string; email: string; by?: string | null }): Promise<ReopenResult> {
  const email = cleanEmail(o.email)
  if (!email) return { ok: false, error: 'That email address doesn’t look right.', status: 400 }
  const { data: co } = await db.from('companies').select('id, name, slug, owner_id, closed_at, purge_after').eq('id', o.companyId).maybeSingle()
  if (!co) return { ok: false, error: 'That workspace isn’t there any more (it may have been erased).', status: 404 }
  if (!co.closed_at) return { ok: false, error: 'This workspace isn’t closed.', status: 409 }

  // 1. Open again, and off the erase list.
  const { error: openErr } = await db.from('companies').update({ closed_at: null, purge_after: null, closed_reason: null }).eq('id', co.id)
  if (openErr) return { ok: false, error: `Couldn’t reopen it: ${openErr.message}`, status: 500 }

  // 2. The team as it was (everyone but the owner, whose login is gone).
  const del = await deletionFor(db, co.id)
  const before: any[] = ((del?.meta?.closed || []).find((c: any) => c?.id === co.id)?.members) || []
  const { data: rowsNow } = await db.from('team_members').select('id, user_id, email, role, status').eq('company_id', co.id)
  const rows: any[] = rowsNow || []
  const ownerRow = rows.find(r => co.owner_id && r.user_id === co.owner_id)
    || rows.find(r => sameEmail(r.email, email))
    || rows.find(r => String(r.role || '') === 'owner' && String(r.status || '') === 'removed')
  let restored = 0
  for (const m of before) {
    const was = String(m?.status || 'active')
    if (was === 'removed' || !m?.id || m.id === ownerRow?.id) continue
    const row = rows.find(r => r.id === m.id)
    if (!row || String(row.status || '') !== 'removed') continue
    try { const { error } = await db.from('team_members').update({ status: was }).eq('id', row.id).eq('company_id', co.id); if (!error) restored++ } catch {}
  }

  // 3. The owner: an invitation to set up a login (accepting makes them owner).
  const invite = await newInviteToken()
  const inviteRow = { email, role: 'owner', status: 'invited', invite_token_hash: invite.hash, user_id: null }
  const { error: invErr } = ownerRow
    ? await db.from('team_members').update(inviteRow).eq('id', ownerRow.id).eq('company_id', co.id)
    : await db.from('team_members').insert({ ...inviteRow, company_id: co.id })
  if (invErr) return { ok: false, error: `Reopened, but the owner’s invite couldn’t be made: ${invErr.message}`, status: 500 }

  // 4. Its numbers' billing, as before the closure.
  let numbers: ReopenBilling[] = []
  try { numbers = await resumeNumberBillingOnReopen(db, deps.stripe ?? null, co.id) } catch {}

  // 5. On the record.
  if (del?.id) {
    try {
      await db.from('account_deletions').update({
        status: 'reopened',
        meta: { ...(del.meta || {}), reopened: { at: new Date().toISOString(), company_id: co.id, email, by: o.by || null } },
      }).eq('id', del.id)
    } catch {}
  }
  return { ok: true, company: { id: co.id, name: co.name || null, slug: co.slug || null }, email, token: invite.token, restored, numbers }
}

/**
 * Someone accepted a team invitation: if it's the owner's invite from
 * reopening this workspace, they're its owner again (the company still names
 * the deleted login). Only for that invite: the reopen record must name this
 * workspace and this email.
 */
export async function claimReopenedOwnership(db: any, row: { company_id?: string | null; role?: string | null; email?: string | null }, userId: string): Promise<boolean> {
  if (!row?.company_id || String(row.role || '') !== 'owner' || !userId) return false
  try {
    const del = await deletionFor(db, row.company_id)
    const r = del?.meta?.reopened
    if (del?.status !== 'reopened' || !r || r.company_id !== row.company_id || !sameEmail(r.email, row.email) || r.claimed_at) return false
    const { error } = await db.from('companies').update({ owner_id: userId }).eq('id', row.company_id)
    if (error) return false
    try { await db.from('account_deletions').update({ meta: { ...(del.meta || {}), reopened: { ...r, claimed_at: new Date().toISOString(), owner_id: userId } } }).eq('id', del.id) } catch {}
    return true
  } catch { return false }
}
