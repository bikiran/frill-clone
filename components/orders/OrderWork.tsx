'use client'

// The Orders page for a business whose online orders come from Prexty, laid out
// like Prexty's own Online Orders page: tabs that follow the work, a switch for
// the outlet, and an order's row with who it's for, which outlet it goes out
// from and what to pack there, and one button for the next step. The rules are
// in lib/order-work; app/admin/orders/page.tsx keeps the list and does the work.

import { useEffect, useRef, useState } from 'react'
import { isClickCollect, fmtMoney } from '@/lib/orders'
import {
  dueOf, handOutlet, isInStoreSale, isLate, nextStep, outletVerb, prextyBoard, prextyMeta, rowLabel, stageMoves, workTab, workTone,
  type Ending, type LiveStores, type WorkItem, type WorkOutlet, type WorkStep, type WorkView,
} from '@/lib/order-work'

const ICONS: Record<string, React.ReactNode> = {
  truck: <><path d="M2.5 6h11.5v10.5H2.5z" /><path d="M14 9.5h4l3.5 3.6v3.4H14" /><circle cx="7" cy="17.8" r="1.9" /><circle cx="17.2" cy="17.8" r="1.9" /></>,
  store: <><path d="M4 9.2 5.4 4h13.2L20 9.2" /><path d="M4 9.2a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0" /><path d="M5.5 12.6V20h13v-7.4" /><path d="M10 20v-4.6h4V20" /></>,
  bring: <><path d="M4 8h14" /><path d="m14.5 4.5 3.5 3.5-3.5 3.5" /><path d="M20 16H6" /><path d="M9.5 12.5 6 16l3.5 3.5" /></>,
  bag: <><path d="M5.5 8.5h13l1 10.2a1.6 1.6 0 0 1-1.6 1.8H6.1a1.6 1.6 0 0 1-1.6-1.8z" /><path d="M8.7 11V7a3.3 3.3 0 0 1 6.6 0v4" /></>,
  note: <path d="M20 14.5a2 2 0 0 1-2 2H9l-4.5 3.5V6a2 2 0 0 1 2-2H18a2 2 0 0 1 2 2z" />,
  dots: <><circle cx="5.5" cy="12" r="1.3" fill="currentColor" /><circle cx="12" cy="12" r="1.3" fill="currentColor" /><circle cx="18.5" cy="12" r="1.3" fill="currentColor" /></>,
  open: <><path d="M14 4h6v6" /><path d="M20 4 11 13" /><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" /></>,
  panel: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></>,
  slip: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M8.5 13h7M8.5 16.5h5" /></>,
  link: <><path d="M10 13.5a4 4 0 0 0 5.8.2l2.7-2.7a4 4 0 0 0-5.7-5.7l-1.3 1.3" /><path d="M14 10.5a4 4 0 0 0-5.8-.2l-2.7 2.7a4 4 0 0 0 5.7 5.7l1.3-1.3" /></>,
  arrow: <><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></>,
  till: <><rect x="4" y="11" width="16" height="9" rx="2" /><path d="M7 11V7h7v4" /><path d="M14 4h4v3.5" /><path d="M8 15.5h.01M12 15.5h.01M16 15.5h.01" /></>,
  refund: <><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></>,
  swap: <><path d="M7 4 3.5 7.5 7 11" /><path d="M3.5 7.5H20" /><path d="m17 13 3.5 3.5L17 20" /><path d="M20.5 16.5H4" /></>,
  pause: <><circle cx="12" cy="12" r="8.5" /><path d="M10 9v6M14 9v6" /></>,
  box: <><path d="M20 8 12 3.5 4 8v8l8 4.5 8-4.5z" /><path d="m4 8 8 4.5L20 8" /><path d="M12 12.5v8" /></>,
}
export function WorkIcon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>{ICONS[name]}</svg>
}

// ── What to do, and for which outlet ────────────────────────────────────────
const TABS: { key: WorkView; label: string; counted?: boolean; always?: boolean }[] = [
  { key: 'pack', label: 'To pack', counted: true, always: true },
  { key: 'ready', label: 'Ready', counted: true, always: true },
  { key: 'sent', label: 'On the way', counted: true, always: true },
  { key: 'unpaid', label: 'Waiting for payment', counted: true, always: true },
  { key: 'hold', label: 'On hold', counted: true },
  { key: 'alerts', label: 'Order alerts', counted: true },
  { key: 'old', label: 'Old store', counted: true },
  { key: 'done', label: 'Done', always: true },
  { key: 'pos', label: 'In store' },
  { key: 'all', label: 'All', always: true },
]
const ENDINGS: { key: Ending | ''; label: string }[] = [
  { key: '', label: 'All' }, { key: 'completed', label: 'Completed' }, { key: 'cancelled', label: 'Cancelled' }, { key: 'refunded', label: 'Refunded' },
]

