// The Orders page the way Prexty's own Online Orders page works (client-safe:
// no server imports). For a business whose online orders come from Prexty: tabs
// that follow the work, the outlet each order goes out from and what is packed
// there, and one button for the next step.
//
// Prexty sends each order's row as `board` (App\Lib\Colvy\OrderBoard), from the
// same classes its own page uses, so both pages say the same. lib/prexty-orders
// keeps it on the Orders board row as metadata.prexty.board. An order from a
// Prexty that doesn't send it yet is read from its stage; orders from other
// stores and ones made in Colvy are sorted into the same tabs by their status.

import { displayStatus, isAwaitingPayment, isClickCollect, statusMeta } from '@/lib/orders'

export type WorkItem = {
  name: string; note: string | null; qty: number; image: string | null
  held?: boolean; gift?: boolean; tag?: string | null
  /** Refunded or swapped away: still listed, but not to pack. */
  back?: boolean
}
export type WorkOutlet = {
  name: string
  /** 1 to 6: the outlet's colour, the same one as in Prexty. */
  colour: number
  /** Another outlet's share of the order, brought to where it goes out. */
  bring: boolean
  verb: string
  /** The Colvy location it is, once matched (lib/prexty-outlets). */
  loc: string | null
  items: WorkItem[]
}
export type WorkBoard = {
  label: string
  packer: string | null
  held: boolean
  gift: 'email' | 'post' | 'both' | null
  part: 'refunded' | 'exchanged' | null
  pay: string | null
  due: number
  next: { label: string; ask: string | null; stage: string | null; url: string | null } | null
  till: string | null
  exchange: string | null
  outlets: WorkOutlet[]
}

const text = (v: unknown, n: number) => (v == null || typeof v === 'object' ? '' : String(v)).trim().slice(0, n)
const link = (v: unknown): string | null => { const s = text(v, 600); return /^https?:\/\//i.test(s) ? s : null }
const amount = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0 }

/** Prexty's row for an order, made safe to keep and show. Null when it sent none. */
export function cleanBoard(raw: any): WorkBoard | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const label = text(raw.label, 60)
  if (!label) return null
  const n = raw.next && typeof raw.next === 'object' ? raw.next : null
  const nextLabel = text(n?.label, 40)
  const stage = text(n?.stage, 40) || null
  const url = link(n?.url)
  return {
    label,
    packer: text(raw.packer, 40) || null,
    held: !!raw.held,
    gift: (['email', 'post', 'both'] as const).find(g => g === raw.gift) || null,
    part: (['refunded', 'exchanged'] as const).find(p => p === raw.part) || null,
    pay: text(raw.pay, 40) || null,
    due: amount(raw.due),
    next: nextLabel && (stage || url) ? { label: nextLabel, ask: text(n.ask, 160) || null, stage, url } : null,
    till: link(raw.till),
    exchange: link(raw.exchange),
    outlets: (Array.isArray(raw.outlets) ? raw.outlets : []).slice(0, 12).map((o: any) => ({
      name: text(o?.name, 80) || 'Outlet',
      colour: Math.min(6, Math.max(1, Math.round(Number(o?.colour)) || 1)),
      bring: !!o?.bring,
      verb: text(o?.verb, 30) || 'From',
      loc: text(o?.loc, 40) || null,
      items: (Array.isArray(o?.items) ? o.items : []).slice(0, 60).map((i: any) => ({
        name: text(i?.name, 160) || 'Item',
        note: text(i?.note, 160) || null,
        qty: Number.isFinite(Number(i?.qty)) ? Math.round(Number(i.qty) * 1000) / 1000 : 1,
        image: link(i?.image),
        ...(i?.held ? { held: true } : {}),
        ...(i?.gift ? { gift: true } : {}),
        ...(text(i?.tag, 40) ? { tag: text(i.tag, 40) } : {}),
        ...(i?.back ? { back: true } : {}),
      })),
    })),
  }
}

// ── Where an order is ───────────────────────────────────────────────────────
export type WorkTab = 'pack' | 'ready' | 'sent' | 'unpaid' | 'hold' | 'done' | 'pos' | 'old'
export type WorkView = WorkTab | 'alerts' | 'all'
/** Which other online stores are still connected to this workspace. */
export type LiveStores = { woocommerce?: boolean; shopify?: boolean }

