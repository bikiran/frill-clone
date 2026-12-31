'use client'

// Pieces the two Agreements screens share: icons, status, the "new agreement"
// window and the styles that sit on AdminKit's ak-* pieces.

import { useState } from 'react'
import { api, Dialog } from '@/components/jobs/shared'
import { confirmDialog } from '@/components/ConfirmDialog'
import { STATUS_LABEL, STATUS_TONE, type AgreementStatus } from '@/lib/agreements/core'
import { STARTERS } from '@/lib/agreements/starters'

const svg = (d: React.ReactNode, size = 20) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>
/** One line icon for each kind of agreement. */
export const KindIcon: Record<string, React.ReactNode> = {
  blank: svg(<><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M12 12v5M9.5 14.5h5" /></>),
  onsite: svg(<><path d="M4 21V6.5L12 3l8 3.5V21" /><path d="M2.5 21h19M9.5 21v-5h5v5M8.5 9.5h2M13.5 9.5h2M8.5 12.8h2M13.5 12.8h2" /></>),
  service: svg(<><path d="M8 13l2.4 2.2a1.8 1.8 0 0 0 2.5-.1L18 10" /><path d="M2.5 7.5L7 5l5 2 5-2 4.5 2.5V15l-3 1.5M2.5 7.5V15l3 1.5 5 3.5a2 2 0 0 0 2.4-.1l5.6-3.9" /></>),
  waiver: svg(<><path d="M12 3l7.5 2.8v5.4c0 4.6-3.1 8.1-7.5 9.8-4.4-1.7-7.5-5.2-7.5-9.8V5.8z" /><path d="M12 8.5v4M12 15.8h.01" /></>),
  employment: svg(<><circle cx="12" cy="8" r="3.5" /><path d="M5 20.5a7 7 0 0 1 14 0" /><path d="M12 14v3" /></>),
  contractor: svg(<><path d="M4 15a8 8 0 0 1 16 0" /><path d="M2.5 15h19v2.5a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5z" /><path d="M9.5 7.5V12M14.5 7.5V12" /></>),
  nda: svg(<><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3M12 14.5v2" /></>),
  own: svg(<><path d="M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.5L5 21V4.5a1 1 0 0 1 1-1z" /></>),
  ai: svg(<><path d="M12 3.5l1.9 5.1L19 10.5l-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z" /><path d="M18.5 16l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" /></>),
  lock: svg(<><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>, 13),
}

export function AgreementTag({ status, expired }: { status: AgreementStatus; expired?: boolean }) {
  return <span className={`ak-tag ${expired ? 'red' : STATUS_TONE[status]}`}>{expired ? 'Ran out of time' : STATUS_LABEL[status]}</span>
}

export type Template = { id: string; name: string; title: string; body: string; checks: string[]; admins_only: boolean }

/** Pick what to start from: a few words for Colvy AI, a blank page, the business's own templates, or a general one. */
export function StartPicker({ companyId, templates, onCreated, onTemplatesChange, onError }: {
  companyId: string; templates: Template[]; onCreated: (id: string, note?: string) => void; onTemplatesChange: () => void; onError: (m: string) => void
}) {
  const [describe, setDescribe] = useState('')
  const [busy, setBusy] = useState('')
  const make = async (key: string, doc: { title: string; body: string; checks: string[]; adminsOnly?: boolean }, note?: string) => {
    setBusy(key)
    try { const r = await api('/api/agreements', { method: 'POST', json: { companyId, ...doc } }); onCreated(r.agreement.id, note) }
    catch (e: any) { onError(e.message); setBusy('') }
  }
  const write = async () => {
    setBusy('ai')
    try { const r = await api('/api/agreements/write', { method: 'POST', json: { companyId, describe } }); await make('ai', r, r.note) }
    catch (e: any) { onError(e.message); setBusy('') }
  }
  const forget = async (t: Template) => {
    if (!(await confirmDialog({ title: `Delete the template “${t.name}”?`, message: 'Agreements already made from it stay as they are.', confirmLabel: 'Delete', tone: 'danger' }))) return
    try { await api(`/api/agreements/templates?companyId=${companyId}&id=${t.id}`, { method: 'DELETE' }); onTemplatesChange() } catch (e: any) { onError(e.message) }
  }
  const card = (key: string, icon: React.ReactNode, name: string, about: string, onClick: () => void, priv?: boolean) => (
    <button key={key} type="button" className="agx-card" onClick={onClick} disabled={!!busy} aria-busy={busy === key}>
      <span className="agx-ic">{icon}</span>
      <span className="agx-card-t"><b>{name}{priv && <i title="Only owners and admins see it">{KindIcon.lock}</i>}</b><small>{busy === key ? 'Opening…' : about}</small></span>
    </button>
  )
  return (
    <div className="agx-start">
      <div className="agx-ai">
        <label htmlFor="agx-describe"><span className="agx-ic">{KindIcon.ai}</span><span><b>Describe it and Colvy AI writes it</b><small>You read and change it before anything is sent.</small></span></label>
        <textarea id="agx-describe" className="ak-field" rows={3} value={describe} onChange={e => setDescribe(e.target.value)} maxLength={4000} disabled={!!busy}
          placeholder="What’s it for, and what do they need to agree to? For example: we’re installing something heavy upstairs. They confirm the building allows it, and moving it later costs extra." />
        <button type="button" className="ak-btn dark" onClick={write} disabled={!!busy || describe.trim().length < 8}>{busy === 'ai' ? 'Writing it…' : 'Write it for me'}</button>
      </div>
      {templates.length > 0 && <>
        <h3>Your templates</h3>
        <div className="agx-cards">
          {templates.map(t => (
            <div key={t.id} className="agx-own">
              {card(t.id, KindIcon.own, t.name, t.title, () => make(t.id, { title: t.title, body: t.body, checks: t.checks, adminsOnly: t.admins_only }), t.admins_only)}
              <button type="button" className="ak-icon-btn danger" onClick={() => forget(t)} aria-label={`Delete template ${t.name}`} disabled={!!busy}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </div>
          ))}
        </div>
      </>}
      <h3>Or start from one of these</h3>
      <div className="agx-cards">
        {card('blank', KindIcon.blank, 'Blank page', 'Write or paste your own wording.', () => make('blank', { title: 'Untitled agreement', body: '', checks: [] }))}
        {STARTERS.map(s => card(s.key, KindIcon[s.key], s.name, s.about, () => make(s.key, { title: s.title, body: s.body, checks: s.checks, adminsOnly: s.adminsOnly }), s.adminsOnly))}
      </div>
      <p className="ak-hint">These are general starting points, not legal advice. Have a lawyer check anything important before you rely on it.</p>
    </div>
  )
}

export function NewAgreementDialog(p: React.ComponentProps<typeof StartPicker> & { onClose: () => void; error?: string }) {
  const { onClose, error, ...rest } = p
  return (
    <Dialog title="New agreement" onClose={onClose} width={720}>
      {error && <div className="ak-note bad" role="alert" style={{ margin: 0 }}>{error}</div>}
      <StartPicker {...rest} />
    </Dialog>
  )
}

export const AGX_CSS = `
.agx-start{display:flex;flex-direction:column;gap:12px}
.agx-start h3{margin:8px 0 -2px;font-size:13px;font-weight:650;color:var(--mut)}
.agx-ic{width:42px;height:42px;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;border-radius:14px;background:color-mix(in srgb,var(--coral) 13%,transparent);color:var(--coral)}
.agx-ai{display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:20px;background:var(--f)}
.agx-ai label{display:flex;align-items:center;gap:12px}
.agx-ai label b{display:block;font-size:15px;font-weight:650;color:var(--ink)}
.agx-ai label small{display:block;margin-top:1px;font-size:13px;color:var(--mut)}
.agx-ai .ak-field{background-color:var(--card,#fff)!important}
.agx-ai .ak-btn{align-self:flex-start}
.agx-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,270px),1fr));gap:10px}
.agx-card{display:flex;align-items:center;gap:12px;width:100%;min-width:0;padding:13px;border:none;border-radius:18px;background:var(--card,#fff);box-shadow:inset 0 0 0 1px var(--line);font:inherit;text-align:left;color:var(--ink);cursor:pointer;transition:background .15s,transform .12s}
.agx-card:hover{background:var(--f)}
.agx-card:active{transform:scale(.985)}
.agx-card:disabled{cursor:default;opacity:.55}.agx-card[aria-busy=true]{opacity:1;background:var(--f)}
.agx-card-t{min-width:0}
.agx-card b{display:flex;align-items:center;gap:6px;font-size:14.5px;font-weight:650;line-height:1.3}
.agx-card b i{display:inline-flex;color:var(--soft)}
.agx-card small{display:block;margin-top:2px;font-size:12.5px;line-height:1.4;color:var(--mut)}
.agx-own{position:relative;min-width:0}
.agx-own .agx-card{padding-right:46px}
.agx-own small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.agx-own .agx-card-t{overflow:hidden}
.agx-own .ak-icon-btn{position:absolute;right:8px;top:50%;margin-top:-17px}
`