export function WorkHead({ view, onView, counts, ending, onEnding, searching, outlet, onOutlet, outlets }: {
  view: WorkView; onView: (v: WorkView) => void
  counts: Record<string, number>
  ending: Ending | ''; onEnding: (e: Ending | '') => void
  /** A search looks through every tab and outlet. */
  searching: boolean
  outlet: string; onOutlet: (id: string) => void
  outlets: { id: string; name: string; colour: number; n: number }[]
}) {
  const cur = searching ? 'all' : view
  const bar = useRef<HTMLDivElement>(null)
  // On a phone the bar scrolls sideways: keep the open tab in sight.
  useEffect(() => {
    const el = bar.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (el && bar.current) bar.current.scrollTo({ left: el.offsetLeft - 16, behavior: 'auto' })
  }, [cur])
  const named = outlets.filter(o => o.id !== 'none')
  return (
    <div className="ow ow-head">
      <div className="ow-tabs" role="tablist" aria-label="Orders" ref={bar}>
        {TABS.filter(t => t.always || t.key === view || (counts[t.key] || 0) > 0).map(t => (
          <button key={t.key} type="button" role="tab" aria-selected={cur === t.key} className={`ow-tab ow-tab-${t.key}`} onClick={() => onView(t.key)}
            title={t.key === 'old' ? 'Open orders from an online store that’s no longer connected' : undefined}>
            {t.label}{t.counted && (counts[t.key] || 0) > 0 && <b>{counts[t.key].toLocaleString('en-AU')}</b>}
          </button>
        ))}
      </div>
      {!searching && view === 'done' && (
        <div className="ow-ends" role="group" aria-label="How they ended">
          {ENDINGS.map(e => <button key={e.key} type="button" aria-pressed={ending === e.key} onClick={() => onEnding(e.key)}>{e.label}</button>)}
        </div>
      )}
      {named.length > 1 && (
        <div className="ow-outlets" role="group" aria-label="Outlet">
          <button type="button" className="ow-outlet" aria-pressed={searching || outlet === 'all'} onClick={() => onOutlet('all')}>All outlets</button>
          {outlets.map(o => (
            <button key={o.id} type="button" className={`ow-outlet${o.id === 'none' ? '' : ` ow-c${o.colour} is-named`}`} aria-pressed={!searching && outlet === o.id} onClick={() => onOutlet(o.id)}>
              {o.id !== 'none' && <i aria-hidden="true" />}{o.name} <span>{o.n.toLocaleString('en-AU')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The sort button: says how the list is, and turns it round. */
export function WorkSort({ oldest, onToggle }: { oldest: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={`ow-sort${oldest ? ' is-oldest' : ''}`} onClick={onToggle} title={oldest ? 'Show newest first' : 'Show oldest first'}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 5v14" /><path d="m2.8 15.8 3.2 3.2 3.2-3.2" /><path d="M13 7h8" /><path d="M13 12h5.5" /><path d="M13 17h3" /></svg>
      <span>{oldest ? 'Oldest first' : 'Newest first'}</span>
    </button>
  )
}

// ── An order ────────────────────────────────────────────────────────────────
function ago(d?: string | null): string {
  const t = Date.parse(d || '')
  if (!Number.isFinite(t)) return ''
  const m = Math.max(0, Math.floor((Date.now() - t) / 60000))
  const say = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'} ago`
  if (m < 1) return 'just now'
  if (m < 60) return say(m, 'minute')
  if (m < 60 * 24) return say(Math.floor(m / 60), 'hour')
  const days = Math.floor(m / 1440)
  return days < 7 ? say(days, 'day') : days < 31 ? say(Math.floor(days / 7), 'week') : days < 365 ? say(Math.floor(days / 30.5), 'month') : say(Math.floor(days / 365), 'year')
}
const exact = (d?: string | null) => { const t = new Date(d || ''); return isNaN(t.getTime()) ? undefined : t.toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) }
const qty = (n: number) => Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)))
const plainMethod = /^(delivery|free|free (shipping|delivery)|shipping|standard|click ?& ?collect.*)$/i

export function OutletLabel({ o, x, live }: { o: any; x: WorkOutlet; live?: LiveStores }) {
  const tab = workTab(o, live)
  const over = tab === 'done' && ['cancelled', 'refunded'].includes(String(o?.status || ''))
  const collect = !x.bring && (isClickCollect(o) || tab === 'pos')
  return (
    <span className={`ow-out ow-c${x.colour}${over ? ' is-over' : collect && tab !== 'pos' ? ' is-collect' : ''}`}>
      <WorkIcon name={x.bring ? 'bring' : collect ? 'store' : 'truck'} size={22} />
      <span><small>{x.verb}</small>{x.name}</span>
    </span>
  )
}

function Item({ i }: { i: WorkItem }) {
  const [bad, setBad] = useState(false)
  return (
    <li className={`ow-item${i.back ? ' is-back' : ''}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {i.image && !bad ? <img src={i.image} alt="" loading="lazy" onError={() => setBad(true)} /> : <span className="ow-item-ic"><WorkIcon name="box" size={19} /></span>}
      <b>{qty(i.qty)}</b>
      <span className="ow-item-t"><span className="ow-item-n">{i.name}</span>
        {i.note && <>{' '}<small>{i.note}</small></>}
        {i.held && <>{' '}<small className="is-wait">not in stock yet</small></>}
        {i.tag && <>{' '}<small className="ow-item-tag">{i.tag}</small></>}
      </span>
    </li>
  )
}

/** The outlets an order goes out from with what each packs, from Prexty or, for other orders, from its own items. */
export function outletsFor(o: any, items: WorkItem[] | undefined, live: LiveStores, nameOf: (id: string) => string | null, colours: Record<string, number>): WorkOutlet[] {
  const board = prextyBoard(o)
  if (board?.outlets.length) return board.outlets.map((x, k) => (x.items.length || k > 0 ? x : { ...x, items: items || [] }))
  const id = o?.store_location_id
  const name = (id && nameOf(id)) || prextyMeta(o)?.collection_outlet || null
  return [{ name: name || '', colour: (id && colours[id]) || 6, bring: false, verb: outletVerb(o, live), loc: id || null, items: items || [] }]
}

export function WorkRow({ o, view, live, outlet, outlets, colours, busy, selected, open, onToggle, onOpen, onStep, onMove, onHold, onSlip, onMessage, onCopyLink, source, flags, tags, assignee, handName }: {
  o: any; view: WorkView; live: LiveStores
  /** The outlet chosen above, or 'all'. */
  outlet: string
  outlets: WorkOutlet[]; colours: Record<string, number>
  busy: boolean; selected: boolean; open: boolean
  onToggle: () => void; onOpen: () => void
  onStep: (s: WorkStep) => void; onMove: (stage: string, label: string) => void
  onHold: () => void; onSlip: () => void; onMessage: () => void; onCopyLink: (url: string) => void
  source: React.ReactNode; flags?: React.ReactNode; tags?: React.ReactNode; assignee?: React.ReactNode
  handName: string | null
}) {
  const tab = workTab(o, live)
  const board = prextyBoard(o)
  const collect = isClickCollect(o)
  const step = nextStep(o, live)
  const label = rowLabel(o, view, live)
  const { due, pay } = dueOf(o)
  const late = isLate(o, live)
  const a = o.shipping_address || {}
  const where = [a.city, a.postcode].filter(Boolean).join(' ')
  const how = !collect && o.shipping_method && !plainMethod.test(o.shipping_method) ? o.shipping_method : ''
  const beforeOut = ['pack', 'ready', 'unpaid', 'hold', 'old'].includes(tab)
  const note = beforeOut ? String(o.customer_note || '').trim() : ''
  // With one outlet chosen its part comes first, and what another sends steps back.
  const chosen = outlet !== 'all' && outlet !== 'none' && outlets.some(x => x.loc === outlet)
  const shown = chosen ? [...outlets].sort((x, y) => Number(y.loc === outlet) - Number(x.loc === outlet)) : outlets
  return (
    <article className={`ow-row${selected ? ' is-sel' : ''}${open ? ' is-open' : ''}`} onClick={onOpen} data-order={o.order_number}>
      <label className="ow-check" onClick={e => e.stopPropagation()}>
        <input type="checkbox" className="ord-check" aria-label={`Select order ${o.order_number}`} checked={selected} onChange={onToggle} />
      </label>
      <div className="ow-who">
        <div className="ow-who-top">
          {source}
          <button type="button" className="ow-no" onClick={e => { e.stopPropagation(); onOpen() }}>{o.order_number}</button>
          <time className={late ? 'is-late' : ''} dateTime={o.order_date || undefined} title={exact(o.order_date)}>{ago(o.order_date)}</time>
          {flags}
        </div>
        <b className="ow-name">{o.customer_name || 'Customer'}</b>
        <span className="ow-place">
          {board?.gift === 'email' ? 'Gift card (email)'
            : isInStoreSale(o) ? `In store${o.pos_sale_id && o.pos_sale_id !== o.order_number ? ` · ${o.pos_sale_id}` : ''}`
            : collect ? <span className="ow-collect"><WorkIcon name="bag" size={17} />Click &amp; Collect</span>
            : <>{board?.gift ? (board.gift === 'both' ? 'Gift card (email + post) · ' : 'Gift card (post) · ') : ''}{where || 'Delivery'}{how ? ` · ${how}` : ''}</>}
        </span>
        {(tags || assignee) && <span className="ow-extra-tags">{tags}{assignee}</span>}
      </div>

      <div className="ow-work">
        {board?.gift === 'email' ? null : shown.map((x, k) => (
          <div key={k} className={`ow-from${chosen && x.loc !== outlet ? ' is-other' : ''}`}>
            {x.name ? <OutletLabel o={o} x={x} live={live} /> : <span className="ow-out is-none"><WorkIcon name={collect ? 'store' : 'truck'} size={22} /><span><small>Outlet</small>Not set</span></span>}
            <Items items={x.items} fallback={o.item_count} />
          </div>
        ))}
        {handName && <p className="ow-note">In Colvy this order is with {handName}.</p>}
        {note && <p className="ow-note"><WorkIcon name="note" size={16} /> {note.length > 160 ? `${note.slice(0, 160)}…` : note}</p>}
      </div>

      <div className="ow-act">
        <div className="ow-tags">
          {label && <span className={`ow-tag is-${workTone(o, live)}`}>{label}</span>}
          {board?.held && beforeOut && <span className="ow-tag is-wait">Pre-order: waiting for stock</span>}
          {board?.part && tab !== 'pos' && o.status !== 'refunded' && <span className="ow-tag">{board.part === 'exchanged' ? 'Exchanged' : 'Part refunded'}</span>}
          {due > 0 ? <span className="ow-tag is-wait">{pay && !(label || '').toLowerCase().includes(pay.toLowerCase()) ? `${pay} · ` : ''}{fmtMoney(due, o.currency)} to pay</span>
            : <span className="ow-total">{fmtMoney(o.total, o.currency)}</span>}
        </div>
        <div className="ow-go" onClick={e => e.stopPropagation()}>
          <StepButton step={step} busy={busy} onStep={onStep} />
          <RowMenu o={o} live={live} step={step} onOpen={onOpen} onMove={onMove} onHold={onHold} onSlip={onSlip} onMessage={onMessage} onCopyLink={onCopyLink} />
        </div>
      </div>
    </article>
  )
}

function Items({ items, fallback }: { items: WorkItem[]; fallback?: number }) {
  const [all, setAll] = useState(false)
  if (!items.length) return <span className="ow-count">{fallback ? `${qty(Number(fallback))} item${Number(fallback) === 1 ? '' : 's'}` : ''}</span>
  const few = all || items.length <= 5 ? items : items.slice(0, 4)
  return (
    <ul className="ow-items">
      {few.map((i, k) => <Item key={`${k}-${i.name}`} i={i} />)}
      {few.length < items.length && <li className="ow-more"><button type="button" onClick={e => { e.stopPropagation(); setAll(true) }}>+ {items.length - few.length} more</button></li>}
    </ul>
  )
}

/** The one thing to do next. */
export function StepButton({ step, busy, onStep }: { step: WorkStep | null; busy: boolean; onStep: (s: WorkStep) => void }) {
  if (!step) return null
  if (step.kind === 'link') return <a className="ow-btn is-quiet" href={step.url} target="_blank" rel="noopener noreferrer" title="Opens in Prexty">{step.label}<WorkIcon name="open" size={15} /></a>
  return <button type="button" className={`ow-btn${step.kind === 'open' || (step.kind === 'status' && step.label === 'Take off hold') ? ' is-quiet' : ''}`} disabled={busy} aria-busy={busy} onClick={() => onStep(step)}>{busy ? 'Saving…' : step.label}</button>
}

function RowMenu({ o, live, step, onOpen, onMove, onHold, onSlip, onMessage, onCopyLink }: {
  o: any; live: LiveStores; step: WorkStep | null
  onOpen: () => void; onMove: (stage: string, label: string) => void; onHold: () => void; onSlip: () => void; onMessage: () => void; onCopyLink: (url: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState<{ up: boolean; room: number }>({ up: false, room: 400 })
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  const p = prextyMeta(o)
  const board = prextyBoard(o)
  const tab = workTab(o, live)
  const moves = p ? stageMoves(o).filter(m => !(step?.kind === 'stage' && step.stage === m.stage)) : []
  const go = (fn: () => void) => () => { setOpen(false); fn() }
  const out = (icon: string, label: string, href: string) => <a className="ord-menu-row" href={href} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}><WorkIcon name={icon} size={17} /><span className="grow">{label}</span></a>
  const conv = o.conversation_id ? `/admin/inbox?conversation=${o.conversation_id}` : null
  const canSend = !!board && board.outlets.length > 0 && (tab === 'pack' || tab === 'ready') && !!p?.admin_url
  return (
    <div className="ord-pop ow-menu-pop">
      <button ref={btn} type="button" className="ow-dots" aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${o.order_number}`}
        onClick={() => {
          // Down, or up when there's more room above; it scrolls inside if it's still taller.
          const r = btn.current?.getBoundingClientRect()
          if (r) { const below = window.innerHeight - r.bottom - 18, above = r.top - 76, up = below < 480 && above > below; setPlace({ up, room: Math.max(200, up ? above : below) }) }
          setOpen(v => !v)
        }}><WorkIcon name="dots" size={20} /></button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 4500 }} />
          <div className={`ord-menu right ow-menu${place.up ? ' up' : ''}`} style={{ maxHeight: place.room }} role="menu">
            <button type="button" className="ord-menu-row" onClick={go(onOpen)}><WorkIcon name="panel" size={17} /><span className="grow">Open order</span></button>
            <button type="button" className="ord-menu-row" onClick={go(onSlip)}><WorkIcon name="slip" size={17} /><span className="grow">Packing slip</span></button>
            {conv ? <a className="ord-menu-row" href={conv}><WorkIcon name="note" size={17} /><span className="grow">Open conversation</span></a>
              : <button type="button" className="ord-menu-row" onClick={go(onMessage)}><WorkIcon name="note" size={17} /><span className="grow">Message customer</span></button>}
            {p?.order_url && <button type="button" className="ord-menu-row" onClick={go(() => onCopyLink(p.order_url))}><WorkIcon name="link" size={17} /><span className="grow">Copy customer link</span></button>}
            {canSend && out('bring', 'Send from another store', p.admin_url)}
            {(moves.length > 0 || board?.till || ['pack', 'ready'].includes(tab)) && <div className="ord-menu-h">Move to</div>}
            {moves.map(m => <button key={m.stage} type="button" className="ord-menu-row" onClick={go(() => onMove(m.stage, m.label))}><WorkIcon name="arrow" size={17} /><span className="grow">{m.label}</span></button>)}
            {['pack', 'ready'].includes(tab) && <button type="button" className="ord-menu-row" onClick={go(onHold)}><WorkIcon name="pause" size={17} /><span className="grow">On hold</span></button>}
            {board?.till && out('till', 'Take payment', board.till)}
            {p?.admin_url && <div className="ord-menu-sep" />}
            {p?.admin_url && tab !== 'unpaid' && o.status !== 'cancelled' && o.status !== 'refunded' && out('refund', 'Refund in Prexty', `${p.admin_url}#refund`)}
            {board?.exchange && out('swap', 'Exchange at till', board.exchange)}
            {p?.admin_url && out('open', 'Open in Prexty', p.admin_url)}
          </div>
        </>
      )}
    </div>
  )
}

