'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { AdminPage, Panel, Toggle } from '@/components/ui/AdminKit'
import DateTimeField from '@/components/ui/DateTimeField'
import RichTextEditor from '@/components/RichTextEditor'
import { confirmDialog } from '@/components/ConfirmDialog'
import { api, useJobsCompany, Dialog, fmtAgo, useToast, Toast, SetupNote, Icon, JB_CSS } from '@/components/jobs/shared'
import { SendDialog } from '@/components/jobs/editor'
import AgreementDoc, { SignatureMark } from '@/components/agreements/AgreementDoc'
import SignaturePad from '@/components/agreements/SignaturePad'
import { AgreementTag, AGX_CSS } from '@/components/agreements/shared'
import { KNOWN_LABEL, MAX_CHECKS, blanksOf, dayText, finalDoc, isEmptyDoc, unfilled, whenText, type Signature } from '@/lib/agreements/core'

// One agreement. A draft is written here and saves itself; once it's sent the
// wording is frozen and this page shows what they were sent, whether they've
// opened it, and the signature when it comes.

type Contact = { id: string; name: string | null; phone: string | null; email: string | null }

export default function AgreementPage() {
  const { id } = useParams() as { id: string }
  const router = useRouter()
  const { companyId, ready } = useJobsCompany()
  const [d, setD] = useState<any>(null)
  const [err, setErr] = useState('')
  const [setup, setSetup] = useState('')
  const [toast, setToast] = useToast()
  const [aiNote, setAiNote] = useState('')

  // What's being written.
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [checks, setChecks] = useState<string[]>([])
  const [fields, setFields] = useState<Record<string, string>>({})
  const [contact, setContact] = useState<Contact | null>(null)
  const [who, setWho] = useState({ name: '', phone: '', email: '' })
  const [expiresOn, setExpiresOn] = useState('')
  const [adminsOnly, setAdminsOnly] = useState(false)
  const [editorKey, setEditorKey] = useState(0)
  const [saveState, setSaveState] = useState<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle')
  const hydrated = useRef(false), timer = useRef<any>(null), edits = useRef(0)

  const [dialog, setDialog] = useState<null | 'send' | 'preview' | 'mysign' | 'template'>(null)
  const [menu, setMenu] = useState(false)
  const [busy, setBusy] = useState(false)

  const hydrate = (r: any) => {
    const a = r.agreement
    hydrated.current = false
    setTitle(a.title === 'Untitled agreement' ? '' : a.title); setBody(a.body || ''); setChecks(a.checks || []); setFields(a.fields || {})
    setContact(r.contact || null); setWho({ name: a.signer_name || '', phone: a.signer_phone || '', email: a.signer_email || '' })
    setExpiresOn(a.expires_on ? String(a.expires_on).slice(0, 10) : ''); setAdminsOnly(!!a.admins_only)
    setEditorKey(k => k + 1); setSaveState('idle')
  }
  const load = useCallback(async () => {
    if (!companyId) return
    try { const r = await api(`/api/agreements/${id}?companyId=${companyId}`); hydrate(r); setD(r); setErr('') }
    catch (e: any) { if (/COLVY_V449/.test(e.message)) setSetup(e.message); else setErr(e.message) }
  }, [companyId, id])
  useEffect(() => { if (ready) load() }, [ready, load])
  useEffect(() => { try { const k = `agreement-note:${id}`, n = sessionStorage.getItem(k); if (n) { setAiNote(n); sessionStorage.removeItem(k) } } catch {} }, [id])

  const a = d?.agreement, draft = a?.status === 'draft'
  const known = useMemo(() => ({ ...(d?.known || {}), signer: who.name || contact?.name || '' }), [d, who.name, contact])
  const doc = useMemo(() => ({ title, body, checks: checks.map(c => c.trim()).filter(Boolean) }), [title, body, checks])
  const blanks = useMemo(() => blanksOf(doc, fields, known), [doc, fields, known])
  const final = useMemo(() => finalDoc({ ...doc, title: title || 'Untitled agreement' }, fields, known), [doc, title, fields, known])
  const toFill = blanks.filter(b => !b.auto || (!b.value && b.auto !== 'signer') || (b.auto !== 'signer' && fields[b.key]))
  const auto = blanks.filter(b => b.auto && b.value && !fields[b.key])

  // ── Saving ──
  const latest = useRef<any>(null)
  latest.current = {
    companyId, title, body, checks, fields, expiresOn: expiresOn || null, adminsOnly,
    contactId: contact?.id || null, signerName: who.name, signerPhone: who.phone, signerEmail: who.email,
  }
  const save = useCallback(async (quiet?: boolean) => {
    clearTimeout(timer.current)
    const n = edits.current
    setSaveState('saving')
    try {
      const r = await api(`/api/agreements/${id}`, { method: 'PATCH', json: latest.current })
      setD((x: any) => ({ ...x, agreement: r.agreement }))
      // Typed more while that was on its way: the next save takes it.
      setSaveState(edits.current === n ? 'saved' : 'dirty')
      if (r.unsigned) setToast('You changed the wording, so your own signature was taken off. Sign it again when it’s ready.')
      return true
    } catch (e: any) {
      setSaveState('error')
      if (e.status === 409) { setToast(e.message); load() } else if (!quiet) setToast(e.message)
      return false
    }
  }, [id, load, setToast])
  useEffect(() => {
    if (!hydrated.current) { hydrated.current = true; return }
    if (!draft) return
    edits.current++
    setSaveState('dirty'); clearTimeout(timer.current)
    timer.current = setTimeout(() => save(true), 1000)
    return () => clearTimeout(timer.current)
  }, [title, body, checks, fields, expiresOn, adminsOnly, contact, who]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (saveState !== 'dirty' && saveState !== 'saving') return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [saveState])

  // ── Doing things ──
  const act = async (action: string, extra: any = {}) => {
    setBusy(true); setMenu(false)
    try { return await api(`/api/agreements/${id}/action`, { method: 'POST', json: { companyId, action, ...extra } }) }
    catch (e: any) { setToast(e.message); if (e.status === 409) load(); return null }
    finally { setBusy(false) }
  }
  /** Saved, written, and any blank left on purpose. */
  const readyToSend = async () => {
    if (!draft) return true
    if (isEmptyDoc(body)) { setToast('Write the agreement first.'); return false }
    if (!(await save())) return false
    const left = unfilled(final)
    return !left.length || confirmDialog({ title: left.length === 1 ? 'One blank isn’t filled in' : `${left.length} blanks aren’t filled in`, message: `They’ll see ${left.slice(0, 5).map(l => `[${l}]`).join(', ')}${left.length > 5 ? ' and more' : ''} in the agreement.`, confirmLabel: 'Send it anyway', cancelLabel: 'Go back' })
  }
  const send = async () => { if (await readyToSend()) setDialog('send') }
  const signHere = async () => {
    setMenu(false)
    let url = d.url
    if (draft) {
      if (!(await readyToSend())) return
      if (!(await confirmDialog({ title: 'Sign on this screen?', message: 'The signing page opens here, so you can hand them this device. The wording is locked once it opens.', confirmLabel: 'Open it' }))) return
      try { url = (await api(`/api/agreements/${id}/send`, { method: 'POST', json: { companyId, channel: 'link', allowBlanks: true } })).url } catch (e: any) { setToast(e.message); return }
    }
    if (url) window.location.href = url
  }
  const reopen = async () => {
    if (a.status === 'sent' && !(await confirmDialog({ title: 'Take it back to change it?', message: 'They can’t sign it until you send it again. Their link stays the same.', confirmLabel: 'Change it' }))) return
    if (await act('reopen')) load()
  }
  const cancel = async () => {
    if (!(await confirmDialog({ title: 'Cancel this agreement?', message: 'Their link will say it was cancelled, and it can’t be signed.', confirmLabel: 'Cancel it', cancelLabel: 'Keep it', tone: 'danger' }))) return
    if (await act('cancel')) { setToast('Cancelled'); load() }
  }
  const duplicate = async () => {
    if (draft && !(await save())) return
    const r = await act('duplicate'); if (r) router.push(`/admin/agreements/${r.agreement.id}`)
  }
  const remove = async () => {
    setMenu(false)
    const signed = a.status === 'signed'
    if (!(await confirmDialog({ title: signed ? 'Delete a signed agreement?' : 'Delete this agreement?', message: signed ? 'The signature and its record are gone for good, and their link stops working. Save a PDF first if you might need it.' : 'This can’t be undone.', confirmLabel: 'Delete', tone: 'danger' }))) return
    try { clearTimeout(timer.current); await api(`/api/agreements/${id}?companyId=${companyId}${signed ? '&signed=1' : ''}`, { method: 'DELETE' }); router.push('/admin/agreements') } catch (e: any) { setToast(e.message) }
  }
  const copyLink = () => navigator.clipboard?.writeText(d.url).then(() => setToast('Link copied')).catch(() => setToast(d.url))

  const back = { href: '/admin/agreements', label: 'Agreements' }
  if (setup || err) return <AdminPage title="Agreement" back={back}>{setup ? <SetupNote text={setup} /> : <div className="ak-note bad" role="alert">{err}</div>}</AdminPage>
  if (!a) return <AdminPage title="Agreement" back={back} width="lg"><style>{JB_CSS}</style><div className="jb-two" aria-label="Loading"><div className="ak-panel" style={{ height: 480 }} /><div className="ak-panel" style={{ height: 260 }} /></div></AdminPage>

  const signer = { name: who.name || contact?.name || '', phone: who.phone || contact?.phone || '', email: who.email || contact?.email || '' }
  const signerLabel = signer.name || signer.email || signer.phone
  const bs = a.business_signature, sent = a.sent_doc
  const byBusiness = bs ? { name: bs.name, role: bs.role, at: bs.at, signature: bs } : null
  const theirs = d.url ? `${d.url}?preview=1` : ''

  return (
    <AdminPage width="lg" back={back}
      title={<span className="agp-h">{draft ? (title ? final.title : 'New agreement') : (sent?.title || final.title)}<AgreementTag status={a.status} expired={d.expired} /></span>}
      sub={draft ? undefined : `For ${a.sent_doc?.signer || signerLabel || 'whoever has the link'}`}
      actions={<>
        {draft && <span className={`agp-save ${saveState}`} aria-live="polite">{saveState === 'saving' || saveState === 'dirty' ? 'Saving…' : saveState === 'saved' ? 'Saved' : saveState === 'error' ? 'Not saved' : ''}</span>}
        <div style={{ position: 'relative' }}>
          <button type="button" className="ak-btn" onClick={() => setMenu(m => !m)} aria-haspopup="menu" aria-expanded={menu} aria-label="More">{Icon.dots}</button>
          {menu && <>
            <div style={{ position: 'fixed', inset: 0, zIndex: 55 }} onClick={() => setMenu(false)} />
            <div className="jb-menu" role="menu" style={{ right: 0, top: 46, width: 250 }}>
              {(draft || (a.status === 'sent' && !d.expired)) && <button type="button" role="menuitem" onClick={signHere}>{Icon.pen}Sign on this screen</button>}
              <button type="button" role="menuitem" onClick={() => { setMenu(false); setDialog('template') }}>{Icon.doc}Save as a template</button>
              <button type="button" role="menuitem" onClick={duplicate}>{Icon.plus}Make a copy</button>
              {a.status === 'sent' && <button type="button" role="menuitem" className="danger" onClick={cancel}>{Icon.x}Cancel it</button>}
              {a.status !== 'sent' && (a.status !== 'signed' || d.manager) && <button type="button" role="menuitem" className="danger" onClick={remove}>{Icon.trash}Delete</button>}
            </div>
          </>}
        </div>
        {draft && <button type="button" className="ak-btn" onClick={() => setDialog('preview')}>Preview</button>}
        {draft && <button type="button" className="ak-btn go" onClick={send} disabled={busy}>{Icon.send}Send to sign</button>}
        {a.status === 'sent' && <button type="button" className="ak-btn" onClick={reopen} disabled={busy}>{Icon.pen}Change it</button>}
        {a.status === 'sent' && <button type="button" className="ak-btn" onClick={copyLink}>{Icon.link}Copy link</button>}
        {a.status === 'sent' && !d.expired && <button type="button" className="ak-btn go" onClick={() => setDialog('send')}>{Icon.send}Send again</button>}
        {(a.status === 'declined' || a.status === 'cancelled') && <button type="button" className="ak-btn go" onClick={reopen} disabled={busy}>{Icon.pen}Change and send again</button>}
        {a.status === 'signed' && <a className="ak-btn go" style={{ textDecoration: 'none' }} href={theirs} target="_blank" rel="noreferrer">{Icon.ext}Print or save as PDF</a>}
      </>}>
      <style>{JB_CSS + AGX_CSS + CSS}</style>

      {aiNote && draft && <div className="ak-note info"><span><b>Colvy AI wrote this draft. Read it through before you send it.</b> {aiNote}</span></div>}
      {a.status === 'sent' && <div className={`ak-note ${d.expired ? 'warn' : 'info'}`}><span>{d.expired
        ? <><b>The “sign by” date has passed.</b> It was open until {dayText(String(a.expires_on).slice(0, 10))}. Press “Change it” to pick a new date and send it again.</>
        : <><b>Waiting for their signature.</b> Sent {fmtAgo(a.sent_at)}. {a.viewed_at ? `They opened it ${fmtAgo(a.viewed_at)}.` : 'They haven’t opened it yet.'} You’ll get an alert when they sign.</>}</span></div>}
      {a.status === 'signed' && <div className="ak-note good"><span><b>Signed by {a.signed_name}</b> on {whenText(a.signed_at, d.timezone)}.{a.copy_email ? ` A copy went to ${a.copy_email}.` : ''}</span></div>}
      {a.status === 'declined' && <div className="ak-note bad"><span><b>They didn’t agree</b> {fmtAgo(a.declined_at)}{a.declined_reason ? <>: “{a.declined_reason}”</> : '. They didn’t say why.'}</span></div>}
      {a.status === 'cancelled' && <div className="ak-note"><span><b>Cancelled.</b> It can’t be signed.</span></div>}

      <div className="jb-two">
        <div style={{ minWidth: 0 }}>
          {!draft ? (sent
            ? <AgreementDoc business={{ ...d.business, ...sent.business }} doc={sent} signer={sent.signer} sentAt={a.sent_at} expiresOn={a.expires_on} timezone={d.timezone}
                byBusiness={byBusiness} bySigner={a.status === 'signed' ? { name: a.signed_name, at: a.signed_at, signature: a.signature } : null} />
            : null
          ) : <>
            <Panel>
              <label className="ak-label" htmlFor="ag-title">Title</label>
              <input id="ag-title" className="ak-field agp-title" value={title} onChange={e => setTitle(e.target.value)} maxLength={160} placeholder="What is this agreement?" />
              <span className="ak-label" style={{ marginTop: 18 }}>Wording</span>
              <div className="agp-ed">
                <RichTextEditor key={editorKey} value={body} onEditing={() => setSaveState('dirty')}
                  onChange={html => { if (html !== body) setBody(html); else if (saveState === 'dirty') save(true) }} big bordered={false} minHeight={380} maxHeight="none"
                  placeholder="Write it here, or paste it from Word, Google Docs or an email…" />
              </div>
              <p className="ak-hint">Put anything that changes each time in square brackets, like [Price] or [Address]. You fill them in on this page.</p>
            </Panel>
            <Panel title="Points they tick one by one" sub="For the parts you want to be sure they’ve noticed. They can’t sign until each one is ticked.">
              <div className="agp-checks">
                {checks.map((c, i) => (
                  <div key={i}>
                    <input className="ak-field" value={c} onChange={e => setChecks(x => x.map((v, n) => (n === i ? e.target.value : v)))} maxLength={400} aria-label={`Point ${i + 1}`} placeholder="I understand that…" />
                    <button type="button" className="ak-icon-btn danger" onClick={() => setChecks(x => x.filter((_, n) => n !== i))} aria-label={`Remove point ${i + 1}`}>{Icon.x}</button>
                  </div>
                ))}
                {checks.length < MAX_CHECKS && <button type="button" className="ak-btn sm ghost" onClick={() => setChecks(x => [...x, ''])}>{Icon.plus}Add a point</button>}
              </div>
            </Panel>
          </>}
        </div>

        <div className="jb-side">
          {draft ? <>
            <Panel title="Who’s signing">
              <WhoPicker companyId={companyId} contact={contact && { ...contact, phone: signer.phone, email: signer.email }} who={who} onContact={c => { setContact(c); setWho({ name: '', phone: '', email: '' }) }} onWho={setWho} />
            </Panel>
            {blanks.length > 0 && (
              <Panel title="Fill in the blanks">
                <div className="agp-blanks">
                  {toFill.map(b => (
                    <div key={b.key}>
                      <label className="ak-label" htmlFor={`bl-${b.key}`}>{b.label}</label>
                      <input id={`bl-${b.key}`} className="ak-field" value={fields[b.key] || ''} onChange={e => setFields(f => { const n = { ...f }; if (e.target.value) n[b.key] = e.target.value; else delete n[b.key]; return n })} maxLength={400} />
                    </div>
                  ))}
                  {blanks.some(b => b.auto === 'signer' && !b.value) && <p className="ak-hint" style={{ margin: 0 }}>Their name goes in once you choose who’s signing.</p>}
                  {auto.length > 0 && <p className="ak-hint" style={{ margin: 0 }}>Filled in for you: {Array.from(new Set(auto.map(b => KNOWN_LABEL[b.auto!]))).join(', ')}.</p>}
                </div>
              </Panel>
            )}
            <Panel title="Options">
              <div className="agp-opts">
                <DateTimeField label="Sign by" mode="date" value={expiresOn} onChange={setExpiresOn} min={d.today} placeholder="No end date" />
                {d.manager && <div className="agp-sw"><span><b>Only owners and admins</b><small>Other staff can’t see it. Good for employment contracts.</small></span><Toggle on={adminsOnly} onChange={setAdminsOnly} label="Only owners and admins can see it" /></div>}
                <div className="agp-sw">
                  <span><b>Your signature</b><small>{bs ? `Signed as ${bs.name}` : 'Optional. Sign it for the business before you send it.'}</small></span>
                  {bs ? <button type="button" className="ak-btn sm ghost" onClick={async () => { if (await act('unsign_business')) setD((x: any) => ({ ...x, agreement: { ...x.agreement, business_signature: null } })) }} disabled={busy}>Remove</button>
                    : <button type="button" className="ak-btn sm ghost" onClick={async () => { if (await save()) setDialog('mysign') }}>Sign</button>}
                </div>
                {bs && <div className="agp-mine"><SignatureMark signature={bs} label={`Signature of ${bs.name}`} /></div>}
              </div>
            </Panel>
          </> : (
            <Panel title="Details">
              <dl className="jb-kv agp-kv">
                <dt>For</dt><dd>{a.contact_id && contact ? <a href={`/admin/customers/profile?id=${a.contact_id}`}>{signerLabel}</a> : signerLabel || 'Whoever has the link'}</dd>
                {signer.phone && <><dt>Mobile</dt><dd>{signer.phone}</dd></>}
                {signer.email && <><dt>Email</dt><dd>{signer.email}</dd></>}
                {a.expires_on && <><dt>Sign by</dt><dd>{dayText(String(a.expires_on).slice(0, 10))}</dd></>}
                {a.admins_only && <><dt>Seen by</dt><dd>Owners and admins only</dd></>}
                {a.signed_ip && <><dt>Signed from</dt><dd>{a.signed_ip}</dd></>}
              </dl>
              {a.status !== 'cancelled' && a.status !== 'signed' && theirs && <a className="ak-btn sm ghost" style={{ marginTop: 14, textDecoration: 'none' }} href={theirs} target="_blank" rel="noreferrer">{Icon.ext}See what they see</a>}
            </Panel>
          )}
          {d.events.length > 0 && <Panel title="History">
            <ol className="agp-hist">
              {(d.events as any[]).slice().reverse().map(e => <li key={e.id}><b>{e.summary}</b><small>{e.actor_type === 'signer' ? '' : e.actor_name ? `${e.actor_name} · ` : ''}{whenText(e.created_at, d.timezone)}</small></li>)}
            </ol>
          </Panel>}
        </div>
      </div>

      {dialog === 'preview' && (
        <Dialog title="What they’ll see" onClose={() => setDialog(null)} width={880}
          footer={<><button type="button" className="ak-btn ghost" onClick={() => setDialog(null)}>Keep editing</button><button type="button" className="ak-btn go" onClick={() => { setDialog(null); send() }}>{Icon.send}Send to sign</button></>}>
          <AgreementDoc business={d.business} doc={final} signer={signer.name} expiresOn={expiresOn} timezone={d.timezone} byBusiness={byBusiness} bySigner={null} />
        </Dialog>
      )}
      {dialog === 'send' && (
        <SendDialog endpoint={`/api/agreements/${id}/send`} companyId={companyId} title={draft ? 'Send it to sign' : 'Send it again'} noun="agreement" contact={signer} conversation={contact}
          noText={adminsOnly ? 'It can’t go by text because only owners and admins may see it, and texts show in the team’s Inbox.' : undefined} extra={{ allowBlanks: true }}
          onClose={() => { setDialog(null); if (!draft) load() }}
          onSent={r => { setDialog(null); setToast(r.warning || (r.channel === 'link' ? 'Link copied. Send it to them however you like.' : 'Sent')); load() }} />
      )}
      {dialog === 'mysign' && <MySignature name={d.me?.name || ''} onClose={() => setDialog(null)} onSave={async v => {
        const r = await act('sign_business', v)
        if (r) { setD((x: any) => ({ ...x, agreement: { ...x.agreement, business_signature: r.business_signature } })); setDialog(null) }
      }} busy={busy} />}
      {dialog === 'template' && <TemplateName first={draft ? title : a.title} onClose={() => setDialog(null)} busy={busy} onSave={async name => {
        if (draft && !(await save())) return
        const r = await act('save_template', { name }); if (r) { setDialog(null); setToast(`Saved. Next time, pick “${r.template.name}” when you make an agreement.`) }
      }} />}
      <Toast text={toast} />
    </AdminPage>
  )
}

