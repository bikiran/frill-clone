import { normalizePrextyCustomer } from '@/lib/prexty-service'
import { emailKey, phoneKey, ilikeExact, exactEmailRow } from '@/lib/phone'
import { linkContactIdentity } from '@/lib/identity'

// A customer added or changed in Prexty (events "customer.created" and
// "customer.updated" on its webhook) kept the same on their Colvy contact:
//
//   { event, customer: { id, name, email, mobile, company_name, address, city,
//                        state, postcode, country_name, marketing },
//     changed: ['name', 'email', …],      what was changed in Prexty
//     previous: { email?, mobile? } }     what they were before
//
// A detail listed in `changed` replaces Colvy's; any other only fills a blank,
// so what the team typed here stays. A detail emptied in Prexty never empties
// Colvy's. An event without `changed` (a new customer, or an older Prexty) only
// fills blanks. Nobody is messaged.
//
// The contact is the one linked to this Prexty customer (each of them, when they
// have written in on more than one channel), else the one with their old or
// current email, else mobile. A mobile alone is not enough when that contact is
// already linked to a different Prexty customer (a shared one).

type Contact = Record<string, any>

// Names Colvy gives a contact it has no name for.
const NO_NAME = new Set(['prexty customer', 'instagram user', 'messenger user', 'facebook user', 'whatsapp user', 'visitor', 'dm'])
const text = (v: any) => String(v ?? '').trim()
const same = (a: any, b: any) => text(a).toLowerCase() === text(b).toLowerCase()

function unnamed(ct: Contact): boolean {
  const n = text(ct.name)
  return !n || NO_NAME.has(n.toLowerCase()) || n.includes('@') || /^[+\d][\d\s().-]{5,}$/.test(n)
}

async function rows(q: PromiseLike<{ data: any; error: any }>): Promise<Contact[]> {
  const { data, error } = await q
  if (error) throw new Error(`contacts: ${error.message}`)
  return data || []
}

async function findContacts(db: any, companyId: string, id: number | null, emails: string[], phones: string[]): Promise<{ found: Contact[]; shared: boolean }> {
  const contacts = () => db.from('contacts').select('*').eq('company_id', companyId)
  if (id) {
    const linked = await rows(contacts().eq('prexty_customer_id', id).order('created_at', { ascending: true }).limit(20))
    if (linked.length) return { found: linked, shared: false }
  }
  const theirs = (c: Contact) => !c.prexty_customer_id || !id || Number(c.prexty_customer_id) === id
  // The current email is theirs whoever the contact was linked to: Prexty keeps one customer per email.
  const current = emails[emails.length - 1]
  for (const email of emails) {
    const hit = exactEmailRow(await rows(contacts().ilike('email', ilikeExact(email)).limit(5)) as any[], email) as Contact | null
    if (hit && (email === current || theirs(hit))) return { found: [hit], shared: false }
  }
  let shared = false
  for (const phone of phones) {
    // Stored as typed ("0412 345 678", "+61412345678"): any characters between the digits, then the exact last 9 kept.
    const hits = (await rows(contacts().ilike('phone', '%' + phone.split('').join('%')).limit(20))).filter(c => phoneKey(c.phone) === phone)
    const hit = hits.find(theirs)
    if (hit) return { found: [hit], shared: false }
    shared = shared || hits.length > 0
  }
  return { found: [], shared }
}

// Written without a column this database doesn't have yet, rather than not at all.
async function write(run: (row: Contact) => PromiseLike<{ data: any; error: any }>, row: Contact): Promise<any> {
  const patch = { ...row }
  for (;;) {
    const { data, error } = await run(patch)
    if (!error) return data
    const m = /Could not find the '([^']+)' column|column "?(?:contacts\.)?([a-z_]+)"? .*does not exist/i.exec(error.message || '')
    const col = m?.[1] || m?.[2]
    if (!col || !(col in patch)) throw new Error(`contacts: ${error.message}`)
    delete patch[col]
  }
}