const STAGE_TAB: Record<string, WorkTab> = {
  pending_payment: 'unpaid',
  awaiting_fulfilment: 'pack', processing: 'pack',
  ready_for_collection: 'ready', ready_for_delivery: 'ready',
  dispatched: 'sent',
  completed: 'done', cancelled: 'done',
}

export const prextyMeta = (o: any): any => (o?.sales_channel === 'prexty' ? o?.metadata?.prexty || null : null)
export const prextyBoard = (o: any): WorkBoard | null => prextyMeta(o)?.board || null
/** A Prexty online order's stage in Prexty's words, or null when it isn't known. */
export const prextyStageOf = (o: any): string | null => {
  const s = String(prextyMeta(o)?.stage || '')
  return STAGE_TAB[s] ? s : null
}
export const isInStoreSale = (o: any): boolean => o?.pos_source === 'prexty' || o?.sales_channel === 'pos'

/** The tab an order is under. `live`: an open order of a store that's no longer connected can't be moved on there. */
export function workTab(o: any, live: LiveStores = {}): WorkTab {
  if (isInStoreSale(o)) return 'pos'
  const status = String(o?.status || '')
  if (status === 'refunded') return 'done'
  const stage = prextyStageOf(o)
  if (stage) {
    const tab = STAGE_TAB[stage]
    // "On hold" is the team's own, in Colvy: Prexty has no such stage.
    return status === 'on_hold' && (tab === 'pack' || tab === 'ready') ? 'hold' : tab
  }
  if (['shipped', 'delivered', 'cancelled'].includes(status)) return 'done'
  const store = o?.sales_channel
  if ((store === 'woocommerce' && live.woocommerce === false) || (store === 'shopify' && live.shopify === false)) return 'old'
  if (isAwaitingPayment(o)) return 'unpaid'
  if (status === 'on_hold') return 'hold'
  return status === 'packed' ? 'ready' : 'pack'
}

export type Ending = 'completed' | 'cancelled' | 'refunded'
/** How an order under Done ended. */
export function endingOf(o: any): Ending {
  const status = String(o?.status || '')
  if (status === 'refunded') return 'refunded'
  return status === 'cancelled' || prextyStageOf(o) === 'cancelled' ? 'cancelled' : 'completed'
}

/** Where an order is up to, in Prexty's words for staff. */
export function workLabel(o: any, live: LiveStores = {}): string {
  const tab = workTab(o, live)
  if (tab === 'hold') return 'On hold'
  const collect = isClickCollect(o)
  const status = String(o?.status || '')
  if (status === 'refunded') return 'Refunded'
  if (tab === 'pos' && (status === 'shipped' || status === 'completed')) return 'Sold'
  const board = prextyBoard(o)
  if (board?.label) return board.label
  const stage = prextyStageOf(o)
  if (stage) {
    return ({
      pending_payment: 'Waiting for payment', awaiting_fulfilment: 'To pack', processing: 'Being packed',
      ready_for_collection: 'Ready to collect', ready_for_delivery: 'Ready to send', dispatched: 'On the way',
      completed: collect ? 'Collected' : 'Delivered', cancelled: 'Cancelled',
    } as Record<string, string>)[stage]
  }
  if (tab === 'pack' || (tab === 'old' && status !== 'packed' && status !== 'on_hold')) return 'To pack'
  if (tab === 'ready') return collect ? 'Ready to collect' : 'Ready to send'
  if (tab === 'unpaid') return 'Waiting for payment'
  if (status === 'shipped') return collect ? 'Collected' : 'Sent'
  const s = statusMeta(displayStatus(o)).label
  return s.charAt(0) + s.slice(1).toLowerCase()
}

/** Who is packing it (first name), while it is being packed. */
export const packerOf = (o: any): string | null => {
  const p = prextyMeta(o)
  return p?.stage === 'processing' ? p.board?.packer || p.packed_by || null : null
}

/** The stage shown on a row: left out where the tab already says it, as in Prexty. */
export function rowLabel(o: any, view: WorkView, live: LiveStores = {}): string | null {
  const label = workLabel(o, live)
  const packer = packerOf(o)
  if (prextyStageOf(o) === 'processing' && workTab(o, live) === 'pack') return packer ? `${label} · ${packer}` : label
  return ['pack', 'sent', 'unpaid', 'hold'].includes(view) ? null : label
}

