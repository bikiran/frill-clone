// A declined call goes to the AI receptionist, when the owner switched that on
// (lib/phone-receptionist answersDeclined).
//
// Twilio only ends the phone that was declined; everyone else's keeps ringing.
// So the app says when a person presses Decline (app/api/calls/[callId]/
// decline), which notes it on the call and stops the other phones. The ring
// then ends by itself, and its callback (app/api/twilio/voice/inbound-status)
// hands the caller to the AI: the same path as a ring nobody answered, so the
// caller is never moved by two things at once.
import type { createClient } from '@supabase/supabase-js'
import { TwilioService } from '@/lib/twilio-service'
import { getPhoneAgent } from '@/lib/phone-agent'
import { aiAnswerDecision, answersDeclined } from '@/lib/phone-receptionist'
import { agentsPaused } from '@/lib/agent/pilot'
import { resolveAgentName } from '@/lib/agent-name'

type Db = ReturnType<typeof createClient<any>>
export type DeclinedNote = { at: string; by: string; name: string }

/** Call states where the team's phones are ringing and nobody has the call yet. */
const RINGING = ['ringing', 'ringing_agents']

const noteOf = (call: { routing_state?: Record<string, unknown> | null } | null | undefined): DeclinedNote | null => {
  const d = call?.routing_state?.declined as DeclinedNote | undefined
  return d && typeof d === 'object' && d.at ? d : null
}

export type DeclineResult = { ai: boolean; why?: 'not_twilio' | 'not_ringing' | 'off' }

/**
 * Someone pressed Decline on this ringing call. When declined calls go to the
 * AI: note it and stop the other phones. Otherwise nothing happens here, and
 * the others keep ringing as they always have.
 */
export async function declineToAi(db: Db, call: any, userId: string): Promise<DeclineResult> {
  if (call.provider !== 'twilio' || call.direction !== 'inbound' || !call.twilio_call_sid) return { ai: false, why: 'not_twilio' }
  const open = (c: any) => RINGING.includes(String(c?.status || '')) && !c.ended_at && !c.answered_by_user_id
  if (!open(call)) return { ai: false, why: 'not_ringing' }
  const agent = await getPhoneAgent(db, call.company_id)
  if (!answersDeclined(agent)) return { ai: false, why: 'off' }
  const [{ paused }, name, { data: integ }, { data: legs }] = await Promise.all([
    agentsPaused(db, call.company_id),
    resolveAgentName(db, userId, call.company_id).catch(() => ''),
    db.from('twilio_integrations').select('account_sid, auth_token').eq('company_id', call.company_id).maybeSingle(),
    db.from('call_legs').select('child_sid').eq('call_id', call.id).limit(100),
  ])
  if (!aiAnswerDecision(agent, { from: call.from_number || '', moment: 'declined', paused })) return { ai: false, why: 'off' }

  // Only while it's still ringing, checked by the database as it writes: a
  // teammate may be answering, or the ring may just have ended and the AI be
  // on the call already (whose own state lives in this same column).
  const declined: DeclinedNote = { at: new Date().toISOString(), by: userId, name: name || 'a team member' }
  const { data: noted } = await db.from('calls')
    .update({ routing_state: { ...(call.routing_state || {}), declined } })
    .eq('id', call.id).in('status', RINGING).is('ended_at', null).is('answered_by_user_id', null)
    .select('id')
  if (!noted?.length) return { ai: false, why: 'not_ringing' }

  if (integ?.account_sid && integ.auth_token) {
    const svc = new TwilioService(integ.account_sid, integ.auth_token)
    // Twilio only cancels a leg that's still ringing; one that was answered
    // this second carries on (and the call is theirs).
    const stop = (sid: string) => svc.cancelCall(sid).catch(() => null)
    const known = new Set((legs || []).map((l: any) => String(l.child_sid)))
    await Promise.all([
      ...Array.from(known).map(stop),
      // Any phone whose "ringing" note never reached us.
      svc.getRingingChildCallSids(call.twilio_call_sid).catch(() => [] as string[])
        .then(sids => Promise.all(sids.filter(s => !known.has(s)).map(stop))),
    ])
  }
  return { ai: true }
}

/**
 * The ring has ended: was it declined? With one phone ringing, Twilio can
 * report the end of the ring before the app's Decline has reached us, so wait
 * a moment for it, but only when it would change what happens next.
 */
export async function declinedNote(db: Db, callRowId: string, waitMs = 0): Promise<DeclinedNote | null> {
  const until = Date.now() + waitMs
  for (;;) {
    const { data } = await db.from('calls').select('routing_state').eq('id', callRowId).maybeSingle()
    const note = noteOf(data as any)
    if (note || Date.now() >= until) return note
    await new Promise(r => setTimeout(r, Math.min(300, Math.max(1, until - Date.now()))))
  }
}