/** What to change on the contact: see the top of the file. */
export function contactPatch(ct: Contact, c: ReturnType<typeof normalizePrextyCustomer>, company: string, changed: Set<string>): Contact {
  const patch: Contact = {}
  const put = (col: string, value: any, replace: boolean, blank = !text(ct[col])) => {
    if (text(value) && (replace || blank) && text(ct[col]) !== text(value)) patch[col] = text(value)
  }
  put('name', c.name, changed.has('name'), unnamed(ct))
  put('email', emailKey(c.email), changed.has('email') && !same(ct.email, c.email))
  // The same number written another way is left as it is.
  put('phone', c.mobile, changed.has('mobile') && phoneKey(ct.phone) !== phoneKey(c.mobile))
  put('company_name', company, changed.has('company_name'))

  // An address moves as a whole, so a new street never sits above an old suburb.
  const moved = ['address', 'city', 'state', 'postcode', 'country_name'].some(f => changed.has(f))
  const place: [string, any][] = [['address', c.address], ['city', c.city], ['suburb', c.city], ['state', c.state], ['postcode', c.postcode]]
  for (const [col, value] of place) {
    put(col, value, moved)
    if (moved && c.address && (c.city || c.postcode) && !text(value) && text(ct[col])) patch[col] = null
  }
  put('country', c.country, moved)
  return patch
}

/** Answers what was done. Throws when the database can't be reached: Prexty sends the event again. */
export async function prextyCustomer(db: any, companyId: string, body: any) {
  const raw = body?.customer || body?.data || body
  const c = normalizePrextyCustomer(raw)
  const id = c.id || null
  const changed = new Set<string>(Array.isArray(body?.changed) ? body.changed.map(String) : [])
  const email = emailKey(c.email)
  const phone = phoneKey(c.mobile)
  const emails = [...new Set([emailKey(body?.previous?.email), email].filter(Boolean))]
  const phones = [...new Set([phoneKey(body?.previous?.mobile), phone].filter(p => p.length >= 9))]
  if (!emails.length && !phones.length) {
    return { ok: true, handled: false, reason: 'Customer had no email or phone to match on' }
  }

  const { found, shared } = await findContacts(db, companyId, id, emails, phones)
  const company = text(raw?.company_name)

  if (found.length) {
    const updated = new Set<string>()
    for (const contact of found) {
      const patch = contactPatch(contact, c, company, changed)
      if (id && Number(contact.prexty_customer_id) !== id) patch.prexty_customer_id = id
      if (!Object.keys(patch).length) continue
      Object.keys(patch).forEach(k => updated.add(k))
      await write(row => db.from('contacts').update(row).eq('id', contact.id).eq('company_id', companyId), { ...patch, updated_at: new Date().toISOString() })
      if (patch.email || patch.phone) await linkContactIdentity(db, companyId, contact.id, { email: patch.email ?? contact.email, phone: patch.phone ?? contact.phone })
    }
    return { ok: true, contactId: found[0].id, created: false, updated: [...updated] }
  }

  if (!email && phone.length < 9) return { ok: true, handled: false, reason: 'Customer is not in Colvy and has no email or phone now' }
  if (shared && !email) return { ok: true, handled: false, reason: 'That mobile is another Prexty customer’s contact' }

  // Offers only go to someone who asked for them in Prexty.
  const optIn = raw?.marketing === true
  const consent = {
    subscribed_to_marketing: optIn,
    consent_basis: optIn ? 'express' : null,
    consent_source: optIn ? 'opted in to marketing in Prexty' : null,
    consent_recorded_at: optIn ? new Date().toISOString() : null,
  }
  const made = await write(row => db.from('contacts').insert(row).select('id').maybeSingle(), {
    company_id: companyId,
    name: c.name || email || c.mobile || 'Prexty customer',
    email: email || null,
    phone: c.mobile || null,
    company_name: company || null,
    address: c.address, city: c.city, suburb: c.city, state: c.state, postcode: c.postcode, country: c.country,
    prexty_customer_id: id,
    source: 'prexty',
    ...consent,
  })
  if (made?.id) {
    if (optIn) {
      try {
        await db.from('consent_events').insert({ company_id: companyId, contact_id: made.id, action: 'subscribed', basis: 'express', source: consent.consent_source, actor: 'system', note: 'contact created from Prexty customer' })
      } catch {}
    }
    await linkContactIdentity(db, companyId, made.id, { email, phone: c.mobile })
  }
  return { ok: true, contactId: made?.id || null, created: true }
}
