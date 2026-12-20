'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { fmtMoney, CARRIER_LABEL, carrierTrackUrl, isClickCollect, buildOrderLineKeys, variationLabel, gstInclFactor, taxIncludedInPrices, channelMeta } from '@/lib/orders'
import { bundleParts, originalPrice } from '@/lib/prexty-lines'
import { barcodeSVG } from '@/lib/barcode'

type Order = any

// Renders packing slips or 4×6 shipping labels for a set of orders, self-loading
// its data. Used inline in the in-page print modal (no iframe, so no app-shell
// flash) and by the standalone /admin/orders/print page.
//
// onLoaded fires once everything a printout needs is on screen: the data AND
// the logo and product photos (capped, so one dead image can't hold it up).
// Printing before that printed "Preparing documents…" or blank photo boxes.
export default function OrderPrintDoc({ doc, companyId, ids, onLoaded }: { doc: 'packing_slip' | 'label'; companyId: string; ids: string[]; onLoaded?: () => void }) {
  const [orders, setOrders] = useState<Order[]>([])
  const [itemsByOrder, setItemsByOrder] = useState<Record<string, any[]>>({})
  const [shipByOrder, setShipByOrder] = useState<Record<string, any>>({})
  const [notesByOrder, setNotesByOrder] = useState<Record<string, any[]>>({})
  const [fulByOrder, setFulByOrder] = useState<Record<string, Record<string, boolean>>>({})
  const [oosByOrder, setOosByOrder] = useState<Record<string, Record<string, boolean>>>({})
  const [company, setCompany] = useState<any>(null)
  const [fromAddr, setFromAddr] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const rootRef = useRef<HTMLDivElement>(null)
  const onLoadedRef = useRef(onLoaded)
  onLoadedRef.current = onLoaded

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      if (!companyId || !ids.length) { setLoading(false); return }
      // Everything keyed by the order ids loads at the same time as the orders
      // themselves (it used to wait for them first).
      const sideP = Promise.all([
        (supabase as any).from('companies').select('*').eq('id', companyId).maybeSingle(),
        (supabase as any).from('company_locations').select('*').eq('company_id', companyId).order('is_primary', { ascending: false }).limit(1).maybeSingle(),
        (supabase as any).from('order_items').select('*').in('order_id', ids),
        (supabase as any).from('order_shipments').select('*').in('order_id', ids).order('created_at', { ascending: false }),
        (supabase as any).from('order_notes').select('*').in('order_id', ids).order('created_at', { ascending: true }),
        // Per-line fulfilment — which items are already sent. Absent table
        // (migration pending) just resolves to no sent flags.
        (supabase as any).from('order_fulfillments').select('order_id, line_key, sent').in('order_id', ids).then((r: any) => r, () => ({ data: [] })),
        // Out-of-stock flags (pending) so the slip shows what the packer can't
        // fulfil yet. Absent table just resolves to none.
        (supabase as any).from('order_stock_alerts').select('order_id, line_key, status').in('order_id', ids).eq('status', 'pending').then((r: any) => r, () => ({ data: [] })),
      ])
      let rows: Order[] = []
      try {
        const [{ data: s }, { data: ord }] = await Promise.all([
          supabase.auth.getSession(),
          // Read the orders directly (RLS-permissive, index-served) instead of
          // the serverless /api/orders — no cold start on the print path.
          (supabase as any).from('orders').select('*').eq('company_id', companyId).in('id', ids),
        ])
        const token = s?.session?.access_token
        const byId = new Map<string, Order>((ord || []).map((o: Order) => [o.id, o]))
        rows = ids.map(id => byId.get(id)).filter(Boolean) as Order[]
        // The customer's checkout note is normally already stored (webhook/V281).
        // Only for orders still missing it do we pull it live from WooCommerce —
        // and that whole enrichment is time-boxed so a slow store API can't stall
        // the slip; the slip prints with whatever's stored if the note is slow.
        // WooCommerce orders only: a Shopify order's note is already stored, and
        // its id would match an unrelated WooCommerce order.
        const needNote = rows.filter((o: any) => !(o.customer_note || o.note) && o.external_order_id && (!o.sales_channel || o.sales_channel === 'woocommerce')).slice(0, 20)
        if (needNote.length) {
          const enrich = (async () => {
            const pairs = await Promise.all(needNote.map(async (o: any) => {
              try {
                const r = await fetch(`/api/orders/woo-notes?companyId=${encodeURIComponent(companyId)}&wooOrderId=${encodeURIComponent(String(o.external_order_id))}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
                const jj = await r.json().catch(() => ({}))
                return [o.id, jj.customerNote || ''] as const
              } catch { return [o.id, ''] as const }
            }))
            return new Map(pairs)
          })()
          const noteMap = await Promise.race([
            enrich,
            new Promise<Map<string, string>>(res => setTimeout(() => res(new Map()), 1800)),
          ])
          if (noteMap.size) rows = rows.map((o: any) => noteMap.get(o.id) ? { ...o, customer_note: o.customer_note || noteMap.get(o.id) } : o)
        }
      } catch {}
      const [{ data: co }, { data: loc }, { data: items }, { data: ships }, { data: nts }, ful, oos] = await sideP
      if (cancelled) return
      setOrders(rows); setCompany(co || null); setFromAddr(loc || null)
      const ib: Record<string, any[]> = {}; for (const it of items || []) (ib[it.order_id] ||= []).push(it); setItemsByOrder(ib)
      const sb: Record<string, any> = {}; for (const sh of ships || []) if (!sb[sh.order_id]) sb[sh.order_id] = sh; setShipByOrder(sb)
      const nb: Record<string, any[]> = {}; for (const n of nts || []) (nb[n.order_id] ||= []).push(n); setNotesByOrder(nb)
      const fb: Record<string, Record<string, boolean>> = {}; for (const f of (ful?.data || [])) { (fb[f.order_id] ||= {})[f.line_key] = !!f.sent } setFulByOrder(fb)
      const ob: Record<string, Record<string, boolean>> = {}; for (const a of (oos?.data || [])) { (ob[a.order_id] ||= {})[a.line_key] = true } setOosByOrder(ob)
      setLoading(false)
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, ids.join(',')])

  // Once the documents are on screen, wait for their images (logo, product
  // photos), up to 4 seconds, then say the printout is ready.
  useEffect(() => {
    if (loading) return
    let done = false
    const finish = () => { if (!done) { done = true; onLoadedRef.current?.() } }
    const imgs = Array.from(rootRef.current?.querySelectorAll('img') || []).filter(i => !i.complete)
    if (!imgs.length) { finish(); return }
    let left = imgs.length
    const one = () => { if (--left <= 0) finish() }
    imgs.forEach(i => { i.addEventListener('load', one, { once: true }); i.addEventListener('error', one, { once: true }) })
    const cap = setTimeout(finish, 4000)
    return () => { done = true; clearTimeout(cap); imgs.forEach(i => { i.removeEventListener('load', one); i.removeEventListener('error', one) }) }
  }, [loading])

  const accent = company?.accent_color || '#0f172a'
  const senderName = company?.name || 'Warehouse'

  if (loading) return <div style={{ padding: 40, fontFamily: 'system-ui', color: '#64748b' }}>Preparing documents…</div>
  if (!orders.length) return <div style={{ padding: 40, fontFamily: 'system-ui', color: '#64748b' }}>Nothing to print.</div>

  return (
    <div ref={rootRef} className="order-print-root" style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif', color: '#0f172a', background: '#fff' }}>
      <style>{`
        @media print {
          @page { size: ${doc === 'label' ? '4in 6in' : 'A4'}; margin: ${doc === 'label' ? '0' : '14mm'}; }
          .order-print-root { position: static !important; }
          /* Each order on its own page. */
          .doc-page { page-break-after: always; break-after: page; break-inside: avoid; }
          .doc-page:last-child { page-break-after: auto; break-after: auto; }
          .doc-sheet-tab { display: none !important; }
        }
        .doc-page { box-sizing: border-box; }
        /* On screen, show each order as a distinct "sheet" so a multi-order
           print reads as separate pages in the preview (it was one long scroll). */
        @media screen {
          .order-print-root { background: #eef1f5; }
          .doc-sheet { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; box-shadow: 0 8px 24px rgba(15,23,42,0.10); margin: 0 auto 26px; max-width: ${doc === 'label' ? 'max-content' : '764px'}; overflow: hidden; }
          .doc-sheet-tab { display: flex; justify-content: space-between; align-items: center; padding: 7px 16px; font-size: 11px; font-weight: 700; letter-spacing: 0.02em; color: #64748b; background: #f8fafc; border-bottom: 1px solid #e2e8f0; }
        }
      `}</style>
      <div style={{ padding: doc === 'label' ? '16px 0' : '16px 0' }}>
        {orders.map((o, idx) => (
          <div className="doc-sheet" key={o.id}>
            <div className="doc-sheet-tab"><span>Order #{o.order_number}</span><span>Page {idx + 1} of {orders.length}</span></div>
            {doc === 'label'
              ? <LabelDoc order={o} ship={shipByOrder[o.id]} senderName={senderName} from={fromAddr} accent={accent} />
              : <PackingSlip order={o} items={itemsByOrder[o.id] || []} notes={notesByOrder[o.id] || []} sentByKey={fulByOrder[o.id] || {}} oosByKey={oosByOrder[o.id] || {}} company={company} from={fromAddr} accent={accent} />}
          </div>
        ))}
      </div>
    </div>
  )
}

function addrLines(a: any, name?: string | null): string[] {
  a = a || {}
  return [
    name || null,
    [a.address_1 || a.address1 || a.street, a.address_2 || a.address2].filter(Boolean).join(', ') || null,
    [a.city || a.suburb, (a.state || '').toUpperCase(), a.postcode].filter(Boolean).join(' ') || null,
    a.country || null,
  ].filter(Boolean) as string[]
}

// Outlet contact lines for the header, drawn from the company + primary location.
function contactLines(company: any, from: any): { label: string; value: string }[] {
  const phone = company?.business_phone || company?.phone || from?.phone
  const email = company?.business_email || company?.email
  const website = company?.website || company?.business_website || company?.site_url
  const out: { label: string; value: string }[] = []
  if (phone) out.push({ label: '☎', value: String(phone) })
  if (email) out.push({ label: '✉', value: String(email) })
  if (website) out.push({ label: '🌐', value: String(website).replace(/^https?:\/\//, '') })
  return out
}

function PackingSlip({ order, items, notes, sentByKey, oosByKey, company, from, accent }: any) {
  const ship = order.shipping_address || {}
  const total = items.reduce((s: number, it: any) => s + (Number(it.quantity) || 0), 0)
  // Which lines are already sent (partial fulfilment) — cross them out so the
  // packer knows not to pack them again.
  const lineKeys = buildOrderLineKeys(items)
  const isSent = (it: any) => !!(sentByKey && sentByKey[lineKeys.get(it.id) || ''])
  const isOos = (it: any) => !!(oosByKey && oosByKey[lineKeys.get(it.id) || ''])
  const anySent = items.some(isSent)
  const anyOos = items.some(isOos)
  const barcode = useMemo(() => barcodeSVG(String(order.order_number || ''), { moduleWidth: 1.5, height: 52 }), [order.order_number])
  const subtotal = order.subtotal != null ? Number(order.subtotal) : items.reduce((s: number, it: any) => s + (Number(it.total_price) || 0), 0)
  const shipping = Number(order.shipping_total) || 0
  const grand = order.total != null ? Number(order.total) : subtotal + shipping
  // Line prices include GST, matching the order panel (lib/orders gstInclFactor,
  // from the order's own totals). Stores without GST get a factor of 1.
  const gstF = gstInclFactor(order)
  // Prices that already include GST (Prexty, Shopify in Australia): the order's
  // own tax figure, shown as included (lib/orders taxIncludedInPrices).
  const taxInPrices = taxIncludedInPrices({ subtotal, shipping_total: shipping, total: grand, tax_total: order.tax_total })
  const tax = taxInPrices ? Number(order.tax_total) || 0 : Math.max(0, grand - subtotal - shipping)
  const inclGst = gstF > 1 || taxInPrices
  const isClickCollectSlip = isClickCollect(order)
  const customerNote = order.customer_note || order.note || ''
  const internalNotes = (notes || []).filter((n: any) => (n.body || '').trim())
  const contacts = contactLines(company, from)
  const th: React.CSSProperties = { textAlign: 'left', fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#64748b', padding: '8px 8px', borderBottom: '2px solid #0f172a' }
  const td: React.CSSProperties = { fontSize: 13, padding: '9px 8px', borderBottom: '1px solid #e2e8f0', verticalAlign: 'top' }
  return (
    <div className="doc-page" style={{ maxWidth: 720, margin: '0 auto', padding: '10px 20px 26px' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, paddingBottom: 14, borderBottom: `3px solid ${accent}` }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          {company?.logo_url
            ? <img src={company.logo_url} alt="" style={{ height: 44, objectFit: 'contain' }} />
            : <div style={{ width: 44, height: 44, borderRadius: 9, background: accent, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 18 }}>{(company?.name || 'C')[0]}</div>}
          <div>
            <div style={{ fontSize: 17, fontWeight: 800 }}>{company?.name || 'Company'}</div>
            {addrLines(from).slice(1).map((l, i) => <div key={i} style={{ fontSize: 11.5, color: '#64748b' }}>{l}</div>)}
            {contacts.map((c, i) => <div key={`c${i}`} style={{ fontSize: 11.5, color: '#64748b' }}><span style={{ opacity: 0.7 }}>{c.label}</span> {c.value}</div>)}
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.02em' }}>PACKING SLIP</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: accent, marginTop: 2 }}>Order {order.order_number}</div>
          <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>{order.order_date ? new Date(order.order_date).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' }) : ''}</div>
          <div style={{ marginTop: 8, display: 'inline-block', width: 200 }} dangerouslySetInnerHTML={{ __html: barcode.replace('<svg ', '<svg style="width:100%;height:40px" ') }} />
          <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.12em', color: '#0f172a' }}>{order.order_number}</div>
        </div>
      </div>

      {/* Addresses */}
      <div style={{ display: 'flex', gap: 24, marginTop: 18 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#64748b', fontWeight: 700 }}>Ship To</div>
          <div style={{ marginTop: 6, fontSize: 13, lineHeight: 1.6 }}>
            {addrLines(ship, order.customer_name).map((l, i) => <div key={i} style={{ fontWeight: i === 0 ? 700 : 400 }}>{l}</div>)}
            {order.customer_phone && <div style={{ color: '#64748b' }}>{order.customer_phone}</div>}
          </div>
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#64748b', fontWeight: 700 }}>Order Details</div>
          <div style={{ marginTop: 6, fontSize: 12.5, lineHeight: 1.7 }}>
            <div><span style={{ color: '#64748b' }}>Order #:</span> <strong>{order.order_number}</strong></div>
            <div><span style={{ color: '#64748b' }}>Channel:</span> {order.sales_channel ? channelMeta(order.sales_channel).label : '—'}</div>
            <div><span style={{ color: '#64748b' }}>Payment:</span> {order.payment_status || '—'}</div>
            {order.customer_email && <div><span style={{ color: '#64748b' }}>Email:</span> {order.customer_email}</div>}
          </div>
        </div>
      </div>

      {/* Partial-fulfilment notice for the packer */}
      {anySent && (
        <div style={{ marginTop: 16, padding: '8px 12px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 12, fontWeight: 700 }}>
          ✕ Partially fulfilled — crossed-out items have already been sent. Do not pack them again.
        </div>
      )}
      {/* Out-of-stock notice */}
      {anyOos && (
        <div style={{ marginTop: anySent ? 8 : 16, padding: '8px 12px', borderRadius: 8, background: '#fff7ed', border: '1px solid #fed7aa', color: '#c2410c', fontSize: 12, fontWeight: 700 }}>
          ⚠ Out of stock — items marked OUT OF STOCK below cannot be fulfilled yet.
        </div>
      )}

      {/* Items */}
      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 18 }}>
        <thead>
          <tr>
            <th style={{ ...th, width: 46 }}></th>
            <th style={th}>Item</th>
            <th style={th}>SKU</th>
            <th style={{ ...th, textAlign: 'right' }}>{inclGst ? 'Unit Price (incl GST)' : 'Unit Price'}</th>
            <th style={{ ...th, textAlign: 'center' }}>Qty</th>
            <th style={{ ...th, textAlign: 'right' }}>Total</th>
          </tr>
        </thead>
        <tbody>
          {items.map((it: any) => {
            const qty = Number(it.quantity) || 1
            const line = (it.total_price != null ? Number(it.total_price) : (Number(it.unit_price) || 0) * qty) * gstF
            const unit = it.unit_price != null ? Number(it.unit_price) * gstF : line / qty
            const sent = isSent(it)
            const oos = !sent && isOos(it)
            const strike: React.CSSProperties = sent ? { textDecoration: 'line-through', color: '#94a3b8' } : {}
            return (
              <tr key={it.id} style={sent ? { background: '#f8fafc' } : oos ? { background: '#fff7ed' } : undefined}>
                <td style={{ ...td, width: 46 }}>
                  <span style={{ position: 'relative', display: 'inline-flex', width: 38, height: 38, borderRadius: 6, overflow: 'hidden', background: '#f1f5f9', alignItems: 'center', justifyContent: 'center', border: '1px solid #e2e8f0' }}>
                    {it.image_url
                      ? <img src={it.image_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', opacity: sent ? 0.5 : 1 }} onError={(e: any) => { e.currentTarget.style.display = 'none' }} />
                      : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" /><line x1="8" y1="21" x2="16" y2="21" /></svg>}
                    {sent && (
                      <svg viewBox="0 0 38 38" width="38" height="38" style={{ position: 'absolute', inset: 0 }} stroke="#dc2626" strokeWidth="3" strokeLinecap="round">
                        <line x1="6" y1="6" x2="32" y2="32" /><line x1="32" y1="6" x2="6" y2="32" />
                      </svg>
                    )}
                  </span>
                </td>
                <td style={td}>
                  <span style={strike}>{it.product_name || 'Item'}</span>
                  {sent && <span style={{ marginLeft: 8, display: 'inline-block', fontSize: 9.5, fontWeight: 800, letterSpacing: '0.06em', color: '#dc2626', border: '1.5px solid #dc2626', borderRadius: 4, padding: '1px 5px', verticalAlign: 'middle' }}>✕ ALREADY SENT</span>}
                  {oos && <span style={{ marginLeft: 8, display: 'inline-block', fontSize: 9.5, fontWeight: 800, letterSpacing: '0.06em', color: '#c2410c', border: '1.5px solid #f97316', borderRadius: 4, padding: '1px 5px', verticalAlign: 'middle' }}>⚠ OUT OF STOCK</span>}
                  {(() => { const v = variationLabel(it); return v ? <div style={{ marginTop: 3, fontSize: 11, fontWeight: 600, color: sent ? '#94a3b8' : '#c2410c' }}>{v}</div> : null })()}
                  {bundleParts(it).length > 0 && (
                    // A bundle (Prexty): what to pack for it, for this line's quantity.
                    <div style={{ marginTop: 4, fontSize: 11, color: sent ? '#94a3b8' : '#334155', lineHeight: 1.5 }}>
                      <div style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#64748b' }}>Bundle · contains</div>
                      {bundleParts(it).map((p, i) => (
                        <div key={i}>☐ <b>{Number.isInteger(p.qty) ? p.qty : Number(Number(p.qty).toFixed(3))} ×</b> {p.name}{p.options ? ` · ${p.options}` : ''}{p.sku ? <span style={{ color: '#64748b', fontFamily: 'ui-monospace, monospace' }}> {p.sku}</span> : null}</div>
                      ))}
                    </div>
                  )}
                </td>
                <td style={{ ...td, color: '#475569', fontFamily: 'ui-monospace, monospace', fontSize: 12, ...strike }}>{it.sku || '—'}</td>
                <td style={{ ...td, textAlign: 'right', ...strike }}>
                  {fmtMoney(unit, order.currency)}
                  {originalPrice(it) != null && <div style={{ fontSize: 10.5, color: '#94a3b8', textDecoration: 'line-through' }}>{fmtMoney(originalPrice(it)! * gstF, order.currency)}</div>}
                </td>
                <td style={{ ...td, textAlign: 'center', fontWeight: 700, ...strike }}>{qty}</td>
                <td style={{ ...td, textAlign: 'right', fontWeight: 600, ...strike }}>{fmtMoney(line, order.currency)}</td>
              </tr>
            )
          })}
          {items.length === 0 && <tr><td colSpan={6} style={{ ...td, textAlign: 'center', color: '#94a3b8' }}>No items on this order.</td></tr>}
        </tbody>
      </table>

      {/* Totals */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
        <table style={{ minWidth: 260, borderCollapse: 'collapse' }}>
          <tbody>
            {([
              ['Total units', String(total), false],
              ...(inclGst
                ? [['Subtotal (incl GST)', fmtMoney(taxInPrices ? subtotal : subtotal * gstF, order.currency), false]]
                : [['Subtotal', fmtMoney(subtotal, order.currency), false], ['Tax (GST)', fmtMoney(tax, order.currency), false]]),
              ['Shipping', isClickCollectSlip ? 'Click & Collect' : (shipping > 0 ? fmtMoney(shipping, order.currency) : 'Free'), false],
              ['Grand Total', `${fmtMoney(grand, order.currency)} ${order.currency || ''}`, true],
              ...(inclGst ? [['Includes GST of', fmtMoney(tax, order.currency), false]] : []),
            ] as [string, string, boolean][]).map(([k, v, strong]) => (
              <tr key={k} style={{ borderTop: strong ? '2px solid #0f172a' : '1px solid #e2e8f0' }}>
                <td style={{ padding: '6px 10px', fontSize: strong ? 13.5 : 12.5, color: strong ? '#0f172a' : '#64748b', fontWeight: strong ? 800 : 500 }}>{k}</td>
                <td style={{ padding: '6px 10px', fontSize: strong ? 14 : 12.5, textAlign: 'right', fontWeight: strong ? 800 : 600 }}>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Notes — customer note (from checkout) + internal notes */}
      {(customerNote || internalNotes.length > 0) && (
        <div style={{ display: 'flex', gap: 24, marginTop: 20 }}>
          {customerNote && (
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#64748b', fontWeight: 700 }}>Customer Note</div>
              <div style={{ marginTop: 6, fontSize: 12.5, lineHeight: 1.5, color: '#0f172a', padding: '8px 10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, whiteSpace: 'pre-wrap' }}>{customerNote}</div>
            </div>
          )}
          {internalNotes.length > 0 && (
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#64748b', fontWeight: 700 }}>Internal Notes</div>
              {/* Highlighted like the order's Heads-up; the colours print even
                  with background printing off. */}
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6, padding: 8, background: '#fffbeb', border: '2px solid #f59e0b', borderRadius: 10, WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact', breakInside: 'avoid' } as React.CSSProperties}>
                {internalNotes.map((n: any) => (
                  <div key={n.id} style={{ display: 'flex', gap: 8, fontSize: 12, lineHeight: 1.45, color: '#0f172a', padding: '7px 10px', background: '#fff', border: '1px solid #fde68a', borderRadius: 8 }}>
                    <span style={{ width: 20, height: 20, borderRadius: 6, background: '#f59e0b', color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }} aria-hidden>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>
                      <div style={{ marginTop: 3, fontSize: 10, color: '#92400e' }}>{n.author_name || 'Staff'}{n.created_at ? ` · ${new Date(n.created_at).toLocaleDateString('en-AU')}` : ''}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div style={{ marginTop: 26, textAlign: 'center', fontSize: 11.5, color: '#94a3b8' }}>
        Thank you for your order{company?.website ? ` · ${String(company.website).replace(/^https?:\/\//, '')}` : ''}
      </div>
    </div>
  )
}

function LabelDoc({ order, ship, senderName, from, accent }: any) {
  const carrier = ship?.carrier || order.carrier || 'custom'
  const tn = ship?.tracking_number || order.tracking_number || order.order_number
  const service = ship?.service || order.shipping_method || ''
  const to = order.shipping_address || {}
  const svg = useMemo(() => barcodeSVG(String(tn), { moduleWidth: 1.5, height: 60 }), [tn])
  return (
    <div className="doc-page" style={{ width: '4in', minHeight: '6in', margin: '0 auto', padding: '0.18in', boxSizing: 'border-box', border: '2px solid #000', fontFamily: 'Arial, sans-serif' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '2px solid #000', paddingBottom: 6 }}>
        <div style={{ fontSize: 17, fontWeight: 800, textTransform: 'uppercase' }}>{CARRIER_LABEL[carrier] || carrier}</div>
        {service && <div style={{ fontSize: 11, fontWeight: 700, padding: '2px 7px', border: '1.5px solid #000', borderRadius: 4 }}>{service}</div>}
      </div>
      <div style={{ marginTop: 8, fontSize: 10.5, lineHeight: 1.35 }}>
        <span style={{ fontWeight: 700 }}>FROM: </span>{senderName}
        {addrLines(from).slice(1).map((l: string, i: number) => <div key={i} style={{ paddingLeft: 34 }}>{l}</div>)}
      </div>
      <div style={{ marginTop: 10, border: '2px solid #000', padding: '10px 10px' }}>
        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.08em' }}>DELIVER TO</div>
        <div style={{ marginTop: 4 }}>
          {addrLines(to, order.customer_name).map((l: string, i: number) => (
            <div key={i} style={{ fontSize: i === 0 ? 18 : 15, fontWeight: i === 0 ? 800 : 600, lineHeight: 1.3 }}>{l}</div>
          ))}
          {order.customer_phone && <div style={{ fontSize: 12, marginTop: 3 }}>{order.customer_phone}</div>}
        </div>
      </div>
      <div style={{ marginTop: 10, display: 'flex', justifyContent: 'space-between', fontSize: 11 }}>
        <div><span style={{ fontWeight: 700 }}>ORDER:</span> {order.order_number}</div>
        <div><span style={{ fontWeight: 700 }}>WEIGHT:</span> {ship?.weight_grams ? `${(ship.weight_grams / 1000).toFixed(2)} kg` : '—'}</div>
      </div>
      <div style={{ marginTop: 12, textAlign: 'center' }}>
        <div style={{ display: 'inline-block', width: '100%' }} dangerouslySetInnerHTML={{ __html: svg.replace('<svg ', '<svg style="width:100%;height:60px" ') }} />
        <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 14, fontWeight: 700, letterSpacing: '0.12em', marginTop: 2 }}>{tn}</div>
        {carrierTrackUrl(carrier, tn) && <div style={{ fontSize: 8.5, color: '#333', marginTop: 3 }}>Track at {(carrierTrackUrl(carrier, tn) || '').replace(/^https?:\/\//, '').split('/')[0]}</div>}
      </div>
      {!ship?.tracking_url && (
        <div style={{ marginTop: 10, fontSize: 8, color: '#666', textAlign: 'center' }}>Printable label · not yet lodged with the carrier</div>
      )}
    </div>
  )
}
