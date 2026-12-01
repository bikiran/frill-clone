'use client'

import { useEffect, useRef, useState } from 'react'
import MarketingNav from '@/components/MarketingNav'
import MarketingFooter from '@/components/MarketingFooter'
import ScrollStory, { Msg, CHIP } from '@/components/ScrollStory'
import type { Stage } from '@/components/ScrollStory'
import { ActionCard, ChatCard, ListCard, NoteCard, StatusCard, Ico } from '@/components/story/StoryCards'
import { useShell, Reveal, Arrow, SectionHead, Faq, FONT } from '@/components/marketing/Kit'
import { BUSINESS_NUMBER_FAQS } from '@/lib/business-number-faqs'
import { savePick, pickQuery, formatPick, type PickedNumber } from '@/lib/picked-number'

// "Get a business phone number online in Australia". Everything here is what
// Colvy's number product does today. The headline offer is the one a searcher
// can actually buy on its own: the Business number plan, A$35 a month all in,
// 14 days free (lib/plan `phone`). Numbers in the shared inbox (Inbox plan,
// A$15 each) are the second option, not a "$15 a month" that turns out to
// need another plan. The number picker shows real numbers available now
// (/api/public/numbers); the one chosen is carried through sign-up to the buy
// screen (lib/picked-number). Example numbers in the story use the ranges ACMA
// sets aside for fiction (5550 xxxx and 0491 570 xxx).

const GREEN = '#00a876'
const PLAN_PRICE = 35

type Place = { key: string; label: string; code: string; city: string; type: 'local' | 'mobile' }
const PLACES: Place[] = [
  { key: 'syd', label: 'Sydney', code: '02', city: 'Sydney', type: 'local' },
  { key: 'mel', label: 'Melbourne', code: '03', city: 'Melbourne', type: 'local' },
  { key: 'bne', label: 'Brisbane', code: '07', city: 'Brisbane', type: 'local' },
  { key: 'adl', label: 'Adelaide', code: '08', city: 'Adelaide', type: 'local' },
  { key: 'per', label: 'Perth', code: '08', city: 'Perth', type: 'local' },
  { key: 'mob', label: 'Mobile', code: '04', city: '', type: 'mobile' },
]
// Start on the visitor's own city where the browser says which.
const TZ_PLACE: Record<string, string> = {
  'Australia/Sydney': 'syd', 'Australia/Canberra': 'syd', 'Australia/Melbourne': 'mel', 'Australia/Hobart': 'mel',
  'Australia/Brisbane': 'bne', 'Australia/Lindeman': 'bne', 'Australia/Adelaide': 'adl', 'Australia/Darwin': 'adl',
  'Australia/Perth': 'per',
}

