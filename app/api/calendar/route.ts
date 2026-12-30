import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireCompanyAccess } from '@/lib/company-access'
import { deliverAutomatedMessage, recordDelivery } from '@/lib/channel-fallback'
import { customerNumber } from '@/lib/chat-identity'

export const dynamic = 'force-dynamic'

// Only a genuine UUID may be written to a uuid column. Anything else (a name, a
// placeholder, an empty string) becomes null — this is what prevents the
// "invalid input syntax for type uuid" crash when, for example, an assignee's
// id is a name because their team_members row has no auth id yet.
const uuidOrNull = (v: any): string | null =>
  (typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) ? v : null

const admin = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } }
)

// GET ?companyId=&from=&to=&locationId=&type=  → events in a range
export async function GET(req: NextRequest) {
  try {
    const companyId = req.nextUrl.searchParams.get('companyId')
    const from = req.nextUrl.searchParams.get('from')
    const to = req.nextUrl.searchParams.get('to')
    const locationId = req.nextUrl.searchParams.get('locationId')
    const type = req.nextUrl.searchParams.get('type')
    if (!companyId) return NextResponse.json({ error: 'companyId required' }, { status: 400 })

    const db = admin()
    if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

    let q = db.from('calendar_events').select('*').eq('company_id', companyId)
    if (from) q = q.gte('starts_at', from)
    if (to) q = q.lte('starts_at', to)
    if (locationId) q = q.eq('location_id', locationId)
    if (type) q = q.eq('event_type', type)

    const { data: events, error } = await q.order('starts_at', { ascending: true })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    // Attach contacts and outlets so the calendar can show real names.
    const contactIds = Array.from(new Set((events || []).map(e => e.contact_id).filter(Boolean)))
    let contacts: Record<string, any> = {}
    if (contactIds.length) {
      const { data } = await db.from('contacts').select('id, name, email, phone').in('id', contactIds).eq('company_id', companyId)
      for (const c of data || []) contacts[c.id] = c
    }

    const { data: locations } = await db.from('company_locations')
      .select('id, label, suburb').eq('company_id', companyId)

    const enriched = (events || []).map(e => ({
      ...e,
      contact: e.contact_id ? contacts[e.contact_id] || null : null,
    }))

    return NextResponse.json({ events: enriched, locations: locations || [] })
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}

// POST → create / update / delete an event, or record a delivery update.
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { companyId, action } = body
    if (!companyId) return NextResponse.json({ error: 'companyId required' }, { status: 400 })
    const db = admin()
    if (!(await requireCompanyAccess(req, db, companyId)).ok) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })

    // ── Create or update ────────────────────────────────────────────────────
    if (!action || action === 'save') {
      const {
        id, event_type, title, notes, starts_at, ends_at, is_all_day, time_window,
        location_id, location_ids, contact_id, conversation_id, order_id, assigned_to,
        address, status, created_by,
        assigned_to_id, assigned_to_name, reminder_channels,
        notify_customer, customer_contact_id, assignees, attachments, sort_order, checklist, description, cover_image, linked_notes,
      } = body

      if (!title || !starts_at) {
        return NextResponse.json({ error: 'Title and a start time are required' }, { status: 400 })
      }
      // Linked customer, chat and outlets must be this workspace's own (another
      // workspace's ids used to leak that customer's details and post into their chat).
      {
        const checks: [string, any][] = [['contacts', contact_id], ['contacts', customer_contact_id], ['conversations', conversation_id], ['company_locations', location_id],
          ...((Array.isArray(location_ids) ? location_ids : []).map((l: any) => ['company_locations', l] as [string, any]))]
        for (const [table, rid] of checks) {
          if (!rid || typeof rid !== 'string') continue
          const { data: owner } = await db.from(table).select('company_id').eq('id', rid).maybeSingle()
          if (owner && owner.company_id !== companyId) return NextResponse.json({ error: 'Not authorized' }, { status: 403 })
        }
      }

      const row: any = {
        company_id: companyId,
        event_type: event_type || 'appointment',
        title, notes: notes || null,
        starts_at, ends_at: ends_at || null,
        is_all_day: !!is_all_day,
        time_window: time_window || null,
        location_id: uuidOrNull(location_id),
        location_ids: Array.isArray(location_ids) ? location_ids.map(uuidOrNull).filter(Boolean) : [],
        contact_id: uuidOrNull(contact_id),
        conversation_id: uuidOrNull(conversation_id),
        order_id: order_id != null ? String(order_id) : null,
        // NOTE: `assigned_to` is a UUID column (V163) — the team member's id,
        // NOT their name. Writing a name here was the cause of
        // "invalid input syntax for type uuid: <person's name>". The readable
        // name belongs in assigned_to_name (TEXT, V201).
        assigned_to: uuidOrNull(assigned_to) || uuidOrNull(assigned_to_id),
        address: address || null,
        status: status || 'scheduled',
        // These are uuid columns — a name (e.g. an assignee whose row has no
        // auth id yet) must become null rather than crash the insert with
        // "invalid input syntax for type uuid".
        assigned_to_id: uuidOrNull(assigned_to_id),
        assigned_to_name: assigned_to_name || null,
        reminder_channels: reminder_channels || null,
        assignees: Array.isArray(assignees)
          ? assignees.map((a: any) => ({ id: uuidOrNull(a?.id), name: a?.name })) : [],
        notify_customer: !!notify_customer,
        customer_contact_id: uuidOrNull(customer_contact_id) || uuidOrNull(contact_id),
        attachments: Array.isArray(attachments) ? attachments : [],
        sort_order: (sort_order === null || sort_order === undefined) ? null : Number(sort_order),
        checklist: Array.isArray(checklist) ? checklist : [],
        description: description ?? null,
        cover_image: cover_image ?? null,
        linked_notes: Array.isArray(linked_notes) ? linked_notes : [],
        updated_at: new Date().toISOString(),
      }

      // Tolerate a DB that hasn't had the newer migrations applied yet (e.g.
      // COLVY_V225 location_ids, COLVY_V226 attachments): if a column doesn't
      // exist, drop it and retry so the rest of the event still saves.
      const writeRow = async (r: any) => {
        const run = (payload: any) => id
          ? db.from('calendar_events').update(payload).eq('id', id).eq('company_id', companyId).select().maybeSingle()
          : db.from('calendar_events').insert(payload).select().maybeSingle()
        let cur = { ...r }
        for (let attempt = 0; attempt < 4; attempt++) {
          const res = await run(cur)
          if (!res.error) return res
          const m = /(?:Could not find the '([^']+)'|column "?([a-z_]+)"? .* does not exist)/i.exec(res.error.message || '')
          const bad = m?.[1] || m?.[2]
          if (bad && bad in cur) { delete cur[bad]; continue }
          return res
        }
        return run(cur)
      }

      let event: any
      if (!id) row.created_by = uuidOrNull(created_by)
      const { data, error } = await writeRow(row)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      event = data

      // An online booking moved on the calendar: keep the booking (which is
      // what blocks the slot on the booking page) in step.
      if (id && event?.external_source === 'booking' && event?.external_id) {
        await syncBookingFromEvent(db, companyId, event)
      }

      // If it was scheduled from a chat, note it on the conversation timeline so
      // the whole team can see what was promised.
      if (event && conversation_id && !id) {
        try {
          const when = new Date(starts_at).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Australia/Melbourne' })
          const label = event_type === 'delivery' ? 'Delivery' : event_type === 'booking' ? 'Booking' : 'Appointment'
          await db.from('conversation_events').insert({
            conversation_id, company_id: companyId,
            event_type: 'scheduled',
            actor_name: 'Team',
            detail: `${label} scheduled — ${when}${time_window ? `, ${time_window}` : ''}`,
          })
        } catch {}
      }

      return NextResponse.json({ ok: true, event })
    }

    // ── Delete ──────────────────────────────────────────────────────────────
    if (action === 'delete') {
      const { id } = body
      if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })
      const { data: ev } = await db.from('calendar_events').select('id, external_source, external_id').eq('id', id).eq('company_id', companyId).maybeSingle()
      if (!ev) return NextResponse.json({ ok: true })
      await db.from('delivery_updates').delete().eq('calendar_event_id', id)
      await db.from('calendar_events').delete().eq('id', id).eq('company_id', companyId)
      if (ev.external_source === 'booking' && ev.external_id) await releaseBooking(db, companyId, ev.external_id)
      return NextResponse.json({ ok: true })
    }

    // ── Status change (+ optional customer notification) ─────────────────────
    if (action === 'set_status') {
      const { id, status, notifyCustomer, note } = body
      if (!id || !status) return NextResponse.json({ error: 'id and status required' }, { status: 400 })

      const { data: event } = await db.from('calendar_events').select('*').eq('id', id).eq('company_id', companyId).maybeSingle()
      if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 })

      await db.from('calendar_events').update({ status, updated_at: new Date().toISOString() }).eq('id', id)
      if (event.external_source === 'booking' && event.external_id) {
        if (status === 'cancelled') await releaseBooking(db, companyId, event.external_id)
        else if (status === 'completed' || status === 'missed') {
          try { await db.from('bookings').update({ status: status === 'completed' ? 'completed' : 'no_show' }).eq('id', event.external_id).eq('company_id', companyId).eq('status', 'confirmed') } catch {}
        }
      }

      await db.from('delivery_updates').insert({
        company_id: companyId, calendar_event_id: id,
        order_id: event.order_id || null,
        status, note: note || null,
        notified: !!notifyCustomer,
      })

      // Tell the customer, if asked and we have a conversation to say it in.
      if (notifyCustomer && event.conversation_id) {
        const MESSAGES: Record<string, string> = {
          confirmed: 'Your delivery is confirmed.',
          in_progress: 'Your delivery is on its way.',
          completed: 'Your delivery has been completed. Thanks for your order!',
          cancelled: 'Your delivery has been cancelled.',
          missed: 'We tried to deliver but couldn\'t reach you. We\'ll be in touch to rebook.',
        }
        const text = note || MESSAGES[status] || `Delivery status: ${status}`
        const [{ data: company }, { data: conv }] = await Promise.all([
          db.from('companies').select('name').eq('id', companyId).maybeSingle(),
          db.from('conversations').select('*').eq('id', event.conversation_id).eq('company_id', companyId).maybeSingle(),
        ])
        const contactId = event.contact_id || conv?.contact_id
        const { data: contact } = contactId
          ? await db.from('contacts').select('id, phone, email, created_at').eq('id', contactId).eq('company_id', companyId).maybeSingle()
          : { data: null }

        const { data: msg } = await db.from('messages').insert({
          conversation_id: event.conversation_id, company_id: companyId,
          sender_type: 'agent', sender_name: company?.name || 'Support',
          content: text, message_type: 'text',
          metadata: { auto: true, delivery_update: true, status },
        }).select('id').maybeSingle()
        await db.from('conversations').update({
          last_message: text.slice(0, 200), last_message_at: new Date().toISOString(),
        }).eq('id', event.conversation_id)
        // The thread is only the record: it reaches them by text or email.
        await recordDelivery(db, msg?.id, await deliverAutomatedMessage({
          companyId, conversationId: event.conversation_id, text,
          phone: contact?.phone || await customerNumber(db, conv, contact), email: contact?.email || null,
          preferChannel: 'auto', newCustomerDefault: 'email', sendingHours: true, threadMessageId: msg?.id || null,
          senderName: company?.name || 'Support', subject: 'Your delivery',
          origin: process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com', db,
        }))
      }

      return NextResponse.json({ ok: true })
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (e: any) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}

