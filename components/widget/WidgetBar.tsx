'use client'

// The foot of the website widget (app/widget): the box a visitor writes in and
// the tabs under it, in the admin's Sellio look (components/AdminRail). The
// tabs sit on one soft grey bar; the one you're on is a white tile with its
// icon filled in the business's colour. The box is one rounded card with the
// attach and send buttons inside it, and grows with what's typed.

import { useLayoutEffect, useRef, type CSSProperties } from 'react'

export type WidgetTab = 'chat' | 'feedback' | 'roadmap' | 'updates' | 'help' | 'book'

// On a 24px grid: `body` is filled in on the open tab, `detail` turns white
// over the fill, and `line` stays a line either way (as AdminRail's glyphs).
// The same pictures as the sections in Settings → Widget.
const GLYPHS: Record<WidgetTab, { body: string[]; detail?: string[]; line?: string[] }> = {
  chat: { body: ['M5.75 4h12.5A2.75 2.75 0 0 1 21 6.75v7.5A2.75 2.75 0 0 1 18.25 17H11.4l-4.3 3.4a.7.7 0 0 1-1.1-.55V17h-.25A2.75 2.75 0 0 1 3 14.25v-7.5A2.75 2.75 0 0 1 5.75 4z'], detail: ['M8 8.9h8', 'M8 12.3h4.8'] },
  feedback: { body: ['M12 3a6.5 6.5 0 0 0-3.8 11.8c.5.4.8 1 .8 1.6v.6h6v-.6c0-.6.3-1.2.8-1.6A6.5 6.5 0 0 0 12 3z'], line: ['M9.5 20.5h5'] },
  roadmap: { body: ['M6 21a2.6 2.6 0 1 0 0-5.2A2.6 2.6 0 0 0 6 21z', 'M18 8.2A2.6 2.6 0 1 0 18 3a2.6 2.6 0 0 0 0 5.2z'], line: ['M8.6 18.4h7.6a3.2 3.2 0 0 0 0-6.4H7.8a3.2 3.2 0 0 1 0-6.4h7.6'] },
  updates: { body: ['M3.5 10.4v3.2a1.2 1.2 0 0 0 .95 1.17L17.5 17.8V6.2L4.45 9.23a1.2 1.2 0 0 0-.95 1.17z'], line: ['M7 15.6v1.5a2.45 2.45 0 0 0 4.85.5l.2-.9', 'M20.7 10.4v3.2'] },
  help: { body: ['M12 20.75a8.75 8.75 0 1 0 0-17.5 8.75 8.75 0 0 0 0 17.5z'], detail: ['M9.6 9.5a2.45 2.45 0 0 1 4.76.8c0 1.6-2.36 2.1-2.36 3.5', 'M12 16.6h.01'] },
  book: { body: ['M6.25 5h11.5a2.75 2.75 0 0 1 2.75 2.75v10a2.75 2.75 0 0 1-2.75 2.75H6.25a2.75 2.75 0 0 1-2.75-2.75v-10A2.75 2.75 0 0 1 6.25 5z'], detail: ['M4.4 9.9h15.2', 'm9.2 15 2 2 3.7-3.9'], line: ['M8 3.2v3.2', 'M16 3.2v3.2'] },
}

function TabGlyph({ tab, on }: { tab: WidgetTab; on: boolean }) {
  const g = GLYPHS[tab]
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {g.line?.map(d => <path key={d} d={d} />)}
      {g.body.map(d => <path key={d} d={d} fill={on ? 'currentColor' : 'none'} />)}
      {g.detail?.map(d => <path key={d} d={d} stroke={on ? '#fff' : 'currentColor'} />)}
    </svg>
  )
}

