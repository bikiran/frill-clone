'use client'

// An agreement as it's read: the business, the wording, the points to agree to
// and the signatures. The signing page, the admin's preview and the signed
// record all use this, so what the team checks is what the customer sees.
// It's paper, so it stays white in dark mode and when printed.

import { brandOf, PAD_H, PAD_W, dayOf, dayText, strokePath, whenText, type FinalDoc, type Signature } from '@/lib/agreements/core'

export type SignedBy = { name: string; role?: string | null; at?: string | null; signature: Signature | null }

export function SignatureMark({ signature, label }: { signature: Signature; label: string }) {
  if (signature.kind === 'typed') return <span className="ag-typed">{signature.text}</span>
  return (
    <svg className="ag-mark" viewBox={`0 0 ${PAD_W} ${PAD_H}`} role="img" aria-label={label} preserveAspectRatio="xMinYMid meet">
      {signature.strokes.map((s, i) => <path key={i} d={strokePath(s)} fill="none" stroke="#111114" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />)}
    </svg>
  )
}

const Tick = ({ on }: { on: boolean }) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3.5" y="3.5" width="17" height="17" rx="5" />{on && <path d="M8 12.4l2.8 2.8L16.2 9.4" />}
  </svg>
)

function SignBlock({ heading, by, waiting, tz }: { heading: string; by: SignedBy | null; waiting?: string; tz: string }) {
  return (
    <div className="ag-sig">
      <span className="ag-sig-h">{heading}</span>
      <div className="ag-sig-l">{by?.signature ? <SignatureMark signature={by.signature} label={`Signature of ${by.name}`} /> : waiting ? <em>{waiting}</em> : null}</div>
      {by && <b>{by.name}{by.role ? `, ${by.role}` : ''}</b>}
      {by?.at && <small>{whenText(by.at, tz)}</small>}
    </div>
  )
}