/** Someone already in Contacts, or just a name and where to send it. */
function WhoPicker({ companyId, contact, who, onContact, onWho }: { companyId: string; contact: Contact | null; who: { name: string; phone: string; email: string }; onContact: (c: Contact | null) => void; onWho: (w: { name: string; phone: string; email: string }) => void }) {
  const [typed, setTyped] = useState(!contact && !!(who.name || who.phone || who.email))
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Contact[] | null>(null)
  useEffect(() => {
    const term = q.trim().replace(/[%,()"\\]/g, ' ').trim()
    if (term.length < 2) { setHits(null); return }
    let live = true
    const t = setTimeout(async () => {
      const { data } = await (supabase as any).from('contacts').select('id, name, phone, email').eq('company_id', companyId)
        .or(`name.ilike.%${term}%,phone.ilike.%${term}%,email.ilike.%${term}%`).limit(8)
      if (live) setHits(data || [])
    }, 220)
    return () => { live = false; clearTimeout(t) }
  }, [q, companyId])

  if (contact) return (
    <div className="agp-who">
      <span><b>{contact.name || contact.phone || contact.email}</b><small>{[contact.phone, contact.email].filter(Boolean).join(' · ')}</small></span>
      <button type="button" className="ak-btn sm ghost" onClick={() => { onContact(null); setQ(''); setTyped(false) }}>Change</button>
    </div>
  )
  if (typed) return (
    <div className="agp-blanks">
      {([['name', 'Name', 'text'], ['phone', 'Mobile', 'tel'], ['email', 'Email', 'email']] as const).map(([k, l, m]) => (
        <div key={k}><label className="ak-label" htmlFor={`wh-${k}`}>{l}</label><input id={`wh-${k}`} className="ak-field" value={who[k]} onChange={e => onWho({ ...who, [k]: e.target.value })} inputMode={m} maxLength={200} autoComplete="off" /></div>
      ))}
      <button type="button" className="ak-btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => { onWho({ name: '', phone: '', email: '' }); setTyped(false) }}>Find a customer instead</button>
    </div>
  )
  return (
    <div>
      <label className="agp-find">{Icon.search}<input className="ak-field" value={q} onChange={e => setQ(e.target.value)} placeholder="Name, mobile or email" aria-label="Find a customer" autoComplete="off" /></label>
      {hits && <div className="agp-hits">
        {hits.map(h => <button key={h.id} type="button" onClick={() => onContact(h)}><b>{h.name || h.phone || h.email}</b><small>{[h.phone, h.email].filter(Boolean).join(' · ')}</small></button>)}
        {!hits.length && <p className="ak-hint" style={{ margin: '4px 10px' }}>No customer matches that.</p>}
      </div>}
      <button type="button" className="ak-btn sm ghost" style={{ marginTop: 10 }} onClick={() => { setTyped(true); if (/[a-z]/i.test(q) && !q.includes('@')) onWho({ name: q.trim(), phone: '', email: '' }) }}>Someone else</button>
    </div>
  )
}

function MySignature({ name: first, busy, onClose, onSave }: { name: string; busy: boolean; onClose: () => void; onSave: (v: { name: string; role: string; signature: Signature }) => void }) {
  const [name, setName] = useState(first), [role, setRole] = useState('')
  const [signature, setSignature] = useState<Signature | null>(null)
  return (
    <Dialog title="Sign for the business" onClose={onClose} width={560} footer={<>
      <button type="button" className="ak-btn ghost" onClick={onClose}>Not now</button>
      <button type="button" className="ak-btn go" onClick={() => signature && onSave({ name, role, signature })} disabled={busy || !signature || name.trim().length < 2}>Add my signature</button>
    </>}>
      <div className="agp-two">
        <div><label className="ak-label" htmlFor="ms-name">Your name</label><input id="ms-name" className="ak-field" value={name} onChange={e => setName(e.target.value)} maxLength={120} /></div>
        <div><label className="ak-label" htmlFor="ms-role">Your role</label><input id="ms-role" className="ak-field" value={role} onChange={e => setRole(e.target.value)} maxLength={80} placeholder="Owner, manager…" /></div>
      </div>
      <SignaturePad name={name} onChange={setSignature} />
    </Dialog>
  )
}

function TemplateName({ first, busy, onClose, onSave }: { first: string; busy: boolean; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(first)
  return (
    <Dialog title="Save as a template" onClose={onClose} width={460} footer={<>
      <button type="button" className="ak-btn ghost" onClick={onClose}>Cancel</button>
      <button type="button" className="ak-btn go" onClick={() => onSave(name)} disabled={busy || name.trim().length < 2}>Save template</button>
    </>}>
      <div>
        <label className="ak-label" htmlFor="tp-name">Name it</label>
        <input id="tp-name" className="ak-field" value={name} onChange={e => setName(e.target.value)} maxLength={80} />
        <p className="ak-hint">It keeps the wording, the blanks and the points to tick. It doesn’t keep who it was for or what you filled in.</p>
      </div>
    </Dialog>
  )
}

const CSS = `
.agp-h{display:inline-flex;align-items:center;gap:12px;flex-wrap:wrap}
.agp-h .ak-tag{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;letter-spacing:0;font-size:12.5px;height:26px;padding:0 11px}
.ak-head h1{overflow-wrap:anywhere}
.agp-save{min-width:58px;font-size:13px;text-align:right;color:var(--mut)}
.agp-save:empty{display:none}
.agp-save.saved{color:#15803d}.agp-save.error{color:#b91c1c}
.ak .agp-title{height:50px;font-size:17px;font-weight:650}
.agp-ed{border-radius:18px;box-shadow:inset 0 0 0 1.5px var(--f2)}
.agp-ed .rte-content{padding:18px 20px!important}
.agp-ed .rte-content h2,.agp-ed .rte-content h3{margin:20px 0 6px;font-size:17px;font-weight:700}
.agp-ed .rte-content p{margin:0 0 10px}
.agp-ed .rte-content>:first-child{margin-top:0}
.agp-checks{display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.agp-checks>div{display:flex;align-items:center;gap:6px;width:100%}
.agp-blanks,.agp-opts{display:flex;flex-direction:column;gap:14px}
.agp-sw{display:flex;align-items:center;justify-content:space-between;gap:14px}
.agp-sw span{min-width:0}.agp-sw b{display:block;font-size:14px;font-weight:650}.agp-sw small{display:block;margin-top:2px;font-size:12.5px;line-height:1.45;color:var(--mut)}
.agp-mine{padding:8px 14px;border-radius:14px;background:#fff;box-shadow:inset 0 0 0 1px var(--line)}
.agp-mine .ag-mark{display:block;height:60px;max-width:100%}
.agp-mine .ag-typed{font-family:'Snell Roundhand','Segoe Script','Bradley Hand','Brush Script MT','Comic Sans MS',cursive;font-size:26px;color:#111}
.agp-who{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 12px 11px 14px;border-radius:16px;background:var(--f)}
.agp-who span{min-width:0}.agp-who b{display:block;font-size:14.5px;font-weight:650}.agp-who small{display:block;margin-top:1px;font-size:12.5px;color:var(--mut);overflow-wrap:anywhere}
.agp-find{position:relative;display:block;color:var(--soft)}
.agp-find svg{position:absolute;left:14px;top:14px;pointer-events:none}
.ak .agp-find .ak-field{padding-left:38px}
.agp-hits{margin-top:6px;padding:5px;border-radius:16px;box-shadow:inset 0 0 0 1px var(--line)}
.agp-hits button{display:block;width:100%;padding:9px 11px;border:none;border-radius:11px;background:none;font:inherit;text-align:left;color:var(--ink);cursor:pointer}
.agp-hits button:hover{background:var(--f)}
.agp-hits b{display:block;font-size:14px;font-weight:650}.agp-hits small{display:block;font-size:12.5px;color:var(--mut);overflow-wrap:anywhere}
.jb-kv.agp-kv{grid-template-columns:86px minmax(0,1fr)}
.agp-kv a{color:inherit;font-weight:650}
.agp-hist{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:13px}
.agp-hist li{position:relative;padding-left:18px}
.agp-hist li::before{content:'';position:absolute;left:1px;top:6px;width:7px;height:7px;border-radius:50%;background:var(--soft)}
.agp-hist li:first-child::before{background:var(--coral)}
.agp-hist b{display:block;font-size:13.5px;font-weight:600;line-height:1.4;overflow-wrap:anywhere}
.agp-hist small{display:block;margin-top:1px;font-size:12px;color:var(--mut)}
.agp-two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media(max-width:520px){.agp-two{grid-template-columns:1fr}}
@media(max-width:700px){.agp-save{order:9;min-width:0}.agp-ed .rte-content{padding:14px!important}}
`
