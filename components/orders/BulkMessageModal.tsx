'use client'

// "Message customers" for the orders picked on the Orders page or in the Out of
// Stock List: write one message, see who gets it and how, then send it — one
// per customer, into their conversation (app/api/orders/message,
// lib/order-bulk-message).

import { useEffect, useMemo, useRef, useState } from 'react'
import { authFetch } from '@/lib/auth-fetch'
import { analyseSms, SMS_MAX_CHARS } from '@/lib/sms-segments'
import { confirmDialog } from '@/components/ConfirmDialog'

type Recipient = { key: string; name: string; orderIds: string[]; orderNumbers: string[]; channel: 'sms' | 'email' | 'none'; reason: string; text: string }
type Result = { key: string; name: string; orderNumbers: string[]; status: 'sent' | 'held' | 'failed' | 'skipped' | 'already'; channel: string | null; error: string | null; heldUntil: string | null }
// A message the team saved (app/api/orders/message-templates), shared by everyone on it.
type Saved = { id: string; title: string; body: string }
type Preview = { recipients: Recipient[]; counts: { customers: number; orders: number; sms: number; email: number; skipped: number }; segments: number }

// Plain apostrophes: a curly one makes a text Unicode, and each part holds 70 characters instead of 160.
const DELAYED: [string, string] = ['Delayed', "Hi {name}, your order #{order} is taking longer than expected. We'll let you know as soon as it's on its way. Sorry for the wait! {business}"]
const TEMPLATES: Record<'orders' | 'out_of_stock', [string, string][]> = {
  orders: [
    DELAYED,
    ['Ready to collect', 'Hi {name}, your order #{order} is ready to collect. See you soon! {business}'],
    ['On its way', 'Hi {name}, your order #{order} is on its way. Thanks for shopping with {business}!'],
  ],
  out_of_stock: [
    ['Waiting on stock', "Hi {name}, sorry, we're waiting on stock for {items} from your order #{order}. We'll let you know as soon as it arrives. {business}"],
    ['Stock arrived', "Good news {name}! The stock for your order #{order} ({items}) has arrived, and we'll get it on its way soon. {business}"],
    DELAYED,
  ],
}
const VARIABLES: [string, string][] = [['{name}', 'First name'], ['#{order}', 'Order number'], ['{total}', 'Order total'], ['{status}', 'Status'], ['{tracking}', 'Tracking'], ['{business}', 'Business']]
// What's flagged out of stock on each order ("2 x Fluval 307 and API Stress Coat").
const ITEMS: [string, string] = ['{items}', 'Out-of-stock items']
const PER_CALL = 8
const MAX_ORDERS = 200
// As lib/order-bulk-message MAX_BULK_TEXT (that file is server only).
const MAX_TEXT = 5000
const n = (x: number) => x.toLocaleString('en-AU')
const newBatch = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `b${Date.now()}${Math.random().toString(36).slice(2, 10)}`)