export default function AgreementDoc({ business, doc, signer, sentAt, expiresOn, refCode, timezone, byBusiness, bySigner, showChecks = true, children }: {
  business: { name: string; logo_url?: string | null; accent_color?: string | null; abn?: string | null; address?: string | null; phone?: string | null; email?: string | null }
  doc: FinalDoc
  signer?: string | null
  sentAt?: string | null
  expiresOn?: string | null
  refCode?: string | null
  timezone: string
  byBusiness?: SignedBy | null
  /** Who signed it, or null while it's still waiting. */
  bySigner?: SignedBy | null
  /** Off while the signing page shows the points as boxes to tick. */
  showChecks?: boolean
  /** What goes under the wording (the signing form). */
  children?: React.ReactNode
}) {
  const facts = [signer && ['For', signer], sentAt && ['Sent', dayOf(sentAt, timezone)], !bySigner && expiresOn && ['Sign by', dayText(expiresOn)]].filter(Boolean) as [string, string][]
  const brand = brandOf(business.accent_color)
  return (
    <article className="ag-paper" style={{ ['--acc' as any]: brand.color, ['--acc-ink' as any]: brand.on }}>
      <style>{DOC_CSS}</style>
      <header className="ag-head">
        {business.logo_url ? <img src={business.logo_url} alt="" className="ag-logo" /> : <span className="ag-mono" aria-hidden>{String(business.name || '?').slice(0, 1).toUpperCase()}</span>}
        <div><b>{business.name}</b>{business.abn && <span>ABN {business.abn}</span>}</div>
      </header>
      <h1>{doc.title}</h1>
      {facts.length > 0 && <dl className="ag-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
      {/* Cleaned when it was saved (lib/agreements/core cleanBody → lib/safe-html). */}
      <div className="ag-body" dangerouslySetInnerHTML={{ __html: doc.html }} />
      {showChecks && doc.checks.length > 0 && (
        <ul className="ag-checks">{doc.checks.map((c, i) => <li key={i} className={bySigner ? 'on' : ''}><Tick on={!!bySigner} /><span>{c}</span></li>)}</ul>
      )}
      {(byBusiness || bySigner) && (
        <div className="ag-sigs">
          {byBusiness && <SignBlock heading={`For ${business.name}`} by={byBusiness} tz={timezone} />}
          {bySigner !== undefined && <SignBlock heading={signer && !bySigner ? signer : 'Signed by'} by={bySigner} waiting="Not signed yet" tz={timezone} />}
        </div>
      )}
      {children}
      <footer className="ag-foot">
        <span>{[business.name, business.phone, business.email, business.address].filter(Boolean).join(' · ')}</span>
        {refCode && <span>Reference {refCode}</span>}
      </footer>
    </article>
  )
}

const DOC_CSS = `
.ag-paper{box-sizing:border-box;max-width:780px;margin:0 auto;padding:36px 40px 26px;border-radius:24px;background:#fff;color:#18181b;box-shadow:0 0 0 1px rgba(0,0,0,.05),0 8px 30px rgba(16,24,40,.06);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;text-align:left}
.ag-paper *{box-sizing:border-box}
.ag-head{display:flex;align-items:center;gap:12px;min-width:0}
.ag-logo{width:48px;height:48px;border-radius:12px;object-fit:contain}
.ag-mono{width:48px;height:48px;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;border-radius:14px;background:var(--acc,#18181b);color:var(--acc-ink,#fff);font-size:20px;font-weight:750}
.ag-head b{display:block;font-size:16.5px;font-weight:700;color:#18181b}
.ag-head div span{display:block;margin-top:1px;font-size:12.5px;color:#71717a}
.ag-paper h1{margin:26px 0 0;font-family:var(--font-display),-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:clamp(25px,4.2vw,33px);font-weight:750;letter-spacing:-.035em;line-height:1.14;color:#18181b;overflow-wrap:anywhere}
.ag-facts{display:flex;flex-wrap:wrap;gap:8px 26px;margin:14px 0 0;padding-bottom:20px;border-bottom:1px solid #ececee}
.ag-facts dt{font-size:12px;color:#71717a}
.ag-facts dd{margin:1px 0 0;font-size:14px;font-weight:600}
.ag-body{margin-top:20px;font-size:15.5px;line-height:1.65;color:#27272a;overflow-wrap:anywhere}
.ag-body p{margin:0 0 12px}
.ag-body h2,.ag-body h3,.ag-body h4{margin:24px 0 7px;font-size:17px;font-weight:700;letter-spacing:-.015em;line-height:1.35;color:#18181b}
.ag-body h2{font-size:19px}
.ag-body h4{font-size:15.5px}
.ag-body ul,.ag-body ol{margin:0 0 12px;padding-left:22px}
.ag-body ul{list-style:disc}.ag-body ol{list-style:decimal}
.ag-body li{margin:0 0 5px}
.ag-body blockquote{margin:0 0 12px;padding:2px 0 2px 14px;border-left:3px solid #e4e4e7;color:#52525b}
.ag-body table{width:100%;margin:0 0 14px;border-collapse:collapse}
.ag-body td,.ag-body th{padding:8px 10px;border:1px solid #e4e4e7;vertical-align:top;text-align:left}
.ag-body a{color:inherit;text-decoration:underline}
.ag-body>:first-child{margin-top:0}
.ag-checks{list-style:none;margin:20px 0 0;padding:14px 16px;border-radius:16px;background:#f7f7f8;display:flex;flex-direction:column;gap:10px}
.ag-checks li{display:flex;align-items:flex-start;gap:10px;font-size:14.5px;line-height:1.5}
.ag-checks svg{flex-shrink:0;margin-top:1px;color:#a1a1aa}
.ag-checks li.on svg{color:#15803d}
.ag-sigs{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:22px 28px;margin-top:30px;break-inside:avoid}
.ag-sig{min-width:0}
.ag-sig-h{display:block;font-size:12.5px;color:#71717a}
.ag-sig-l{display:flex;align-items:flex-end;height:92px;margin:2px 0 9px;border-bottom:1.5px solid #18181b}
.ag-sig-l em{padding-bottom:10px;font-size:13.5px;color:#a1a1aa}
.ag-sig b{display:block;font-size:14.5px;font-weight:650;overflow-wrap:anywhere}
.ag-sig small{display:block;margin-top:2px;font-size:12.5px;color:#71717a}
.ag-mark{display:block;height:88px;max-width:100%;aspect-ratio:${PAD_W}/${PAD_H}}
.ag-typed{padding:0 2px 8px;font-family:'Snell Roundhand','Segoe Script','Bradley Hand','Brush Script MT','Comic Sans MS',cursive;font-size:32px;line-height:1.1;color:#111114;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ag-foot{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 20px;margin-top:30px;padding-top:16px;border-top:1px solid #ececee;font-size:12.5px;line-height:1.5;color:#71717a}
@media(max-width:600px){.ag-paper{padding:24px 20px 20px;border-radius:22px}}
@media print{.ag-paper{max-width:none;padding:0;border-radius:0;box-shadow:none}.ag-paper *{print-color-adjust:exact;-webkit-print-color-adjust:exact}.ag-body h2,.ag-body h3,.ag-body h4{break-after:avoid}}
`
