// Moving a Prexty online store order on from Colvy ("Mark completed"), server
// only. Prexty makes the change (POST /api/v1/orders/{id}/stage on the
// business's Prexty) with its own stage picker's rules: only a later stage, a
// pay-in-store order isn't completed before its payment is recorded, pre-orders
// take their stock first. Its "online_order" webhook then follows as for any
// change made in Prexty (lib/prexty-orders), which is what messages the
// customer, so "Notify customer" unticked holds that message the same way as
// for WooCommerce and Shopify (lib/order-notify) and asks Prexty not to send
// its own update email.

import { prextyIntegration, type PrextyIntegration } from '@/lib/prexty-catalogue'
import { orderClaimId } from '@/lib/order-automation'
import { holdCustomerNotice, releaseCustomerNotice, quietStatuses } from '@/lib/order-notify'
import { updateResilient } from '@/lib/orders-sync'
import { outletRouting, locationForOutlet } from '@/lib/prexty-outlets'
import { cleanBoard, boardToKeep, type WorkBoard } from '@/lib/order-work'

export const PREXTY_STAGES = ['processing', 'ready_for_collection', 'ready_for_delivery', 'dispatched', 'completed'] as const
export type PrextyStage = typeof PREXTY_STAGES[number]

export class PrextyActionError extends Error {
  status: number
  constructor(message: string, status = 502) { super(message); this.status = status }
}

export type PrextyOrderState = {
  id: string; number: string; stage: string | null; label: string
  fulfilment: 'delivery' | 'collection'; paid: boolean; next_stages: string[]
  /** The order's row on Prexty's orders page as it is now (a Prexty from before it sends none). */
  board?: WorkBoard | null
}

export type PrextyOrderRef = { externalId: string; row: any | null }

/**
 * A Prexty online order from what the panels send: "prexty-<id>" (the contact
 * panel's cards), or the Orders board row (its id, or channel 'prexty' with the
 * store's id). Null when it isn't one; register sales ('pos') aren't.
 */
export async function resolvePrextyOrderRef(db: any, companyId: string, ref: { orderId?: any; channel?: any; orderRowId?: any }): Promise<PrextyOrderRef | null> {
  const id = String(ref.orderId ?? '').trim()
  const m = id.match(/^prexty-(\d{1,15})$/i)
  let externalId = m ? m[1] : (ref.channel === 'prexty' && /^\d{1,15}$/.test(id) ? id : '')
  const rowId = String(ref.orderRowId || (!externalId && /^[0-9a-f-]{36}$/i.test(id) ? id : '') || '')
  let row: any = null
  try {
    let q = db.from('orders').select('id, order_number, status, external_order_id, sales_channel, metadata, conversation_id, customer_name, customer_email, customer_phone, total, currency')
      .eq('company_id', companyId).eq('sales_channel', 'prexty')
    q = rowId && !externalId ? q.eq('id', rowId) : q.eq('external_order_id', externalId)
    if (rowId || externalId) row = (await q.maybeSingle())?.data || null
  } catch {}
  if (!externalId && row?.external_order_id) externalId = String(row.external_order_id)
  if (!/^\d{1,15}$/.test(externalId)) return null
  return { externalId, row }
}

