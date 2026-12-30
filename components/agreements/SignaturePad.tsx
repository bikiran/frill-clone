'use client'

// Sign with a finger, a pen or the mouse, or type the name instead (for anyone
// who can't draw). The strokes themselves are the signature: see
// lib/agreements/core cleanSignature.

import { useRef, useState } from 'react'
import { PAD_H, PAD_W, cleanSignature, strokePath, type Signature } from '@/lib/agreements/core'

export default function SignaturePad({ name, onChange }: { name: string; onChange: (s: Signature | null) => void }) {
  const [typed, setTyped] = useState(false)
  const [strokes, setStrokes] = useState<number[][]>([])
  const [text, setText] = useState('')
  const live = useRef<number[] | null>(null)
  const all = useRef<number[][]>([])
  const svg = useRef<SVGSVGElement>(null)

  const show = (next: number[][]) => { all.current = next; setStrokes(next) }
  const at = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect()
    return [Math.round(((e.clientX - r.left) / r.width) * PAD_W), Math.round(((e.clientY - r.top) / r.height) * PAD_H)]
  }
  const down = (e: React.PointerEvent) => {
    // One finger or the main button; a second finger doesn't jump the line.
    if (live.current || (e.pointerType === 'mouse' && e.button !== 0)) return
    e.preventDefault()
    try { svg.current!.setPointerCapture(e.pointerId) } catch {}
    live.current = at(e)
    show([...all.current, live.current])
  }
  const move = (e: React.PointerEvent) => {
    const s = live.current
    if (!s) return
    const seen = (e.nativeEvent as any).getCoalescedEvents?.() as PointerEvent[] | undefined
    for (const p of seen?.length ? seen : [e]) {
      const [x, y] = at(p), n = s.length
      if (Math.hypot(x - s[n - 2], y - s[n - 1]) >= 4) s.push(x, y)
    }
    show([...all.current.slice(0, -1), s])
  }
  const up = () => { if (!live.current) return; live.current = null; onChange(cleanSignature({ kind: 'drawn', strokes: all.current })) }
  const clear = () => { live.current = null; show([]); onChange(null) }
  const type = (v: string) => { setText(v); onChange(cleanSignature({ kind: 'typed', text: v })) }
  const swap = () => {
    if (typed) { setTyped(false); clear() } else { show([]); setTyped(true); type(text || name) }
  }

  return (
    <div className="sp">
      <style>{CSS}</style>
      {typed ? (
        <input className="sp-type" value={text} onChange={e => type(e.target.value)} maxLength={80} aria-label="Type your name as your signature" placeholder="Your name" />
      ) : (
        <div className="sp-pad">
          <svg ref={svg} viewBox={`0 0 ${PAD_W} ${PAD_H}`} role="img" aria-label="Signature box. Sign with your finger, a pen or the mouse, or use the button below to type your name instead."
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            {strokes.map((s, i) => <path key={i} d={strokePath(s)} fill="none" stroke="#111114" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />)}
          </svg>
          {!strokes.length && <span aria-hidden>Sign here</span>}
        </div>
      )}
      <div className="sp-acts">
        <button type="button" onClick={swap}>{typed ? 'Draw it instead' : 'Type it instead'}</button>
        {!typed && strokes.length > 0 && <button type="button" onClick={clear}>Clear</button>}
      </div>
    </div>
  )
}

const CSS = `
.sp-pad{position:relative;border-radius:18px;background:#fff;box-shadow:inset 0 0 0 1.5px #d4d4d8;overflow:hidden}
.sp-pad svg{display:block;width:100%;aspect-ratio:${PAD_W}/${PAD_H};min-height:140px;touch-action:none;cursor:crosshair;user-select:none;-webkit-user-select:none}
.sp-pad::after{content:'';position:absolute;left:7%;right:7%;bottom:24%;height:1.5px;background:#e4e4e7;pointer-events:none}
.sp-pad span{position:absolute;left:7%;bottom:27%;font-size:14px;color:#8e8e93;pointer-events:none}
.sp-type{display:block;width:100%;height:92px;padding:0 20px;border:none;border-radius:18px;background:#fff;box-shadow:inset 0 0 0 1.5px #d4d4d8;font-family:'Snell Roundhand','Segoe Script','Bradley Hand','Brush Script MT','Comic Sans MS',cursive;font-size:32px;color:#111114;outline:none}
.sp-type:focus{box-shadow:inset 0 0 0 1.5px #18181b}
.sp-acts{display:flex;justify-content:space-between;gap:10px;margin-top:4px}
.sp-acts button{min-height:36px;padding:0 4px;border:none;background:none;font:inherit;font-size:13.5px;font-weight:600;color:inherit;opacity:.75;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.sp-acts button:hover{opacity:1}
`
