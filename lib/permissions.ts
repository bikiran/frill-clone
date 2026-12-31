import { createClient } from '@supabase/supabase-js'

export type UserRole = 'viewer' | 'editor' | 'admin' | 'owner'

// Fallback client, made only when a caller doesn't pass its own. Callers should
// pass a client that carries the user's session (the browser one), otherwise
// row-level security hides the company and team rows and everyone reads as a
// viewer. Created lazily so importing this file never spins up a second auth
// client in the browser.
let fallback: any = null
const fallbackClient = () => (fallback ||= createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || '',
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
  { auth: { persistSession: false, autoRefreshToken: false } },
))

export async function getUserRole(userId: string, companyId: string, db?: any): Promise<UserRole> {
  const supabase = db || fallbackClient()
  try {
    // Check if user is company owner
    const { data: company } = await (supabase as any)
      .from('companies')
      .select('owner_id')
      .eq('id', companyId)
      .single()

    if (company?.owner_id === userId) {
      return 'owner'
    }

    // Check team member role
    const { data: member } = await (supabase as any)
      .from('team_members')
      .select('role')
      .eq('company_id', companyId)
      .eq('user_id', userId)
      .maybeSingle()

    return (member?.role as UserRole) || 'viewer'
  } catch (error) {
    console.error('Failed to get user role:', error)
    return 'viewer'
  }
}

export function canEdit(role: UserRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'editor'
}

export function canManageTeam(role: UserRole): boolean {
  return role === 'owner' || role === 'admin'
}

export function canDeleteContent(role: UserRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'editor'
}

export function canAccessBilling(role: UserRole): boolean {
  return role === 'owner' || role === 'admin'
}

export function canAccessAnalytics(role: UserRole): boolean {
  return role !== 'viewer'
}

// Can this role see a customer's sensitive PII in full — phone, email,
// addresses and order detail? Viewers get masked values; everyone else sees the
// full value. Used to gate the cross-channel customer match panel.
export function canViewSensitive(role: UserRole): boolean {
  return role !== 'viewer'
}

// ── Per-member feature permissions ───────────────────────────────────────────
//
// The role helpers above are coarse (viewer/editor/admin/owner). This section
// adds granular, per-member feature access — grouped into "suites" — configured
// from the Team page and stored in team_members.permissions (see the COLVY_V306
// migration).
//
// Model:
//  • permissions is a JSON map { [featureKey]: boolean }. A key set to false
//    hides + blocks that feature for that member.
//  • Owners and admins ALWAYS have full access — you restrict someone by making
//    them an editor/viewer and unchecking features.
//  • A member with NO map (null/undefined) is unrestricted, so existing members
//    are never suddenly locked out; the owner opts in to restricting each person.
//
// Enforcement (v1) is client-side: the admin sidebar hides disallowed features
// and the layout redirects if someone opens a disallowed URL directly.

export interface FeatureDef {
  key: string
  label: string
  // Pathname prefixes this feature owns. Longest match wins, so a nested route
  // (e.g. /admin/orders/reports) is attributed to its own feature, not the
  // parent (/admin/orders).
  paths: string[]
  // What a RESTRICTED member (one with a saved permission map) gets for this
  // feature when their map has no entry for it — i.e. the feature was added
  // after their permissions were last saved. Older features default to allowed
  // so nobody lost access when this was introduced; features added since
  // default to hidden, so a restricted member never silently gains a new page.
  restrictedDefault?: boolean
  // An action rather than a page (no paths), that a member has ONLY when it's
  // turned on for them: owners and admins always have it, everyone else needs
  // an explicit `true` in their map. Used for money-moving actions (refunds),
  // which the server checks too (lib/refund-guard.ts).
  explicit?: boolean
}

export interface SuiteDef {
  key: string
  label: string
  features: FeatureDef[]
}