// The live picker: real numbers available now, for the city chosen. Picking
// one keeps it for sign-up; nothing is held until the business finishes.
function NumberPicker({ dark, onChoose }: { dark: boolean; onChoose: (p: PickedNumber) => void }) {
  const [place, setPlace] = useState<Place>(PLACES[1])
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading')
  const [numbers, setNumbers] = useState<string[]>([])
  const [picked, setPicked] = useState<string>('')
  const seen = useRef(new Map<string, string[]>())

  useEffect(() => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
      const k = TZ_PLACE[tz]
      if (k) setPlace(PLACES.find(p => p.key === k) || PLACES[1])
    } catch {}
  }, [])

  useEffect(() => {
    const key = place.key
    setPicked('')
    const had = seen.current.get(key)
    if (had) { setNumbers(had); setState(had.length ? 'ready' : 'none'); return }
    setState('loading')
    const ctl = new AbortController()
    const q = place.type === 'mobile' ? 'type=mobile' : `type=local&city=${encodeURIComponent(place.city)}`
    fetch(`/api/public/numbers?${q}`, { signal: ctl.signal })
      .then(r => r.json())
      .then(d => {
        const list: string[] = Array.isArray(d?.numbers) ? d.numbers.filter((n: any) => typeof n === 'string').slice(0, 4) : []
        seen.current.set(key, list)
        setNumbers(list); setState(list.length ? 'ready' : 'none')
      })
      .catch(e => { if (e?.name !== 'AbortError') { setNumbers([]); setState('none') } })
    return () => ctl.abort()
  }, [place])

  const panel = dark ? '#12131d' : '#fff'
  const line = dark ? 'rgba(255,255,255,0.09)' : '#e8ebef'
  const ink = dark ? '#f4f5fb' : '#11131c'
  const quiet = dark ? 'rgba(244,245,251,0.62)' : '#5f6672'
  const choose = () => {
    if (!picked) return
    onChoose({ number: picked, type: place.type, ...(place.type === 'local' ? { city: place.city } : {}), at: Date.now() })
  }

  return (
    <div id="pick" style={{ width: '100%', maxWidth: 460, borderRadius: 24, background: panel, border: `1px solid ${line}`, boxShadow: '0 40px 90px -30px rgba(0,80,60,0.45)', overflow: 'hidden', color: ink, scrollMarginTop: 90 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '16px 18px', borderBottom: `1px solid ${line}` }}>
        <span style={{ width: 34, height: 34, borderRadius: 10, background: GREEN + '1c', color: GREEN, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><Ico name="phone" /></span>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 900, fontSize: 15 }}>Choose your number</div>
          <div style={{ fontSize: 12.5, color: quiet }}>Real numbers, available now</div>
        </div>
      </div>
      <div role="radiogroup" aria-label="Where" style={{ display: 'flex', gap: 6, padding: '14px 18px 6px', flexWrap: 'wrap' }}>
        {PLACES.map(p => {
          const on = p.key === place.key
          return (
            <button key={p.key} type="button" role="radio" aria-checked={on} onClick={() => setPlace(p)}
              style={{ fontSize: 12.5, fontWeight: 800, padding: '7px 11px', borderRadius: 999, cursor: 'pointer', fontFamily: 'inherit', background: on ? GREEN : 'transparent', color: on ? '#fff' : quiet, border: `1.5px solid ${on ? GREEN : line}`, transition: 'all .2s' }}>
              {p.label} {p.code}
            </button>
          )
        })}
      </div>
      <div style={{ padding: '10px 18px 18px', display: 'flex', flexDirection: 'column', gap: 8 }} aria-live="polite">
        {state === 'loading' && [0, 1, 2, 3].map(i => (
          <div key={i} style={{ height: 50, borderRadius: 14, background: dark ? 'rgba(255,255,255,0.05)' : '#f2f4f6', animation: `bnPulse 1.2s ease-in-out ${i * 0.1}s infinite` }} />
        ))}
        {state === 'ready' && numbers.map((n, i) => {
          const on = picked === n
          return (
            <button key={n} type="button" role="radio" aria-checked={on} onClick={() => setPicked(n)}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '13px 14px', borderRadius: 14, cursor: 'pointer', fontFamily: 'inherit', color: ink, border: `1.5px solid ${on ? GREEN : line}`, background: on ? GREEN + '12' : 'transparent', transition: 'all .2s', animation: `bnIn .4s cubic-bezier(.16,1,.3,1) ${i * 0.05}s both`, textAlign: 'left' }}>
              <span style={{ fontSize: 17, fontWeight: 800, fontVariantNumeric: 'tabular-nums', letterSpacing: '0.01em' }}>{formatPick(n)}</span>
              <span style={{ fontSize: 12.5, fontWeight: 800, color: on ? GREEN : quiet }}>{on ? 'Selected ✓' : 'Choose'}</span>
            </button>
          )
        })}
        {state === 'none' && (
          <div style={{ padding: '16px 14px', borderRadius: 14, background: dark ? 'rgba(255,255,255,0.04)' : '#f6f7f9', fontSize: 14, lineHeight: 1.5, color: quiet }}>
            {place.type === 'mobile' ? 'Mobile numbers' : `${place.label} numbers`} couldn’t be shown just now. You’ll choose from the numbers available when you set up.
          </div>
        )}
        {state === 'none' ? (
          <a href="/signup?plan=phone&billing=monthly" data-cta="bn-picker-start" data-cta-location="picker"
            style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '14px 16px', borderRadius: 14, background: GREEN, color: '#fff', fontWeight: 900, fontSize: 15, textDecoration: 'none' }}>
            Start free for 14 days <Arrow size={14} />
          </a>
        ) : (
          <button type="button" onClick={choose} disabled={!picked} data-cta="bn-picker-get" data-cta-location="picker"
            style={{ marginTop: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '14px 16px', borderRadius: 14, border: 'none', fontFamily: 'inherit', cursor: picked ? 'pointer' : 'default', background: picked ? GREEN : (dark ? 'rgba(255,255,255,0.06)' : '#eef0f2'), color: picked ? '#fff' : quiet, fontWeight: 900, fontSize: 15, transition: 'all .25s' }}>
            {picked ? <>Get {formatPick(picked)} <Arrow size={14} /></> : 'Pick a number above'}
          </button>
        )}
        <p style={{ margin: '4px 2px 0', fontSize: 12.5, lineHeight: 1.5, color: quiet, textAlign: 'center' }}>
          Free for 14 days, then A${PLAN_PRICE} a month, all in. Cancel any time.
        </p>
      </div>
    </div>
  )
}

