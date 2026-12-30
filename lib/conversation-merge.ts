// Merge one conversation into another, from the inbox's "Merge conversation"
// (More menu → pick a conversation → it merges INTO the one you have open).
//
// It used to run in the browser, a statement at a time, and never looked at
// the errors Supabase returns (it doesn't throw): when a step failed, the
// toast still said "Conversations merged" and both conversations stayed in
// the list. Here, with the service role, each step is checked:
//
//   1. both belong to the workspace; the one merging in isn't already merged
//      away, and the one you have open isn't either
//   2. its messages move, then its calls, timeline events, tasks and orders
//   3. it's marked resolved, archived and merged into the open one, so a later
//      text or call from that number follows it there (lib/same-customer
//      followMerged). Without the merged_into column (migration V443) it's
//      still archived, and the result says so.
//   4. the open one shows the latest of the two as its last message, replies
//      go to the number that texted last, and it takes the contact if it had
//      none
//   5. someone's Colvy app chat that was the merged-in conversation now reads
//      and writes the open one, so their app keeps its history
//
// A website chat that's merged in keeps working for the visitor: their browser
// still holds the old conversation, and lib/widget-access leads it to the open
// one. The merge notes which messages were the chat's (a 'merged' timeline
// event), so the visitor sees their chat and what's said from now on, not the
// texts and emails that were already in the other conversation.

import { lastTextedNumber } from '@/lib/reply-number'
import { phoneKey } from '@/lib/phone'
import { fromForm } from '@/lib/typed-details'

export type MergeOutcome =
  | { ok: true; conversation: any; moved: number; followsLater: boolean }
  | { ok: false; error: string; status: number }

/** Does this error mean the merged_into column isn't there yet? */
export const missingMergedInto = (e: any) =>
  /merged_into/i.test(String(e?.message || '')) && /(column|schema cache|does not exist|could not find)/i.test(String(e?.message || ''))

const missingTable = (e: any) =>
  e?.code === '42P01' || e?.code === 'PGRST205' || /relation .* does not exist|could not find the table/i.test(String(e?.message || ''))

export async function mergeConversations(db: any, o: { companyId: string; sourceId: string; targetId: string }): Promise<MergeOutcome> {
  const { companyId, sourceId, targetId } = o
  if (!sourceId || !targetId) return { ok: false, error: 'Choose a conversation to merge.', status: 400 }
  if (sourceId === targetId) return { ok: false, error: 'That’s the conversation you have open.', status: 400 }

  const { data: rows, error: readErr } = await db.from('conversations').select('*')
    .eq('company_id', companyId).in('id', [sourceId, targetId])
  if (readErr) return { ok: false, error: 'Couldn’t read the conversations. Try again.', status: 500 }
  const source = (rows || []).find((r: any) => r.id === sourceId)
  const target = (rows || []).find((r: any) => r.id === targetId)
  if (!source || !target) return { ok: false, error: 'That conversation isn’t in this workspace any more.', status: 404 }
  if (source.merged_into) return { ok: false, error: 'That conversation was already merged into another one.', status: 409 }
  if (target.merged_into) return { ok: false, error: 'The conversation you have open was merged into another one. Open that one instead.', status: 409 }

  const now = new Date().toISOString()

  // The website chat's own messages (its latest 200), noted before they move.
  let chatIds: string[] | null = null
  // Also when it went on by text or email: which of them were said in the chat
  // is read from the messages (lib/chat-visible).
  if (source.visitor_id && !fromForm(source)) {
    const { data } = await db.from('messages').select('id').eq('conversation_id', sourceId).order('created_at', { ascending: false }).limit(200)
    chatIds = (data || []).map((m: any) => m.id)
  }

  // 2. Its messages, then everything else that belongs to the conversation.
  const { data: moved, error: moveErr } = await db.from('messages').update({ conversation_id: targetId })
    .eq('conversation_id', sourceId).select('id')
  if (moveErr) return { ok: false, error: 'Couldn’t move the messages, so nothing was merged. Try again.', status: 500 }
  for (const table of ['calls', 'conversation_events', 'conversation_tasks', 'orders', 'chat_interactions']) {
    try {
      const { error } = await db.from(table).update({ conversation_id: targetId }).eq('conversation_id', sourceId)
      if (error && !missingTable(error)) console.error(`[merge] moving ${table} failed`, error.message)
    } catch (e: any) { console.error(`[merge] moving ${table} failed`, e?.message || e) }
  }

  if (chatIds) {
    try {
      const { error } = await db.from('conversation_events').insert({
        conversation_id: targetId, company_id: companyId, event_type: 'merged', detail: 'Their website chat was merged into this conversation.',
        metadata: { merged_from: sourceId, merged_at: now, chat_messages: chatIds },
      })
      if (error) console.error('[merge] noting the chat’s messages failed', error.message)
    } catch {}
  }

  // 3. The merged-in one is done, and later messages follow it to the open one.
  // A second older than the open one will be (step 4): with the same time, "the
  // customer's latest conversation" could be this empty one.
  const later = [source.last_message_at, target.last_message_at].filter(Boolean).sort().pop()
  const older = later && later !== target.last_message_at ? { last_message_at: new Date(Date.parse(later) - 1000).toISOString() } : {}
  let followsLater = true
  let { error: markErr } = await db.from('conversations')
    .update({ status: 'resolved', is_archived: true, merged_into: targetId, ...older, updated_at: now }).eq('id', sourceId)
  if (markErr && missingMergedInto(markErr)) {
    followsLater = false
    ;({ error: markErr } = await db.from('conversations').update({ status: 'resolved', is_archived: true, updated_at: now }).eq('id', sourceId))
  }
  if (markErr) {
    console.error('[merge] closing the merged conversation failed', markErr.message)
    return { ok: false, error: 'The messages moved, but the other conversation couldn’t be closed. Resolve it from the list.', status: 500 }
  }

  // 4. The open one: latest activity, the number to reply to, the contact.
  const patch: Record<string, any> = { updated_at: now }
  if (later && later !== target.last_message_at) Object.assign(patch, { last_message: source.last_message, last_message_at: later })
  const replyTo = await lastTextedNumber(db, targetId)
  if (replyTo && phoneKey(replyTo) !== phoneKey(target.sms_number || '')) patch.sms_number = replyTo
  else if (!target.sms_number && source.sms_number) patch.sms_number = source.sms_number
  if (patch.sms_number) patch.sms_enabled = true
  if (!target.contact_id && source.contact_id) patch.contact_id = source.contact_id
  const { error: patchErr } = await db.from('conversations').update(patch).eq('id', targetId)
  if (patchErr) console.error('[merge] updating the open conversation failed', patchErr.message)

  // 5. A Colvy app chat that was the merged-in conversation.
  try {
    const { error } = await db.from('colvy_chats').update({ conversation_id: targetId }).eq('conversation_id', sourceId)
    if (error && !missingTable(error)) console.error('[merge] moving the Colvy app chat failed', error.message)
  } catch {}

  return { ok: true, conversation: { ...target, ...(patchErr ? {} : patch) }, moved: (moved || []).length, followsLater }
}
