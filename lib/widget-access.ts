import type { NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { signValue, readValue } from '@/lib/oauth-state'
import { followMerged } from '@/lib/same-customer'

/**
 * Who may read, post to or upload into a chat-widget conversation.
 *
 * The widget routes used to accept any conversation id with its company id, so
 * anyone holding an id (from a link, a log, a screenshot) could read the whole
 * thread — SMS and email threads included — and post into it. Now:
 *   • /api/widget/start hands the visitor a signed chat key for the thread it
 *     opened; the widget keeps it with the saved session and sends it as
 *     `x-colvy-chat` on every call.
 *   • Sessions saved before the key existed still carry this browser's visitor
 *     id (`x-colvy-visitor`), which must match the thread's visitor_id.
 * Only widget/chat threads qualify either way. Server-only.
 *
 * When the team merged this chat into another conversation, the visitor is led
 * to that one: the chat they started is what lets them in, and what they write
 * goes where the team reads it (visitorConversation). They see only their own
 * chat and what's said after the merge (visitorMessages).
 */

const KIND = 'widget-chat'
const YEAR = 365 * 24 * 3600 * 1000

export function chatKeyFor(conversationId: string): string {
  return signValue({ kind: KIND, c: conversationId }, YEAR)
}

export function chatKeyMatches(key: string | null | undefined, conversationId: string): boolean {
  const v = readValue(key, KIND)
  return !!v && v.c === conversationId
}

// '' covers early widget threads saved without a channel.
export const WIDGET_CHANNELS = new Set(['widget', 'chat', 'live_chat', 'livechat', ''])

export type WidgetConv = { id: string; company_id: string; status?: string; channel?: string; visitor_id?: string | null; page_url?: string | null; contact_id?: string | null; merged_from?: string | null; merged_at?: string | null }

/**
 * The conversation, if this caller is its visitor; otherwise null. Use its id
 * from here on, not the one asked for: a chat that was merged into another
 * conversation comes back as that one, with merged_from set. Throws when that
 * one can't be read just now, so a message is refused (and the visitor told)
 * rather than put where nobody looks.
 */
export async function visitorConversation(
  req: NextRequest, db: SupabaseClient, companyId: string, conversationId: string,
): Promise<WidgetConv | null> {
  // '*': naming merged_into fails the whole read where V443 hasn't run.
  const { data: conv } = await db.from('conversations').select('*').eq('id', conversationId).maybeSingle()
  const c = conv as any
  if (!c || c.company_id !== companyId) return null
  if (!WIDGET_CHANNELS.has(String(c.channel || '').toLowerCase())) return null
  const visitor = (req.headers.get('x-colvy-visitor') || '').trim()
  if (!chatKeyMatches(req.headers.get('x-colvy-chat'), conversationId) && !(visitor && c.visitor_id && visitor === c.visitor_id)) return null
  if (!c.merged_into) return c
  const open = await followMerged(db, companyId, c)
  if (!open || open.merged_into) throw new Error(`The conversation chat ${conversationId} was merged into couldn't be read`)
  return { ...open, merged_from: c.id, merged_at: c.updated_at || null }
}

/**
 * The messages this visitor may see, oldest first (staff-only notes never).
 * In a conversation their chat was merged into: the chat's own messages and
 * everything since the merge. Null when they couldn't be read.
 */
export async function visitorMessages(db: SupabaseClient, conv: WidgetConv, since?: string | null): Promise<any[] | null> {
  const thread = () => {
    const q = db.from('messages').select('*').eq('conversation_id', conv.id).order('created_at', { ascending: true }).limit(300)
    return since ? q.gt('created_at', since) : q
  }
  let rows: any[]
  if (!conv.merged_from) {
    const { data, error } = await thread()
    if (error) return null
    rows = data || []
  } else {
    // What the merge noted; a chat merged before it did shows from the merge on.
    const { data: notes } = await db.from('conversation_events').select('metadata')
      .eq('company_id', conv.company_id).eq('event_type', 'merged').eq('metadata->>merged_from', conv.merged_from).limit(1)
    const note = (notes as any)?.[0]?.metadata || {}
    const ids: string[] = Array.isArray(note.chat_messages) ? note.chat_messages.slice(0, 200) : []
    const [own, later] = await Promise.all([
      ids.length ? thread().in('id', ids) : Promise.resolve({ data: [], error: null }),
      thread().gt('created_at', note.merged_at || conv.merged_at || new Date().toISOString()),
    ])
    if (own.error || later.error) return null
    const byId = new Map<string, any>()
    for (const m of [...(own.data || []), ...(later.data || [])] as any[]) byId.set(m.id, m)
    rows = [...byId.values()].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  }
  return rows.filter(m => m.sender_type !== 'internal' && !m.is_internal && !m.internal)
}