// Calendar-side changes to an online booking. Cancelling / deleting the event
// frees the slot (no refund or customer message — use Bookings for those).
async function releaseBooking(db: any, companyId: string, bookingId: string) {
  try {
    await db.from('bookings').update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancelled_by: 'business', cancel_reason: 'Removed from the calendar' })
      .eq('id', bookingId).eq('company_id', companyId).in('status', ['pending', 'confirmed'])
  } catch {}
}

async function syncBookingFromEvent(db: any, companyId: string, ev: any) {
  try {
    const { data: b } = await db.from('bookings').select('id, starts_at, ends_at, busy_from, busy_until').eq('id', ev.external_id).eq('company_id', companyId).maybeSingle()
    if (!b || !ev.starts_at) return
    const start = Date.parse(ev.starts_at)
    const end = ev.ends_at ? Date.parse(ev.ends_at) : start + (Date.parse(b.ends_at) - Date.parse(b.starts_at))
    if (start === Date.parse(b.starts_at) && end === Date.parse(b.ends_at)) return
    const before = Date.parse(b.starts_at) - Date.parse(b.busy_from)
    const after = Date.parse(b.busy_until) - Date.parse(b.ends_at)
    await db.from('bookings').update({
      starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(),
      busy_from: new Date(start - before).toISOString(), busy_until: new Date(end + after).toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', b.id)
  } catch {}
}