const CSS = `
.wb-tabs{flex-shrink:0;display:flex;gap:2px;margin:0 12px 10px;padding:4px;border-radius:20px;background:#f4f4f6}
.wb-tab{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 2px 7px;border:none;border-radius:16px;background:none;color:#52525b;font:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .15s,color .15s,box-shadow .15s}
.wb-tab svg{display:block;transition:transform .16s cubic-bezier(.22,1,.36,1)}
.wb-tab span{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:14px;font-weight:600;letter-spacing:-.01em}
.wb-tab.on{background:#fff;color:var(--wb);box-shadow:0 0 0 1px rgba(0,0,0,.07),0 1px 3px rgba(0,0,0,.06)}
.wb-tab.on span{color:#111;font-weight:700}
.wb-tab:active svg{transform:scale(.92)}
@media (hover:hover){.wb-tab:not(.on):hover{background:rgba(0,0,0,.045);color:#18181b}.wb-tab:hover svg{transform:scale(1.06)}}
.wb-box{flex-shrink:0;margin:8px 0 10px;padding:5px;border-radius:25px;border:1.5px solid #e4e4e7;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.04);transition:border-color .15s,box-shadow .15s}
.wb-box:focus-within{border-color:color-mix(in srgb,var(--wb) 55%,#e4e4e7);box-shadow:0 0 0 4px color-mix(in srgb,var(--wb) 14%,transparent)}
.wb-row{display:flex;align-items:flex-end;gap:4px}
.wb-in{flex:1;min-width:0;display:block;height:38px;max-height:126px;padding:8px 4px;border:none;outline:none;box-shadow:none;background:transparent;color:#18181b;font-family:inherit;line-height:22px;resize:none;overflow-y:auto}
/* The card shows the focus, not the field inside it (app/globals.css rings every field). */
.wb-box .wb-in,.wb-box .wb-in:focus,.wb-box .wb-in:focus-visible{border:none!important;outline:none!important;box-shadow:none!important;background:transparent!important}
.wb-in::placeholder{color:#8e8e93;opacity:1}
.wb-ib{flex-shrink:0;width:38px;height:38px;padding:0;border:none;border-radius:50%;display:flex;align-items:center;justify-content:center;background:none;color:#52525b;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .15s,color .15s,transform .1s,filter .15s}
.wb-ib:active:not(:disabled){transform:scale(.94)}
.wb-ib:disabled{cursor:default}
@media (hover:hover){.wb-ib:not(.wb-send):not(:disabled):hover{background:#f4f4f6;color:#18181b}.wb-send.on:hover{filter:brightness(.95)}}
.wb-send{background:#f0f0f2;color:#8e8e93}
.wb-send.on{background:var(--wb);color:#fff;box-shadow:inset 0 1px 0 rgba(255,255,255,.22),0 1px 2px rgba(16,24,40,.12)}
.wb-note{display:flex;align-items:center;gap:8px;margin:0 0 4px;padding:7px 6px 7px 12px;border-radius:19px;background:#f4f4f6;color:#52525b;font-size:12.5px;line-height:18px}
.wb-note svg{flex-shrink:0;color:var(--wb)}
.wb-note b{font-weight:650;color:#18181b}
.wb-note>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-note button{flex-shrink:0;width:24px;height:24px;padding:0;border:none;border-radius:50%;display:flex;align-items:center;justify-content:center;background:none;color:#71717a;cursor:pointer}
.wb-note button svg{color:currentColor}
.wb-note button:hover{background:rgba(0,0,0,.06);color:#18181b}
.wb-bar{flex:0 0 72px;height:5px;margin-right:8px;border-radius:3px;overflow:hidden;background:rgba(0,0,0,.09)}
.wb-bar i{display:block;height:100%;border-radius:3px;background:var(--wb);transition:width .2s ease}
.wb-tab::before,.wb-ib::before,.wb-note button::before{display:none!important}
.wb-tab:focus-visible,.wb-ib:focus-visible,.wb-note button:focus-visible{outline:2px solid var(--wb);outline-offset:1px}
@media (max-width:340px){.wb-tab span{font-size:10.5px;letter-spacing:-.02em}}
.wb-tabs.many{gap:0}
.wb-tabs.many .wb-tab{padding-left:0;padding-right:0}
@media (max-width:389px){.wb-tabs.many{margin-left:8px;margin-right:8px}.wb-tabs.many .wb-tab span{font-size:10px;letter-spacing:-.03em}}
@media (prefers-reduced-motion:reduce){.wb-tab,.wb-tab svg,.wb-box,.wb-ib,.wb-bar i{transition:none}}
`
const tint = (accent: string) => ({ '--wb': accent } as CSSProperties)

