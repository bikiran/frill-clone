/**
 * The claim form offered in a website chat (app/api/inbox/smart-trigger) starts
 * filled in with what this visitor typed when they opened the chat, never with
 * the saved contact's details. A chat is linked to the contact whose email or
 * mobile was typed, and anyone can type someone else's: the form then showed
 * that customer's name and phone number. So the server sends no details, only
 * `prefill: true`, and the widget fills in its own visitor's.
 */
export type VisitorDetails = { name?: string | null; email?: string | null; phone?: string | null }

// Questions answered by choosing, not typing.
const PICKED = new Set(['multiple_choice', 'picture_choice', 'yes_no', 'dropdown', 'rating', 'opinion_scale', 'nps'])

const clean = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ')

/** The first word of the name the visitor typed, for "Hi {name}". */
export const greetingName = (typed: unknown): string => clean(typed).split(' ')[0].slice(0, 40) || 'there'

/** Answers to start a form with, by question id (or position), from what the visitor typed. */
export function claimAnswers(questions: any[] | null | undefined, who: VisitorDetails | null | undefined): Record<string, string> {
  const name = clean(who?.name), email = clean(who?.email), phone = clean(who?.phone)
  const [first, ...rest] = name.split(' ')
  const last = rest.join(' ')
  const out: Record<string, string> = {}
  ;(Array.isArray(questions) ? questions : []).forEach((q: any, i) => {
    if (PICKED.has(q?.type)) return   // "Email or phone?" is a choice, not their number
    const label = String(q?.title || q?.label || q?.question || '').toLowerCase()
    const value = label.includes('first name') ? first
      : label.includes('last name') ? last
        : label.includes('full name') || label === 'name' ? name
          : label.includes('email') ? email
            : label.includes('phone') ? phone : ''
    if (value) out[q?.id || String(i)] = value
  })
  return out
}

/** A message as the visitor's browser gets it: offers sent before this still hold the contact's details. */
export function withoutSavedDetails<T extends { message_payload?: any }>(m: T): T {
  const p = m?.message_payload
  if (!p || typeof p !== 'object' || !p.prefill || p.prefill === true) return m
  return { ...m, message_payload: { ...p, prefill: true } }
}