/** In the order's own panel: where it goes out from, what's to pay, and the next step. */
export function WorkStrip({ o, live, outlets, busy, onStep }: { o: any; live: LiveStores; outlets: WorkOutlet[]; busy: boolean; onStep: (s: WorkStep) => void }) {
  const step = nextStep(o, live)
  const { due, pay } = dueOf(o)
  const board = prextyBoard(o)
  const named = outlets.filter(x => x.name)
  if (!step && !named.length && !due) return null
  return (
    <div className="ow ow-strip">
      {board?.gift !== 'email' && named.map((x, k) => <OutletLabel key={k} o={o} x={x} live={live} />)}
      {due > 0 && <span className="ow-tag is-wait">{pay ? `${pay} · ` : ''}{fmtMoney(due, o.currency)} to pay</span>}
      <span className="ow-strip-go"><StepButton step={step?.kind === 'open' ? null : step} busy={busy} onStep={onStep} /></span>
    </div>
  )
}

const NONE: Record<string, [string, string]> = {
  pack: ['Nothing to pack', 'New orders show up here as they come in.'],
  ready: ['Nothing waiting to go out', 'Packed orders wait here until they are sent or collected.'],
  sent: ['Nothing on the way', 'Orders show up here once they are sent.'],
  unpaid: ['Nothing waiting for payment', 'Orders to be paid by bank transfer wait here.'],
  hold: ['Nothing on hold', 'Orders the team puts on hold wait here.'],
  alerts: ['No order alerts', 'Orders with something out of stock show up here.'],
  old: ['Nothing left from the old store', ''],
  done: ['No finished orders', 'Delivered, collected, cancelled and refunded orders end up here.'],
  pos: ['No in-store sales yet', 'Sales from the register show up here.'],
  all: ['No orders yet', 'Orders from your store show up here as they come in.'],
}
export function WorkEmpty({ view, narrowed, onClear }: { view: WorkView; narrowed: boolean; onClear?: () => void }) {
  const [title, line] = narrowed ? ['No orders match', 'Try another word, or clear a filter to see more.'] : NONE[view] || NONE.all
  return (
    <div className="ow-none">
      <span className="ow-none-ic"><WorkIcon name={view === 'sent' ? 'truck' : view === 'pos' ? 'store' : view === 'ready' ? 'bag' : 'box'} size={26} /></span>
      <h3>{title}</h3>{line && <p>{line}</p>}
      {narrowed && onClear && <button type="button" className="cv-btn" onClick={onClear}>Clear filters</button>}
    </div>
  )
}