/** The widget's tabs, in the business's order and words. */
export function WidgetTabs({ tabs, active, accent, onPick }: {
  tabs: { key: WidgetTab; label: string }[]; active: string; accent: string; onPick: (tab: WidgetTab) => void
}) {
  // The only section, and it's open: nothing to choose.
  if (!tabs.length || (tabs.length === 1 && tabs[0].key === active)) return null
  return (
    <nav className={`wb-tabs${tabs.length > 5 ? ' many' : ''}`} style={tint(accent)} aria-label="Sections">
      <style>{CSS}</style>
      {tabs.map(t => {
        const on = active === t.key
        return (
          <button key={t.key} type="button" className={`wb-tab${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined} onClick={() => onPick(t.key)}>
            <TabGlyph tab={t.key} on={on} />
            <span>{t.label}</span>
          </button>
        )
      })}
    </nav>
  )
}

/** The box a visitor writes in. Enter sends, Shift + Enter starts a new line. */
export function WidgetComposer({ value, onChange, onSend, onAttach, ready, uploading, uploadPct, replyingTo, onCancelReply, accent }: {
  value: string; onChange: (v: string) => void; onSend: () => void; onAttach: () => void
  ready: boolean; uploading: boolean; uploadPct: number | null
  replyingTo?: string | null; onCancelReply: () => void; accent: string
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = '38px'
    if (value) el.style.height = `${Math.min(el.scrollHeight, 126)}px`
  }, [value])
  const canSend = ready && !!value.trim()
  return (
    <div className="wb-box" style={tint(accent)}>
      <style>{CSS}</style>
      {replyingTo != null && (
        <div className="wb-note">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 7 4 12l5 5" /><path d="M4 12h10a6 6 0 0 1 6 6v1" /></svg>
          <span><b>Replying to</b> {replyingTo || 'a file'}</span>
          <button type="button" onClick={onCancelReply} aria-label="Cancel reply">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </div>
      )}
      {uploading && (
        <div className="wb-note" role="status">
          <span>{uploadPct !== null ? `Uploading… ${uploadPct}%` : 'Uploading…'}</span>
          {uploadPct !== null && <div className="wb-bar" aria-hidden><i style={{ width: `${uploadPct}%` }} /></div>}
        </div>
      )}
      <div className="wb-row">
        <button type="button" className="wb-ib" onClick={onAttach} disabled={uploading || !ready} title="Attach a photo, video or file" aria-label="Attach a photo, video or file">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m20 11.2-8.3 8.3a5.2 5.2 0 0 1-7.4-7.4l8.4-8.3a3.5 3.5 0 0 1 4.9 4.9l-8.3 8.3a1.75 1.75 0 0 1-2.5-2.5l7.7-7.6" /></svg>
        </button>
        <textarea ref={box} className="wb-in" rows={1} value={value} onChange={e => onChange(e.target.value)} placeholder="Type a message…" aria-label="Your message"
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (canSend) onSend() } }} />
        <button type="button" className={`wb-ib wb-send${canSend ? ' on' : ''}`} onClick={() => { if (canSend) onSend() }} aria-disabled={!canSend} title="Send" aria-label="Send">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 19V5.5" /><path d="m6 11.2 6-6 6 6" /></svg>
        </button>
      </div>
    </div>
  )
}
