// Sending an agent's message to the customer — the one path, whether a person
// approved the suggestion or the agent acted within its limits.
//
//   SMS and website chat → Colvy AI's delivery (lib/ai-live-reply.sendAiReply):
//                          a text, or the message in the widget.
//   Email                → the conversation's mailbox (Gmail or the business's
//                          domain), threaded onto the customer's email, the same
//                          way the inbox replies (/api/email/reply).
//   Facebook / Instagram → the Page or Instagram account (/api/meta/send).
//   WhatsApp             → the business's WhatsApp sender (lib/whatsapp), free
//                          text inside the 24-hour window only; outside it the
//                          send is refused and a person sends a template.
//
// Either way the message is saved on the thread, marked as the agent's.

import { sendAiReply } from '@/lib/ai-live-reply'
import { internalHeaders } from '@/lib/internal-call'
import { sendWhatsApp } from '@/lib/whatsapp'
import { isWebsiteChat } from '@/lib/widget-access'

const origin = () => (process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com').replace(/\/$/, '')

export async function sendAgentMessage(db: any, opts: {
  companyId: string
  conversationId: string
  text: string
  runId: string
  approvedBy?: { id: string | null; name: string | null } | null
  edited?: boolean
  agentName?: string | null
  /** Reply on this channel instead of the conversation's (default: the run's input.channel). */
  channel?: string | null
  /** The message's metadata instead of the agent's (automations label their own replies). Keep agent_name in it. */
  meta?: Record<string, any> | null
}): Promise<{ ok: boolean; error?: string; channel?: string }> {
  const raw = String(opts.text || '').trim()
  if (!raw) return { ok: false, error: 'Nothing to send.' }
  const [{ data: conv }, { data: co }] = await Promise.all([
    db.from('conversations').select('id, channel, sms_number, contact_id, company_id, visitor_id').eq('id', opts.conversationId).eq('company_id', opts.companyId).maybeSingle(),
    db.from('companies').select('name').eq('id', opts.companyId).maybeSingle(),
  ])
  if (!conv) return { ok: false, error: 'Conversation not found.' }
  const meta = opts.meta ? { agent_name: opts.agentName || 'Automation', ...opts.meta } : { agent_run_id: opts.runId, agent_name: opts.agentName || 'Support Agent', approved_by: opts.approvedBy?.name || null, approved_by_id: opts.approvedBy?.id || null, edited: !!opts.edited }
  // The channel the customer wrote on, recorded on the run: an email threaded
  // onto an order (chat) conversation is answered by email.
  let runChannel: string | null = null
  if (!opts.channel && opts.runId) {
    try {
      const { data: run } = await db.from('agent_runs').select('input').eq('id', opts.runId).eq('company_id', opts.companyId).maybeSingle()
      runChannel = run?.input?.channel ? String(run.input.channel) : null
    } catch { /* fall back to the conversation's channel */ }
  }
  // …and a text by text, though they've written in the website chat since: it
  // may say what only the customer should read (lib/chat-identity).
  const asked = opts.channel || runChannel
  const channel = asked === 'email' ? 'email' : asked === 'sms' && isWebsiteChat(conv) ? 'sms' : String(conv.channel || 'chat')
  const businessName = co?.name || 'Us'
  const text = raw.slice(0, channel === 'email' ? 4000 : 1600)   // an email can say a little more

  if (['sms', 'widget', 'chat'].includes(channel)) {
    return sendAiReply(db, { conv: { ...conv, channel }, companyId: opts.companyId, businessName, text, meta })
  }
  if (channel === 'whatsapp') {
    const r = await sendWhatsApp(db, { companyId: opts.companyId, conversationId: conv.id, text, senderName: businessName, sentBy: meta.agent_name, isAi: true, metadata: meta })
    return r.ok ? { ok: true, channel } : { ok: false, error: r.error, channel }
  }
  if (channel !== 'email' && channel !== 'facebook' && channel !== 'instagram') {
    return { ok: false, error: `Agent replies on ${channel} aren’t supported yet — reply from the inbox.` }
  }

  // Send first, then record — a reply that didn't go out never shows as sent.
  const isEmail = channel === 'email'
  let out: any = {}
  try {
    const res = await fetch(`${origin()}${isEmail ? '/api/email/reply' : '/api/meta/send'}`, {
      method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ conversationId: conv.id, content: text, agentName: businessName, skipChatMessage: true }),
    })
    out = await res.json().catch(() => ({}))
    if (!res.ok || out?.error) return { ok: false, error: out?.error || `The ${isEmail ? 'email' : 'message'} couldn’t be sent.`, channel }
  } catch (e: any) {
    return { ok: false, error: e?.message || `The ${isEmail ? 'email' : 'message'} couldn’t be sent.`, channel }
  }
  await db.from('messages').insert({
    conversation_id: conv.id, company_id: opts.companyId, sender_type: 'agent', sender_name: businessName,
    content: text, is_ai: true, is_read: true, delivery_channel: channel, metadata: meta,
    ...(isEmail
      ? { ...(out.via === 'gmail' ? { gmail_message_id: out.id || null, email_message_id: out.messageId || null } : { email_message_id: out.id || null }), email_subject: out.subject || null }
      : { meta_message_id: out.id || null }),
  })
  await db.from('conversations').update({ last_message: text.slice(0, 200), last_message_at: new Date().toISOString() }).eq('id', conv.id)
  return { ok: true, channel }
}
