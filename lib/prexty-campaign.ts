// A bulk message from Prexty's Customers list (event "campaign.audience" on its
// webhook): the customers listed there become a DRAFT campaign here, with them
// already picked as its audience. Nothing is sent. The message is written, checked
// and sent in Colvy's campaign editor like any other.
//
//   { event: 'campaign.audience', name, channel: 'sms' | 'email', by,
//     customers: [[prextyId, name, email, mobile, marketing], …] }   at most 20,000
//
// Who each one is here, as for their details (lib/prexty-customer): the contacts
// linked to that Prexty customer, else the one with their email, else their mobile
// (not when that contact is a different Prexty customer). A missing email or mobile
// the campaign needs is filled in; nothing else on a contact changes.
//
// Consent stays Colvy's: a contact's own choice, STOP and blocks are applied by the
// audience rules, now and again when it sends. A customer who isn't in Colvy is
// added only when they asked for offers in Prexty and this campaign can reach
// them; the others are left out.
//
// Answers { ok: true, campaign: { id, url }, recipients, excluded, added, left_out },
// or { ok: true, campaign: null, error }.

import { resolveAudience, isValidAuMobile, type AudienceFilter } from '@/lib/campaign-audience'
import { emailKey, phoneKey } from '@/lib/phone'

export const MAX_CUSTOMERS = 20000
const PAGE = 1000

type Row = Record<string, any>
type Person = { id: number | null; name: string; email: string; mobile: string; phone: string; marketing: boolean }

const text = (v: any, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** The customers as Prexty lists them, without any that have no email or mobile. */
export function readCustomers(raw: any): Person[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(Array.isArray).map((r: any[]) => {
    const mobile = text(r[3], 40)
    const phone = phoneKey(mobile)
    return {
      id: Math.floor(Number(r[0])) || null,
      name: text(r[1], 120),
      email: emailKey(r[2]),
      mobile,
      phone: phone.length >= 9 ? phone : '',
      marketing: r[4] === true || r[4] === 1,
    }
  }).filter(p => p.email || p.phone)
}

/** Every contact, or an error: a page missed here would add people twice. */
async function allContacts(db: any, companyId: string): Promise<Row[]> {
  const page = async (from: number, count?: boolean) => {
    const { data, error, count: total } = await db.from('contacts')
      .select('id, email, phone, prexty_customer_id', count ? { count: 'exact' } : undefined)
      .eq('company_id', companyId).order('id', { ascending: true }).range(from, from + PAGE - 1)
    if (error) throw new Error(`contacts: ${error.message}`)
    return { rows: (data || []) as Row[], total: total as number | null }
  }
  const first = await page(0, true)
  const out = [...first.rows]
  const total = first.total ?? out.length
  const starts: number[] = []
  for (let s = PAGE; s < total; s += PAGE) starts.push(s)
  for (let i = 0; i < starts.length; i += 10) {
    for (const p of await Promise.all(starts.slice(i, i + 10).map(s => page(s)))) out.push(...p.rows)
  }
  return out
}

/** Added in batches, without a column this database doesn't have yet. */
async function addContacts(db: any, rows: Row[]): Promise<Row[]> {
  const made: Row[] = []
  let list = rows
  for (let i = 0; i < list.length; i += 500) {
    for (;;) {
      const { data, error } = await db.from('contacts').insert(list.slice(i, i + 500)).select('id')
      if (!error) { made.push(...(data || [])); break }
      const m = /Could not find the '([^']+)' column|column "?(?:contacts\.)?([a-z_]+)"? .*does not exist/i.exec(error.message || '')
      const col = m?.[1] || m?.[2]
      if (!col || !(col in list[i])) throw new Error(`contacts: ${error.message}`)
      list = list.map(row => Object.fromEntries(Object.entries(row).filter(([k]) => k !== col)))
    }
  }
  return made
}