export type Tone = 'good' | 'wait' | 'off' | 'on'
export function workTone(o: any, live: LiveStores = {}): Tone {
  const tab = workTab(o, live)
  if (tab === 'unpaid' || tab === 'hold') return 'wait'
  if (tab === 'done' || tab === 'pos') return endingOf(o) === 'completed' ? 'good' : 'off'
  return 'on'
}

const LATE_MS = 2 * 24 * 60 * 60 * 1000
/** Two days without going out. */
export function isLate(o: any, live: LiveStores = {}, now = Date.now()): boolean {
  const tab = workTab(o, live)
  if (tab !== 'pack' && tab !== 'ready') return false
  const at = Date.parse(o?.order_date || '')
  return Number.isFinite(at) && now - at > LATE_MS
}

/** The oldest order first where there is work to do; the newest first elsewhere. */
export const oldestFirstUsually = (view: WorkView): boolean => ['pack', 'ready', 'unpaid', 'hold', 'old'].includes(view)

// ── What to do next ─────────────────────────────────────────────────────────
export type WorkStep =
  | { kind: 'stage'; label: string; stage: string; ask: string | null }
  | { kind: 'link'; label: string; url: string }
  | { kind: 'status'; label: string; status: string; ask: string | null }
  | { kind: 'open'; label: string }

const STEP_LABEL: Record<string, [string, string]> = { // delivered, collected
  processing: ['Start packing', 'Start packing'],
  ready_for_delivery: ['Mark packed', 'Mark packed'],
  ready_for_collection: ['Ready to collect', 'Ready to collect'],
  dispatched: ['Mark sent', 'Mark sent'],
  completed: ['Mark delivered', 'Mark collected'],
}
export function stageAsk(o: any, stage: string): string | null {
  const n = o?.order_number || 'this order'
  if (stage === 'ready_for_collection') return `Is ${n} ready to collect?`
  if (stage === 'dispatched') return `Has ${n} been sent?`
  if (stage === 'completed') return `Has ${n} been ${isClickCollect(o) ? 'collected' : 'delivered'}?`
  return null
}

/** The one thing to do next with an order (its button), or null when nothing is left. */
export function nextStep(o: any, live: LiveStores = {}): WorkStep | null {
  const tab = workTab(o, live)
  const collect = isClickCollect(o)
  if (tab === 'hold') return { kind: 'status', label: 'Take off hold', status: collect ? 'click_and_collect' : 'awaiting_shipment', ask: null }
  if (o?.sales_channel === 'prexty') {
    if (tab === 'done') return null
    const board = prextyBoard(o)
    if (board) {
      const n = board.next
      if (n?.stage) return { kind: 'stage', label: n.label, stage: n.stage, ask: n.ask }
      return n?.url ? { kind: 'link', label: n.label, url: n.url } : null
    }
    const p = prextyMeta(o)
    const first = Array.isArray(p?.next_stages) ? p.next_stages.find((s: string) => STEP_LABEL[s]) : null
    if (first) return { kind: 'stage', label: STEP_LABEL[first][collect ? 1 : 0], stage: first, ask: stageAsk(o, first) }
    return p?.admin_url ? { kind: 'link', label: 'Open in Prexty', url: p.admin_url } : null
  }
  // An order made in Colvy is packed and sent here; one from another store is completed there, from its panel.
  const own = !['woocommerce', 'shopify'].includes(String(o?.sales_channel || ''))
  if (tab === 'pack') return { kind: 'status', label: 'Mark packed', status: 'packed', ask: null }
  if (tab === 'ready') {
    return own ? { kind: 'status', label: collect ? 'Mark collected' : 'Mark sent', status: 'shipped', ask: `Has ${o?.order_number || 'this order'} been ${collect ? 'collected' : 'sent'}?` }
      : { kind: 'open', label: 'Open order' }
  }
  return tab === 'unpaid' || tab === 'old' ? { kind: 'open', label: 'Open order' } : null
}