/** Ask the business's Prexty to move the order to a stage. Throws PrextyActionError with Prexty's reason. */
export async function prextyChangeStage(integ: PrextyIntegration, externalId: string, stage: PrextyStage,
  opts: { notify?: boolean; trackingNote?: string | null; fetcher?: typeof fetch } = {}): Promise<PrextyOrderState> {
  if (!(PREXTY_STAGES as readonly string[]).includes(stage)) throw new PrextyActionError(`Unknown stage: ${stage}`, 400)
  const url = `${String(integ.base_url || 'https://prexty.com').replace(/\/+$/, '')}/api/v1/orders/${encodeURIComponent(externalId)}/stage`
  const body: Record<string, any> = { stage, notify: opts.notify === false ? 0 : 1 }
  if (opts.trackingNote) body.tracking_note = String(opts.trackingNote).slice(0, 255)
  let res: Response
  try {
    res = await (opts.fetcher || fetch)(url, {
      method: 'POST',
      headers: { 'X-Prexty': integ.api_key, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
  } catch (e: any) {
    throw new PrextyActionError(`Couldn't reach Prexty${e?.name === 'TimeoutError' ? ' (it took too long)' : ''}. Nothing was changed; try again.`, 502)
  }
  const data: any = await res.json().catch(() => null)
  if (res.ok && data?.order) return data.order as PrextyOrderState
  // A Prexty from before this call has no such route.
  if (res.status === 404 && !data?.message) throw new PrextyActionError('Prexty needs updating before orders can be completed from Colvy. Mark it completed in Prexty for now.', 501)
  if (res.status === 401 || res.status === 403) throw new PrextyActionError(data?.message || 'Prexty refused the API key. Check Integrations → Prexty.', 403)
  const reason = data?.message || (data?.errors ? Object.values(data.errors).flat().join(' ') : '') || `Prexty answered ${res.status}`
  throw new PrextyActionError(reason, res.status >= 400 && res.status < 500 ? 422 : 502)
}

/** The whole "Mark completed" (or another stage) for a Prexty order: the quiet hold, then Prexty. */
export async function prextyMoveOrder(db: any, companyId: string, ref: PrextyOrderRef, stage: PrextyStage,
  opts: { notify: boolean; trackingNote?: string | null; by?: string | null; fetcher?: typeof fetch }): Promise<PrextyOrderState & { meta: Record<string, any> }> {
  const integ = await prextyIntegration(db, companyId)
  if (!integ) throw new PrextyActionError('Prexty isn’t connected. Connect it under Integrations → Prexty.', 404)

  // Colvy's customer message comes from the webhook, as "completed" (dispatched
  // or completed) or "processing" (the steps before): hold the one this makes.
  const claim = orderClaimId({ channel: 'prexty', externalId: ref.externalId })
  const quiet = quietStatuses(stage === 'dispatched' || stage === 'completed' ? 'completed' : 'processing')
  if (opts.notify) await releaseCustomerNotice(db, companyId, claim, quiet)
  else await holdCustomerNotice(db, companyId, claim, quiet)

  let state: PrextyOrderState
  try {
    state = await prextyChangeStage(integ, ref.externalId, stage, { notify: opts.notify, trackingNote: opts.trackingNote, fetcher: opts.fetcher })
  } catch (e) {
    if (!opts.notify) await releaseCustomerNotice(db, companyId, claim, quiet)
    throw e
  }

  // Where it is in Prexty now, so "Mark completed" goes straight away. The
  // status itself moves as for any store: the Orders drawer sets it (with its
  // history line and integration event), and Prexty's webhook that follows
  // sets it for the contact panel (lib/prexty-orders), once.
  const row = ref.row
  const meta: Record<string, any> = {
    stage: state.stage, next_stages: state.next_stages,
    // Who started packing it: Prexty can't tell when the change comes from here.
    packed_by: state.stage === 'processing' ? String(opts.by || '').trim().split(/\s+/)[0].slice(0, 40) || null : null,
  }
  const board = cleanBoard(state.board)
  if (board) {
    try {
      const { locations, map } = await outletRouting(db, companyId)
      for (const o of board.outlets) o.loc = locationForOutlet(o.name, locations, map)
    } catch {}
  }
  if (row?.id) {
    try {
      // As it is now: Prexty's webhook may have written the row while the call ran.
      const { data: fresh } = await db.from('orders').select('metadata').eq('id', row.id).maybeSingle()
      const kept = fresh?.metadata || row.metadata || {}
      meta.board = board ? boardToKeep(board, state.stage === 'completed') : kept.prexty?.board ? { ...kept.prexty.board, label: state.label || kept.prexty.board.label, next: null } : null
      await updateResilient(db, 'orders', {
        metadata: { ...kept, prexty: { ...(kept.prexty || {}), ...meta } },
        updated_at: new Date().toISOString(),
      }, row.id)
    } catch (e: any) { console.error('[prexty order] board after stage', e?.message || e) }
  } else meta.board = board
  return { ...state, meta }
}