const STAGES: Stage[] = [
  {
    key: 'pick', eyebrow: 'Online in minutes', title: 'Pick a number for your city.',
    body: 'A local 02, 03, 07 or 08 landline, or an 04 mobile. Choose it, add your business details in one short form, and it’s set up.',
    bg: '#047857', ink: '#d1fae5',
    poses: { numbers: { x: -10, y: -40 }, form: { x: 80, y: 160, r: 3 } },
  },
  {
    key: 'ring', eyebrow: 'Answer anywhere', title: 'It rings your phone, browser and app.',
    body: 'Forward calls to your mobile, or have them ring everyone who’s available in the browser and the Colvy app for iPhone and Android. Whoever answers first takes it.',
    bg: '#0f3d3e', ink: '#ccfbf1',
    poses: { numbers: { x: -150, y: -170, s: 0.75, o: 0.3, r: -4 }, incoming: { x: 20, y: -40 }, app: { x: -40, y: 150, r: -2 } },
  },
  {
    key: 'text', eyebrow: 'With the inbox', title: 'Texts land in the same thread.',
    body: 'On the Inbox plan, customers can text your 04 mobile number. Calls and SMS sit together in the shared inbox, next to the customer’s orders, emails and chats.',
    bg: '#1f2a6b', ink: '#cdd8ff',
    poses: { incoming: { x: -150, y: -170, s: 0.75, o: 0.3, r: -4 }, thread: { x: 10, y: -20 } },
  },
  {
    key: 'record', eyebrow: 'Every call kept', title: 'Recorded, transcribed, summarised.',
    body: 'On the Inbox plan, calls are recorded and transcribed with a short AI summary on the conversation. Voicemails are transcribed too.',
    bg: '#4c1658', ink: '#f6cdfa',
    poses: { thread: { x: -150, y: -170, s: 0.75, o: 0.3, r: -4 }, summary: { x: 20, y: -40 }, voicemail: { x: -40, y: 150, r: -2 } },
  },
]
const CARDS = {
  numbers: <ListCard title="Your numbers" badge="2 numbers" rows={[{ name: 'Richmond store', sub: '(03) 5550 2184 · calls', tag: 'Local', tone: '#047857', hot: true }, { name: 'Sales mobile', sub: '0491 570 156 · calls & SMS', tag: 'Mobile', tone: '#0369a1' }]} width={320} />,
  form: <StatusCard title="Business details" badge="Submitted" badgeTone="#047857" sub="Business name, address and proof of address" strip="Needed by Australian rules" stripTone="#047857" width={290} />,
  incoming: <ActionCard icon="phone" tint="#047857" title="Incoming call · (03) 5550 2184" sub="Mia Chen · returning customer · 3 orders" left="Ringing 3 teammates" right="Answer" rightTone="#047857" width={300} />,
  app: <Msg ch="Phone" color={CHIP.Phone} who="Answered on iPhone" text="Tom picked up in the Colvy app · 3:12" time="now" />,
  thread: <ChatCard title="Mia Chen" sub="Calls & SMS · 0491 570 156" channel="SMS" lines={[{ from: 'them', text: 'Thanks for the call! Can you text me the address?' }, { from: 'us', text: '12 Swan St, Richmond. See you Saturday!' }]} chips={[{ text: 'Call · 3:12 earlier', tone: '#0369a1' }]} />,
  summary: <StatusCard title="Call summary" badge="AI" badgeTone="#7c3aed" sub="Mia Chen · 3:12 · recorded" strip="Wants a 4ft tank set up; coming in Saturday to pick filters." stripTone="#7c3aed" width={300} />,
  voicemail: <NoteCard label="Voicemail · transcribed" labelTone="#7c3aed" text="Hi, it’s Leo. Just checking if the order’s ready for pickup tomorrow, thanks." left="0:18 · after hours" right="Reply sent" />,
}
const ORDER = ['form', 'numbers', 'app', 'incoming', 'thread', 'voicemail', 'summary']

