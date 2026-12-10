// One thread line per order (server only), used by the WooCommerce webhook and
// the Shopify order automation (lib/order-automation).
//
// Each delivery looked for the order's line and, finding none, posted one,
// with nothing between the look and the post: two deliveries at once (a
// Prexty in-store sale reaches WooCommerce already completed, so "processing"
// and "completed" arrive a second apart) could both post it. Now one delivery
// claims the line (order_chat_events, key `line:<conversation>`, under the
// same unique index as the status claims) and posts it; the other waits for
// it and updates it. A late status never rolls a line back ("processing"
// after "completed"): lib/order-line-keys.

import { claimEvent } from '@/lib/order-alerts'
import { statusMovesOn, lineStore } from '@/lib/order-line-keys'

const sleepFor = (ms: number) => new Promise(r => setTimeout(r, ms))

export async function upsertOrderLine(db: any, o: {
  companyId: string
  conversationId: string
  orderId: string | number
  // The number order_chat_events knows the order by (lib/order-automation orderClaimId); the order id by default.
  claimId?: number
  content: string
  metadata: Record<string, any>
  waitMs?: number
  stepMs?: number
  sleep?: (ms: number) => Promise<unknown>
}): Promise<{ hadLine: boolean; messageId: string | null }> {
  const find = async () => {
    const { data } = await db.from('messages').select('id, metadata')
      .eq('conversation_id', o.conversationId).order('created_at', { ascending: true })
    // The same order of the same store: a Prexty order and a WooCommerce order can share a number.
    const store = lineStore(o.metadata)
    return (data || []).find((m: any) => m.metadata?.order_event && String(m.metadata?.order_id) === String(o.orderId) && lineStore(m.metadata) === store) || null
  }
  const insert = async () => {
    const { data } = await db.from('messages').insert({
      conversation_id: o.conversationId, company_id: o.companyId, sender_type: 'system',
      content: o.content, metadata: o.metadata,
    }).select('id').maybeSingle()
    return { hadLine: false, messageId: data?.id || null }
  }

  let prior: any = await find()
  if (!prior) {
    const id = o.claimId ?? Number(o.orderId)
    const mine = Number.isSafeInteger(id) && id > 0
      ? await claimEvent(db, o.companyId, id, `line:${o.conversationId}`, { conversation_id: o.conversationId })
      : true
    if (mine) return insert()
    // Another delivery is posting it: wait for it, then bring it up to date.
    const sleep = o.sleep || sleepFor, step = o.stepMs ?? 250
    for (let waited = 0; !prior && waited < (o.waitMs ?? 5000); waited += step) {
      await sleep(step)
      prior = await find()
    }
    // It never came (that delivery failed): post it after all.
    if (!prior) return insert()
  }

  if (statusMovesOn(prior.metadata?.status, o.metadata?.status)) {
    await db.from('messages').update({ content: o.content, metadata: { ...(prior.metadata || {}), ...o.metadata } }).eq('id', prior.id)
  }
  return { hadLine: true, messageId: prior.id }
}