export async function prextyCampaign(db: any, companyId: string, body: any, o: { now?: Date } = {}): Promise<Record<string, any>> {
  const channel: 'sms' | 'email' = body?.channel === 'email' ? 'email' : 'sms'
  if (Array.isArray(body?.customers) && body.customers.length > MAX_CUSTOMERS) {
    return { ok: true, campaign: null, error: `A campaign takes up to ${MAX_CUSTOMERS.toLocaleString('en-AU')} customers.` }
  }
  const people = readCustomers(body?.customers)
  if (!people.length) return { ok: true, campaign: null, error: 'None of these customers has an email or mobile.' }

  // ── Who they are here ────────────────────────────────────────────────────
  const byId = new Map<number, Row[]>(), byEmail = new Map<string, Row[]>(), byPhone = new Map<string, Row[]>()
  const put = (map: Map<any, Row[]>, key: any, c: Row) => { if (key) map.set(key, [...(map.get(key) || []), c]) }
  for (const c of await allContacts(db, companyId)) {
    put(byId, Number(c.prexty_customer_id) || 0, c)
    put(byEmail, emailKey(c.email), c)
    const phone = phoneKey(c.phone)
    put(byPhone, phone.length >= 9 ? phone : '', c)
  }

  const ids = new Set<string>()
  const fill: { id: string; patch: Row }[] = []
  const add = new Map<string, Person>()
  let leftOut = 0
  for (const p of people) {
    let found: Row[] = (p.id && byId.get(p.id)) || []
    if (!found.length && p.email) found = (byEmail.get(p.email) || []).slice(0, 1)
    let shared = false
    if (!found.length && p.phone) {
      const same = byPhone.get(p.phone) || []
      const theirs = same.find(c => !c.prexty_customer_id || !p.id || Number(c.prexty_customer_id) === p.id)
      if (theirs) found = [theirs]
      shared = !theirs && same.length > 0
    }
    if (found.length) {
      for (const c of found) ids.add(c.id)
      const col = channel === 'email' ? 'email' : 'phone'
      const value = channel === 'email' ? p.email : p.phone && p.mobile
      if (value && !found.some(c => String(c[col] || '').trim())) {
        fill.push({ id: found[0].id, patch: { [col]: value, ...(p.id && !found[0].prexty_customer_id ? { prexty_customer_id: p.id } : {}) } })
        found[0][col] = value
      }
    } else if (p.marketing && (channel === 'email' ? p.email : isValidAuMobile(p.phone)) && (p.email || !shared)) {
      // Two customers with one email or mobile are one new contact.
      const key = p.email || p.phone
      if (!add.has(key)) add.set(key, p)
    } else leftOut++
  }

  // ── Save them ────────────────────────────────────────────────────────────
  const at = (o.now || new Date()).toISOString()
  for (let i = 0; i < fill.length; i += 20) {
    const done = await Promise.all(fill.slice(i, i + 20).map(f => db.from('contacts')
      .update({ ...f.patch, updated_at: at }).eq('id', f.id).eq('company_id', companyId)))
    const bad = done.find((r: any) => r?.error)
    if (bad) throw new Error(`contacts: ${bad.error.message}`)
  }
  const source = 'opted in to marketing in Prexty'
  const made = add.size ? await addContacts(db, [...add.values()].map(p => ({
    company_id: companyId,
    name: p.name || p.email || p.mobile,
    email: p.email || null,
    phone: p.phone ? p.mobile : null,
    prexty_customer_id: p.id,
    source: 'prexty',
    subscribed_to_marketing: true, consent_basis: 'express', consent_source: source, consent_recorded_at: at,
  }))) : []
  for (const c of made) ids.add(c.id)
  for (let i = 0; i < made.length; i += 500) {
    try {
      await db.from('consent_events').insert(made.slice(i, i + 500).map(c => ({ company_id: companyId, contact_id: c.id, action: 'subscribed', basis: 'express', source, actor: 'system', note: 'contact created from Prexty customer' })))
    } catch {}
  }
  if (!ids.size) return { ok: true, campaign: null, left_out: leftOut, error: 'None of these customers has said yes to offers.' }

  // ── The draft ────────────────────────────────────────────────────────────
  const filter: AudienceFilter = { type: 'manual', contactIds: [...ids].slice(0, MAX_CUSTOMERS) }
  const result = await resolveAudience(companyId, filter, channel, { db })
  if (!result.recipients.length) {
    return { ok: true, campaign: null, excluded: result.excludedTotal, left_out: leftOut, error: channel === 'email' ? 'Nobody here can be emailed: no yes to offers, or no email.' : 'Nobody here can be texted: no yes to offers, or no Australian mobile.' }
  }
  const { data: campaign, error } = await db.from('campaigns').insert({
    company_id: companyId,
    name: text(body?.name, 120) || 'Prexty customers',
    channel,
    status: 'draft',
    ...(channel === 'email' ? { quiet_hours: false } : {}),
    audience_type: 'manual',
    audience_filter: filter,
    audience_count: result.recipients.length,
    excluded_count: result.excludedTotal,
    created_by: text(body?.by, 80) || 'Prexty',
  }).select('id').maybeSingle()
  if (error || !campaign?.id) throw new Error(`campaigns: ${error?.message || 'not saved'}`)

  const { data: co } = await db.from('companies').select('slug').eq('id', companyId).maybeSingle()
  // Step 3 is the message: who it goes to is already chosen.
  const url = `https://${co?.slug ? `${co.slug}.` : ''}colvy.com/admin/campaigns/${campaign.id}?step=3`
  return { ok: true, campaign: { id: campaign.id, url }, recipients: result.recipients.length, excluded: result.excludedTotal, added: made.length, left_out: leftOut }
}
