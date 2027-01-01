import { NextRequest, NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { phoneTurn, saveCallState, relaySecretOk, loadPhoneContext, aiCallMissed, missedIfCallerSilent, noteCallerSpoke, changeCallState, callerNeverSpoke, setupOf, readAhead, keepDone, TROUBLE_SAY, type PhoneCallState } from '@/lib/phone-agent'
import { sealCall, openCall } from '@/lib/phone-memo'
import { refreshPhoneCatalog } from '@/lib/phone-catalog'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

function markHeard(state: PhoneCallState, words: unknown) {
  const heard = String(words || '').trim()
  const last = state.turns[state.turns.length - 1]
  if (last?.who === 'agent') last.text = heard ? `${heard} —` : '(interrupted)'
}

/**
 * Save the call on top of the row as it is now. `onto` gets the newest saved
 * state and returns what to save, or null to leave it; it's run again when
 * another save got in between, so neither is lost. Returns what was saved.
 */
async function saveOnto(db: any, call: CallRow, end: boolean, onto: (saved: PhoneCallState) => PhoneCallState | null): Promise<PhoneCallState | null> {
  for (let attempt = 0; ; attempt++) {
    const { data: now } = await db.from('calls').select('answered_at, conversation_id, contact_id, routing_state').eq('id', call.id).maybeSingle()
    if (now) Object.assign(call, now)
    const saved: PhoneCallState = call.routing_state.phone_agent
    const rev = saved.rev ?? null
    const next = onto(saved)
    if (!next) return null
    if (await saveCallState(db, call, next, end, attempt < 4 ? rev : undefined)) return next
  }
}

const CALL_COLS = 'id, company_id, conversation_id, contact_id, from_number, to_number, caller_name, answered_at, routing_state'
type CallRow = { id: string; company_id: string; conversation_id: string | null; contact_id: string | null; from_number: string; to_number: string | null; caller_name: string | null; answered_at: string | null; routing_state: any }

function admin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

// Called by the real-time relay server (voice-server/) during a call the AI
// phone agent answered. Events:
//   start      — the call connected; loads what the agent needs to know while
//                the greeting plays (and wakes this function up)
//   prompt     — the caller said something; streams the reply back as
//                newline-separated JSON: {"t":"text","text":…}… then
//                {"t":"last"} as soon as the reply's words are finished (so the
//                last of them are spoken without waiting for the save), then,
//                once the call is saved, {"t":"done","end":bool,"voicemail"?:true}
//   interrupt  — the caller talked over the reply; records what they heard
//   closed     — the call ended; final save (a caller who never said a word
//                is a missed call, as ringing out would have been: decided a
//                few seconds on, in case the call is going to voicemail)
//
// start and prompt's "done" also give back `memo`: the call as it now stands,
// sealed (lib/phone-memo). The voice server sends it with the caller's next
// words, which are then answered without reading the call back from the
// database first. {"t":"memo"} lines mid-reply do the same for a reply that's
// then cut off, so a message taken or text sent in it isn't repeated (null
// while that's being done: if it's cut off right then, the database is read).
export async function POST(req: NextRequest) {
  if (!relaySecretOk(req.headers.get('x-relay-secret'))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const { event, callRowId, companyId } = body || {}
  const db = admin()
  const held = event === 'prompt' ? openCall<CallRow>(body.memo, { callRowId, companyId }) : null
  const call: CallRow | null = held || (await db.from('calls').select(CALL_COLS).eq('id', String(callRowId || '')).maybeSingle()).data
  const state: PhoneCallState | null = call?.routing_state?.phone_agent || null
  if (!call || call.company_id !== companyId || !state) return NextResponse.json({ error: 'Unknown call' }, { status: 404 })

  const loadArgs = { companyId: call.company_id, conversationId: call.conversation_id, contactId: call.contact_id, from: call.from_number }

  if (event === 'start') {
    // The product names (for hearing and finding them) refresh in the
    // background of the greeting when they're stale.
    const catalog = refreshPhoneCatalog(db, call.company_id)
    let memo: string | null = null
    if (!state.contextReady) {
      await loadPhoneContext(db, state, loadArgs)
      if (state.companyName != null) readAhead({ companyId: call.company_id, companyName: state.companyName, from: call.from_number, callerName: call.caller_name, state })
      // Merged into the row as it is now, in case the caller already spoke.
      let merged: PhoneCallState | null = null
      const routing_state = await changeCallState(db, call.id, now => {
        merged = now.contextReady ? null : {
          ...now, contextText: state.contextText, timezone: state.timezone, verified: state.verified,
          facts: [...(state.facts || []), ...(now.facts || []).filter(f => !(state.facts || []).some(g => g.tool === f.tool && g.asked === f.asked))],
          contextReady: true,
        }
        return merged
      }).catch(() => null)
      // Only before the caller has spoken: after that, a turn's own memo is newer.
      const saved: PhoneCallState | undefined = routing_state?.phone_agent
      if (merged && saved && !saved.callerSpoke && !saved.turns.length) memo = sealCall({ ...call, routing_state })
    }
    // The caller's first words may be moments away: the product names carry on alone.
    after(() => catalog.catch(() => {}))
    return NextResponse.json({ ok: true, memo })
  }

  if (event === 'interrupt') {
    // Keep what the caller actually heard, so the transcript and the AI's
    // memory of the call match reality.
    await saveOnto(db, call, false, saved => { markHeard(saved, body.heard); return saved })
    return NextResponse.json({ ok: true })
  }
  if (event === 'closed') {
    const state = await saveOnto(db, call, true, saved => saved)
    if (state && callerNeverSpoke(state) && setupOf(state).reason !== 'test') missedIfCallerSilent(db, call, 'caller hung up without saying anything')
    return NextResponse.json({ ok: true })
  }
  if (event !== 'prompt') return NextResponse.json({ error: 'Unknown event' }, { status: 400 })

  // They talked over the last reply: keep what they actually heard of it (the
  // interrupt event saves the same, but may still be on its way).
  if (held && typeof body.heard === 'string') markHeard(state, body.heard)
  // Replies they cut short, which the memo is from before: what they said, and
  // as much of the answer as they heard.
  if (held && Array.isArray(body.cut)) {
    for (const c of body.cut.slice(-5)) {
      if (!c?.said) continue
      state.turns.push({ who: 'caller', text: String(c.said).slice(0, 2000) })
      if (c.heard) state.turns.push({ who: 'agent', text: `${String(c.heard).slice(0, 2000)} —` })
    }
  }

  const said = String(body.said || '').trim()
  const n = Number(body.n) || 0   // the caller's turns, counted by the voice server
  // Noted straight away, so a hang-up while this reply is worked out isn't
  // taken for a caller who never said a word.
  const spoke = noteCallerSpoke(db, call, state)
  const base = (process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin).replace(/\/$/, '')
  // Normally loaded by "start" while the greeting played; if not, now.
  const [companyName] = await Promise.all([
    state.companyName != null
      ? Promise.resolve(state.companyName)
      : db.from('companies').select('name').eq('id', call.company_id).maybeSingle().then((r: any) => r.data?.name || '', () => ''),
    loadPhoneContext(db, state, loadArgs).catch(() => {}),
  ])
  const enc = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: any) => { try { controller.enqueue(enc.encode(JSON.stringify(o) + '\n')) } catch {} }
      try {
        const r = await phoneTurn(db, {
          companyId: call.company_id, companyName, siteOrigin: base,
          conversationId: call.conversation_id, contactId: call.contact_id,
          from: call.from_number, to: call.to_number, callerName: call.caller_name, state, said, deadlineMs: 12000,
          onText: text => send({ t: 'text', text }),
          onTools: when => send({ t: 'memo', memo: when === 'acting' ? null : sealCall({ ...call, routing_state: { ...call.routing_state, phone_agent: state } }) }),
        })
        send({ t: 'last' })
        state.turns.push({ who: 'caller', text: said })
        state.turns.push({ who: 'agent', text: r.say, ms: r.ms })
        await spoke
        // The save goes onto the row as it is now: a held call may have changed
        // since (marked missed, a routing note). If the caller cut this reply
        // off and a later one is already saved, that one stands, with what
        // this one did (a message taken, a text sent) added to it.
        const mine = await saveOnto(db, call, r.end, saved => {
          if (n && (saved.n || 0) > n) return null
          keepDone(state, saved)
          state.transcriptMessageId ||= saved.transcriptMessageId
          if (n) state.n = n
          return state
        })
        if (!mine) {
          await changeCallState(db, call.id, saved => {
            const kept = { ...saved }
            keepDone(kept, state)
            return JSON.stringify(kept) === JSON.stringify(saved) ? null : kept
          }).catch(e => console.error('[phone agent relay] late save failed', e?.message || e))
          send({ t: 'done', end: r.end })
          return
        }
        send({ t: 'done', end: r.end, ...(r.end ? {} : { memo: sealCall(call) }) })
      } catch (e: any) {
        console.error('[phone agent relay] turn failed', e?.message || e)
        // Voicemail, unless the business has it switched off: then a goodbye,
        // and it's a missed call.
        let voicemail = true
        try {
          const { data: integ } = await db.from('twilio_integrations').select('voicemail_enabled').eq('company_id', call.company_id).maybeSingle()
          voicemail = integ?.voicemail_enabled !== false
        } catch {}
        state.turns.push({ who: 'caller', text: said })
        state.turns.push({ who: 'agent', text: voicemail ? '(Something went wrong; sent to voicemail.)' : '(Something went wrong; asked to call back.)' })
        await spoke
        try { await saveCallState(db, call, state, true) } catch {}
        send({ t: 'text', text: voicemail ? 'Sorry, I’m having trouble on my end, so I’ll pass you to voicemail.' : TROUBLE_SAY })
        send({ t: 'done', end: true, ...(voicemail ? { voicemail: true } : {}) })
        if (!voicemail) await aiCallMissed(db, call, 'the AI had trouble and voicemail is off')
      } finally { controller.close() }
    },
  })
  return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' } })
}