// Suites mirror the admin sidebar's groups (app/admin/AdminShell.tsx) so the Team
// page's access checklist reads in the same order as the menu. Only the
// grouping is presentational: access is stored per feature KEY, so moving a
// feature between suites never changes anyone's access. Never rename a key.
export const PERMISSION_SUITES: SuiteDef[] = [
  {
    key: 'inbox',
    label: 'Inbox & CRM',
    features: [
      { key: 'inbox', label: 'Inbox', paths: ['/admin/inbox'] },
      { key: 'contacts', label: 'Contacts', paths: ['/admin/contacts', '/admin/customers/profile'] },
      // Contracts and waivers to sign (V449). Off for restricted members until switched on.
      { key: 'agreements', label: 'Agreements', paths: ['/admin/agreements'], restrictedDefault: false },
      { key: 'tasks', label: 'Tasks', paths: ['/admin/tasks'] },
      { key: 'notes', label: 'Notes', paths: ['/admin/notes'] },
      { key: 'gallery', label: 'Gallery', paths: ['/admin/gallery'] },
      { key: 'calendar', label: 'Calendar', paths: ['/admin/calendar'] },
      { key: 'bookings', label: 'Bookings', paths: ['/admin/bookings'], restrictedDefault: false },
      // Jobs & quotes (V427). Off for restricted members until switched on.
      { key: 'jobs', label: 'Jobs & quotes', paths: ['/admin/jobs'], restrictedDefault: false },
      // Table reservations (V429). Front-of-house staff need it, so on by default.
      { key: 'reservations', label: 'Reservations', paths: ['/admin/reservations'] },
      { key: 'scheduled', label: 'Scheduled', paths: ['/admin/scheduled'] },
      { key: 'calls', label: 'Call Logs', paths: ['/admin/calls'] },
    ],
  },
  {
    key: 'ai',
    label: 'AI',
    features: [
      // AI Agents + Needs you + Results & goals + Business memory (all /admin/agents/*).
      { key: 'agents', label: 'AI agents & business memory', paths: ['/admin/agents'], restrictedDefault: false },
      // AI settings + AI knowledge. The canonical pages live under
      // /admin/crm-settings; the old top-level addresses just redirect there.
      { key: 'ai_settings', label: 'AI settings & knowledge', paths: ['/admin/ai-settings', '/admin/ai-knowledge', '/admin/crm-settings/ai', '/admin/crm-settings/ai-knowledge'], restrictedDefault: false },
    ],
  },
  {
    key: 'orders',
    label: 'Orders & Fulfillment',
    features: [
      { key: 'orders', label: 'Orders', paths: ['/admin/orders'] },
      // Refunds move money back to the customer. Off for agents unless the owner
      // turns it on; checked on the server for every refund.
      { key: 'refunds', label: 'Issue refunds (moves money back to the customer)', paths: [], explicit: true },
      { key: 'reports', label: 'Reports', paths: ['/admin/orders/reports'] },
      { key: 'payments', label: 'Payments', paths: ['/admin/payments'] },
      { key: 'shipping', label: 'Shipping', paths: ['/admin/orders/shipping'] },
    ],
  },
  {
    key: 'support',
    label: 'Support',
    features: [
      { key: 'tickets', label: 'Tickets', paths: ['/admin/tickets'] },
      { key: 'help', label: 'Help Centre', paths: ['/admin/help'] },
      { key: 'help_categories', label: 'Help Categories', paths: ['/admin/settings/help-categories'] },
      { key: 'help_reporting', label: 'Help Reporting', paths: ['/admin/help/analytics'] },
      { key: 'help_settings', label: 'Help Settings', paths: ['/admin/help/settings'] },
    ],
  },
  {
    key: 'marketing',
    label: 'Marketing',
    features: [
      { key: 'campaigns', label: 'Campaigns', paths: ['/admin/campaigns'] },
      { key: 'waitlists', label: 'Waitlists', paths: ['/admin/waitlists'], restrictedDefault: false },
      { key: 'links', label: 'Links Generator', paths: ['/admin/links'] },
      { key: 'link_reports', label: 'Link Reports', paths: ['/admin/link-reports'] },
      { key: 'listings', label: 'Marketplace Listings', paths: ['/admin/listings'] },
      { key: 'reviews', label: 'Reviews', paths: ['/admin/reviews'] },
      { key: 'social', label: 'Social Engagement', paths: ['/admin/social'] },
    ],
  },
  {
    key: 'feedback',
    label: 'Feedback',
    features: [
      { key: 'ideas', label: 'Ideas', paths: ['/admin/ideas'] },
      { key: 'roadmap', label: 'Roadmap', paths: ['/roadmap', '/admin/roadmap'] },
      { key: 'announcements', label: 'Announcements', paths: ['/admin/announcements'] },
      { key: 'polls', label: 'Polls', paths: ['/admin/polls'] },
      { key: 'forms', label: 'Forms', paths: ['/admin/forms'] },
      { key: 'surveys', label: 'Surveys', paths: ['/admin/surveys'] },
    ],
  },
  {
    key: 'manage',
    label: 'Manage',
    features: [
      { key: 'statuses', label: 'Statuses', paths: ['/admin/statuses'] },
      { key: 'topics', label: 'Topics', paths: ['/admin/topics'] },
      { key: 'priorities', label: 'Priorities', paths: ['/admin/priorities'] },
      { key: 'segments', label: 'Segments', paths: ['/admin/segments', '/admin/customers/segments'] },
    ],
  },
  {
    key: 'insights',
    label: 'Insights',
    features: [
      { key: 'command_centre', label: 'Command Centre', paths: ['/admin/command-centre'] },
      { key: 'analytics', label: 'Analytics', paths: ['/admin/analytics'] },
      { key: 'customer_insights', label: 'Customer Insights', paths: ['/admin/insights/customers'] },
      { key: 'location_insights', label: 'Location Insights', paths: ['/admin/insights/location'] },
    ],
  },
  {
    key: 'settings',
    label: 'Settings',
    features: [
      { key: 'settings', label: 'Settings', paths: ['/admin/settings', '/admin/legal'] },
      // The "Business Settings" area (/admin/crm-settings: business profile,
      // channels, chat widget, auto-replies, payments, order automation…).
      { key: 'inbox_settings', label: 'Business settings (inbox, channels, payments…)', paths: ['/admin/crm-settings', '/admin/auto-replies'], restrictedDefault: false },
      { key: 'team', label: 'Team', paths: ['/admin/team'] },
      { key: 'users', label: 'Users', paths: ['/admin/users'] },
      { key: 'locations', label: 'Locations', paths: ['/admin/locations'] },
      { key: 'integrations', label: 'Integrations', paths: ['/admin/integrations'] },
      { key: 'import', label: 'Import Data', paths: ['/admin/import'] },
      { key: 'terminology', label: 'Terminology', paths: ['/admin/terminology'], restrictedDefault: false },
      { key: 'billing', label: 'Billing', paths: ['/admin/billing'] },
      { key: 'referrals', label: 'Referrals', paths: ['/admin/referrals'], restrictedDefault: false },
    ],
  },
]