/** Every stage a Prexty order can still move to, for "Move to". */
export function stageMoves(o: any): { stage: string; label: string }[] {
  const names: Record<string, string> = {
    processing: 'Being packed', ready_for_collection: 'Ready to collect', ready_for_delivery: 'Ready to send',
    dispatched: 'On the way', completed: isClickCollect(o) ? 'Collected' : 'Delivered',
  }
  const next = prextyMeta(o)?.next_stages
  return (Array.isArray(next) ? next : []).filter((s: string) => names[s]).map((s: string) => ({ stage: s, label: names[s] }))
}

/** The stage a bulk "Move to" means for one Prexty order, or null when it can't go there. */
export function bulkStage(o: any, to: 'processing' | 'ready' | 'dispatched' | 'completed'): string | null {
  const next: string[] = Array.isArray(prextyMeta(o)?.next_stages) ? prextyMeta(o).next_stages : []
  if (to === 'ready') return next.find(s => s === 'ready_for_collection' || s === 'ready_for_delivery') || null
  return next.includes(to) ? to : null
}

/** Colvy's own status (orders.status) for a Prexty stage. Null: it stays as it is. */
export function statusForStage(stage: string | null | undefined, now: string | null | undefined): string | null {
  const s = String(now || '')
  if (['shipped', 'delivered', 'cancelled', 'refunded'].includes(s)) return null
  if (stage === 'dispatched' || stage === 'completed') return 'shipped'
  if ((stage === 'ready_for_collection' || stage === 'ready_for_delivery') && ['awaiting_shipment', 'click_and_collect'].includes(s)) return 'packed'
  return null
}

// ── Which outlet ────────────────────────────────────────────────────────────
/**
 * The Colvy locations an order counts under. A Prexty order sent from two
 * outlets counts at both; one the team gave another outlet by hand in Colvy
 * counts there too.
 */
export function outletIds(o: any): string[] {
  const p = prextyMeta(o)
  const ids = new Set<string>()
  for (const x of p?.board?.outlets || []) if (x?.loc) ids.add(x.loc)
  if (o?.store_location_id && (!ids.size || o.store_location_id !== p?.auto_outlet)) ids.add(o.store_location_id)
  return Array.from(ids)
}

/** The outlet the team chose in Colvy when it isn't one Prexty sends from. */
export function handOutlet(o: any): string | null {
  const board = prextyBoard(o)
  const id = o?.store_location_id
  return board?.outlets.some(x => x.loc) && id && id !== prextyMeta(o)?.auto_outlet && !board.outlets.some(x => x.loc === id) ? id : null
}

/** Each location's colour: Prexty's for its outlets, then the ones left over in turn. */
export function outletColours(orders: any[], locations: { id: string }[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const o of orders) {
    for (const x of prextyBoard(o)?.outlets || []) if (x.loc && !out[x.loc]) out[x.loc] = x.colour
    if (locations.length && locations.every(l => out[l.id])) break
  }
  const used = new Set(Object.values(out))
  let c = 0
  for (const l of locations) {
    if (out[l.id]) continue
    do { c++ } while (used.has(c) && c < 6)
    out[l.id] = ((c - 1) % 6) + 1
  }
  return out
}

/** "Send from", "Collect at"… for an order whose outlet Prexty didn't name. */
export function outletVerb(o: any, live: LiveStores = {}): string {
  const tab = workTab(o, live)
  if (tab === 'pos') return 'Sold at'
  if (tab === 'done' && endingOf(o) !== 'completed') return 'From'
  if (isClickCollect(o)) return tab === 'done' ? 'Collected at' : 'Collect at'
  return tab === 'sent' || tab === 'done' ? 'Sent from' : 'Send from'
}

/** What's left to pay, with how: "Pay in store · $25.00 to pay". */
export function dueOf(o: any): { due: number; pay: string | null } {
  const board = prextyBoard(o)
  return { due: board?.due || 0, pay: board?.pay || null }
}

/**
 * The board as it's kept on the order. What to pack matters until it has gone
 * out; after that the page reads the order's own items, so the list of every
 * past order stays light. Two outlets, or something refunded or swapped, still
 * need Prexty's version.
 */
export function boardToKeep(board: WorkBoard | null, over: boolean): WorkBoard | null {
  if (!board || !over || board.outlets.length !== 1 || board.outlets[0].items.some(i => i.tag || i.back)) return board
  return { ...board, outlets: board.outlets.map(o => ({ ...o, items: [] })) }
}
