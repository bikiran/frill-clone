'use client'

// The Pixcast side of "Send from gallery": the photos and videos Pixcast shares,
// newest first, with search and more on request. The ones chosen are copied into
// Colvy when attached (app/api/pixcast/photos), then sit above the reply box like
// any other gallery pick; nothing is sent until Send.

import { useCallback, useEffect, useRef, useState } from 'react'
import { authFetch } from '@/lib/auth-fetch'

type Item = { id: string; name: string; url: string; kind: 'image' | 'video'; thumb: string | null; seconds: number | null }
export type GalleryItem = { id: string; title: string; url: string; kind: 'image' | 'video'; type: string }

const MAX = 10
const LOAD_FAILED = 'Couldn’t load what’s in Pixcast. Try again.'
const length = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`

/** Is Pixcast connected for this business? Decides whether the switch shows. */
export async function pixcastConnected(companyId: string): Promise<boolean> {
  try { return !!(await (await authFetch(`/api/pixcast/photos?companyId=${encodeURIComponent(companyId)}&check=1`)).json())?.connected } catch { return false }
}

/** A photo, or a video's first moment. A small version that won't load falls back to the file itself. */
function Preview({ item }: { item: Item }) {
  const [small, setSmall] = useState(!!item.thumb)
  const style = { display: 'block', width: '100%', aspectRatio: '4 / 3', objectFit: 'cover' } as const
  if (item.kind === 'video' && !small) return <video src={`${item.url}#t=0.1`} preload="metadata" muted playsInline style={style} />
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={small ? item.thumb! : item.url} alt="" loading="lazy" decoding="async" onError={small ? () => setSmall(false) : undefined} style={style} />
}