export default function BulkMessageModal({ companyId, orderIds, senderName, accent, variant = 'orders', onClose, onDone }: {
  companyId: string
  orderIds: string[]
  senderName: string
  accent?: string
  /** Opened from the Out of Stock List: its own starter messages, and {items}. */
  variant?: 'orders' | 'out_of_stock'
  onClose: () => void
  onDone?: (summary: string) => void
}) {
  const ACCENT = accent || 'var(--coral)'
  const templates = TEMPLATES[variant]
  const variables = variant === 'out_of_stock' ? [VARIABLES[0], VARIABLES[1], ITEMS, ...VARIABLES.slice(2)] : VARIABLES
  const [text, setText] = useState(templates[0][1])
  const [channel, setChannel] = useState<'auto' | 'sms' | 'email'>('auto')
  const [step, setStep] = useState<'compose' | 'review' | 'sending' | 'done'>('compose')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [results, setResults] = useState<Result[]>([])
  const [done, setDone] = useState(0)
  const [total, setTotal] = useState(0)
  const [showList, setShowList] = useState(false)
  // Saved templates: the team's, the one the message came from (to update or
  // delete it), and the name being typed for a new one (null: not saving).
  const [saved, setSaved] = useState<Saved[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  const [tplBusy, setTplBusy] = useState(false)
  const [tplNote, setTplNote] = useState<{ ok: boolean; text: string } | null>(null)
  const active = saved.find(t => t.id === activeId) || null
  useEffect(() => {
    let live = true
    authFetch(`/api/orders/message-templates?companyId=${encodeURIComponent(companyId)}`)
      .then(r => r.ok ? r.json() : null).then(d => { if (live && d?.templates) setSaved(d.templates) }).catch(() => {})
    return () => { live = false }
  }, [companyId])
  const batch = useRef(newBatch())
  const area = useRef<HTMLTextAreaElement>(null)
  // About as long as it comes out, with a name or number in place of each {…}.
  const filled = useMemo(() => text.replace(/\{items\}/g, 'x'.repeat(30)).replace(/\{[a-z_]+\}/g, 'xxxxxxxxxx'), [text])
  const sms = useMemo(() => analyseSms(filled), [filled])
  const tooLongToText = filled.length > SMS_MAX_CHARS

  const insert = (v: string) => {
    const el = area.current
    if (!el) { setText(t => `${t}${v}`); return }
    const a = el.selectionStart ?? text.length, b = el.selectionEnd ?? text.length
    const next = text.slice(0, a) + v + text.slice(b)
    setText(next)
    requestAnimationFrame(() => { el.focus(); el.selectionStart = el.selectionEnd = a + v.length })
  }

  const templateCall = async (method: 'POST' | 'PATCH' | 'DELETE', body: Record<string, unknown>) => {
    setTplBusy(true); setTplNote(null)
    try {
      const res = await authFetch('/api/orders/message-templates', {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId, ...body }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { setTplNote({ ok: false, text: d.error || 'That didn’t save.' }); return null }
      return d
    } catch (e: any) { setTplNote({ ok: false, text: e?.message || 'That didn’t save.' }); return null }
    finally { setTplBusy(false) }
  }
  const saveNew = async () => {
    const title = (naming || '').trim()
    if (!title) { setTplNote({ ok: false, text: 'Give the template a name.' }); return }
    const d = await templateCall('POST', { title, body: text, senderName })
    if (!d?.template) return
    setSaved(list => [...list, d.template]); setActiveId(d.template.id); setNaming(null)
    setTplNote({ ok: true, text: `Saved “${d.template.title}” for your team.` })
  }
  const updateActive = async () => {
    if (!active) return
    const d = await templateCall('PATCH', { id: active.id, body: text })
    if (!d?.template) return
    setSaved(list => list.map(t => t.id === active.id ? d.template : t))
    setTplNote({ ok: true, text: `Updated “${d.template.title}”.` })
  }
  const deleteActive = async () => {
    if (!active) return
    if (!(await confirmDialog({ title: `Delete “${active.title}”?`, message: 'It goes for everyone on your team. The message you’re writing stays here.', confirmLabel: 'Delete', tone: 'danger' }))) return
    const d = await templateCall('DELETE', { id: active.id })
    if (!d?.ok) return
    setSaved(list => list.filter(t => t.id !== active.id)); setActiveId(null)
    setTplNote({ ok: true, text: `Deleted “${active.title}”.` })
  }

  const review = async () => {
    setBusy(true); setError('')
    try {
      const res = await authFetch('/api/orders/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ companyId, orderIds, text, channel, preview: true }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Couldn’t work out who gets it.')
      setPreview(d); setStep('review')
    } catch (e: any) { setError(e.message) }
    setBusy(false)
  }

  // A few customers per call, so the progress shows and no call runs long.
  const send = async (only?: Recipient[]) => {
    const list = (only || preview?.recipients || []).filter(r => r.channel !== 'none')
    if (!list.length) return
    setStep('sending'); setError(''); setDone(0); setTotal(list.length)
    const out: Result[] = only ? results.filter(r => !only.some(o => o.key === r.key)) : (preview?.recipients || []).filter(r => r.channel === 'none')
      .map(r => ({ key: r.key, name: r.name, orderNumbers: r.orderNumbers, status: 'skipped' as const, channel: null, error: r.reason, heldUntil: null }))
    for (let i = 0; i < list.length; i += PER_CALL) {
      const chunk = list.slice(i, i + PER_CALL)
      try {
        const res = await authFetch('/api/orders/message', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ companyId, orderIds: chunk.flatMap(r => r.orderIds), text, channel, batchId: batch.current, senderName }),
        })
        const d = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(d.error || 'It didn’t send.')
        out.push(...(d.results || []))
      } catch (e: any) {
        out.push(...chunk.map(r => ({ key: r.key, name: r.name, orderNumbers: r.orderNumbers, status: 'failed' as const, channel: null, error: e.message, heldUntil: null })))
      }
      setDone(Math.min(list.length, i + PER_CALL))
      setResults([...out])
    }
    setStep('done')
    const sent = out.filter(r => r.status === 'sent' || r.status === 'already').length
    const held = out.filter(r => r.status === 'held').length
    const failed = out.filter(r => r.status === 'failed').length
    onDone?.(`Message sent to ${sent} customer${sent === 1 ? '' : 's'}${held ? `, ${held} held until 9am` : ''}${failed ? `, ${failed} not sent` : ''}`)
  }

  const failed = results.filter(r => r.status === 'failed')
  const count = (s: Result['status'] | Result['status'][]) => results.filter(r => (Array.isArray(s) ? s : [s]).includes(r.status)).length
  const howSent = (r: Result) => r.channel === 'sms' ? 'Texted' : r.channel === 'email' ? 'Emailed' : r.channel === 'live_chat' ? 'In website chat' : r.status === 'already' ? 'Already sent' : ''

  const btn = (primary = false): React.CSSProperties => ({
    padding: '9px 16px', borderRadius: 10, fontSize: 13.5, fontWeight: 700, cursor: 'pointer',
    border: primary ? 'none' : '1px solid var(--border)', background: primary ? ACCENT : 'var(--card,#fff)', color: primary ? '#fff' : 'var(--ink)',
  })
  // Border as longhands, so a chip switched off goes back to its own border colour
  // (with the shorthand, React dropping an override's borderColor left it black).
  const chip: React.CSSProperties = { padding: '4px 9px', borderRadius: 999, borderWidth: 1, borderStyle: 'solid', borderColor: 'var(--border)', background: 'var(--card,#fff)', fontSize: 12, fontWeight: 600, color: 'var(--ink)', cursor: 'pointer' }
  const tile = (n: number, label: string, tone = 'var(--ink)') => (
    <div style={{ flex: 1, minWidth: 92, padding: '10px 12px', borderRadius: 12, border: '1px solid var(--border)' }}>
      <div style={{ fontSize: 20, fontWeight: 800, color: tone }}>{n}</div>
      <div style={{ fontSize: 12, color: 'var(--slate)' }}>{label}</div>
    </div>
  )

  return (
    <div onClick={step === 'sending' ? undefined : onClose} style={{ position: 'fixed', inset: 0, zIndex: 5200, background: 'rgba(15,23,42,0.45)', backdropFilter: 'blur(2px)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '48px 16px', overflowY: 'auto' }}>
      <div role="dialog" aria-modal="true" aria-labelledby="bm-title" onClick={e => e.stopPropagation()} style={{ width: 620, maxWidth: '100%', background: 'var(--card,#fff)', borderRadius: 16, boxShadow: '0 30px 80px rgba(0,0,0,0.3)', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <h2 id="bm-title" style={{ margin: 0, fontSize: 17, fontWeight: 800, color: 'var(--ink)' }}>Message customers</h2>
            <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--slate)' }}>
              {orderIds.length} order{orderIds.length === 1 ? '' : 's'} selected · one message per customer, into their conversation
            </p>
          </div>
          {step !== 'sending' && <button type="button" onClick={onClose} aria-label="Close" style={{ border: 'none', background: 'transparent', fontSize: 22, lineHeight: 1, color: 'var(--slate)', cursor: 'pointer' }}>×</button>}
        </div>

        <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {step === 'compose' && <>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {templates.map(([label, t]) => <button key={label} type="button" style={{ ...chip, ...(text === t && !activeId ? { borderColor: ACCENT, color: ACCENT } : {}) }}
                onClick={() => { setText(t); setActiveId(null); setNaming(null); setTplNote(null) }}>{label}</button>)}
              {saved.map(t => (
                <button key={t.id} type="button" title={`Saved template: ${t.title}`}
                  style={{ ...chip, display: 'inline-flex', alignItems: 'center', gap: 4, ...(activeId === t.id ? { borderColor: ACCENT, color: ACCENT } : {}) }}
                  onClick={() => { setText(t.body); setActiveId(t.id); setNaming(null); setTplNote(null) }}>
                  <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" /></svg>
                  {t.title}
                </button>
              ))}
            </div>
            <div>
              <label htmlFor="bm-text" style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: 'var(--ink)', marginBottom: 6 }}>Message</label>
              <textarea id="bm-text" ref={area} value={text} onChange={e => setText(e.target.value)} rows={5} maxLength={MAX_TEXT}
                style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 12, border: '1px solid var(--border)', fontSize: 14, lineHeight: 1.45, color: 'var(--ink)', background: 'var(--card,#fff)', resize: 'vertical', fontFamily: 'inherit' }} />
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: 'var(--slate)' }}>Insert:</span>
                {variables.map(([v, label]) => <button key={v} type="button" style={chip} onClick={() => insert(v)} title={v}>{label}</button>)}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
                {naming === null ? <>
                  <button type="button" style={{ ...chip, display: 'inline-flex', alignItems: 'center', gap: 4 }} disabled={tplBusy || !text.trim()}
                    onClick={() => { setNaming(''); setTplNote(null) }}>
                    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" /></svg>
                    Save as template
                  </button>
                  {active && active.body !== text.trim() && <button type="button" style={chip} disabled={tplBusy || !text.trim()} onClick={updateActive}>Update “{active.title}”</button>}
                  {active && <button type="button" style={{ ...chip, color: '#b91c1c' }} disabled={tplBusy} onClick={deleteActive}>Delete “{active.title}”</button>}
                </> : <>
                  <input autoFocus value={naming} onChange={e => setNaming(e.target.value)} maxLength={60} aria-label="Template name" placeholder="Name it, e.g. Christmas delay"
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveNew() } if (e.key === 'Escape') { e.stopPropagation(); setNaming(null) } }}
                    style={{ flex: 1, minWidth: 160, padding: '6px 10px', borderRadius: 9, border: '1px solid var(--border)', fontSize: 13, color: 'var(--ink)', background: 'var(--card,#fff)', fontFamily: 'inherit' }} />
                  <button type="button" style={{ ...chip, borderColor: ACCENT, color: ACCENT }} disabled={tplBusy} onClick={saveNew}>{tplBusy ? 'Saving…' : 'Save'}</button>
                  <button type="button" style={chip} disabled={tplBusy} onClick={() => setNaming(null)}>Cancel</button>
                </>}
              </div>
              {tplNote && <p role={tplNote.ok ? 'status' : 'alert'} style={{ margin: '6px 0 0', fontSize: 12, color: tplNote.ok ? '#15803d' : '#b91c1c' }}>{tplNote.text}</p>}
              {tooLongToText ? (
                <p style={{ margin: '8px 0 0', fontSize: 12, color: '#b45309' }}>
                  {n(text.length)} / {n(MAX_TEXT)} characters. That’s longer than one text can carry ({n(SMS_MAX_CHARS)}), so customers with an email get it by email, and anyone with only a mobile can’t be reached.
                </p>
              ) : (
                <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--slate)' }}>
                  {n(text.length)} / {n(MAX_TEXT)} characters · about {sms.segments} SMS part{sms.segments === 1 ? '' : 's'} per text{sms.encoding === 'UCS-2' ? ' (it has a character only some phones show, so parts are shorter)' : ''}. Names and numbers change the length a little.
                </p>
              )}
            </div>
            <div>
              <span style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: 'var(--ink)', marginBottom: 6 }}>Send by</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="radiogroup" aria-label="Send by">
                {([['auto', 'Best for each customer'], ['sms', 'Text where possible'], ['email', 'Email where possible']] as const).map(([v, label]) => (
                  <button key={v} type="button" role="radio" aria-checked={channel === v} onClick={() => setChannel(v)}
                    style={{ ...chip, padding: '6px 12px', ...(channel === v ? { borderColor: ACCENT, color: ACCENT, background: 'var(--peach, #fff5f2)' } : {}) }}>{label}</button>
                ))}
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--slate)' }}>
                {channel === 'auto' ? 'As your order messages go: the way they last contacted you, else email for someone who never has.' : channel === 'sms' ? 'A text to everyone who can be texted; email for the rest.' : 'An email to everyone with an address; a text for the rest.'} Anyone who replied STOP isn’t texted, and texts wait for 9am–8pm.
              </p>
            </div>
            {orderIds.length > MAX_ORDERS && (
              <p role="alert" style={{ margin: 0, fontSize: 13, color: '#b91c1c' }}>Up to {MAX_ORDERS} orders at a time. Select fewer and send in a few goes.</p>
            )}
            <p style={{ margin: 0, fontSize: 12, color: 'var(--slate)', padding: '8px 10px', borderRadius: 10, background: 'var(--bg-soft, #f8fafc)' }}>
              For updates about these orders. Promotions belong in a Campaign, which only goes to customers who agreed to marketing.
            </p>
          </>}

          {step === 'review' && preview && <>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {tile(preview.counts.customers, `customer${preview.counts.customers === 1 ? '' : 's'}`)}
              {tile(preview.counts.sms, 'by text')}
              {tile(preview.counts.email, 'by email')}
              {tile(preview.counts.skipped, 'can’t be reached', preview.counts.skipped ? '#b45309' : 'var(--ink)')}
            </div>
            {preview.counts.sms > 0 && <p style={{ margin: 0, fontSize: 12.5, color: 'var(--slate)' }}>{preview.segments} SMS part{preview.segments === 1 ? '' : 's'} in all, billed like your other texts.</p>}
            {(() => {
              // What someone who'll get it reads (not a customer it can't reach).
              const sample = preview.recipients.find(r => r.channel !== 'none') || preview.recipients[0]
              return sample && (
                <div>
                  <span style={{ display: 'block', fontSize: 12.5, fontWeight: 700, color: 'var(--ink)', marginBottom: 6 }}>{sample.name} reads</span>
                  <div style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--bg-soft, #f1f5f9)', fontSize: 14, lineHeight: 1.45, color: 'var(--ink)', whiteSpace: 'pre-wrap' }}>{sample.text}</div>
                </div>
              )
            })()}
            <div>
              <button type="button" onClick={() => setShowList(v => !v)} aria-expanded={showList} style={{ border: 'none', background: 'transparent', padding: 0, fontSize: 13, fontWeight: 700, color: ACCENT, cursor: 'pointer' }}>
                {showList ? 'Hide' : 'Show'} everyone ({preview.recipients.length})
              </button>
              {showList && (
                <div style={{ marginTop: 8, maxHeight: 260, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 12 }}>
                  {preview.recipients.map(r => (
                    <div key={r.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '8px 12px', borderTop: '1px solid var(--border)', fontSize: 13 }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</div>
                        <div style={{ fontSize: 12, color: 'var(--slate)' }}>{r.orderNumbers.map(n => `#${String(n).replace(/^#/, '')}`).join(', ')}{r.channel === 'none' && r.reason ? ` · ${r.reason}` : ''}</div>
                      </div>
                      <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 700, color: r.channel === 'none' ? '#b45309' : 'var(--slate)' }}>{r.channel === 'sms' ? 'Text' : r.channel === 'email' ? 'Email' : 'Not sent'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>}

          {(step === 'sending' || step === 'done') && <>
            {step === 'sending' && preview && (
              <div aria-live="polite">
                <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--ink)', marginBottom: 8 }}>Sending… {done} of {total} customer{total === 1 ? '' : 's'}</div>
                <div style={{ height: 8, borderRadius: 99, background: 'var(--border)', overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${Math.round(100 * done / Math.max(1, total))}%`, background: ACCENT, transition: 'width .2s' }} />
                </div>
              </div>
            )}
            {step === 'done' && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} aria-live="polite">
                {tile(count(['sent', 'already']), 'sent', '#15803d')}
                {tile(count('held'), 'held until 9am')}
                {tile(count('failed'), 'not sent', count('failed') ? '#b91c1c' : 'var(--ink)')}
                {tile(count('skipped'), 'can’t be reached', count('skipped') ? '#b45309' : 'var(--ink)')}
              </div>
            )}
            {results.some(r => r.status === 'failed' || r.status === 'skipped' || r.status === 'held') && (
              <div style={{ maxHeight: 240, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 12 }}>
                {results.filter(r => r.status !== 'sent' && r.status !== 'already').map(r => (
                  <div key={r.key} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '8px 12px', borderTop: '1px solid var(--border)', fontSize: 13 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 700, color: 'var(--ink)' }}>{r.name} <span style={{ fontWeight: 500, color: 'var(--slate)' }}>{r.orderNumbers.map(n => `#${String(n).replace(/^#/, '')}`).join(', ')}</span></div>
                      {r.error && <div style={{ fontSize: 12, color: 'var(--slate)' }}>{r.error}</div>}
                    </div>
                    <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 700, color: r.status === 'failed' ? '#b91c1c' : r.status === 'held' ? 'var(--slate)' : '#b45309' }}>{r.status === 'held' ? 'Held until 9am' : r.status === 'failed' ? 'Not sent' : 'Can’t be reached'}</span>
                  </div>
                ))}
              </div>
            )}
            {step === 'done' && count(['sent', 'already']) > 0 && (() => {
              // Only what went: a held or failed text isn't "texted".
              const by = (h: string) => results.filter(r => (r.status === 'sent' || r.status === 'already') && howSent(r) === h).length
              const parts = [['Texted', by('Texted')], ['emailed', by('Emailed')], ['shown in the website chat', by('In website chat')], ['already sent before', by('Already sent')]]
                .filter(([, n]) => (n as number) > 0).map(([l, n]) => `${l} ${n}`)
              const said = parts.join(', ')
              return <p style={{ margin: 0, fontSize: 12.5, color: 'var(--slate)' }}>{said ? `${said.charAt(0).toUpperCase()}${said.slice(1)}. ` : ''}Each message is in that customer’s conversation, and noted on their order.</p>
            })()}
          </>}

          {error && <p role="alert" style={{ margin: 0, fontSize: 13, color: '#b91c1c' }}>{error}</p>}
        </div>

        <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          {step === 'compose' && <>
            <button type="button" style={btn()} onClick={onClose}>Cancel</button>
            <button type="button" style={{ ...btn(true), opacity: busy || !text.trim() || orderIds.length > MAX_ORDERS ? 0.6 : 1 }} disabled={busy || !text.trim() || orderIds.length > MAX_ORDERS} onClick={review}>{busy ? 'Checking…' : 'Review'}</button>
          </>}
          {step === 'review' && preview && <>
            <button type="button" style={btn()} onClick={() => setStep('compose')}>Back</button>
            {(() => {
              const n = preview.recipients.filter(r => r.channel !== 'none').length
              return <button type="button" style={{ ...btn(true), opacity: n ? 1 : 0.6 }} disabled={!n} onClick={() => send()}>Send to {n} customer{n === 1 ? '' : 's'}</button>
            })()}
          </>}
          {step === 'done' && <>
            {failed.length > 0 && preview && <button type="button" style={btn()} onClick={() => send(preview.recipients.filter(r => failed.some(f => f.key === r.key)))}>Try the {failed.length} again</button>}
            <button type="button" style={btn(true)} onClick={onClose}>Done</button>
          </>}
        </div>
      </div>
    </div>
  )
}
