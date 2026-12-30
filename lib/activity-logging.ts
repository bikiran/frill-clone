import { verifyToken } from '@/lib/company-access'

export type ActivityType = 
  | 'form_created'
  | 'form_updated'
  | 'form_deleted'
  | 'form_published'
  | 'response_received'
  | 'idea_created'
  | 'idea_updated'
  | 'announcement_created'
  | 'announcement_deleted'
  | 'team_member_invited'
  | 'team_member_invite_resent'
  | 'team_member_added'
  | 'team_member_removed'
  | 'team_member_role_changed'
  | 'team_member_permissions_changed'
  | 'team_member_updated'
  | 'settings_updated'
  | 'integration_added'
  | 'integration_removed'
  | 'refund_issued'
  | 'refund_denied'
  | 'refund_pin_failed'
  | 'refund_pin_locked'
  | 'refund_pin_set'
  | 'refund_pin_changed'
  | 'refund_pin_removed'
  | 'coupon_sent'
  | 'receipt_sent'
  | 'order_created'
  | 'order_updated'
  | 'job_created'
  | 'reservation_created'
  | 'reservation_updated'
  | 'reservation_cancelled'
  | 'job_updated'
  | 'job_status_changed'
  | 'quote_created'
  | 'quote_updated'
  | 'agreement_sent'
  | 'agreement_signed'
  | 'agreement_cancelled'
  | 'agreement_deleted'
  | 'quote_sent'
  | 'quote_decided'
  | 'quote_deposit_requested'
  | 'invoice_created'
  | 'invoice_updated'
  | 'invoice_sent'
  | 'invoice_payment'
  | 'invoice_voided'
  | 'pass_product_updated'
  | 'pass_sold'
  | 'pass_updated'
  | 'card_charged'
  | 'payment_requested'
  | 'payment_marked_paid'
  | 'doa_resolved'
  | 'ai_agent_updated'
  | 'phone_number_updated'
  | 'phone_number_removed'
  | 'phone_number_cancelled'
  | 'phone_number_kept'
  | 'workspace_reopened'
  | 'powers_settings_updated'
  | 'powers_coins_adjusted'

interface ActivityLog {
  company_id: string
  user_id?: string
  activity_type: ActivityType
  description: string
  metadata?: Record<string, any>
  ip_address?: string
  user_agent?: string
}

export async function logActivity(
  supabase: any,
  activity: ActivityLog,
  request?: Request
) {
  try {
    // x-forwarded-for is "client, proxy, proxy" — the first entry is the person.
    const fwd = request?.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    const ip = fwd || request?.headers.get('x-real-ip') || request?.headers.get('cf-connecting-ip') || 'unknown'
    const userAgent = request?.headers.get('user-agent') || 'unknown'

    // Pass a service-role client: since COLVY_V364 only the server may write
    // here, so a signed-in browser can't forge or tidy up its own history.
    const { error } = await (supabase as any).from('activity_logs').insert({
      ...activity,
      ip_address: ip,
      user_agent: userAgent.slice(0, 500),
      created_at: new Date().toISOString(),
    })
    // Supabase reports a failed insert (e.g. the table hasn't been created
    // yet) rather than throwing — say so in the server log, carry on.
    if (error) console.warn('Activity log not written:', error.message)
  } catch (error) {
    console.error('Failed to log activity:', error)
    // Don't throw - activity logging shouldn't break the main operation
  }
}

/**
 * Logs what someone just did from an API route that has already checked their
 * access. The person is the one behind the request's sign-in token (checked
 * again here, so the entry can't name anyone else; the check is cached for a
 * few seconds, so it costs nothing after the route's own). A call from Colvy
 * itself (an AI agent, an automation) has no token and is logged as Colvy.
 * Never throws.
 */
export async function audit(
  req: Request,
  db: any,
  companyId: string | null | undefined,
  type: ActivityType,
  description: string,
  metadata?: Record<string, any>,
) {
  if (!companyId) return
  try {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const user = token ? await verifyToken(db, token).catch(() => null) : null
    await logActivity(db, {
      company_id: companyId,
      ...(user?.id ? { user_id: user.id } : {}),
      activity_type: type,
      description: description.slice(0, 500),
      metadata: { ...(metadata || {}), ...(user?.email ? { actor_email: user.email } : { actor: 'colvy' }) },
    }, req)
  } catch { /* the log never breaks the action */ }
}

// Helper functions for common activities
export async function logFormCreated(
  supabase: any,
  companyId: string,
  userId: string,
  formTitle: string,
  request?: Request
) {
  return logActivity(supabase, {
    company_id: companyId,
    user_id: userId,
    activity_type: 'form_created',
    description: `Created form "${formTitle}"`,
    metadata: { formTitle },
  }, request)
}

export async function logFormPublished(
  supabase: any,
  companyId: string,
  userId: string,
  formTitle: string,
  request?: Request
) {
  return logActivity(supabase, {
    company_id: companyId,
    user_id: userId,
    activity_type: 'form_published',
    description: `Published form "${formTitle}"`,
    metadata: { formTitle },
  }, request)
}

export async function logResponseReceived(
  supabase: any,
  companyId: string,
  formTitle: string,
  request?: Request
) {
  return logActivity(supabase, {
    company_id: companyId,
    activity_type: 'response_received',
    description: `Received response for "${formTitle}"`,
    metadata: { formTitle },
  }, request)
}

export async function logTeamMemberInvited(
  supabase: any,
  companyId: string,
  userId: string,
  invitedEmail: string,
  role: string,
  request?: Request
) {
  return logActivity(supabase, {
    company_id: companyId,
    user_id: userId,
    activity_type: 'team_member_invited',
    description: `Invited ${invitedEmail} as ${role}`,
    metadata: { invitedEmail, role },
  }, request)
}

export async function logSettingsUpdated(
  supabase: any,
  companyId: string,
  userId: string,
  setting: string,
  request?: Request
) {
  return logActivity(supabase, {
    company_id: companyId,
    user_id: userId,
    activity_type: 'settings_updated',
    description: `Updated ${setting}`,
    metadata: { setting },
  }, request)
}
