'use client'

// A mobile, email or address given in a website chat or on a public form, when
// it's linked to a customer the business already had (lib/typed-details). Anyone
// can type someone's email, so it isn't saved until someone on the team adds it.

import { useState } from 'react'
import { useInbox } from '@/components/inbox/InboxContext'
import { extractFromText } from '@/components/inbox/inbox-shared'
import { CPD_ICON } from '@/components/inbox/ContactPanelBits'
import { givenInChat, type Given } from '@/lib/typed-details'

const NAME = { phone: 'mobile', email: 'email', address: 'address' }

const dismissedFor = (id: string): string[] => {
  try { return JSON.parse(localStorage.getItem('colvy-ai-dismissed') || '{}')[id] || [] } catch { return [] }
}

export default function GivenInChat() {
  const { contact, dismissAiField, messages, saveSingleField, selected } = useInbox()
  const [gone, setGone] = useState<string[]>([])   // dismissed here just now
  const [saving, setSaving] = useState('')
  const key = (g: Given) => `${selected?.id}|${g.value}`
  const rows = givenInChat(selected, contact, messages, extractFromText)
    .filter(g => !gone.includes(key(g)) && !dismissedFor(selected!.id).includes(g.value))
  if (!rows.length) return null

  const first = String(contact!.name || '').trim().split(/\s+/)[0] || 'this customer'
  return (
    <div className="cpd-given" role="group" aria-label="Given, not checked">
      <p className="cpd-given-h">Given, not checked</p>
      {rows.map(g => (
        <div key={g.field} className="cpd-row">
          <span className="cpd-ic">{CPD_ICON[g.field]}</span>
          <span className="cpd-val">{g.value}</span>
          <button type="button" className="cpd-given-add" disabled={!!saving} aria-label={`Add this ${NAME[g.field]} to ${first}`}
            onClick={async () => { setSaving(g.field); try { await saveSingleField(g.field, g.value) } finally { setSaving('') } }}>
            {saving === g.field ? 'Adding…' : 'Add'}
          </button>
          <button type="button" className="cpd-given-no" aria-label={`Don’t add this ${NAME[g.field]}`} title="Don’t add"
            onClick={() => { setGone(v => [...v, key(g)]); dismissAiField(g.field, g.value) }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>
      ))}
      <p className="cpd-given-p">Anyone can type {first}’s details in a chat or on a form. Add {rows.length > 1 ? 'these' : 'this'} only if you’re sure, as order updates and deliveries use what’s saved.</p>
    </div>
  )
}