// Prexty's own colours for its outlets, so one is the same colour on both
// pages. No red or amber: those mean something is wrong or late.
export const WORK_CSS = `
.ow { --ow-card: var(--card, #fff); --ow-ink: #18181b; --ow-soft: #63636e; --ow-fill: #f4f4f5; --ow-fill-on: #e9e9ec; --ow-line: rgba(24,24,27,.07); --ow-on: #18181b; --ow-on-ink: #fff; --ow-wait: #a14c00; --ow-wait-bg: rgba(245,158,11,.14); --ow-good: #15803d; --ow-shadow: 0 0 0 1px rgba(0,0,0,.05), 0 1px 2px rgba(16,24,40,.04); color: var(--ow-ink); }
[data-theme="dark"] .ow { --ow-card: #1c1c1f; --ow-ink: #ededf0; --ow-soft: #a1a1aa; --ow-fill: #27272a; --ow-fill-on: #323238; --ow-line: rgba(250,250,250,.08); --ow-on: #ededf0; --ow-on-ink: #18181b; --ow-wait: #fbbf24; --ow-wait-bg: rgba(245,158,11,.16); --ow-good: #4ade80; --ow-shadow: 0 0 0 1px rgba(255,255,255,.06); }
.ow-c1 { --c: #1d4ed8; } .ow-c2 { --c: #0f766e; } .ow-c3 { --c: #7e22ce; } .ow-c4 { --c: #be185d; } .ow-c5 { --c: #4d7c0f; } .ow-c6 { --c: #7c4a21; }
[data-theme="dark"] .ow-c1 { --c: #93b4ff; } [data-theme="dark"] .ow-c2 { --c: #5eead4; } [data-theme="dark"] .ow-c3 { --c: #d8b4fe; } [data-theme="dark"] .ow-c4 { --c: #f9a8d4; } [data-theme="dark"] .ow-c5 { --c: #bef264; } [data-theme="dark"] .ow-c6 { --c: #e7c3a0; }
.ow button::before { display: none; }
.ow :is(button, a):focus-visible { outline: none; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ord-accent) 32%, transparent); }

.ow-tabs { position: relative; display: flex; gap: 4px; margin-bottom: 12px; padding: 5px; border-radius: 19px; background: var(--ow-card); box-shadow: var(--ow-shadow); overflow-x: auto; scrollbar-width: none; }
.ow-tabs::-webkit-scrollbar, .ow-outlets::-webkit-scrollbar { display: none; }
.ow-tab { flex: 1 0 auto; display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 44px; padding: 0 16px; border: 0; border-radius: 14px; background: none; color: var(--ow-soft); font: inherit; font-size: 14.5px; font-weight: 550; white-space: nowrap; cursor: pointer; transition: background-color .15s ease, color .15s ease; }
.ow-tab:hover { background: var(--ow-fill); color: var(--ow-ink); }
.ow-tab b { min-width: 24px; padding: 2px 8px; box-sizing: border-box; border-radius: 999px; background: var(--ow-fill); color: var(--ow-ink); font-size: 13px; font-weight: 650; text-align: center; font-variant-numeric: tabular-nums; }
.ow-tab-alerts b { background: rgba(220,38,38,.12); color: #dc2626; }
[data-theme="dark"] .ow-tab-alerts b { background: rgba(248,113,113,.18); color: #fca5a5; }
.ow-tab[aria-selected="true"] { background: var(--ow-on); color: var(--ow-on-ink); font-weight: 650; }
.ow-tab[aria-selected="true"] b { background: var(--ord-accent); color: #fff; }

.ow-ends { display: flex; flex-wrap: wrap; gap: 4px; margin: -2px 0 12px; padding: 0 2px; }
.ow-ends button { height: 34px; padding: 0 14px; border: 0; border-radius: 999px; background: none; color: var(--ow-soft); font: inherit; font-size: 14px; font-weight: 550; cursor: pointer; }
.ow-ends button:hover { color: var(--ow-ink); }
.ow-ends button[aria-pressed="true"] { background: var(--ow-fill-on); color: var(--ow-ink); }

.ow-outlets { display: flex; gap: 8px; margin-bottom: 12px; padding: 1px; overflow-x: auto; scrollbar-width: none; }
.ow-outlet { flex: none; display: inline-flex; align-items: center; gap: 9px; height: 40px; padding: 0 17px; border: 0; border-radius: 999px; background: var(--ow-card); box-shadow: var(--ow-shadow); color: var(--ow-ink); font: inherit; font-size: 14.5px; font-weight: 550; white-space: nowrap; cursor: pointer; transition: background-color .15s ease, color .15s ease; }
.ow-outlet:hover { background: var(--ow-fill-on); }
.ow-outlet i { width: 9px; height: 9px; border-radius: 50%; background: var(--c); }
.ow-outlet span { color: var(--ow-soft); font-variant-numeric: tabular-nums; }
.ow-outlet[aria-pressed="true"] { background: var(--ow-fill-on); font-weight: 650; }
.ow-outlet[aria-pressed="true"] span { color: inherit; opacity: .8; }
.ow-outlet.is-named[aria-pressed="true"] { background: color-mix(in srgb, var(--c) 14%, var(--ow-card)); color: var(--c); }

.ow-sort { flex: none; display: inline-flex; align-items: center; gap: 8px; height: 38px; padding: 0 14px 0 11px; border: 0; border-radius: 999px; background: #f4f4f5; color: #18181b; font: inherit; font-size: 13.5px; font-weight: 600; white-space: nowrap; cursor: pointer; transition: background-color .15s ease; }
.ow-sort::before { display: none; }
.ow-sort:hover { background: #ececef; }
.ow-sort svg { color: #71717a; }
.ow-sort.is-oldest path:nth-child(-n+2) { transform: rotate(180deg); transform-origin: 6px 12px; }

.ord-card.is-tools { margin-bottom: 12px; border-radius: 20px; }
.ord-card.is-tools .ord-tools { padding: 11px 14px 11px 18px; border-bottom: 0; }
.ord-card.is-tools .ord-row2 { align-items: center; }
.ord-card.is-tools .ord-search-wrap { max-width: none; flex: 1 1 300px; }
.ord-card.is-tools .ord-row2-rest { flex: 0 1 auto; }
[data-theme="dark"] :is(.is-tools, .ow-foot) .ord-select { border-color: transparent !important; background-color: #27272a !important; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%23a1a1aa' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") !important; background-repeat: no-repeat !important; background-position: right 12px center !important; }
.ow-pick { flex: none; display: inline-flex; align-items: center; padding: 8px 6px 8px 0; cursor: pointer; }

.ow-list { display: grid; gap: 10px; }
.ow-row { display: grid; grid-template-columns: 20px minmax(170px, 220px) minmax(0, 1fr) 218px; gap: 14px 18px; align-items: center; padding: 16px 18px; border-radius: 20px; background: var(--ow-card); box-shadow: var(--ow-shadow); cursor: pointer; transition: box-shadow .15s ease; }
.ow-row:hover { box-shadow: 0 0 0 1px rgba(0,0,0,.06), 0 8px 24px rgba(15,23,42,.07); }
[data-theme="dark"] .ow-row:hover { box-shadow: 0 0 0 1px rgba(255,255,255,.14); }
.ow-row.is-sel { background: color-mix(in srgb, var(--ord-accent) 5%, var(--ow-card)); }
.ow-row.is-sel, .ow-row.is-open { box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--ord-accent) 55%, transparent); }
.ow-check { display: grid; place-items: center; align-self: stretch; margin: -16px -8px -16px -18px; padding-left: 10px; cursor: pointer; }
.ow-who { min-width: 0; }
.ow-who-top { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 8px; }
.ow-who-top > :is(img, svg) { margin-right: -1px; }
.ow-no { padding: 0; border: 0; background: none; color: var(--ow-soft); font: inherit; font-size: 13.5px; font-weight: 550; font-variant-numeric: tabular-nums; cursor: pointer; border-radius: 6px; }
.ow-no:hover { color: var(--ord-accent); text-decoration: underline; }
.ow-who time { color: var(--ow-soft); font-size: 13.5px; white-space: nowrap; }
.ow-who time.is-late { color: var(--ow-wait); font-weight: 600; }
.ow-who .ord-flag { margin-left: 0; }
.ow-name { display: block; margin-top: 2px; font-size: 16px; font-weight: 650; letter-spacing: -.008em; line-height: 1.3; overflow-wrap: anywhere; }
.ow-place { display: block; margin-top: 1px; color: var(--ow-soft); font-size: 14px; line-height: 1.4; overflow-wrap: anywhere; }
.ow-collect { display: inline-flex; align-items: center; gap: 6px; color: var(--ow-ink); font-weight: 550; }
.ow-extra-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-top: 7px; }

.ow-work { display: grid; gap: 12px; min-width: 0; }
.ow-from { display: grid; grid-template-columns: 186px minmax(0, 1fr); gap: 10px 18px; align-items: center; }
.ow-from.is-other { opacity: .5; }
.ow-out { justify-self: start; display: inline-flex; align-items: center; gap: 10px; max-width: 100%; box-sizing: border-box; padding: 7px 15px 8px 11px; border-radius: 14px; background: color-mix(in srgb, var(--c) 10%, transparent); color: var(--c); font-size: 14.5px; font-weight: 650; line-height: 1.25; }
[data-theme="dark"] .ow-out { background: color-mix(in srgb, var(--c) 15%, transparent); }
.ow-out > span { min-width: 0; overflow-wrap: anywhere; }
.ow-out small { display: block; font-size: 12.5px; font-weight: 550; opacity: .85; }
.ow-out.is-over, .ow-out.is-none { --c: var(--ow-soft); }
.ow-out.is-collect { background: var(--c); color: #fff; }
.ow-out.is-collect small { opacity: .92; }
[data-theme="dark"] .ow-out.is-collect { background: var(--c); color: #161a2b; }
.ow-items { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr)); gap: 8px 18px; min-width: 0; margin: 0; padding: 0; list-style: none; }
.ow-item { display: flex; align-items: center; gap: 9px; min-width: 0; font-size: 14.5px; }
.ow-item img, .ow-item-ic { flex: none; width: 40px; height: 40px; border-radius: 10px; }
.ow-item img { background: #fff; object-fit: contain; box-shadow: 0 0 0 1px var(--ow-line); }
.ow-item-ic { display: grid; place-items: center; background: var(--ow-fill); color: var(--ow-soft); }
.ow-item b { flex: none; min-width: 26px; box-sizing: border-box; padding: 1px 7px; border-radius: 8px; background: var(--ow-fill); font-size: 14px; font-weight: 650; text-align: center; font-variant-numeric: tabular-nums; }
.ow-item-t { min-width: 0; line-height: 1.35; overflow-wrap: anywhere; }
.ow-item-t small { display: inline-block; margin-right: 3px; color: var(--ow-soft); font-size: 13px; }
.ow-item-t small.is-wait { color: var(--ow-wait); }
.ow-item-t small.ow-item-tag { padding: 1px 8px; border-radius: 10px; background: var(--ow-wait-bg); color: var(--ow-wait); font-weight: 600; }
.ow-item.is-back .ow-item-n { color: var(--ow-soft); text-decoration: line-through; }
.ow-item.is-back :is(img, b) { opacity: .45; }
.ow-item.is-back small.ow-item-tag { background: var(--ow-fill); color: var(--ow-soft); }
.ow-more { grid-column: 1 / -1; }
.ow-more button { padding: 2px 0; border: 0; background: none; color: var(--ow-soft); font: inherit; font-size: 13.5px; font-weight: 550; cursor: pointer; }
.ow-more button:hover { color: var(--ow-ink); }
.ow-count { color: var(--ow-soft); font-size: 14px; }
.ow-note { display: flex; gap: 8px; margin: 0; color: var(--ow-soft); font-size: 14px; line-height: 1.45; overflow-wrap: anywhere; }
.ow-note svg { margin-top: 2px; }

.ow-act { display: grid; justify-items: end; gap: 10px; min-width: 0; }
.ow-tags { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px 9px; }
.ow-tag { max-width: 100%; box-sizing: border-box; padding: 4px 12px; border-radius: 14px; background: var(--ow-fill); color: var(--ow-soft); font-size: 13px; font-weight: 550; line-height: 1.4; text-align: center; text-wrap: balance; }
.ow-tag.is-on { color: var(--ow-ink); }
.ow-tag.is-good { background: rgba(34,197,94,.12); color: var(--ow-good); }
.ow-tag.is-wait { background: var(--ow-wait-bg); color: var(--ow-wait); }
.ow-total { color: var(--ow-soft); font-size: 14px; font-variant-numeric: tabular-nums; }
.ow-go { display: flex; align-items: center; gap: 7px; }
.ow-btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-width: 132px; box-sizing: border-box; height: 42px; padding: 0 17px; border: 0; border-radius: 13px; background: var(--ord-accent); color: #fff; font: inherit; font-size: 14.5px; font-weight: 650; text-decoration: none; white-space: nowrap; cursor: pointer; transition: filter .15s ease, background-color .15s ease; }
.ow-btn:hover { filter: brightness(.94); }
.ow-btn.is-quiet { background: var(--ow-fill); color: var(--ow-ink); }
.ow-btn.is-quiet:hover { background: var(--ow-fill-on); filter: none; }
.ow-btn:disabled { opacity: .6; cursor: progress; }
.ow-dots { display: grid; place-items: center; width: 42px; height: 42px; padding: 0; border: 0; border-radius: 13px; background: var(--ow-fill); color: var(--ow-ink); cursor: pointer; transition: background-color .15s ease; }
.ow-dots:hover, .ow-dots[aria-expanded="true"] { background: var(--ow-fill-on); }
.ord-menu.ow-menu { min-width: 236px; cursor: default; }
.ow-menu a.ord-menu-row { text-decoration: none; }
.ord-menu.ow-menu.up { top: auto; bottom: calc(100% + 6px); transform-origin: bottom right; }

.ow-none { display: grid; justify-items: center; gap: 4px; padding: 60px 20px; border-radius: 20px; background: var(--ow-card); box-shadow: var(--ow-shadow); text-align: center; }
.ow-none-ic { display: grid; place-items: center; width: 56px; height: 56px; margin-bottom: 8px; border-radius: 18px; background: var(--ow-fill); color: var(--ow-soft); }
.ow-none h3 { margin: 0; font-size: 17px; font-weight: 650; }
.ow-none p { margin: 0; color: var(--ow-soft); font-size: 14.5px; }
.ow-none .cv-btn { margin-top: 12px; }
.ow-foot { margin-top: 10px; border-radius: 20px; background: var(--ow-card); box-shadow: var(--ow-shadow); }
.ow-foot .ord-foot { border-top: 0; }

.ow-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 14px; }
.ow-strip .ow-out { padding-block: 5px 6px; font-size: 13.5px; }
.ow-strip-go { margin-left: auto; }

@media (max-width: 1240px) {
  .ow-from { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 980px) {
  .ow-row { grid-template-columns: 20px minmax(0, 1fr) auto; align-items: start; }
  .ow-check { align-self: start; margin: -16px -8px 0 -18px; padding: 18px 0 14px 10px; }
  .ow-work { grid-column: 2 / -1; grid-row: 2; }
}
@media (max-width: 640px) {
  .ow-tabs { margin: 0 -16px 10px; border-radius: 0; box-shadow: 0 1px 0 var(--ow-line), 0 -1px 0 var(--ow-line); padding: 5px 12px; }
  .ow-tab { min-height: 42px; padding: 0 14px; }
  .ow-outlets { margin: 0 -16px 10px; padding: 1px 16px; }
  .ow-row { grid-template-columns: 20px minmax(0, 1fr); gap: 12px 12px; padding: 15px 14px; }
  .ow-check { margin: -15px -6px 0 -14px; }
  .ow-work, .ow-act { grid-column: 1 / -1; grid-row: auto; }
  .ow-act { justify-items: stretch; }
  .ow-tags { justify-content: flex-start; }
  .ow-go > .ow-btn { flex: 1; height: 46px; font-size: 15px; }
  .ow-go { justify-content: flex-end; }
  .ow-dots { width: 46px; height: 46px; }
  .ord-card.is-tools .ord-tools { padding: 12px 14px; }
  .ord-card.is-tools .ord-search-wrap { flex: 1 1 0; }
  .ord-card.is-tools .ord-row2-rest { flex: 1 1 100%; }
  .ord-menu.ow-menu, .ord-menu.ow-menu.up { top: auto !important; bottom: 12px !important; max-height: 72vh !important; }
}
`
