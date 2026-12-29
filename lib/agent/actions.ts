// The Universal Action Layer.
//
// Agents never touch the database or an integration directly. They request a
// named action; the engine checks it against the role and the policy engine,
// then runs it here. Actions are provider-agnostic: "get_order" doesn't care
// whether the order came from Shopify, WooCommerce or Prexty.
//
// Phase 1 wraps the Colvy AI assistant's proven read tools (same queries the
// staff assistant and the MCP server use) and adds the engine's own actions.
// Later phases add provider-backed actions (check_order_status, book_appointment…).

import { runReadTool, type AssistantContext } from '@/lib/ai-assistant/tools'
import { notifyCompany } from '@/lib/notify'
import type { ActionContext, ActionDef, ActionResult, JsonSchema, PolicyLimits } from './types'
import { AUTO_TOPICS } from './pilot'
import { serviceWindow } from '@/lib/whatsapp-core'
import { answerableFrom } from '@/lib/widget-access'
import { aboutCustomer } from '@/lib/chat-visible'
import { findCustomerOrders, checkOrderStatus } from './order-actions'
import { getBusinessHours } from './business-actions'
import { getReview, replyToReviewAction } from './review-actions'
import { getComment, replyToCommentAction } from './comment-actions'
import { getCart, sendCartFollowup } from './sales-actions'
import { getException, checkOrderTracking, sendOrderUpdate } from './ops-actions'
import { getOpportunity, sendSalesFollowup } from './followup-actions'
import { listServices, checkAvailability, findMyBookings, bookingLink, rescheduleBookingAction, cancelBookingAction } from './booking-actions'
import { sendAgentMessage } from './send'
import { addToWaitlistAction, waitlistReplyHold } from './waitlist-actions'
import { logUnanswered, isRealQuestion } from '@/lib/ai-unanswered'
import { upsertTask, capHold, AI_TASK_CAPS } from '@/lib/task-dedupe'

const obj = (properties: Record<string, any>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false })

// Read tools borrowed from the assistant. They take an AssistantContext; the
// agent is a system actor, so there's no signed-in user behind it.
function assistantCtx(ctx: ActionContext): AssistantContext {
  return {
    companyId: ctx.companyId, userId: '', userName: ctx.roleName, role: 'viewer',
    companyName: ctx.companyName, siteOrigin: ctx.siteOrigin,
    conversationId: ctx.conversationId, contactId: ctx.contactId,
    // The store number a caller rang (the phone agent sets it): stock is answered for that store first.
    dialledNumber: typeof ctx.scratch?.dialledNumber === 'string' ? ctx.scratch.dialledNumber : null,
  }
}

function readTool(key: string, description: string, input: JsonSchema, customerSafe: boolean): ActionDef {
  return {
    key, description, input, category: 'read', risk: 'low', maxAutonomy: 'autonomous', customerSafe,
    async run(ctx, args) {
      const data = await runReadTool(ctx.db, assistantCtx(ctx), key, args)
      if (data?.error) return { ok: false, error: String(data.error), data }
      return { ok: true, data }
    },
  }
}

// ── Reads ────────────────────────────────────────────────────────────────────

