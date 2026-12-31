'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import AgreementDoc from '@/components/agreements/AgreementDoc'
import SignaturePad from '@/components/agreements/SignaturePad'
import { brandOf, dayText, type Signature } from '@/lib/agreements/core'

// Where someone reads and signs an agreement (/sign/<link>). What they sign is
// the wording frozen when it was sent; its fingerprint goes back with the
// signature, so a page left open can't sign something newer.
// ?preview=1 is the team having a look: it can't be signed from there.

export default function SignPage() {
  const { token } = useParams() as { token: string }
  const [d, setD] = useState<any>(null)
  const [err, setErr] = useState('')
  const [preview, setPreview] = useState(false)
  const [name, setName] = useState('')
  const [ticks, setTicks] = useState<boolean[]>([])
  const [signature, setSignature] = useState<Signature | null>(null)
  const [agree, setAgree] = useState(false)
  const [email, setEmail] = useState('')
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [formErr, setFormErr] = useState('')
  const [justDone, setJustDone] = useState(false)
  const top = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    try {
      const looking = new URLSearchParams(window.location.search).get('preview') === '1'
      setPreview(looking)
      const res = await fetch(`/api/sign/${encodeURIComponent(token)}${looking ? '?preview=1' : ''}`, { cache: 'no-store' })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) { setErr(j.error || 'This agreement couldn’t be loaded.'); return }
      setD(j); setErr('')
      setTicks((j.doc?.checks || []).map(() => false)); setAgree(false)
      setName(n => n || j.signer || '')
    } catch { setErr('This agreement couldn’t be loaded. Check your connection and try again.') }
  }, [token])
  useEffect(() => { load() }, [load])

  const post = async (body: any) => {
    setBusy(true); setFormErr('')
    try {
      const res = await fetch(`/api/sign/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (j.reload) await load()
        setFormErr(j.error || 'That didn’t work. Please try again.')
        return
      }
      setD(j); setJustDone(true); setDeclining(false)
      requestAnimationFrame(() => top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
    } catch { setFormErr('That didn’t work, and nothing was signed. Check your connection and try again.') } finally { setBusy(false) }
  }
  const sign = () => {
    if (ticks.some(t => !t)) { setFormErr('Please tick each point to say you agree to it.'); return }
    if (name.trim().length < 2) { setFormErr('Please type your full name.'); return }
    if (!signature) { setFormErr('Please add your signature in the box.'); return }
    if (!agree) { setFormErr('Please tick the box to say you’ve read this and agree to it.'); return }
    post({ action: 'sign', hash: d.hash, name, signature, checks: ticks, agree: true, email })
  }

  const brand = brandOf(d?.business?.accent_color)
  const vars = { ['--acc' as any]: brand.color, ['--acc-ink' as any]: brand.on }
  // A note about what's missing goes once they start fixing it.
  const fix = () => setFormErr('')

  const message = (h: string, p: string) => (
    <main className="sg" style={vars}><style>{CSS}</style>
      <div className="sg-msg"><h1>{h}</h1><p>{p}</p>{d?.business?.phone && <a className="sg-btn ghost" href={`tel:${d.business.phone}`}>Call {d.business.name}</a>}</div>
    </main>
  )
  if (err) return message('Agreement not available', err)
  if (!d) return <main className="sg"><style>{CSS}</style><div className="sg-load" aria-label="Loading"><i /><i /><i /><i /></div></main>
  const b = d.business
  if (d.status === 'updating') return message(`${b.name} is updating this agreement`, 'There’s nothing to sign right now. They’ll let you know when it’s ready, and this same link will open it.')
  if (d.status === 'cancelled') return message('This agreement was cancelled', `“${d.title}” no longer needs your signature. Contact ${b.name} if you weren’t expecting this.`)

  const open = d.status === 'sent' && !d.expired, bs = d.businessSignature
  return (
    <main className="sg" style={vars}>
      <style>{CSS}</style>
      <div ref={top} className="sg-notes">
        {preview && <div className="sg-note">This is a preview of what {d.signer || 'they'} will see. It can’t be signed from here.</div>}
        {d.status === 'signed' && (
          <div className="sg-note good" role="status">
            <b>{justDone ? 'Thanks, it’s signed.' : 'This agreement is signed.'}</b> {d.copyTo ? `A copy was emailed to ${d.copyTo}.` : 'Keep a copy: use “Print or save as PDF” below.'}
          </div>
        )}
        {d.status === 'declined' && <div className="sg-note" role="status"><b>{justDone ? 'Thanks for letting them know.' : 'You didn’t agree to this.'}</b> {b.name} can send you a new version.</div>}
        {d.expired && <div className="sg-note warn"><b>The time to sign this has passed.</b> It was open until {dayText(d.expiresOn)}. Ask {b.name} to send it again.</div>}
      </div>

      <AgreementDoc business={b} doc={d.doc} signer={d.signer} sentAt={d.sentAt} expiresOn={d.expiresOn} refCode={d.ref} timezone={d.timezone}
        showChecks={!open || preview}
        byBusiness={bs ? { name: bs.name, role: bs.role, at: bs.at, signature: bs } : null}
        bySigner={d.signed ? { name: d.signed.name, at: d.signed.at, signature: d.signed.signature } : undefined}>
        {open && !preview && !declining && (
          <section className="sg-form" aria-label="Sign this agreement">
            <h2>Sign it</h2>
            {d.doc.checks.map((c: string, i: number) => (
              <label key={i} className="sg-tick"><input type="checkbox" checked={!!ticks[i]} onChange={e => { const on = e.target.checked; setTicks(t => t.map((x, n) => (n === i ? on : x))); fix() }} /><span>{c}</span></label>
            ))}
            <label className="sg-l" htmlFor="sg-name">Your full name</label>
            <input id="sg-name" className="sg-in" value={name} onChange={e => { setName(e.target.value); fix() }} autoComplete="name" maxLength={120} />
            <span className="sg-l">Your signature</span>
            <SignaturePad name={name} onChange={s => { setSignature(s); fix() }} />
            {!d.copyTo && <>
              <label className="sg-l" htmlFor="sg-email">Email for your copy <span>(optional)</span></label>
              <input id="sg-email" className="sg-in" type="email" inputMode="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} maxLength={200} placeholder="name@example.com" />
            </>}
            <label className="sg-tick last"><input type="checkbox" checked={agree} onChange={e => { setAgree(e.target.checked); fix() }} /><span>I’ve read this agreement, I agree to it, and I’m happy to sign it electronically.</span></label>
            {formErr && <div className="sg-note bad" role="alert">{formErr}</div>}
            <div className="sg-btns">
              <button type="button" className="sg-btn go" onClick={sign} disabled={busy}>{busy ? 'Signing…' : 'Sign agreement'}</button>
              <button type="button" className="sg-btn ghost" onClick={() => { setDeclining(true); setFormErr('') }} disabled={busy}>I don’t agree</button>
            </div>
            <p className="sg-fine">{b.name} gets your name, signature, the time and your device’s internet address as the record.{d.copyTo ? ` Your copy goes to ${d.copyTo}.` : ''}</p>
          </section>
        )}
        {open && !preview && declining && (
          <section className="sg-form" aria-label="Say no to this agreement">
            <h2>You don’t agree?</h2>
            <label className="sg-l" htmlFor="sg-why" style={{ marginTop: 0 }}>What would you like changed? <span>(optional)</span></label>
            <textarea id="sg-why" className="sg-in" rows={3} value={reason} onChange={e => setReason(e.target.value)} maxLength={1000} />
            {formErr && <div className="sg-note bad" role="alert">{formErr}</div>}
            <div className="sg-btns">
              <button type="button" className="sg-btn go" onClick={() => post({ action: 'decline', reason })} disabled={busy}>{busy ? 'One moment…' : `Tell ${b.name}`}</button>
              <button type="button" className="sg-btn ghost" onClick={() => { setDeclining(false); setFormErr('') }} disabled={busy}>Go back</button>
            </div>
          </section>
        )}
        {!open && formErr && <div className="sg-note bad" role="alert" style={{ marginTop: 18 }}>{formErr}</div>}
      </AgreementDoc>

      <div className="sg-end">
        <button type="button" className="sg-btn ghost sm" onClick={() => window.print()}>Print or save as PDF</button>
        {!d.hideBadge && <p>Sent with <a href="https://colvy.com" target="_blank" rel="noreferrer">Colvy</a></p>}
      </div>
    </main>
  )
}

const CSS = `
html,body{background:#f4f4f5}
.sg{min-height:100vh;padding:28px 16px 48px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#18181b}
.sg *{box-sizing:border-box}
.sg-notes{max-width:780px;margin:0 auto;scroll-margin-top:20px}
.sg-note{margin:0 0 14px;padding:13px 17px;border-radius:18px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.05);font-size:14.5px;line-height:1.5;color:#3f3f46}
.sg-note.good{background:#ecfdf3;color:#067647}.sg-note.warn{background:#fffbeb;color:#92400e}
.sg-note.bad{margin:14px 0 0;background:#fef2f2;color:#b42318;box-shadow:none}
.sg-msg{max-width:520px;margin:12vh auto 0;padding:36px 28px;border-radius:24px;background:#fff;box-shadow:0 0 0 1px rgba(0,0,0,.05),0 8px 30px rgba(16,24,40,.06);text-align:center}
.sg-msg h1{margin:0 0 8px;font-size:22px;font-weight:750;letter-spacing:-.025em}
.sg-msg p{margin:0 0 18px;font-size:15px;line-height:1.55;color:#52525b}
.sg-msg p:last-child{margin:0}
.sg-load{max-width:780px;margin:0 auto;padding:36px 40px;border-radius:24px;background:#fff}
.sg-load i{display:block;height:16px;margin-bottom:16px;border-radius:9px;background:#f4f4f5}
.sg-load i:nth-child(1){width:38%;height:44px}.sg-load i:nth-child(2){width:72%;height:32px}.sg-load i:nth-child(4){height:240px;margin:0}
.sg-form{margin-top:30px;padding:22px;border-radius:22px;background:#f7f7f8}
.sg-form h2{margin:0 0 12px;font-size:19px;font-weight:750;letter-spacing:-.025em}
.sg-l{display:block;margin:16px 0 7px;font-size:13.5px;font-weight:650}
.sg-l span{font-weight:400;color:#71717a}
.sg-in{width:100%;min-height:50px;padding:12px 16px;border:none;border-radius:16px;background:#fff;box-shadow:inset 0 0 0 1.5px #d4d4d8;font:inherit;font-size:16px;color:#18181b;outline:none}
.sg-in:focus{box-shadow:inset 0 0 0 1.5px #18181b}
textarea.sg-in{resize:vertical;line-height:1.5}
.sg-tick{display:flex;align-items:flex-start;gap:12px;margin:0 0 8px;padding:13px 15px;border-radius:16px;background:#fff;font-size:15px;line-height:1.5;cursor:pointer}
.sg-tick.last{margin:16px 0 0}
.sg-tick input{width:21px;height:21px;margin:1px 0 0;flex-shrink:0;accent-color:#15803d;cursor:pointer}
.sg-btns{display:flex;flex-wrap:wrap;gap:9px;margin-top:16px}
.sg-btn{display:inline-flex;align-items:center;justify-content:center;min-height:50px;padding:0 24px;border:none;border-radius:999px;font:inherit;font-size:15.5px;font-weight:650;text-decoration:none;cursor:pointer;transition:filter .15s,transform .12s}
.sg-btn:active{transform:scale(.98)}.sg-btn:disabled{opacity:.6;cursor:default}
.sg-btn.go{background:var(--acc);color:var(--acc-ink)}.sg-btn.go:hover{filter:brightness(.94)}
.sg-btn.ghost{background:#fff;color:#18181b;box-shadow:0 0 0 1px rgba(0,0,0,.1)}
.sg-btn.sm{min-height:40px;padding:0 18px;font-size:14px}
.sg :focus-visible{outline:2.5px solid #18181b;outline-offset:2px}
.sg .sg-in:focus-visible,.sg .sp-type:focus-visible{outline:none}
.sg-fine{margin:14px 0 0;font-size:12.5px;line-height:1.5;color:#71717a}
.sg-end{max-width:780px;margin:18px auto 0;text-align:center}
.sg-end p{margin:16px 0 0;font-size:12.5px;color:#71717a}.sg-end a{color:inherit}
@media(max-width:600px){.sg{padding:14px 10px 40px}.sg-form{margin-left:-8px;margin-right:-8px;padding:18px 14px}.sg-btns .sg-btn{flex:1 1 100%}}
@media print{html,body{background:#fff}.sg{padding:0}.sg-notes,.sg-form,.sg-end{display:none}}
`