/** channel: how the reply will go ('' for a note), so a file it won't take says so before Send. */
export default function PixcastPhotos({ companyId, channel, onAttach }: { companyId: string; channel: string; onAttach: (items: GalleryItem[]) => void }) {
  const [photos, setPhotos] = useState<Item[]>([])
  const [leftOut, setLeftOut] = useState(0)
  const [next, setNext] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<Item[]>([])
  const [busy, setBusy] = useState<'load' | 'more' | 'attach' | ''>('load')
  const [error, setError] = useState('')
  const asked = useRef(0)

  const load = useCallback(async (search: string, before: string | null) => {
    const ticket = ++asked.current
    setBusy(before ? 'more' : 'load'); setError('')
    try {
      const p = new URLSearchParams({ companyId })
      if (search.trim()) p.set('q', search.trim())
      if (before) p.set('before', before)
      const res = await authFetch(`/api/pixcast/photos?${p}`)
      const d = await res.json().catch(() => ({}))
      if (ticket !== asked.current) return   // a newer search has been asked
      if (!res.ok || !Array.isArray(d.photos)) throw new Error(d.error || LOAD_FAILED)
      if (!d.connected) throw new Error('Pixcast isn’t connected any more. Connect it again under Integrations → Pixcast.')
      const list: Item[] = d.photos
      setPhotos(prev => (before ? [...prev, ...list.filter(x => !prev.some(y => y.id === x.id))] : list))
      setLeftOut(n => (before ? n : 0) + (d.leftOut || 0))
      setNext(d.nextBefore || null)
    } catch (e: any) {
      if (ticket !== asked.current) return
      if (!before) { setPhotos([]); setNext(null); setLeftOut(0) }
      setError(e?.message || LOAD_FAILED)
    }
    setBusy('')
  }, [companyId])

  // The first page, then again a moment after they stop typing.
  const first = useRef(true)
  useEffect(() => {
    const t = setTimeout(() => load(q, null), first.current ? 0 : 300)
    first.current = false
    return () => clearTimeout(t)
  }, [q, load])

  const isPicked = (id: string) => picked.some(p => p.id === id)
  const toggle = (p: Item) => setPicked(list => (list.some(x => x.id === p.id) ? list.filter(x => x.id !== p.id) : list.length < MAX ? [...list, p] : list))

  const attach = async () => {
    if (!picked.length || busy === 'attach') return
    setBusy('attach'); setError('')
    try {
      const res = await authFetch('/api/pixcast/photos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId, channel, photos: picked.map(({ id, name, url, kind }) => ({ id, name, url, kind })) }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok || !d.items?.length) throw new Error(d.error || 'Couldn’t add those. Try again.')
      onAttach(d.items)
    } catch (e: any) { setError(e?.message || 'Couldn’t add those. Try again.'); setBusy('') }
  }

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 }}>
      <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search Pixcast…" aria-label="Search Pixcast" style={{ width: '100%', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, boxSizing: 'border-box' }} />
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: 14 }} aria-busy={busy === 'load'}>
        {error && <p role="alert" style={{ margin: '0 0 12px', padding: '10px 12px', borderRadius: 10, background: '#fef2f2', color: '#b91c1c', fontSize: 13, lineHeight: 1.45 }}>{error}</p>}
        {busy === 'load' && !photos.length ? (
          <p style={{ color: 'var(--slate)', fontSize: 13, textAlign: 'center', paddingTop: 40 }}>Loading from Pixcast…</p>
        ) : !photos.length && !error ? (
          <p style={{ color: 'var(--slate)', fontSize: 13, textAlign: 'center', paddingTop: 40, lineHeight: 1.5 }}>
            {leftOut ? <>Pixcast listed {leftOut} {leftOut === 1 ? 'file' : 'files'} here that Colvy can&rsquo;t send. It can send JPEG, PNG, WebP and GIF pictures, and MP4, MOV and WebM videos.</>
              : q.trim() ? `Nothing in Pixcast matches “${q.trim()}”.`
              : <>Nothing from Pixcast yet. Photos and videos that Pixcast shares with Colvy show here.</>}
          </p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 10, opacity: busy === 'load' ? 0.55 : 1, transition: 'opacity .15s' }}>
            {photos.map(p => {
              const sel = isPicked(p.id)
              return (
                <button key={p.id} type="button" onClick={() => toggle(p)} aria-pressed={sel} title={p.name} disabled={busy === 'attach'}
                  style={{ position: 'relative', padding: 0, borderRadius: 10, overflow: 'hidden', cursor: 'pointer', border: sel ? '3px solid var(--coral)' : '1px solid var(--border)', background: 'var(--canvas)', textAlign: 'left' }}>
                  <span style={{ position: 'relative', display: 'block' }}>
                    <Preview item={p} />
                    {p.kind === 'video' && (
                      <span style={{ position: 'absolute', left: 6, bottom: 6, display: 'flex', alignItems: 'center', gap: 4, height: 20, padding: '0 7px', borderRadius: 999, background: 'rgba(0,0,0,.62)', color: '#fff', fontSize: 11, fontWeight: 600 }}>
                        <svg aria-hidden width="8" height="8" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 21 12 5 21 5 3" /></svg>
                        {p.seconds ? length(p.seconds) : 'Video'}
                      </span>
                    )}
                  </span>
                  <span style={{ display: 'block', padding: '5px 8px 6px', fontSize: 11.5, fontWeight: 600, color: 'var(--ink)', background: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
                  {sel && <span aria-hidden style={{ position: 'absolute', top: 4, right: 4, width: 20, height: 20, borderRadius: '50%', background: 'var(--coral)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700 }}>✓</span>}
                </button>
              )
            })}
          </div>
        )}
        {next && busy !== 'load' && (
          <div style={{ textAlign: 'center', paddingTop: 14 }}>
            <button type="button" onClick={() => load(q, next)} disabled={!!busy} style={{ padding: '8px 18px', borderRadius: 999, border: 'none', background: '#f4f4f5', color: 'var(--ink)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
              {busy === 'more' ? 'Loading…' : 'Show more'}
            </button>
          </div>
        )}
      </div>
      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <span style={{ fontSize: 12.5, color: 'var(--slate)' }}>{picked.length} selected{picked.length >= MAX ? ' (the most at once)' : ''}</span>
        <button type="button" onClick={attach} disabled={!picked.length || busy === 'attach'}
          style={{ padding: '9px 20px', borderRadius: 9, background: 'var(--coral)', color: '#fff', border: 'none', fontSize: 13.5, fontWeight: 700, cursor: picked.length ? 'pointer' : 'not-allowed', opacity: picked.length && busy !== 'attach' ? 1 : 0.5 }}>
          {busy === 'attach' ? 'Adding…' : `Attach ${picked.length || ''}`}
        </button>
      </div>
    </div>
  )
}
