import { phoneKey, emailKey, ilikeExact, exactEmailRow } from '@/lib/phone'

// Prexty's order panel shows the customer's latest Colvy messages under
// Payments, with "View more" opening the conversation in Colvy
// (/admin/inbox?email=…&phone=…). Prexty asks through its webhook with
// { event: 'customer.messages', email, phone, limit } and the business's own
// webhook token, so it only ever sees its own workspace.
//
// The customer is found the way Prexty's webhook files them and the inbox opens
// them: email first, else the last 9 digits of the mobile. Only what the
// customer and the team said is shown: no internal notes, no system lines
// (order updates Colvy wrote itself) and nothing from other workspaces.
// Read-only: nothing is created, marked read or logged as a delivery.

const MAX = 10
const TEXT_MAX = 280

export type PrextyMessage = {
  from: 'customer' | 'team'
  name: string | null
  text: string
  at: string
  channel: string | null
}

// A message as one short line of plain text: email HTML and quoted replies
// stripped, white space folded, cut at TEXT_MAX characters.
export function plainText(raw: any, attachments?: any): string {
  let s = String(raw ?? '')
  s = s.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  // An email reply's quoted history ("On Tue, … wrote:" and the > lines after it).
  s = s.replace(/\n\s*On .{0,200}wrote:[\s\S]*$/i, '').replace(/^\s*>.*$/gm, '')
  s = s.replace(/\s+/g, ' ').trim()
  if (!s) {
    const n = Array.isArray(attachments) ? attachments.length : 0
    if (n) return n === 1 ? '[Attachment]' : `[${n} attachments]`
    return ''
  }
  return s.length > TEXT_MAX ? s.slice(0, TEXT_MAX - 1).trimEnd() + '…' : s
}

async function findContact(db: any, companyId: string, email: string, phone: string): Promise<any | null> {
  if (email) {
    const { data } = await db.from('contacts').select('id, name, email, phone')
      .eq('company_id', companyId).ilike('email', ilikeExact(email)).limit(5)
    const ct = exactEmailRow(data, email)
    if (ct) return ct
  }
  if (phone.length >= 9) {
    // Stored as typed ("0412 345 678", "+61412345678"): any characters between
    // the digits, then the exact last 9 digits kept.
    const { data } = await db.from('contacts').select('id, name, email, phone')
      .eq('company_id', companyId).ilike('phone', '%' + phone.split('').join('%')).limit(20)
    return (data || []).find((c: any) => phoneKey(c.phone) === phone) || null
  }
  return null
}

export async function prextyCustomerMessages(db: any, companyId: string, body: any) {
  const email = emailKey(body?.email ?? body?.customer?.email)
  const phone = phoneKey(body?.phone ?? body?.mobile ?? body?.customer?.mobile ?? body?.customer?.phone)
  const limit = Math.min(Math.max(Number(body?.limit) || 5, 1), MAX)
  if (!email && phone.length < 9) return { ok: true, found: false, messages: [] }

  const contact = await findContact(db, companyId, email, phone)
  if (!contact) return { ok: true, found: false, messages: [] }

  const { data: convs } = await db.from('conversations').select('id, channel')
    .eq('company_id', companyId).eq('contact_id', contact.id).limit(50)
  const channelOf = new Map<string, string | null>((convs || []).map((c: any) => [String(c.id), c.channel ? String(c.channel) : null]))
  if (!channelOf.size) return { ok: true, found: true, name: contact.name || null, messages: [] }

  const { data: rows } = await db.from('messages')
    .select('conversation_id, sender_type, sender_name, content, attachments, is_internal, created_at')
    .in('conversation_id', [...channelOf.keys()])
    .in('sender_type', ['visitor', 'agent'])
    .order('created_at', { ascending: false })
    .limit(limit * 4)

  const messages: PrextyMessage[] = []
  for (const m of rows || []) {
    if (m.is_internal || !['visitor', 'agent'].includes(m.sender_type)) continue
    const text = plainText(m.content, m.attachments)
    if (!text) continue
    messages.push({
      from: m.sender_type === 'visitor' ? 'customer' : 'team',
      name: m.sender_type === 'visitor' ? (contact.name || null) : (m.sender_name ? String(m.sender_name) : null),
      text,
      at: String(m.created_at || ''),
      channel: channelOf.get(String(m.conversation_id)) ?? null,
    })
    if (messages.length >= limit) break
  }

  return { ok: true, found: true, name: contact.name || null, messages }
}