const WHY: { icon: string; title: string; body: string }[] = [
  { icon: 'user', title: 'Keep your mobile private', body: 'Customers ring your business number, not your personal one. Call them back from the Colvy app and they see the business number too.' },
  { icon: 'store', title: 'Look local and established', body: 'A Melbourne 03 or a Sydney 02 tells customers you’re around the corner. Put it on your website, Google profile, van and invoices.' },
  { icon: 'bell', title: 'Never lose a call to voicemail', body: 'Forward calls to your mobile always or only after hours. Press 1 to take it, so your personal voicemail never swallows a customer.' },
]

const PHONE_PLAN = [
  'One Australian number: 02, 03, 07, 08 or an 04 mobile',
  'Calls forwarded to your mobile, always or only after hours',
  'Press 1 to accept, so your own voicemail never takes the call',
  'Business voicemail, and every call in the Colvy app',
  '100 call minutes a month, then 20c a minute',
  'Up to 3 team members',
]
const INBOX_PLAN = [
  'Calls and SMS in one shared inbox, with live chat, email, Facebook and Instagram',
  'Your whole team rings at once in the browser and app',
  'Calls recorded and transcribed, with AI summaries',
  '3,000 SMS a month included',
  'AI receptionist, bookings and automations',
  'Unlimited team members',
]

// The ways to get a number, compared honestly. Generic alternatives, no brands.
const COMPARE: { label: string; colvy: string; sim: string; landline: string }[] = [
  { label: 'Get it', colvy: 'Online, in minutes', sim: 'Buy a SIM, a second phone or a dual-SIM handset', landline: 'Order a line for your premises' },
  { label: 'Rings', colvy: 'Your mobile, browser and the Colvy app', sim: 'One handset', landline: 'The desk phone' },
  { label: 'Team access', colvy: 'Up to 3 people on the A$35 plan, unlimited on Inbox', sim: 'One person', landline: 'Whoever’s at the desk' },
  { label: 'Your personal number stays private', colvy: 'Yes', sim: 'Yes', landline: 'Yes' },
  { label: 'Works when you’re out', colvy: 'Yes, on your mobile', sim: 'Yes, on that phone', landline: 'Only with call forwarding' },
  { label: 'Call history and voicemail', colvy: 'In the Colvy app, on any device', sim: 'On that phone only', landline: 'Depends on the provider' },
]

