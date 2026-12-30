import type { NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { signValue, readValue } from '@/lib/oauth-state'
import { followMerged } from '@/lib/same-customer'
import { chatMessages, lastSaidInChat, sentInChat } from '@/lib/chat-visible'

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
 * Only conversations the widget started qualify either way. Server-only.
 *
 * It stays their chat when the customer goes on by text, email or phone, which
 * changes the conversation's channel: they can read it and write in it as
 * before. The texts and emails themselves never show in it (lib/chat-visible),
 * because the number they came from is only what the visitor typed.
 *
 * When the team merged this chat into another conversation, the visitor is led
 * to that one: the chat they started is what lets them in, and what they write
 * goes where the team reads it (visitorConversation). They see only their own
 * chat and what's said in it after the merge (visitorMessages).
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
  // Moved on to texts, email or calls: only the widget's own. (A form's has a
  // visitor_id too, that no browser is ever given: lib/typed-details.)
  if (!WIDGET_CHANNELS.has(String(c.channel || '').toLowerCase()) && !c.visitor_id) return null
  const visitor = (req.headers.get('x-colvy-visitor') || '').trim()
  if (!chatKeyMatches(req.headers.get('x-colvy-chat'), conversationId) && !(visitor && c.visitor_id && visitor === c.visitor_id)) return null
  if (!c.merged_into) return c
  const open = await followMerged(db, companyId, c)
  if (!open || open.merged_into) throw new Error(`The conversation chat ${conversationId} was merged into couldn't be read`)
  return { ...open, merged_from: c.id, merged_at: c.updated_at || null }
}

/** The most of a conversation read for its chat: the newest. */
const NEWEST = 300

/** Was another conversation merged into this one? Unsure counts as yes. */
async function hasMergedIn(db: SupabaseClient, companyId: string, conversationId: string): Promise<boolean> {
  const { data, error } = await db.from('conversations').select('id').eq('company_id', companyId).eq('merged_into', conversationId).limit(1)
  // Before V443 there's no such column, and nothing was merged this way.
  if (error) return !/merged_into/i.test(String(error.message || ''))
  return !!data?.length
}

/** What the chat shows of these rows of its conversation, oldest first (lib/chat-visible). */
async function shownInChat(db: SupabaseClient, conv: { id: string; company_id: string }, rows: any[], partial: boolean): Promise<any[]> {
  const shown = chatMessages(rows, { partial })
  if (shown.every(sentInChat) || !(await hasMergedIn(db, conv.company_id, conv.id))) return shown
  return chatMessages(rows, { partial, othersToo: true })
}

/**
 * The messages this visitor may see, oldest first: what was said in the
 * website chat, never the customer's texts and emails or staff-only notes
 * (lib/chat-visible). In a conversation their chat was merged into: the chat's
 * own messages and what's been said in it since. Null when they couldn't be read.
 */
export async function visitorMessages(db: SupabaseClient, conv: WidgetConv, since?: string | null): Promise<any[] | null> {
  const { data, error } = await db.from('messages').select('*').eq('conversation_id', conv.id).order('created_at', { ascending: false }).limit(NEWEST)
  if (error) return null
  const all = ((data || []) as any[]).reverse()
  const partial = all.length === NEWEST
  let rows: any[]
  if (!conv.merged_from) rows = await shownInChat(db, conv, all, partial)
  else {
    // What the merge noted; a chat merged before it did shows from the merge on.
    const { data: notes } = await db.from('conversation_events').select('metadata')
      .eq('company_id', conv.company_id).eq('event_type', 'merged').eq('metadata->>merged_from', conv.merged_from).limit(1)
    const note = (notes as any)?.[0]?.metadata || {}
    const ids: string[] = Array.isArray(note.chat_messages) ? note.chat_messages.slice(0, 200) : []
    const { data: chat, error: chatError } = ids.length
      ? await db.from('messages').select('*').eq('conversation_id', conv.id).in('id', ids).order('created_at', { ascending: true })
      : { data: [], error: null }
    if (chatError) return null
    const own = new Set(ids)
    const mergedAt = Date.parse(note.merged_at || conv.merged_at || '') || Date.now()
    rows = [
      ...chatMessages((chat || []) as any[], { partial: ids.length === 200 }),
      ...chatMessages(all, { partial, othersToo: true }).filter(m => !own.has(m.id) && Date.parse(m.created_at) > mergedAt),
    ]
  }
  return since ? rows.filter(m => Date.parse(m.created_at) > Date.parse(since)) : rows
}

/**
 * Is the customer still in this chat? No once their latest message is a text or
 * an email: being on the page then says nothing about who sent it, and the
 * reply belongs where they wrote from. So the page isn't noted as live
 * (page_seen_at, which sends replies to the chat) until they write in it again.
 */
export async function stillInChat(db: SupabaseClient, conversationId: string): Promise<boolean> {
  const { data, error } = await db.from('messages').select('*').eq('conversation_id', conversationId).eq('sender_type', 'visitor')
    .order('created_at', { ascending: false }).limit(5)
  return !error && lastSaidInChat(data || [])
}

/** Is this conversation a website chat right now? ('chat' and '' are also the channel of order and imported ones.) */
export function isWebsiteChat(conv: { channel?: string | null; visitor_id?: string | null }): boolean {
  const channel = String(conv.channel || '').toLowerCase()
  return WIDGET_CHANNELS.has(channel) && (!!conv.visitor_id || !['chat', ''].includes(channel))
}

/**
 * What an automatic answer may draw on, from the conversation's messages
 * (oldest first): in a website chat only what the chat shows, or its visitor
 * could ask for the rest and be told: the texts, and Colvy's notes for the team
 * (the customer's orders, carts and calls). Elsewhere, everything given.
 */
export async function answerableFrom<T extends Record<string, any>>(
  db: SupabaseClient, conv: { id: string; company_id: string; channel?: string | null; visitor_id?: string | null }, rows: T[], partial: boolean,
): Promise<T[]> {
  return isWebsiteChat(conv) ? shownInChat(db, conv, rows, partial) : rows
}
