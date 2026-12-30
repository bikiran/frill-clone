'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AdminPage, Panel } from '@/components/ui/AdminKit'
import { api, useJobsCompany, fmtAgo, useToast, Toast, SetupNote, Icon, JB_CSS } from '@/components/jobs/shared'
import { AgreementTag, NewAgreementDialog, StartPicker, KindIcon, AGX_CSS } from '@/components/agreements/shared'

// Agreements: contracts, waivers and anything else someone needs to sign.
// Every one the team may see, newest change first.

const TABS = [['all', 'All'], ['sent', 'Waiting'], ['signed', 'Signed'], ['draft', 'Drafts'], ['closed', 'Closed']] as const
type Tab = (typeof TABS)[number][0]
const inTab = (a: any, t: Tab) => t === 'all' || (t === 'closed' ? a.status === 'declined' || a.status === 'cancelled' : a.status === t)

const latest = (a: any) =>
  a.status === 'signed' ? `Signed ${fmtAgo(a.signed_at)}`
  : a.status === 'declined' ? `Said no ${fmtAgo(a.declined_at)}`
  : a.status === 'sent' ? (a.viewed_at ? `Opened ${fmtAgo(a.viewed_at)}` : `Sent ${fmtAgo(a.sent_at)}, not opened yet`)
  : `Changed ${fmtAgo(a.updated_at)}`

export default function AgreementsPage() {
  const router = useRouter()
  const { companyId, ready } = useJobsCompany()
  const [d, setD] = useState<any>(null)
  const [err, setErr] = useState('')
  const [setup, setSetup] = useState('')
  const [tab, setTab] = useState<Tab>('all')
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [startErr, setStartErr] = useState('')
  const [toast, setToast] = useToast()

  const load = useCallback(async () => {
    if (!companyId) return
    try { setD(await api(`/api/agreements?companyId=${companyId}`)); setErr('') }
    catch (e: any) { if (/COLVY_V449/.test(e.message)) setSetup(e.message); else setErr(e.message) }
  }, [companyId])
  useEffect(() => { if (ready) load() }, [ready, load])
  // The menu search opens this page ready to start one.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('new') !== '1') return
    setAdding(true); window.history.replaceState(null, '', window.location.pathname)
  }, [])

  const all: any[] = d?.agreements || []
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return all.filter(a => inTab(a, tab) && words.every(w => `${a.title} ${a.signer?.name} ${a.signer?.email} ${a.signer?.phone} ${a.signed_name || ''}`.toLowerCase().includes(w)))
  }, [all, tab, q])
  const created = (id: string, note?: string) => {
    if (note) try { sessionStorage.setItem(`agreement-note:${id}`, note) } catch {}
    router.push(`/admin/agreements/${id}`)
  }
  const start = { companyId, templates: d?.templates || [], onCreated: created, onTemplatesChange: load }
  const count = (t: Tab) => all.filter(a => inTab(a, t)).length

  return (
    <AdminPage title="Agreements" sub="Contracts, waivers and anything else you need signed. Write it, send the link, and they sign on their phone."
      actions={all.length > 0 && <button type="button" className="ak-btn go" onClick={() => { setStartErr(''); setAdding(true) }}>{Icon.plus}New agreement</button>}>
      <style>{JB_CSS + AGX_CSS + CSS}</style>
      {setup && <SetupNote text={setup} />}
      {err && <div className="ak-note bad" role="alert">{err}</div>}
      {!d && !setup && !err && <div className="ak-panel" style={{ height: 340 }} aria-label="Loading" />}

      {d && !all.length && (
        <Panel title="Make your first one">
          {startErr && <div className="ak-note bad" role="alert">{startErr}</div>}
          <StartPicker {...start} onError={setStartErr} />
        </Panel>
      )}

      {all.length > 0 && <>
        <div className="agl-bar">
          <div className="ak-seg" role="tablist" aria-label="Show">
            {TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{k !== 'all' && count(k) > 0 && <span className="agl-n">{count(k)}</span>}</button>)}
          </div>
          <label className="agl-find">{Icon.search}<input className="ak-field" value={q} onChange={e => setQ(e.target.value)} placeholder="Find by name or title" aria-label="Find an agreement" /></label>
        </div>
        <Panel flush>
          <div className="ak-list agl-list">
            {shown.map(a => (
              <Link key={a.id} href={`/admin/agreements/${a.id}`} className="ak-row">
                <span className="agx-ic agl-ic"><DocIcon signed={a.status === 'signed'} /></span>
                <span className="ak-row-t">
                  <b><span>{a.title}</span>{a.admins_only && <i title="Only owners and admins see it">{KindIcon.lock}</i>}</b>
                  <small>{a.signed_name || a.signer?.name || a.signer?.email || a.signer?.phone || 'Nobody chosen yet'} · {latest(a)}</small>
                </span>
                <AgreementTag status={a.status} expired={a.expired} />
              </Link>
            ))}
            {!shown.length && <div className="ak-empty"><b>Nothing here</b>{q ? 'No agreement matches that.' : 'Agreements will show here as you go.'}</div>}
          </div>
        </Panel>
      </>}

      {adding && d && <NewAgreementDialog {...start} error={startErr} onError={setStartErr} onClose={() => setAdding(false)} />}
      <Toast text={toast} />
    </AdminPage>
  )
}

const DocIcon = ({ signed }: { signed: boolean }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" />
    {signed ? <path d="M9 14.5l2.2 2.2L15.5 12.5" /> : <path d="M9 12.5h6M9 16.5c1-1.3 1.8-1.3 2.3 0s1.4 1.3 3.7-.5" />}
  </svg>
)

const CSS = `
.agl-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.agl-n{min-width:20px;padding:1px 6px;border-radius:999px;background:var(--f2);font-size:11.5px;text-align:center;color:var(--ink)}
.agl-find{position:relative;flex:0 1 270px;min-width:200px;color:var(--soft)}
.agl-find svg{position:absolute;left:14px;top:14px;pointer-events:none}
.ak .agl-find .ak-field{padding-left:38px;border-radius:999px;background-color:var(--card,#fff)!important;box-shadow:0 0 0 1px rgba(0,0,0,.06)!important}
.agl-list{padding:8px}
.agl-list .ak-row{color:inherit;text-decoration:none;padding:11px 12px}
.agl-list .ak-row-t b{display:flex;align-items:center;gap:6px}
.agl-list .ak-row-t b span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.agl-list .ak-row-t b i{display:inline-flex;flex-shrink:0;color:var(--soft)}
.agl-list .ak-row+.ak-row{box-shadow:none}
.agl-ic{width:40px;height:40px;border-radius:13px}
@media(max-width:600px){.agl-find{flex:1 1 100%}.agl-list{padding:4px}.agl-list .ak-row{flex-wrap:wrap}.agl-list .ak-row-t{flex-basis:calc(100% - 60px)}.agl-list .ak-row-t b,.agl-list .ak-row-t small{white-space:normal}.agl-list .ak-tag{margin-left:52px}}
`