export default function BusinessNumberClient() {
  const t = useShell(GREEN)

  // A number chosen: keep it for sign-up (or, signed in, take it straight to
  // Calls & SMS in their workspace) with the Business number plan.
  const choose = async (p: PickedNumber) => {
    savePick(p)
    if (!t.user) { window.location.href = `/signup?plan=phone&billing=monthly&${pickQuery(p)}`; return }
    await t.go(`/admin/crm-settings/channels/calls?${pickQuery(p, true)}`)
  }
  const toPicker = () => document.getElementById('pick')?.scrollIntoView({ behavior: 'smooth', block: 'center' })

  return (
    <div style={{ background: t.bg, color: t.text, fontFamily: FONT, minHeight: '100vh', overflowX: 'clip', transition: 'background 0.3s, color 0.3s' }}>
      <style>{`
        @keyframes bnIn { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }
        @keyframes bnUp { from { opacity: 0; transform: translateY(26px) } to { opacity: 1; transform: none } }
        @keyframes bnPulse { 0%, 100% { opacity: 1 } 50% { opacity: .55 } }
        .bn-hero-copy > * { animation: bnUp .8s cubic-bezier(.16,1,.3,1) both }
        .bn-hero-copy > :nth-child(2) { animation-delay: .06s } .bn-hero-copy > :nth-child(3) { animation-delay: .12s } .bn-hero-copy > :nth-child(4) { animation-delay: .18s } .bn-hero-copy > :nth-child(5) { animation-delay: .22s }
        .bn-card { transition: transform .25s cubic-bezier(.16,1,.3,1) } .bn-card:hover { transform: translateY(-5px) }
        .bn-ticks { display: flex; flex-wrap: wrap; gap: 8px 18px; margin: 22px 0 0; padding: 0; list-style: none }
        .bn-ticks li { display: flex; align-items: center; gap: 7px; font-size: 14.5px; font-weight: 700 }
        .bn-compare { width: 100%; border-collapse: collapse; font-size: 14.5px }
        .bn-compare th, .bn-compare td { text-align: left; padding: 14px 16px; vertical-align: top }
        @media (max-width: 900px) {
          .bn-hero { grid-template-columns: 1fr !important; padding-top: 96px !important; gap: 30px !important }
          .bn-grid3 { grid-template-columns: 1fr !important } .bn-grid2 { grid-template-columns: 1fr !important }
          .bn-types th, .bn-types td { padding: 12px 10px !important; font-size: 13.5px !important }
          .bn-hide-sm { display: none !important }
          .bn-compare th, .bn-compare td { padding: 11px 9px; font-size: 13px }
        }
        @media (max-width: 600px) {
          .bn-ctas > * { flex: 1 1 100%; justify-content: center; box-sizing: border-box }
          .bn-types th, .bn-types td { padding: 11px 8px !important; font-size: 13px !important }
          .bn-types th:first-child, .bn-types td:first-child { padding-left: 14px !important }
          .bn-compare thead { display: none }
          .bn-compare, .bn-compare tbody, .bn-compare tr, .bn-compare td { display: block; width: 100% }
          .bn-compare tr { padding: 14px 16px; box-sizing: border-box }
          .bn-compare td { padding: 3px 0 !important; font-size: 14px !important }
          .bn-compare td:first-child { font-size: 15px !important; margin-bottom: 4px }
          .bn-compare td[data-label]::before { content: attr(data-label) ": "; font-weight: 800; color: inherit }
        }
        @media (prefers-reduced-motion: reduce) { .bn-hero-copy > * { animation: none !important } }
      `}</style>
      <MarketingNav dark={t.dark} onToggleDark={t.toggleDark} />

      {/* HERO */}
      <section className="bn-hero" style={{ position: 'relative', display: 'grid', gridTemplateColumns: '1.05fr 0.95fr', gap: 44, alignItems: 'center', maxWidth: 1240, margin: '0 auto', padding: 'clamp(110px, 13vw, 150px) 20px 70px' }}>
        <div aria-hidden style={{ position: 'absolute', inset: 0, backgroundImage: t.grid, backgroundSize: '54px 54px', WebkitMaskImage: 'radial-gradient(ellipse 70% 60% at 40% 40%, #000 40%, transparent 80%)', maskImage: 'radial-gradient(ellipse 70% 60% at 40% 40%, #000 40%, transparent 80%)', pointerEvents: 'none' }} />
        <div aria-hidden style={{ position: 'absolute', width: 520, height: 520, borderRadius: '50%', background: GREEN, opacity: t.dark ? 0.16 : 0.12, filter: 'blur(90px)', right: '6%', top: '14%', pointerEvents: 'none' }} />
        <div className="bn-hero-copy" style={{ position: 'relative', minWidth: 0 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '7px 14px', borderRadius: 999, background: GREEN + '16', color: GREEN, fontSize: 13, fontWeight: 800 }}>Australian business numbers · 14 days free</span>
          <h1 style={{ fontSize: 'clamp(36px, 5.4vw, 70px)', fontWeight: 900, letterSpacing: '-0.045em', lineHeight: 1.0, margin: '18px 0 18px' }}>Get a business phone number in Australia, in minutes.</h1>
          <p style={{ fontSize: 'clamp(17px, 1.6vw, 20px)', lineHeight: 1.55, color: t.muted, maxWidth: 560, margin: '0 0 22px' }}>A local 02, 03, 07 or 08 number, or an 04 mobile, that rings your mobile and the Colvy app, takes voicemail when you’re busy and keeps your personal number private.</p>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', margin: '0 0 24px' }}>
            <span style={{ fontSize: 'clamp(34px, 4vw, 44px)', fontWeight: 900, letterSpacing: '-0.035em' }}>A${PLAN_PRICE}</span>
            <span style={{ fontSize: 16, fontWeight: 700, color: t.muted }}>a month, all in · first 14 days free</span>
          </div>
          <div className="bn-ctas" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <button onClick={toPicker} data-cta="bn-hero-choose" data-cta-location="hero" style={t.btnPrimary}>Choose your number <Arrow /></button>
            <a href="#plans" data-cta="bn-hero-plans" data-cta-location="hero" style={t.btnGhost}>See what’s included</a>
          </div>
          <ul className="bn-ticks" aria-label="Why Colvy">
            {['No lock-in contract', 'Cancel any time', 'No desk phone needed'].map(x => (
              <li key={x}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={GREEN} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M20 6 9 17l-5-5" /></svg>{x}</li>
            ))}
          </ul>
        </div>
        <div style={{ position: 'relative', display: 'flex', justifyContent: 'center', minWidth: 0, animation: 'bnUp .9s cubic-bezier(.16,1,.3,1) .2s both' }}>
          <NumberPicker dark={t.dark} onChoose={choose} />
        </div>
      </section>

      {/* WHY */}
      <section style={{ maxWidth: 1180, margin: '0 auto', padding: '20px 20px 40px' }}>
        <div className="bn-grid3" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 16 }}>
          {WHY.map((f, i) => (
            <Reveal key={f.title} delay={i * 0.06}>
              <div className="bn-card" style={{ height: '100%', boxSizing: 'border-box', padding: '24px 22px', borderRadius: 20, background: t.cardBg, border: `1px solid ${t.cardBorder}` }}>
                <span style={{ width: 42, height: 42, borderRadius: 13, background: GREEN + '1a', color: GREEN, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><Ico name={f.icon} size={20} /></span>
                <h2 style={{ fontSize: 18, fontWeight: 900, margin: '14px 0 6px' }}>{f.title}</h2>
                <p style={{ fontSize: 15, lineHeight: 1.6, color: t.muted, margin: 0 }}>{f.body}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* HOW IT WORKS */}
      <section id="how" style={{ maxWidth: 1180, margin: '0 auto', padding: '60px 20px 40px', scrollMarginTop: 90 }}>
        <Reveal><SectionHead eyebrow="How it works" accent={GREEN} muted={t.muted} title="Three steps, all online." sub="No technician visits, no hardware and no lock-in contract." /></Reveal>
        <div className="bn-grid3" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 16 }}>
          {[
            { n: 1, title: 'Choose your number', body: 'Pick a city for a local 02, 03, 07 or 08 number, or choose an 04 mobile. Take one from the picker above, or from more when you set up.' },
            { n: 2, title: 'Sign up and add your details', body: 'Start the Business number plan, free for 14 days. Australian rules need your business name, street address and proof of address, so we ask in one short form.' },
            { n: 3, title: 'Calls ring your mobile', body: 'Most numbers are ready within minutes (mobiles need an ID check, which can take a day or two). Calls ring your mobile and the app, with voicemail and every call kept.' },
          ].map((s, i) => (
            <Reveal key={s.n} delay={i * 0.07}>
              <div className="bn-card" style={{ height: '100%', boxSizing: 'border-box', padding: '26px 24px', borderRadius: 22, background: t.cardBg, border: `1px solid ${t.cardBorder}` }}>
                <span style={{ width: 40, height: 40, borderRadius: 13, background: GREEN, color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 17 }}>{s.n}</span>
                <h3 style={{ fontSize: 19, fontWeight: 900, margin: '16px 0 8px' }}>{s.title}</h3>
                <p style={{ fontSize: 15, lineHeight: 1.6, color: t.muted, margin: 0 }}>{s.body}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* PRICING: the two ways to have a number */}
      <section id="plans" style={{ maxWidth: 1000, margin: '0 auto', padding: '50px 20px 30px', scrollMarginTop: 90 }}>
        <Reveal><SectionHead eyebrow="Pricing" accent={GREEN} muted={t.muted} title="Simple pricing, no surprises." sub="Start with a number that rings your mobile. Move up to the shared inbox when the team needs it." /></Reveal>
        <Reveal>
          <div className="bn-grid2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <div style={{ padding: '28px 26px', borderRadius: 24, background: `linear-gradient(150deg, ${GREEN}, #0f3d3e)`, color: '#fff', display: 'flex', flexDirection: 'column' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', opacity: 0.9 }}>Business number</span>
                <span style={{ fontSize: 12, fontWeight: 800, padding: '4px 10px', borderRadius: 999, background: 'rgba(255,255,255,0.18)' }}>Start here</span>
              </div>
              <div style={{ fontSize: 52, fontWeight: 900, letterSpacing: '-0.04em', margin: '8px 0 0' }}>A${PLAN_PRICE}<span style={{ fontSize: 18, fontWeight: 700, opacity: 0.85, letterSpacing: 0 }}>/month, all in</span></div>
              <p style={{ fontSize: 15, lineHeight: 1.55, opacity: 0.92, margin: '4px 0 16px' }}>First 14 days free. Billed monthly, no lock-in.</p>
              <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 22px', display: 'grid', gap: 9, fontSize: 14.5, lineHeight: 1.45 }}>
                {PHONE_PLAN.map(x => (
                  <li key={x} style={{ display: 'flex', gap: 9, alignItems: 'flex-start' }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ flexShrink: 0, marginTop: 2 }}><path d="M20 6 9 17l-5-5" /></svg>
                    {x}
                  </li>
                ))}
              </ul>
              <button onClick={toPicker} data-cta="bn-plan-phone" data-cta-location="plans" data-cta-plan="phone"
                style={{ marginTop: 'auto', alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 8, padding: '13px 22px', borderRadius: 999, border: 'none', background: '#fff', color: '#0f3d3e', fontWeight: 900, fontSize: 15, cursor: 'pointer', fontFamily: 'inherit' }}>
                Choose your number <Arrow size={14} />
              </button>
            </div>
            <div style={{ padding: '28px 26px', borderRadius: 24, background: t.cardBg, border: `1px solid ${t.cardBorder}`, display: 'flex', flexDirection: 'column' }}>
              <span style={{ fontSize: 13, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.muted }}>Number + shared inbox</span>
              <div style={{ fontSize: 40, fontWeight: 900, letterSpacing: '-0.04em', margin: '8px 0 0', lineHeight: 1.1 }}>A$179<span style={{ fontSize: 16, fontWeight: 700, color: t.muted, letterSpacing: 0 }}>/month Inbox plan</span></div>
              <p style={{ fontSize: 14.5, lineHeight: 1.55, color: t.muted, margin: '6px 0 16px' }}>A$149/month billed yearly. Plus A$15/month per number (an 1800 number is A$25). Inbox is free for 14 days; a number is charged from the day you add it.</p>
              <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 22px', display: 'grid', gap: 9, fontSize: 14.5, lineHeight: 1.45 }}>
                {INBOX_PLAN.map(x => (
                  <li key={x} style={{ display: 'flex', gap: 9, alignItems: 'flex-start' }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={GREEN} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden style={{ flexShrink: 0, marginTop: 2 }}><path d="M20 6 9 17l-5-5" /></svg>
                    {x}
                  </li>
                ))}
              </ul>
              <a href={t.user ? '/pricing' : '/signup?plan=omnichannel&billing=monthly'} data-cta="bn-plan-inbox" data-cta-location="plans" data-cta-plan="omnichannel"
                style={{ marginTop: 'auto', alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 8, padding: '12px 20px', borderRadius: 999, border: `2px solid ${t.cardBorder}`, color: t.text, fontWeight: 800, fontSize: 15, textDecoration: 'none' }}>
                Try the Inbox free <Arrow size={14} />
              </a>
            </div>
          </div>
        </Reveal>
      </section>

      {/* NUMBER TYPES */}
      <section style={{ maxWidth: 980, margin: '0 auto', padding: '60px 20px 30px' }}>
        <Reveal><SectionHead eyebrow="Number types" accent={GREEN} muted={t.muted} title="A local number, a mobile, or both." sub="A local area code customers recognise for calls, and an 04 mobile if you want to text from the shared inbox." /></Reveal>
        <Reveal delay={0.05}>
          <div style={{ borderRadius: 22, border: `1px solid ${t.cardBorder}`, overflow: 'hidden', background: t.cardBg }}>
            <table className="bn-types" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 15 }}>
              <thead>
                <tr style={{ background: t.soft }}>
                  {['Number', 'Area', 'Calls', 'Texts*'].map(h => <th key={h} style={{ textAlign: 'left', padding: '14px 18px', fontSize: 12.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: t.muted }}>{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {([
                  ['02 landline', 'Sydney, Canberra and NSW', true, false],
                  ['03 landline', 'Melbourne, Hobart, Victoria and Tasmania', true, false],
                  ['07 landline', 'Brisbane, Gold Coast and Queensland', true, false],
                  ['08 landline', 'Perth, Adelaide and Darwin', true, false],
                  ['04 mobile', 'Anywhere in Australia', true, true],
                  ['1800', 'Callers ring free (when in stock, A$25/month)', true, false],
                  ['1300', 'Coming soon', false, false],
                ] as [string, string, boolean, boolean][]).map(([n, a, calls, sms]) => (
                  <tr key={n} style={{ borderTop: `1px solid ${t.cardBorder}` }}>
                    <td style={{ padding: '15px 18px', fontWeight: 900 }}>{n}</td>
                    <td style={{ padding: '15px 18px', color: t.muted }}>{a}</td>
                    <td style={{ padding: '15px 18px', color: calls ? GREEN : t.muted, fontWeight: 800 }}>{calls ? '✓' : '—'}</td>
                    <td style={{ padding: '15px 18px', color: sms ? GREEN : t.muted, fontWeight: 800 }}>{sms ? '✓' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p style={{ fontSize: 13, color: t.muted, margin: '10px 4px 0', lineHeight: 1.5 }}>*Texting from the shared inbox needs an 04 mobile number and the Inbox plan. One number is included in the A${PLAN_PRICE} Business number plan; extra numbers are A$15 a month each.</p>
        </Reveal>
      </section>

      {/* COMPARE */}
      <section style={{ maxWidth: 1000, margin: '0 auto', padding: '60px 20px 30px' }}>
        <Reveal><SectionHead eyebrow="Compared" accent={GREEN} muted={t.muted} title="Why not just get a second SIM?" sub="A second SIM or a landline gives you another number. A Colvy number gives you a business line the whole team can answer, wherever you are." /></Reveal>
        <Reveal delay={0.05}>
          <div style={{ borderRadius: 22, border: `1px solid ${t.cardBorder}`, overflow: 'hidden', background: t.cardBg, overflowX: 'auto' }}>
            <table className="bn-compare">
              <thead>
                <tr style={{ background: t.soft }}>
                  <th style={{ fontSize: 12.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: t.muted }}><span className="bn-hide-sm">What you get</span></th>
                  <th style={{ fontSize: 13, fontWeight: 900, color: GREEN }}>Colvy number</th>
                  <th style={{ fontSize: 12.5, fontWeight: 800, color: t.muted }}>Second SIM</th>
                  <th style={{ fontSize: 12.5, fontWeight: 800, color: t.muted }}>Landline</th>
                </tr>
              </thead>
              <tbody>
                {COMPARE.map(r => (
                  <tr key={r.label} style={{ borderTop: `1px solid ${t.cardBorder}` }}>
                    <td style={{ fontWeight: 800 }}>{r.label}</td>
                    <td data-label="Colvy" style={{ fontWeight: 700 }}>{r.colvy}</td>
                    <td data-label="Second SIM" style={{ color: t.muted }}>{r.sim}</td>
                    <td data-label="Landline" style={{ color: t.muted }}>{r.landline}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Reveal>
      </section>

      {/* STORY: what the number does inside Colvy */}
      <div style={{ marginTop: 50 }}>
        <ScrollStory stages={STAGES} cards={CARDS} order={ORDER} label="How a Colvy business number works" />
      </div>

      {/* FAQ */}
      <section style={{ maxWidth: 820, margin: '0 auto', padding: '70px 20px 40px' }}>
        <Reveal><SectionHead eyebrow="Questions" accent={GREEN} muted={t.muted} title="Business numbers, answered." /></Reveal>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {BUSINESS_NUMBER_FAQS.map(f => <Faq key={f.q} q={f.q} a={f.a} accent={GREEN} text={t.text} muted={t.muted} cardBg={t.cardBg} cardBorder={t.cardBorder} />)}
        </div>
        <p style={{ fontSize: 14.5, color: t.muted, margin: '22px 4px 0', lineHeight: 1.6 }}>
          More on setting up a number with a shared inbox: <a href="/blog/get-business-number-with-inbox-australia" style={{ color: GREEN, fontWeight: 700 }}>how to get a business number with an inbox in Australia</a>.
        </p>
      </section>

      {/* CLOSING */}
      <section style={{ maxWidth: 1000, margin: '0 auto', padding: '40px 20px 90px' }}>
        <div style={{ borderRadius: 28, padding: 'clamp(30px, 5vw, 52px)', background: `linear-gradient(150deg, ${GREEN}, #0f3d3e)`, color: '#fff', textAlign: 'center' }}>
          <h2 style={{ fontSize: 'clamp(28px, 4vw, 42px)', fontWeight: 900, letterSpacing: '-0.035em', margin: '0 0 10px' }}>Get your business number today.</h2>
          <p style={{ fontSize: 17, lineHeight: 1.55, opacity: 0.92, margin: '0 auto 24px', maxWidth: 560 }}>Choose your number, try it free for 14 days, then A${PLAN_PRICE} a month, all in. Cancel any time.</p>
          <button onClick={toPicker} data-cta="bn-close-choose" data-cta-location="closing"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '15px 28px', borderRadius: 999, border: 'none', background: '#fff', color: '#0f3d3e', fontWeight: 900, fontSize: 16, cursor: 'pointer', fontFamily: 'inherit' }}>
            Choose your number <Arrow size={15} />
          </button>
        </div>
      </section>
      <MarketingFooter dark={t.dark} />
    </div>
  )
}