const getConversation: ActionDef = {
  key: 'get_conversation',
  description: 'The current conversation: channel, linked customer and the latest messages (oldest first).',
  input: obj({ limit: { type: 'integer', description: 'How many recent messages (default 20, max 40).' } }),
  category: 'read', risk: 'low', maxAutonomy: 'autonomous', customerSafe: true,
  async run(ctx, args) {
    if (!ctx.conversationId) return { ok: true, data: { conversation: null, note: 'This run has no conversation.' } }
    const limit = Math.min(Math.max(Number(args?.limit) || 20, 1), 40)
    const [{ data: conv }, { data: msgs }] = await Promise.all([
      ctx.db.from('conversations').select('id, company_id, channel, status, contact_id, visitor_id, assigned_name, sms_number, created_at').eq('company_id', ctx.companyId).eq('id', ctx.conversationId).maybeSingle(),
      ctx.db.from('messages').select('sender_type, sender_id, sender_name, content, is_internal, is_ai, created_at, metadata, delivery_channel, message_type, message_payload, attachments').eq('conversation_id', ctx.conversationId).order('created_at', { ascending: false }).limit(limit),
    ])
    if (!conv) return { ok: false, error: 'Conversation not found' }
    // In a website chat, not the texts and emails on the same conversation:
    // whoever is in the chat may not be who sent them (lib/chat-visible).
    const all = (msgs || []).reverse().filter((m: any) => !m.is_internal)
    // Nor, for someone who only typed the customer's details and now texts, what Colvy posted about that customer.
    const readable = (await answerableFrom<any>(ctx.db, conv, all, all.length > 0 && (msgs || []).length === limit)).filter((m: any) => !ctx.visitor || !aboutCustomer(m))
    const messages = readable.map((m: any) => ({
      from: m.sender_type === 'visitor' ? 'customer' : m.sender_type === 'agent' ? (m.is_ai ? 'ai' : 'staff') : 'system',
      text: String(m.content || '').slice(0, 1500), at: m.created_at,
    }))
    return { ok: true, data: { conversation: { id: conv.id, channel: conv.channel, status: conv.status, assignedTo: conv.assigned_name || null }, messages, ...(readable.length < all.length ? { note: 'Some texts or emails on this conversation are left out: whoever is in the website chat may not be who sent them. If they ask about those, hand over to a person.' } : {}) } }
  },
}

// ── Knowledge gaps ───────────────────────────────────────────────────────────
// A question the business's knowledge couldn't answer goes on AI Knowledge →
// Unanswered (source 'agent'), so the owner can fill the gap once. At most once
// per run, and only for live runs: a sandbox test isn't a customer asking.
// Only runs a customer started by writing (a message, a review, a comment, or a
// lead, whose message is the customer's own enquiry): cart, quote and order
// runs are the business reaching out, and an agent's own search there isn't a
// customer's question.

const customerWrote = (input: { kind?: string } | undefined) => !input?.kind || ['review', 'comment', 'lead'].includes(input.kind)

async function logKnowledgeGap(ctx: ActionContext) {
  if (ctx.mode !== 'live' || ctx.scratch.gapLogged || !customerWrote(ctx.scratch.runInput)) return
  ctx.scratch.gapLogged = true
  // The customer's own words when they read as a question, else what the agent searched for.
  const candidates = [String(ctx.scratch.runInput?.message || ''), ...((ctx.scratch.knowledgeGaps || []) as string[])]
  const text = candidates.find(t => t && isRealQuestion(t))
  if (text) await logUnanswered(ctx.db, ctx.companyId, text, { source: 'agent', conversationId: ctx.conversationId })
}

/**
 * End of a run: log the gap when a reply said it couldn't answer (knowledge_gap
 * on the reply), or when every knowledge search came up empty and the agent
 * didn't answer some other way. A reply (sent, or waiting for the team) with no
 * hand-over means it answered from something else, like Business Memory, stock
 * or opening hours. A reply AND a hand-over is the "say you'll check with the
 * team and escalate" path, so that still logs.
 */
export async function flushKnowledgeGaps(ctx: ActionContext) {
  const s = ctx.scratch
  if (s.gapReply || (s.knowledgeGaps?.length && !s.knowledgeFound && (!s.replied || s.escalated))) await logKnowledgeGap(ctx)
}

/** An action that answers the customer (a message, a public reply, a follow-up), as opposed to handing over. */
export const isCustomerReply = (a: ActionDef) => a.category === 'communicate' && a.key !== 'escalate_to_human'

/**
 * Whether the agent is told when to set knowledge_gap (the engine's rules): a
 * customer asked something, and one of its replies can say it couldn't answer.
 * One rule for every role, so a holding or deflecting reply is flagged the same
 * way whichever agent wrote it; cart, quote and order runs never see it.
 */
export function asksForKnowledgeGaps(actions: ActionDef[], runInput: { kind?: string } | undefined): boolean {
  return customerWrote(runInput) && actions.some(a => isCustomerReply(a) && !!a.input.properties?.knowledge_gap)
}

/**
 * The engine calls this for each action it runs, records or queues for the
 * team. A reply answers the customer, unless it says (knowledge_gap) that the
 * business's knowledge didn't cover the question: an "I'll check", or "send us
 * a message" under a review or comment.
 */
