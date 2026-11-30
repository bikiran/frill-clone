// Does an inbox search find the Colvy chat (components/inbox/ColvyChat)?
//
// The chat isn't one of the workspace's conversations, so the inbox search
// never saw it: typing "colvy" showed "No matches" with the chat open beside
// it. It's found by its name ("Colvy", "Colvy team") and, like any
// conversation, by words in its latest message. Only in the All, Contact and
// Messages searches: it has no notes, tasks, calls or activity to find.

export type ColvySearchScope = 'all' | 'contact' | 'messages' | 'activity' | 'tasks' | 'notes' | 'ai'

const NAME = 'colvy team'
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}@.+\s]/gu, ' ').split(/\s+/).filter(Boolean)

export function colvyMatchesSearch(term: string, lastText: string | null | undefined, scope: ColvySearchScope = 'all'): boolean {
  const want = words(term || '')
  if (!want.length || want.join(' ').length < 2) return false
  const inside = (hay: string) => { const h = words(hay); return want.every(w => h.some(x => x.includes(w))) }
  if ((scope === 'all' || scope === 'contact') && inside(NAME)) return true
  if ((scope === 'all' || scope === 'messages') && lastText && inside(lastText)) return true
  return false
}