export type PermissionMap = Record<string, boolean> | null | undefined

// Every feature key, flattened.
export const ALL_FEATURE_KEYS: string[] = PERMISSION_SUITES.flatMap(s => s.features.map(f => f.key))
const FEATURE_BY_KEY: Record<string, FeatureDef> = Object.fromEntries(PERMISSION_SUITES.flatMap(s => s.features.map(f => [f.key, f])))

// A restricted member's access to a feature their saved map doesn't mention.
export function restrictedDefault(featureKey: string): boolean {
  const f = FEATURE_BY_KEY[featureKey]
  if (f?.explicit) return false
  return f?.restrictedDefault ?? true
}

/** An action a member has only when it's turned on for them (see FeatureDef.explicit). */
export function isExplicitFeature(featureKey: string): boolean {
  return !!FEATURE_BY_KEY[featureKey]?.explicit
}

// Roles that always have full access regardless of the permission map.
const FULL_ACCESS_ROLES = ['owner', 'admin']

export function hasFullAccess(role: string | null | undefined): boolean {
  return FULL_ACCESS_ROLES.includes(String(role || '').toLowerCase())
}

// Can this (role, permissions) use a given feature key?
export function canUseFeature(role: string | null | undefined, perms: PermissionMap, featureKey: string): boolean {
  if (hasFullAccess(role)) return true
  // Explicit actions (refunds): only when turned on for this person.
  if (isExplicitFeature(featureKey)) return !!perms && typeof perms === 'object' && perms[featureKey] === true
  // No map configured → unrestricted (don't lock existing members out).
  if (!perms || typeof perms !== 'object') return true
  // Saved choice wins; a feature the map doesn't mention yet falls back to its
  // restrictedDefault (see FeatureDef).
  if (featureKey in perms) return perms[featureKey] !== false
  return restrictedDefault(featureKey)
}

// Find the feature that owns a pathname (longest matching prefix), or null when
// the path isn't gated (e.g. /admin home, /admin/profile).
export function featureForPath(pathname: string): FeatureDef | null {
  let best: FeatureDef | null = null
  let bestLen = -1
  for (const suite of PERMISSION_SUITES) {
    for (const f of suite.features) {
      for (const p of f.paths) {
        if (pathname === p || pathname.startsWith(p + '/')) {
          if (p.length > bestLen) { best = f; bestLen = p.length }
        }
      }
    }
  }
  return best
}

// Route-level check: may this member view this pathname? Ungated paths are always
// allowed (never lock someone out of the dashboard/profile).
export function canAccessPath(role: string | null | undefined, perms: PermissionMap, pathname: string): boolean {
  if (hasFullAccess(role)) return true
  const f = featureForPath(pathname)
  if (!f) return true
  return canUseFeature(role, perms, f.key)
}