export function noteReply(ctx: ActionContext, action: ActionDef, input: { knowledge_gap?: unknown; text?: unknown } | null | undefined) {
  if (!isCustomerReply(action)) return
  if (input?.knowledge_gap === true) ctx.scratch.gapReply = true
  else ctx.scratch.replied = true
  if (typeof input?.text === 'string') (ctx.scratch.replyTexts ||= []).push(input.text)
}

// A reply that tells the customer the team will pick it up ("I've asked the
// team to check…", "the team will email you back").
const TEAM_PROMISE = [
  /\b(i(?:'|’)?ve|i have|we(?:'|’)?ve|we have|i(?:'|’)ll|i will|i(?:'|’)m|i am)\s+(?:just\s+)?(asked|asking|let|letting|told|passed|passing|flagged|flagging|checking with|check with|get|getting)\b[^.!?]{0,40}\b(the|our)\s+team\b/i,
  /\b(check|checking|confirm|confirming)\s+(this\s+|that\s+|it\s+)?with\s+(the|our)\s+team\b/i,
  /\b(the|our)\s+team\s+(will|’ll|'ll|can|is going to)\b/i,
  /\b(someone|a team member|one of (the|our) team)\s+will\s+(get back|be in touch|contact|call|email|text|reply|follow up|let you know)/i,
]
export const promisesTeamFollowUp = (text: string) => TEAM_PROMISE.some(re => re.test(text || ''))

/**
 * Why this run should have handed over but didn't call escalate_to_human, or
 * null. Without a hand-off the team never sees a note in the conversation (on
 * any channel), however the run ended.
 */
export function missedHandoff(ctx: ActionContext, outcome: string): string | null {
  if (ctx.scratch.escalated) return null
  if (outcome === 'escalated') return 'The run ended as handed to the team, without a hand-off.'
  const promised = (ctx.scratch.replyTexts || []).some((t: string) => promisesTeamFollowUp(t))
  if (promised && !ctx.scratch.done?.create_task) return 'The reply told the customer the team would follow up.'
  return null
}

const askKnowledgeBase = readTool('ask_knowledge', 'Search the business’s own knowledge (help articles, facts, files, website). Use before answering any question about policies, products or services.', obj({ question: { type: 'string' } }, ['question']), true)
const askKnowledge: ActionDef = {
  ...askKnowledgeBase,
  async run(ctx, args) {
    const r = await askKnowledgeBase.run(ctx, args)
    // Logged at the end of the run (flushKnowledgeGaps), so a later search that
    // does find the answer means it was never a gap.
    if (r.ok && r.data?.found === false) (ctx.scratch.knowledgeGaps ||= []).push(String(args?.question || '').slice(0, 300))
    if (r.ok && r.data?.found === true) ctx.scratch.knowledgeFound = true
    return r
  },
}

const getContactBase = readTool('get_contact', 'A customer’s saved details by contact id.', obj({ contactId: { type: 'string' } }, ['contactId']), true)
const getContact: ActionDef = {
  ...getContactBase,
  async run(ctx, args) {
    // Not to someone who may not be them: in a website chat, all there is, is what they typed (lib/chat-identity).
    if (ctx.customerVerification === 'unknown') return { ok: true, data: { contact: null, note: 'They aren’t confirmed as a saved customer, so no saved details are shown. Go by what they’ve told you.' } }
    return getContactBase.run(ctx, args)
  },
}

const READS: ActionDef[] = [
  getConversation,
  getContact,
  askKnowledge,
  readTool('check_stock', 'Live stock for a product by name or SKU, with each product’s productId (for add_to_waitlist). Where the business has set up stock by store, each product also lists stores (its stock at each store) and storeStock says which store the customer asked about or this conversation belongs to: then answer per store, e.g. “We have 3 at Richmond and none at Fitzroy.”', obj({ query: { type: 'string' }, store: { type: 'string', description: 'The store or suburb the customer asked about, if they named one (e.g. “Richmond”).' } }, ['query']), true),
  // Staff-only lookups: they search across ALL customers, so a customer-facing
  // role must not use them in live mode (customer roles use
  // find_customer_orders / check_order_status instead).
  readTool('search_contacts', 'Find customers by name, email or phone (searches all customers — staff use).', obj({ query: { type: 'string' }, limit: { type: 'integer' } }, ['query']), false),
  readTool('search_orders', 'Find orders by number, customer name, email or phone (searches all orders — staff use).', obj({ query: { type: 'string' }, limit: { type: 'integer' } }, ['query']), false),
  readTool('get_order', 'One order’s details, status, items and tracking, by order number or id.', obj({ orderId: { type: 'string', description: 'Order number or id' } }, ['orderId']), false),
  readTool('search_conversations', 'Find recent conversations (staff use).', obj({ query: { type: 'string' }, limit: { type: 'integer' } }), false),
  readTool('search_tasks', 'Find open tasks (staff use).', obj({ query: { type: 'string' }, limit: { type: 'integer' } }), false),
]

// ── Writes ───────────────────────────────────────────────────────────────────

// What create_task passes to lib/task-dedupe (shared by the run and the cap check).
async function taskInput(ctx: ActionContext, args: any) {
  const title = String(args?.title || '').trim().slice(0, 200)
  const details = String(args?.details || '').trim().slice(0, 2000)
  // The outlet the work belongs to: the conversation's outlet, else (an
  // Operations Agent order task) the order's store.
  let locationId: string | null = null
  if (ctx.conversationId) {
    const { data: conv } = await ctx.db.from('conversations').select('assigned_location_id').eq('company_id', ctx.companyId).eq('id', ctx.conversationId).maybeSingle()
    locationId = conv?.assigned_location_id || null
  }
  if (!locationId && ctx.scratch.opsOrder?.id) {
    const { data: o } = await ctx.db.from('orders').select('store_location_id').eq('company_id', ctx.companyId).eq('id', ctx.scratch.opsOrder.id).maybeSingle()
    locationId = o?.store_location_id || null
  }
  return {
    companyId: ctx.companyId, conversationId: ctx.conversationId, contactId: ctx.contactId,
    // The Operations Agent's tasks link to the order it's looking at.
    orderId: ctx.scratch.opsOrder?.id || (/^[0-9a-f-]{36}$/i.test(String(args?.orderId || '')) ? args.orderId : null),
    title, details, steps: Array.isArray(args?.steps) ? args.steps.map((x: any) => String(x || '')).slice(0, 12) : [],
    // Only a task this run was shown (OPEN TASKS, or get_exception's openTasks).
    existingTaskId: typeof args?.existingTaskId === 'string' ? args.existingTaskId : null,
    allowedTaskIds: Array.isArray(ctx.scratch.offeredTaskIds) ? ctx.scratch.offeredTaskIds : [],
    priority: ['low', 'high'].includes(args?.priority) ? args.priority : 'normal', dueDate: args?.dueDate || null,
    locationId, createdBy: ctx.roleName, source: 'agent', actorName: ctx.roleName, sourceLabel: 'AI agent',
    caps: ctx.scratch.taskCapExempt ? null : AI_TASK_CAPS,
  }
}

const createTask: ActionDef = {
  key: 'create_task',
  description: 'Create a task for the team: a real to-do a person must do later (call back, order stock, arrange payment, chase a supplier, fix an order). Not for anything already done in this conversation, a reply you sent, or information only, and not for “wait for the customer” with nothing for staff to do (make that a step of the related task). A back-in-stock request: if add_to_waitlist is one of your actions, use it instead. One job is one task: put its steps in steps. If an open task already covers the job, pass its id as existingTaskId and the steps are added to its checklist. Similar open tasks are found and added to automatically, so the result may say it updated a task instead. Linked to this conversation automatically.',
  input: obj({
    title: { type: 'string', description: 'The job, in one short line (e.g. “Texas Holy Rock order for Shery”).' },
    details: { type: 'string', description: 'Context a team member needs.' },
    steps: { type: 'array', items: { type: 'string' }, description: 'The steps of this one job, as checklist items (optional).' },
    existingTaskId: { type: 'string', description: 'An open task you were shown (OPEN TASKS, or openTasks from get_exception) that already covers this job: the steps are added to it instead of a new task.' },
    priority: { type: 'string', enum: ['low', 'normal', 'high'] },
    dueDate: { type: 'string', description: 'YYYY-MM-DD (optional).' },
    orderId: { type: 'string', description: 'Related order id (optional).' },
  }, ['title']),
  category: 'internal_write', risk: 'low', maxAutonomy: 'autonomous', customerSafe: true,
  // Over the daily cap for AI-made tasks and not part of an open task: a person
  // decides (Needs You) instead of it being made — or glued onto another task.
  async autoCheck(ctx, args) {
    if (ctx.scratch.taskCapExempt) return null
    return capHold(ctx.db, await taskInput(ctx, args))
  },
  async describe(_ctx, args) {
    const steps = Array.isArray(args?.steps) ? args.steps.filter(Boolean) : []
    return `New task: ${String(args?.title || '').slice(0, 160)}${steps.length ? ` — ${steps.slice(0, 6).join('; ')}` : ''}`
  },
  async run(ctx, args) {
    const input = await taskInput(ctx, args)
    if (!input.title) return { ok: false, error: 'A task needs a title.' }
    // New, or onto the open task it duplicates (lib/task-dedupe).
    const r = await upsertTask(ctx.db, input)
    if (!r.ok) return { ok: false, error: r.error || 'Could not create the task.' }
    if (r.action === 'held' || r.action === 'skipped') {
      // Not handled: say so plainly, so the agent can't claim it was.
      return { ok: false, error: `No task was made: ${r.reason || 'held back'} Don’t tell anyone a task exists — escalate_to_human if a person needs to know.` }
    }
    if (r.action === 'updated' && ctx.visitor) {
      // Which job it was is the team's business, not this visitor's (lib/chat-identity).
      return { ok: true, data: { created: false, updated: true, note: 'The team already has this job open, so it was added to that.' }, summary: r.summary }
    }
    if (r.action === 'updated') {
      // No entity on the step: "Why?" on the task still opens the run that made it.
      return {
        ok: true,
        data: { created: false, updated: true, taskId: r.taskId, task: r.title, addedSteps: r.added, reason: r.reason, note: r.added.length ? `Added to the open task “${r.title}” instead of making a new one.` : `The open task “${r.title}” already covers this — nothing added.` },
        summary: r.summary,
      }
    }
    return { ok: true, data: { created: true, taskId: r.taskId, ...(r.added.length ? { steps: r.added } : {}), ...(input.locationId ? { outletId: input.locationId } : {}) }, entityType: 'task', entityId: r.taskId, summary: r.summary }
  },
}

const TOPICS = ['opening_hours', 'order_status', 'stock', 'store_info', 'booking', 'other']

// Before the agent sends a reply on its own: is it a topic the business
// allowed, is it backed by a live lookup made in this run, and is nobody else
// handling the conversation? Otherwise a person approves it.
async function sendOnItsOwn(ctx: ActionContext, args: any, limits: PolicyLimits): Promise<string | null> {
  const topic = TOPICS.includes(args?.topic) ? String(args.topic) : 'other'
  const allowed = Array.isArray(limits.topics) ? limits.topics : []
  if (topic === 'other') return 'Not one of the topics it may answer on its own, so a person approves it.'
  if (!allowed.includes(topic)) return `Replies about ${AUTO_TOPICS[topic]?.label.toLowerCase() || topic} aren’t switched on to send on their own, so a person approves it.`

  const done = ctx.scratch.done || {}
  const grounded =
    topic === 'opening_hours' ? (done.get_business_hours?.places?.length || 0) > 0
      : topic === 'order_status' ? (ctx.scratch.orderVerdicts?.length || 0) > 0 && ctx.scratch.orderVerdicts.every((v: string) => v === 'normal')
        // A waiting-list confirmation is backed by the add itself (or finding them already on it, or in stock);
        // an add that hasn't happened holds the reply (waitlistReplyHold, below).
        : topic === 'stock' ? (done.check_stock?.products?.length || 0) > 0 || !!(done.add_to_waitlist?.added || done.add_to_waitlist?.alreadyWaiting || done.add_to_waitlist?.inStock)
          : topic === 'store_info' ? done.ask_knowledge?.found === true
            : topic === 'booking' ? !!(done.check_availability || done.find_my_bookings || done.list_services || done.booking_link)
              : false
  if (!grounded) {
    return topic === 'order_status' && ctx.scratch.orderVerdicts?.length
      ? 'The order needs a look, so a person approves the reply.'
      : `It didn’t check ${AUTO_TOPICS[topic].needs.replace(/_/g, ' ')} in this run, so a person approves it.`
  }
  if (ctx.scratch.escalated) return 'It also handed this to the team, so a person approves the reply.'
  const wl = waitlistReplyHold(ctx)
  if (wl) return wl
  if (!ctx.conversationId) return null

  const [{ data: conv }, { data: human }, { data: lastIn }] = await Promise.all([
    ctx.db.from('conversations').select('ai_enabled, channel').eq('company_id', ctx.companyId).eq('id', ctx.conversationId).maybeSingle(),
    ctx.scratch.startedAt
      ? ctx.db.from('messages').select('id, metadata').eq('conversation_id', ctx.conversationId).eq('sender_type', 'agent').eq('is_ai', false).gt('created_at', ctx.scratch.startedAt).limit(5)
      : Promise.resolve({ data: [] }),
    ctx.db.from('messages').select('created_at').eq('conversation_id', ctx.conversationId).eq('sender_type', 'visitor').order('created_at', { ascending: false }).limit(1),
  ])
  // Meta allows automated replies only within 24 hours of the customer's last message.
  if (['facebook', 'instagram'].includes(String(conv?.channel || '')) && lastIn?.[0]?.created_at && Date.now() - new Date(lastIn[0].created_at).getTime() > 23 * 3600_000) {
    return 'Meta only allows automatic replies within 24 hours of the customer’s message, so a person sends it.'
  }
  // WhatsApp: free-form messages only inside the 24-hour window (lib/whatsapp-core).
  if (String(conv?.channel || '') === 'whatsapp' && !serviceWindow(lastIn?.[0]?.created_at || null).open) {
    return 'The WhatsApp 24-hour window has closed, so only a person can send an approved template now.'
  }
  if (conv?.ai_enabled === false) return 'AI replies are switched off for this conversation, so a person approves it.'
  // The automatic missed-call text (lib/missed-call-text) isn't anyone replying.
  if (human?.some((m: any) => !m.metadata?.missed_call_text)) return 'Someone on the team replied meanwhile, so a person approves it.'

  const perHour = limits.max_per_conversation_per_hour
  if (perHour) {
    const { count } = await ctx.db.from('agent_steps').select('id', { count: 'exact', head: true })
      .eq('company_id', ctx.companyId).eq('action_key', 'send_message').eq('decision', 'allowed').neq('autonomy', 'external').eq('entity_id', ctx.conversationId)
      .gte('created_at', new Date(Date.now() - 3600_000).toISOString())
    if ((count || 0) >= perHour) return `Already sent ${perHour} repl${perHour === 1 ? 'y' : 'ies'} on its own in this conversation this hour, so a person approves it.`
  }
  return null
}

const sendMessage: ActionDef = {
  key: 'send_message',
  description: 'Reply to the customer in this conversation. Plain text, no markdown. This is the ONLY way to talk to the customer. Say what the reply is about in topic.',
  input: obj({
    text: { type: 'string', description: 'The message to send.' },
    topic: { type: 'string', enum: TOPICS, description: 'What the reply answers: opening_hours, order_status, stock, store_info (from the business’s knowledge), booking (services, times, their bookings), or other.' },
    knowledge_gap: { type: 'boolean', description: 'true when this reply doesn’t answer the customer’s question because the business’s knowledge doesn’t cover it (you only say you’ll check with the team).' },
  }, ['text', 'topic']),
  category: 'communicate', risk: 'medium', maxAutonomy: 'act_within_limits', customerSafe: true,
  autoCheck: sendOnItsOwn,
  async run(ctx, args) {
    if (!ctx.conversationId) return { ok: false, error: 'No conversation to reply in.' }
    const r = await sendAgentMessage(ctx.db, { companyId: ctx.companyId, conversationId: ctx.conversationId, text: String(args?.text || ''), runId: ctx.runId, agentName: ctx.roleName.replace(/^Colvy /, '') })
    return r.ok ? { ok: true, data: { sent: true, channel: r.channel }, entityType: 'conversation', entityId: ctx.conversationId, summary: 'Replied to the customer' } : { ok: false, error: r.error }
  },
}

const escalateToHuman: ActionDef = {
  key: 'escalate_to_human',
  description: 'Hand this to the team when you are unsure, the customer is upset, it needs a decision or anything looks wrong. Always allowed.',
  // Not called "reason": the engine adds a "reason" field to every action
  // (the model's own explanation for the audit trail) and strips it out.
  input: obj({
    message_for_team: { type: 'string', description: 'Why a person is needed, in one or two sentences the team will read.' },
    urgency: { type: 'string', enum: ['normal', 'high'] },
    knowledge_gap: { type: 'boolean', description: 'true when you are handing over because the business’s knowledge doesn’t answer the customer’s question.' },
  }, ['message_for_team']),
  category: 'communicate', risk: 'low', maxAutonomy: 'autonomous', customerSafe: true,
  async run(ctx, args) {
    const why = String(args?.message_for_team || '').trim().slice(0, 500) || 'Needs a person.'
    if (ctx.conversationId) {
      await ctx.db.from('conversation_events').insert({
        conversation_id: ctx.conversationId, company_id: ctx.companyId, event_type: 'ai_update',
        actor_name: ctx.roleName, detail: `Handed to the team — ${why}`, metadata: { agent_run_id: ctx.runId, urgency: args?.urgency || 'normal' },
      }).then(() => {}, () => {})
      await ctx.db.from('conversations').update({ ai_enabled: false }).eq('company_id', ctx.companyId).eq('id', ctx.conversationId).then(() => {}, () => {})
    }
    await notifyCompany({ db: ctx.db, companyId: ctx.companyId, type: 'agent_escalation', message: `${ctx.roleName} needs a person: ${why}`, actorName: ctx.roleName, conversationId: ctx.conversationId || undefined })
    // Handed over for want of an answer → the owner's unanswered-questions list.
    if (args?.knowledge_gap === true) await logKnowledgeGap(ctx)
    return { ok: true, data: { escalated: true }, entityType: ctx.conversationId ? 'conversation' : undefined, entityId: ctx.conversationId || undefined, summary: `Escalated: ${why}` }
  },
}

// Ends the run. Handled by the engine itself; never reaches run().
export const FINISH_ACTION: ActionDef = {
  key: 'finish',
  description: 'Call this last, once you are done. Summarise what you did and why, for the business owner.',
  input: obj({
    outcome: { type: 'string', enum: ['replied', 'escalated', 'needs_info', 'no_action'] },
    intent: { type: 'string', description: 'What the customer wanted, e.g. order_status, product_question, booking, complaint, other.' },
    summary: { type: 'string', description: 'Two or three plain sentences: what was asked, what you found, what you did and why.' },
  }, ['outcome', 'summary']),
  category: 'control', risk: 'low', maxAutonomy: 'autonomous', customerSafe: true,
  async run() { return { ok: true } },
}

const ALL: ActionDef[] = [...READS, findCustomerOrders, checkOrderStatus, getBusinessHours, getReview, replyToReviewAction, getComment, replyToCommentAction, listServices, checkAvailability, findMyBookings, bookingLink, rescheduleBookingAction, cancelBookingAction, getCart, sendCartFollowup, getOpportunity, sendSalesFollowup, getException, checkOrderTracking, sendOrderUpdate, createTask, addToWaitlistAction, sendMessage, escalateToHuman, FINISH_ACTION]
export const ACTIONS: Record<string, ActionDef> = Object.fromEntries(ALL.map(a => [a.key, a]))

export function getAction(key: string): ActionDef | null {
  return ACTIONS[key] || null
}

/** Light check of model-supplied input against the action's schema. */
export function validateInput(action: ActionDef, input: any): string | null {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return 'Input must be an object.'
  for (const req of action.input.required || []) {
    const v = input[req]
    if (v == null || (typeof v === 'string' && !v.trim())) return `Missing “${req}”.`
  }
  for (const [k, v] of Object.entries(input)) {
    const spec = action.input.properties[k]
    if (!spec) continue
    if (spec.type === 'string' && typeof v !== 'string') return `“${k}” must be text.`
    if (spec.type === 'integer' && !Number.isInteger(v)) return `“${k}” must be a whole number.`
    if (spec.type === 'array' && !Array.isArray(v)) return `“${k}” must be a list.`
    if (spec.enum && !spec.enum.includes(v)) return `“${k}” must be one of ${spec.enum.join(', ')}.`
  }
  return null
}

export type { ActionResult }
