import type { SupabaseClient } from '@supabase/supabase-js'
import { getUserRole, canEdit, canAccessBilling } from '@/lib/permissions'
import { deliverAutomatedMessage } from '@/lib/channel-fallback'
import { internalHeaders } from '@/lib/internal-call'
import { logAiEvent } from '@/lib/ai-assistant/audit'
import { mapWooStatus, mapWooPayment, statusMeta } from '@/lib/orders'
import { WooCommerceService } from '@/lib/woocommerce-service'
import { shopifyCheckStock, wooStoreStock } from '@/lib/outlet-stock-server'
import { prextyIntegration, prextyCheckStock } from '@/lib/prexty-catalogue'
import { storesText } from '@/lib/outlet-stock'
import { replyToReview } from '@/lib/google-business'
import { loadCompanyPublic, createInvite, bookingPageUrl } from '@/lib/booking'
import { smartSearchKnowledge } from '@/lib/ai-knowledge'
import { upsertTask } from '@/lib/task-dedupe'
import { BUILDER_TOOLS, BUILDER_TOOL_NAMES, runBuilderAction, runBuilderRead } from '@/lib/ai-assistant/builders'
import { proposeMemory } from '@/lib/agent/business-memory'
import { STAFF_FILTER } from '@/lib/team-list'
import { staffUserIds } from '@/lib/company-access'
import { resolveWaitlistProduct, unresolvedText, addToWaitlist, isInStock, wooOptions } from '@/lib/waitlist-add'
import { assistantAddedBy, waitlistEntryHref } from '@/lib/waitlist-ai'
import { applyNoteChange, aiLogEntry, htmlToText, newItemId, textToHtml, type NoteChange } from '@/lib/note-ai'

// ─────────────────────────────────────────────────────────────────────────────
// Colvy AI assistant — controlled tool layer.
//
// SECURITY: the model can only REQUEST one of these named tools with typed args.
// It never runs SQL or hits arbitrary APIs. Every handler runs server-side under
// the service-role client, and every write re-checks the caller's company
// membership and role here — the prompt is never the security boundary.
//
// Safety levels:
//   'read'      — lookups, run inline during the tool loop, fed back to the model
//   'immediate' — reversible internal writes (task/reminder/event); execute now
//   'confirm'   — external/sensitive (send_message); the loop STOPS and returns a
//                 preview; nothing happens until the user confirms via /execute
// ─────────────────────────────────────────────────────────────────────────────

export type AssistantContext = {
  companyId: string
  userId: string
  userName: string
  role: string
  companyName: string
  siteOrigin: string
  currentRoute?: string | null
  contactId?: string | null
  conversationId?: string | null
  orderId?: string | null
  callId?: string | null
  outletId?: string | null
  ticketId?: string | null
  /** The note open on the Notes page: "this note", "the checklist". */
  noteId?: string | null
  /** The business number the customer rang (phone AI): its store answers stock questions first. */
  dialledNumber?: string | null
}

export type ToolSafety = 'read' | 'immediate' | 'confirm'

type ToolDef = { name: string; description: string; safety: ToolSafety; input_schema: any }

// The tool registry exposed to the model. Descriptions are terse and action-
// oriented — this is a command interface, not a chatbot.
export const ASSISTANT_TOOLS: ToolDef[] = [
  {
    name: 'search_contacts', safety: 'read',
    description: "Find contacts (customers/suppliers) by name, email or phone. Use this to resolve a person the user names, e.g. 'Lacey Evans'. Returns matches; if more than one, ask the user which one.",
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'name, email or phone fragment' }, limit: { type: 'number' } }, required: ['query'] },
  },
  {
    name: 'get_contact', safety: 'read',
    description: 'Get one contact by id (name, email, phone, relationship, outlet).',
    input_schema: { type: 'object', properties: { contactId: { type: 'string' } }, required: ['contactId'] },
  },
  {
    name: 'search_outlets', safety: 'read',
    description: "Find the company's outlets/stores by name or suburb (e.g. 'Oakleigh'). Returns matching outlets with ids.",
    input_schema: { type: 'object', properties: { query: { type: 'string' } } },
  },
  {
    name: 'get_outlet_members', safety: 'read',
    description: "Get the team members whose home outlet is the given outlet — use to 'assign to all <outlet> team members'.",
    input_schema: { type: 'object', properties: { outletId: { type: 'string' } }, required: ['outletId'] },
  },
  {
    name: 'search_team_members', safety: 'read',
    description: 'Find team members by name or email, to resolve an assignee the user names.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } } },
  },
  {
    name: 'search_orders', safety: 'read',
    description: "Find orders by number, customer name/email, or status. Use to answer 'show pending orders', 'orders for Lacey', 'find order RA-10284'. Returns matches with ids — resolve the exact order before acting on it.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'order number, customer name or email' },
        status: { type: 'string', description: "operational status: awaiting_shipment | packed | on_hold | shipped | cancelled | refunded" },
        paymentStatus: { type: 'string', enum: ['paid', 'pending', 'refunded', 'failed'] },
        outletId: { type: 'string', description: "only orders assigned to this outlet, or 'none' for orders with no outlet" },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'get_order', safety: 'read',
    description: 'Get one order in full — status, payment, totals and line items. Accepts the order id or the human order number.',
    input_schema: { type: 'object', properties: { orderId: { type: 'string', description: 'order id or order number' } }, required: ['orderId'] },
  },
  {
    name: 'search_conversations', safety: 'read',
    description: "Find inbox conversations/enquiries by customer name or subject. Returns ids so you can act on one (e.g. reply).",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        status: { type: 'string', enum: ['open', 'assigned', 'resolved', 'closed'] },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'search_calls', safety: 'read',
    description: "Find recent calls, optionally by customer, agent, or direction. Use to answer 'my last call with X' or 'calls today'. Returns ids for get_call_summary.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'customer name or phone number' },
        direction: { type: 'string', enum: ['inbound', 'outbound'] },
        contactId: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'get_call_summary', safety: 'read',
    description: 'Get a call\'s AI summary, action items, sentiment, who handled it and how long it ran.',
    input_schema: { type: 'object', properties: { callId: { type: 'string' } }, required: ['callId'] },
  },
  {
    name: 'search_tasks', safety: 'read',
    description: "Find tasks to act on (e.g. before marking one done or reassigning it). Filter to the user's own tasks with mineOnly.",
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        mineOnly: { type: 'boolean', description: 'only tasks assigned to the current user' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'done'] },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'get_report', safety: 'read',
    description: "Business performance for a period — order count, revenue, average order value, units, fulfilment rate, top products and channel split. Use for 'how did we do this week', 'sales this month', 'today's numbers'.",
    input_schema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['today', 'yesterday', '7d', '30d', '90d', 'month', 'all'], description: 'defaults to 7d' },
      },
    },
  },
  {
    name: 'check_stock', safety: 'read',
    description: "Check a product's live stock level and price in the store (WooCommerce or Shopify), by name or SKU. Where the business has set up stock by store, each product also lists its stock at each store (stores) — pass store when the user asks about one store or suburb.",
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'product name or SKU' }, store: { type: 'string', description: 'a store or suburb asked about (optional), e.g. Richmond' } }, required: ['query'] },
  },
  {
    name: 'list_out_of_stock', safety: 'read',
    description: "List items currently flagged out of stock (open stock alerts) across orders, optionally for one outlet.",
    input_schema: { type: 'object', properties: { outletId: { type: 'string' }, limit: { type: 'number' } } },
  },
  {
    name: 'create_task', safety: 'immediate',
    description: 'Create a task. Reversible. Optionally due-dated, assigned to specific team members and/or an outlet, and linked to an order or conversation. One job is one task: put its steps in steps (a checklist). If a similar task is already open for the same customer or order, the steps are added to it instead and the result says so — tell the user which task; pass createAnyway only if they then ask for a separate task.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        steps: { type: 'array', items: { type: 'string' }, description: 'checklist items for this job' },
        createAnyway: { type: 'boolean', description: 'make a new task even if a similar one is open' },
        dueDate: { type: 'string', description: 'ISO 8601 date/time, or omit' },
        assigneeUserIds: { type: 'array', items: { type: 'string' }, description: 'team member user ids' },
        outletId: { type: 'string', description: 'link to an outlet' },
        priority: { type: 'string', enum: ['low', 'normal', 'high'] },
        linkOrderId: { type: 'string' },
        linkConversationId: { type: 'string' },
      },
      required: ['title'],
    },
  },
  {
    name: 'add_to_waitlist', safety: 'immediate',
    description: "Put a customer on the back-in-stock waiting list for a product, so they get one text (or email) when it's back — for 'add Thi to the waitlist for the red bristlenose'. Find the product with check_stock first and pass its productId — for a product with sizes/options, the option's productId (a name only works when it is exactly one product's name; otherwise you get the close matches or the options to ask about). Resolve a named customer with search_contacts and pass contactId; with neither, it's the open conversation's customer. Won't add someone for an item that's in stock, or who opted out of texts and has no email. Internal: just do it.",
    input_schema: {
      type: 'object',
      properties: {
        productId: { type: 'string', description: 'productId from check_stock (or a close match this tool listed)' },
        productName: { type: 'string', description: 'the product name, as check_stock shows it' },
        variantId: { type: 'string', description: 'Shopify size/option id, optional' },
        contactId: { type: 'string', description: 'the customer, from search_contacts; omit for the open conversation' },
        phone: { type: 'string', description: 'only for someone who is not a saved contact' },
        email: { type: 'string', description: 'only for someone who is not a saved contact' },
        name: { type: 'string', description: "the customer's name as the user said it (checked against the open conversation), or the display name to go with phone/email" },
        note: { type: 'string', description: "staff note, e.g. 'wants 2'" },
      },
      required: ['productName'],
    },
  },
  {
    name: 'create_reminder', safety: 'immediate',
    description: "Create a personal reminder for the current user (a task due at the given time, assigned to them). Use for 'remind me to …'.",
    input_schema: { type: 'object', properties: { title: { type: 'string' }, remindAt: { type: 'string', description: 'ISO 8601 date/time' } }, required: ['title', 'remindAt'] },
  },
  {
    name: 'create_calendar_event', safety: 'immediate',
    description: 'Create a calendar event. Reversible.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        startsAt: { type: 'string', description: 'ISO 8601 date/time' },
        endsAt: { type: 'string' },
        allDay: { type: 'boolean' },
        outletId: { type: 'string' },
        contactId: { type: 'string' },
      },
      required: ['title', 'startsAt'],
    },
  },
  {
    name: 'search_notes', safety: 'read',
    description: "Find notes on the Notes page that this person can see, by words in the title, text or checklist. With no query, the most recent ones.",
    input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } } },
  },
  {
    name: 'get_note', safety: 'read',
    description: "Read a note: its title, text and numbered checklist (with item ids, ticks, quantities and flags). Leave noteId out for the open note.",
    input_schema: { type: 'object', properties: { noteId: { type: 'string' } } },
  },
  {
    name: 'create_note', safety: 'immediate',
    description: "Create a note on the Notes page (a list, a plan, things to remember), optionally with checklist items, a reminder and tags. Reversible. For work someone must do, use create_task instead.",
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        text: { type: 'string', description: 'the note text, plain; new lines become paragraphs' },
        items: { type: 'array', items: { type: 'string' }, description: 'checklist items' },
        reminderAt: { type: 'string', description: 'ISO 8601' },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_note', safety: 'immediate',
    description: "Change a note: add, tick, untick, remove, flag or unflag checklist items, add text, rename it, set or clear its reminder, add tags. Reversible. Leave noteId out for the open note (\"add to the checklist\" on the Notes page means it). Name items by their text or their number in the list.",
    input_schema: {
      type: 'object',
      properties: {
        noteId: { type: 'string' },
        addItems: { type: 'array', items: { type: 'string' } },
        tickItems: { type: 'array', items: { type: 'string' } },
        untickItems: { type: 'array', items: { type: 'string' } },
        removeItems: { type: 'array', items: { type: 'string' } },
        flagItems: { type: 'array', items: { type: 'string' } },
        unflagItems: { type: 'array', items: { type: 'string' } },
        appendText: { type: 'string' },
        title: { type: 'string' },
        reminderAt: { type: 'string', description: 'ISO 8601' },
        clearReminder: { type: 'boolean' },
        addTags: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'update_task', safety: 'immediate',
    description: "Update an existing task: mark it done or reopen it, change its priority or due date, reassign it, or edit its title. Reversible. Resolve the task first with search_tasks — pass its id.",
    input_schema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        done: { type: 'boolean', description: 'true = mark done, false = reopen' },
        status: { type: 'string', enum: ['todo', 'in_progress', 'done'] },
        priority: { type: 'string', enum: ['low', 'normal', 'high'] },
        dueDate: { type: 'string', description: 'ISO 8601, or use clearDueDate to remove' },
        clearDueDate: { type: 'boolean' },
        assigneeUserIds: { type: 'array', items: { type: 'string' } },
        title: { type: 'string' },
      },
      required: ['taskId'],
    },
  },
  {
    name: 'start_call', safety: 'immediate',
    description: "Place an outbound call to a contact from the user's browser softphone. Use for 'call Lacey' / 'ring this customer'. Resolve the contact first; the dialer opens and rings them.",
    input_schema: { type: 'object', properties: { contactId: { type: 'string' }, phone: { type: 'string' } } },
  },
  {
    name: 'record_sale', safety: 'immediate',
    description: "Log a sale made through this conversation — the revenue Colvy helped generate, including off-Stripe bank transfers. Use for 'record a $385 sale, bank transfer, credit Vicky'. Credits the sale to a team member (default: the current user); pass soldByName to credit someone else. Links to the open conversation/contact automatically. Reversible.",
    input_schema: {
      type: 'object',
      properties: {
        amount: { type: 'number', description: 'sale amount in dollars' },
        paymentMethod: { type: 'string', description: "e.g. 'Bank transfer', 'Card', 'Cash', 'Stripe'" },
        soldByName: { type: 'string', description: 'team member to credit; omit to credit the current user' },
        note: { type: 'string' },
      },
      required: ['amount'],
    },
  },
  {
    name: 'send_message', safety: 'confirm',
    description: "Send a message to a customer. REQUIRES user confirmation — never sends without it. If the user NAMES a specific recipient (not the open conversation), resolve them with search_contacts and pass their contactId — do NOT rely on the open conversation, or the message will go to the wrong person. Pass phone (and name) only for someone who isn't a saved contact. Channel is chosen automatically (live chat / SMS / email).",
    input_schema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'the resolved recipient — required when the user names someone specific' },
        conversationId: { type: 'string' },
        phone: { type: 'string', description: 'raw phone, only if the recipient is not a saved contact' },
        name: { type: 'string', description: 'display name to go with phone' },
        text: { type: 'string' },
        channel: { type: 'string', enum: ['auto', 'sms', 'email'] },
      },
      required: ['text'],
    },
  },
  {
    name: 'assign_order_outlet', safety: 'immediate',
    description: "Assign one or more orders to an outlet (the store that packs or hands over the order), or clear the outlet. Internal and reversible — just do it. Resolve the orders with search_orders and the outlet with search_outlets first.",
    input_schema: {
      type: 'object',
      properties: {
        orderIds: { type: 'array', items: { type: 'string' }, description: 'order ids or order numbers (up to 50)' },
        outletId: { type: 'string', description: 'the outlet id; omit when clearing' },
        clear: { type: 'boolean', description: 'true to remove the outlet from these orders' },
      },
      required: ['orderIds'],
    },
  },
  {
    name: 'update_order_status', safety: 'confirm',
    description: "Change an order's status in the store (WooCommerce or Shopify). REQUIRES confirmation. Use for 'mark this order completed / on hold / processing'. On Shopify, completed = marked paid and fulfilled, on-hold = fulfilment put on hold. To cancel use cancel_order; to refund use refund_order.",
    input_schema: {
      type: 'object',
      properties: {
        orderId: { type: 'string', description: 'order id or order number' },
        status: { type: 'string', enum: ['processing', 'completed', 'on-hold'], description: 'the status to set (WooCommerce words; mapped for Shopify)' },
        notifyCustomer: { type: 'boolean', description: 'false only when the user says not to tell / notify / message the customer about this; otherwise leave it out (the card shows a Notify customer tick, on by default)' },
      },
      required: ['orderId', 'status'],
    },
  },
  {
    name: 'cancel_order', safety: 'confirm',
    description: 'Cancel an order in the store. REQUIRES confirmation. Does not refund money — use refund_order for that.',
    input_schema: { type: 'object', properties: { orderId: { type: 'string' }, reason: { type: 'string' }, notifyCustomer: { type: 'boolean', description: 'false only when the user says not to tell / notify / message the customer about this; otherwise leave it out (the card shows a Notify customer tick, on by default)' }, }, required: ['orderId'] },
  },
  {
    name: 'refund_order', safety: 'confirm',
    description: 'Refund an order through the store — this MOVES REAL MONEY and always requires confirmation. Omit amount for a full refund, or give a dollar amount for a partial refund.',
    input_schema: {
      type: 'object',
      properties: {
        orderId: { type: 'string' },
        amount: { type: 'number', description: 'dollars to refund; omit for full' },
        reason: { type: 'string' },
        notifyCustomer: { type: 'boolean', description: 'false only when the user says not to tell / notify / message the customer about this; otherwise leave it out (the card shows a Notify customer tick, on by default)' },
      },
      required: ['orderId'],
    },
  },

  // ── Support tickets ─────────────────────────────────────────────────────
  {
    name: 'search_tickets', safety: 'read',
    description: "Find support tickets by number (TICK-123), customer name or subject. Returns ids, subject, status and the latest messages so you can write a reply.",
    input_schema: { type: 'object', properties: { query: { type: 'string' }, status: { type: 'string', enum: ['open', 'in_progress', 'resolved', 'closed'] }, limit: { type: 'number' } } },
  },
  {
    name: 'reply_ticket', safety: 'confirm',
    description: "Reply to a support ticket — emails the customer from the company's mailbox and adds it to the ticket. REQUIRES confirmation (the user sees and can edit the text). Write the full reply in text. Uses the open ticket if no ticketId.",
    input_schema: { type: 'object', properties: { ticketId: { type: 'string' }, text: { type: 'string' } }, required: ['text'] },
  },

  // ── Google reviews ──────────────────────────────────────────────────────
  {
    name: 'search_reviews', safety: 'read',
    description: "Find Google reviews by reviewer name or words in the review; unrepliedOnly for ones still needing a reply. Returns ids, stars, the review text and any existing reply.",
    input_schema: { type: 'object', properties: { query: { type: 'string' }, unrepliedOnly: { type: 'boolean' }, maxStars: { type: 'number' }, limit: { type: 'number' } } },
  },
  {
    name: 'reply_review', safety: 'confirm',
    description: "Post a public reply to a Google review. REQUIRES confirmation. For 'AI reply' / 'reply to X's review', read the review first (search_reviews) and write a warm, specific reply yourself in text: thank them by first name, mention something they said, keep it 2-4 sentences, no emojis. For a low rating, apologise and invite them to get in touch.",
    input_schema: { type: 'object', properties: { reviewId: { type: 'string', description: 'id from search_reviews' }, text: { type: 'string' } }, required: ['reviewId', 'text'] },
  },

  // ── Facebook / Instagram comments ───────────────────────────────────────
  {
    name: 'search_social_comments', safety: 'read',
    description: "Find Facebook/Instagram comments on the business's posts by commenter name or words; unrepliedOnly for ones still needing a reply.",
    input_schema: { type: 'object', properties: { query: { type: 'string' }, platform: { type: 'string', enum: ['facebook', 'instagram'] }, unrepliedOnly: { type: 'boolean' }, limit: { type: 'number' } } },
  },
  {
    name: 'reply_social_comment', safety: 'confirm',
    description: "Post a public reply under a Facebook/Instagram comment. REQUIRES confirmation. Read the comment first (search_social_comments) and write the reply in text: short, friendly, no emojis unless the user asks.",
    input_schema: { type: 'object', properties: { commentId: { type: 'string' }, text: { type: 'string' } }, required: ['commentId', 'text'] },
  },

  // ── Links to customers ──────────────────────────────────────────────────
  {
    name: 'send_payment_link', safety: 'confirm',
    description: "Create a secure card payment link for an amount and send it to a customer (SMS, or email if no phone). REQUIRES confirmation. Resolve the recipient with search_contacts if they're named. Write the message in text with {link} where the link goes; keep it short.",
    input_schema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' }, conversationId: { type: 'string' }, phone: { type: 'string' }, name: { type: 'string' },
        amount: { type: 'number', description: 'dollars, at least 1' },
        description: { type: 'string', description: 'what it is for, shown on the payment page' },
        text: { type: 'string', description: "message to send, containing {link}" },
      },
      required: ['amount'],
    },
  },
  {
    name: 'request_media', safety: 'confirm',
    description: "Ask a customer to upload photos/videos (e.g. of a faulty item or their tank) through a private upload link. REQUIRES confirmation. Resolve the recipient first. text is what the customer is asked, e.g. 'Could you send a few photos of the filter?'.",
    input_schema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' }, conversationId: { type: 'string' }, phone: { type: 'string' }, name: { type: 'string' },
        text: { type: 'string', description: 'what to ask for' },
        photosOnly: { type: 'boolean' },
      },
      required: ['text'],
    },
  },
  {
    name: 'send_booking_link', safety: 'confirm',
    description: "Send a customer a link to book an appointment online. REQUIRES confirmation. Resolve the recipient first. Write the message in text with {link}.",
    input_schema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' }, conversationId: { type: 'string' }, phone: { type: 'string' }, name: { type: 'string' },
        service: { type: 'string', description: 'service name, if they named one' },
        text: { type: 'string' },
      },
    },
  },

  // ── Knowledge ───────────────────────────────────────────────────────────
  {
    name: 'ask_knowledge', safety: 'read',
    description: "Look something up in the business's own knowledge (help articles, website, policies, facts, uploaded files) — e.g. 'what's our returns policy?', or to get facts right before writing a customer reply.",
    input_schema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
  },
  {
    name: 'add_fact', safety: 'immediate',
    description: "Teach Colvy AI a fact for answering customers — 'remember that we're closed on Christmas Day', 'our CO2 refills are $25'. Reversible.",
    input_schema: { type: 'object', properties: { question: { type: 'string', description: 'how a customer would ask it' }, answer: { type: 'string' } }, required: ['question', 'answer'] },
  },
  {
    name: 'propose_memory', safety: 'immediate',
    description: "Suggest a rule or must-know fact for Business Memory — something EVERY AI reply must follow, e.g. 'remember we never ship live fish to WA', 'never promise same-day delivery'. It waits for the owner to keep it on the Business memory page. For a question customers ask and its answer, use add_fact instead.",
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['rule', 'fact'], description: 'rule = something to always or never do; fact = something about the business that must never be got wrong' },
        title: { type: 'string', description: 'For a fact: a 2–4 word title, e.g. "Shipping to WA"' },
        text: { type: 'string', description: 'One short, general sentence (no customer names or order numbers).' },
      },
      required: ['kind', 'text'],
    },
  },
  // Forms, polls and surveys (lib/ai-assistant/builders.ts).
  ...BUILDER_TOOLS,
]

export const TOOL_SAFETY: Record<string, ToolSafety> = Object.fromEntries(ASSISTANT_TOOLS.map(t => [t.name, t.safety]))

// ── helpers ──────────────────────────────────────────────────────────────────
const norm9 = (p: string) => String(p || '').replace(/\D/g, '').slice(-9)
const outletName = (l: any) => l?.label || l?.suburb || 'Outlet'

async function outletNames(db: any, companyId: string, ids: (string | null | undefined)[]): Promise<Record<string, string>> {
  const want = Array.from(new Set(ids.filter(Boolean))) as string[]
  if (!want.length) return {}
  const { data } = await db.from('company_locations').select('id, label, suburb').eq('company_id', companyId).in('id', want)
  return Object.fromEntries((data || []).map((l: any) => [l.id, outletName(l)]))
}

// Only this workspace's staff can be put on a task: an id from the model (or
// a prompt-injected message) could be any account on the platform.
async function staffOnly(db: any, companyId: string, ids: unknown[]): Promise<string[]> {
  const want = Array.from(new Set(ids.filter((x): x is string => typeof x === 'string' && !!x)))
  if (!want.length) return []
  const staff = await staffUserIds(db, companyId)
  return want.filter(id => staff.has(id))
}

// A row id the model passed, kept only when it is this workspace's own.
async function ownId(db: any, table: string, companyId: string, v: unknown): Promise<string | null> {
  const id = typeof v === 'string' ? v.trim() : ''
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null
  const { data } = await db.from(table).select('id').eq('company_id', companyId).eq('id', id).maybeSingle()
  return data?.id ? id : null
}

async function resolveNames(db: any, userIds: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const ids = Array.from(new Set(userIds.filter(Boolean)))
  if (!ids.length) return out
  // team_members.name first (cheap), then auth metadata for the rest.
  try {
    const { data } = await db.from('team_members').select('user_id, name, email').in('user_id', ids)
    for (const m of data || []) if (m.user_id) out[m.user_id] = m.name || (m.email ? String(m.email).split('@')[0] : '')
  } catch {}
  await Promise.all(ids.filter(id => !out[id]).map(async (id) => {
    try {
      const { data } = await db.auth.admin.getUserById(id)
      const u = data?.user
      out[id] = (u?.user_metadata?.display_name as string) || (u?.email ? String(u.email).split('@')[0] : 'Team member')
    } catch { out[id] = 'Team member' }
  }))
  return out
}

const money = (n: any, ccy = 'AUD') => {
  const v = Number(n)
  if (!isFinite(v)) return ''
  try { return new Intl.NumberFormat('en-AU', { style: 'currency', currency: ccy || 'AUD' }).format(v) } catch { return `$${v.toFixed(2)}` }
}

// Melbourne-local calendar windows, so "today" means the business's today, not
// UTC's. The offset is read at `now` (handles current DST); a boundary-day DST
// edge is immaterial for a summary.
const TZ = 'Australia/Melbourne'
function tzOffsetMs(at: Date): number {
  const utc = new Date(at.toLocaleString('en-US', { timeZone: 'UTC' }))
  const loc = new Date(at.toLocaleString('en-US', { timeZone: TZ }))
  return loc.getTime() - utc.getTime()
}
// Start of the local day, `daysAgo` days back, as a real UTC ISO instant.
function localDayStartISO(daysAgo = 0): string {
  const off = tzOffsetMs(new Date())
  const local = new Date(Date.now() + off)
  local.setUTCHours(0, 0, 0, 0)
  local.setUTCDate(local.getUTCDate() - daysAgo)
  return new Date(local.getTime() - off).toISOString()
}
// Resolve a report range keyword to an inclusive-start / exclusive-end window.
function reportWindow(range: string): { start: string | null; end: string | null; label: string } {
  const r = String(range || '7d')
  const off = tzOffsetMs(new Date())
  const startOfMonth = () => { const l = new Date(Date.now() + off); l.setUTCDate(1); l.setUTCHours(0, 0, 0, 0); return new Date(l.getTime() - off).toISOString() }
  switch (r) {
    case 'today': return { start: localDayStartISO(0), end: null, label: 'Today' }
    case 'yesterday': return { start: localDayStartISO(1), end: localDayStartISO(0), label: 'Yesterday' }
    case '30d': return { start: new Date(Date.now() - 30 * 864e5).toISOString(), end: null, label: 'Last 30 days' }
    case '90d': return { start: new Date(Date.now() - 90 * 864e5).toISOString(), end: null, label: 'Last 90 days' }
    case 'month': return { start: startOfMonth(), end: null, label: 'This month' }
    case 'all': return { start: null, end: null, label: 'All time' }
    case '7d':
    default: return { start: new Date(Date.now() - 7 * 864e5).toISOString(), end: null, label: 'Last 7 days' }
  }
}

// Resolve an order the user names — by our local id, or by the human order
// number (RA-10284). Scoped to the caller's company.
// Status changes and refunds go through the store routes — WooCommerce, or
// Shopify for a Shopify order (the routes take "shopify-<id>", see storeRef).
// An order from another channel (POS, manual) must not be sent there — its id
// means nothing to the store, or worse, matches a different order.
const notWooOrder = (o: any) => !!o?.sales_channel && !['woocommerce', 'shopify'].includes(o.sales_channel)
const notWooMessage = (o: any, refund: boolean) =>
  `That order came from ${o?.sales_channel || 'another channel'}, so it can't be ${refund ? 'refunded' : 'changed'} through the store from here.`
const storeRef = (o: any) => o?.sales_channel === 'shopify' ? `shopify-${o.external_order_id}` : o.external_order_id

async function resolveOrder(db: any, companyId: string, ref: string): Promise<any | null> {
  const r = String(ref || '').trim()
  if (!r) return null
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(r)
  if (isUuid) {
    const { data } = await db.from('orders').select('*').eq('company_id', companyId).eq('id', r).maybeSingle()
    if (data) return data
  }
  // Order number — exact first, then a loose match (people drop the prefix).
  const { data: exact } = await db.from('orders').select('*').eq('company_id', companyId).eq('order_number', r).limit(1)
  if (exact?.[0]) return exact[0]
  const { data: loose } = await db.from('orders').select('*').eq('company_id', companyId).ilike('order_number', `%${r}%`).limit(2)
  return loose?.length === 1 ? loose[0] : null
}

// Resolve who a message is for. A recipient the user NAMES (an explicit
// contactId / conversationId / phone the model passes) always wins over the
// ambient open conversation — otherwise "text Bikiran" while Diana's chat is
// open would message Diana. Ambient context is only used when the model passed
// no explicit recipient at all.
async function resolveMessageRecipient(db: any, ctx: AssistantContext, args: any): Promise<{ contact: any; conversationId: string | null; phone: string; name: string; error?: string }> {
  const loadContact = async (id: string) => { const { data } = await db.from('contacts').select('*').eq('company_id', ctx.companyId).eq('id', id).maybeSingle(); return data }
  const loadConv = async (id: string) => { const { data } = await db.from('conversations').select('id, contact_id').eq('company_id', ctx.companyId).eq('id', id).maybeSingle(); return data }
  let contact: any = null
  let conversationId: string | null = null
  if (args?.contactId) { contact = await loadContact(args.contactId) }
  else if (args?.conversationId) { const c = await loadConv(args.conversationId); conversationId = c?.id || null; if (c?.contact_id) contact = await loadContact(c.contact_id) }
  else if (args?.phone) { /* raw phone handled below — explicit, so no ambient fallback */ }
  else if (ctx.contactId) { contact = await loadContact(ctx.contactId) }
  else if (ctx.conversationId) { const c = await loadConv(ctx.conversationId); conversationId = c?.id || null; if (c?.contact_id) contact = await loadContact(c.contact_id) }
  const rawPhone = (!contact && args?.phone) ? String(args.phone).trim() : ''
  if (!contact && !rawPhone) return { contact: null, conversationId: null, phone: '', name: '', error: 'Tell me who to send this to — a name, a phone number, or open their conversation.' }
  const phone = contact?.phone || rawPhone || ''
  const name = contact?.name || args?.name || phone || contact?.email || 'customer'
  return { contact, conversationId, phone, name }
}

// The active Shopify store for a company (first active integration).
async function activeShopifyStore(db: any, companyId: string): Promise<any | null> {
  try {
    const { data } = await db.from('shopify_integrations').select('*')
      .eq('company_id', companyId).eq('is_active', true).order('created_at', { ascending: true }).limit(1)
    return data?.[0] || null
  } catch { return null }
}

// The active WooCommerce store for a company (first active integration).
async function activeWooStore(db: any, companyId: string): Promise<any | null> {
  const { data } = await db.from('woocommerce_integrations').select('*')
    .eq('company_id', companyId).eq('is_active', true).order('created_at', { ascending: true }).limit(1)
  return data?.[0] || null
}

const siteBase = (ctx: AssistantContext) => (ctx.siteOrigin || process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com').replace(/\/$/, '')

// The conversation to send into for a resolved recipient: the one we were
// given, else their latest, else a new one.
async function ensureConversation(D: any, ctx: AssistantContext, r: { contact: any; conversationId: string | null; phone: string; name: string }): Promise<string | null> {
  if (r.conversationId) return r.conversationId
  if (r.contact?.id) {
    const { data: existing } = await D.from('conversations').select('id').eq('company_id', ctx.companyId).eq('contact_id', r.contact.id).order('last_message_at', { ascending: false }).limit(1)
    if (existing?.[0]?.id) return existing[0].id
  }
  const { data: created } = await D.from('conversations').insert({
    company_id: ctx.companyId, contact_id: r.contact?.id || null, channel: r.phone ? 'sms' : 'email', status: 'open',
    subject: r.name || 'Conversation', sms_number: r.phone || null, sms_enabled: !!r.phone,
    last_message: '', last_message_at: new Date().toISOString(),
  }).select('id').maybeSingle()
  return created?.id || null
}

// Pin the resolved recipient into confirm args, so /execute acts on exactly who
// the preview showed.
const pinRecipient = (r: { contact: any; phone: string; name: string }) =>
  r.contact?.id ? { contactId: r.contact.id } : { phone: r.phone, name: r.name }

const viaLabel = (r: { contact: any; phone: string }) => r.phone ? 'SMS' : (r.contact?.email ? 'Email' : 'message')

async function resolveTicket(D: any, ctx: AssistantContext, ref?: string | null): Promise<any | null> {
  const r = String(ref || ctx.ticketId || '').trim()
  if (!r) return null
  if (/^[0-9a-f-]{36}$/i.test(r)) {
    const { data } = await D.from('support_tickets').select('*').eq('company_id', ctx.companyId).eq('id', r).maybeSingle()
    if (data) return data
  }
  const digits = r.replace(/\D/g, '')
  if (!digits) return null
  const { data } = await D.from('support_tickets').select('*').eq('company_id', ctx.companyId).ilike('ticket_number', `%${digits}`).limit(2)
  return data?.length === 1 ? data[0] : null
}

const firstName = (n?: string | null) => String(n || '').trim().split(/\s+/)[0] || ''
const fillLink = (text: string, link: string) => text.includes('{link}') ? text.replace(/\{link\}/g, link) : `${text.trim()} ${link}`

// ── READ tools: return plain data for the model ──────────────────────────────
// ── Notes: only ones this person can see (their own, shared with the team, or
// shared with them), as on the Notes page (app/api/notes). ──────────────────────
const noteVisible = (n: any, userId: string) => !!n && !n.trashed_at && !!userId
  && (n.created_by === userId || n.shared_with_team || (Array.isArray(n.shared_members) && n.shared_members.some((m: any) => m?.id === userId)))

async function visibleNotes(D: any, ctx: AssistantContext): Promise<any[]> {
  const { data } = await D.from('notes').select('*').eq('company_id', ctx.companyId).limit(500)
  return (data || []).filter((n: any) => noteVisible(n, ctx.userId))
    .sort((a: any, b: any) => (b.id === ctx.noteId ? 1 : 0) - (a.id === ctx.noteId ? 1 : 0) || String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
}

/** The named note, else the open one, if this person can see it. */
async function loadNote(D: any, ctx: AssistantContext, ref?: unknown): Promise<any | null> {
  const id = String(ref || ctx.noteId || '').trim()
  if (!id) return null
  if (/^[0-9a-f-]{36}$/i.test(id)) {
    const { data } = await D.from('notes').select('*').eq('company_id', ctx.companyId).eq('id', id).maybeSingle()
    return noteVisible(data, ctx.userId) ? data : null
  }
  // A title the model passed instead of an id.
  const q = id.toLowerCase()
  const rows = (await visibleNotes(D, ctx)).filter((n: any) => String(n.title || '').toLowerCase().includes(q))
  return rows.length === 1 ? rows[0] : rows.find((n: any) => String(n.title || '').toLowerCase() === q) || null
}

export async function runReadTool(db: SupabaseClient, ctx: AssistantContext, name: string, args: any): Promise<any> {
  const D = db as any
  if (BUILDER_TOOL_NAMES.has(name)) return runBuilderRead(D, ctx, name, args)
  if (name === 'search_contacts') {
    const q = String(args?.query || '').trim()
    if (!q) return { matches: [] }
    const words = q.split(/\s+/).filter(Boolean)
    const conds: string[] = [`name.ilike.%${q}%`, `email.ilike.%${q}%`]
    for (const w of words) conds.push(`name.ilike.%${w}%`)
    const d9 = norm9(q)
    if (d9.length >= 4) conds.push(`phone.ilike.%${d9}`)
    const { data } = await D.from('contacts').select('id, name, email, phone, relationship_type, location_id')
      .eq('company_id', ctx.companyId).or(conds.join(',')).limit(Math.min(args?.limit || 8, 20))
    return { matches: (data || []).map((c: any) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, relationship: c.relationship_type || 'customer', outletId: c.location_id })) }
  }
  if (name === 'get_contact') {
    const { data } = await D.from('contacts').select('id, name, email, phone, relationship_type, location_id, address, city, state, postcode')
      .eq('company_id', ctx.companyId).eq('id', args?.contactId).maybeSingle()
    return data ? { contact: data } : { error: 'Contact not found' }
  }
  if (name === 'search_outlets') {
    const q = String(args?.query || '').trim()
    let query = D.from('company_locations').select('id, label, suburb, is_primary').eq('company_id', ctx.companyId)
    if (q) query = query.or(`label.ilike.%${q}%,suburb.ilike.%${q}%`)
    const { data } = await query.limit(20)
    return { outlets: (data || []).map((l: any) => ({ id: l.id, name: outletName(l), suburb: l.suburb })) }
  }
  // Team lookups are staff only: a board visitor is never an assignee.
  if (name === 'get_outlet_members') {
    const { data } = await D.from('team_members').select('user_id, name, email').eq('company_id', ctx.companyId).or(STAFF_FILTER).eq('default_location_id', args?.outletId)
    const rows = (data || []).filter((m: any) => m.user_id)
    const names = await resolveNames(D, rows.map((m: any) => m.user_id))
    return { members: rows.map((m: any) => ({ userId: m.user_id, name: names[m.user_id] || m.name || m.email })) }
  }
  if (name === 'search_team_members') {
    const q = String(args?.query || '').trim()
    let query = D.from('team_members').select('user_id, name, email').eq('company_id', ctx.companyId).or(STAFF_FILTER)
    if (q) query = query.or(`name.ilike.%${q}%,email.ilike.%${q}%`)
    const { data } = await query.limit(20)
    const rows = (data || []).filter((m: any) => m.user_id)
    const names = await resolveNames(D, rows.map((m: any) => m.user_id))
    return { members: rows.map((m: any) => ({ userId: m.user_id, name: names[m.user_id] || m.name || m.email, email: m.email })) }
  }

  if (name === 'search_orders') {
    const q = String(args?.query || '').replace(/[,()%]/g, ' ').replace(/\s+/g, ' ').trim()
    const limit = Math.min(args?.limit || 10, 25)
    const base = () => {
      let query = D.from('orders')
        .select('id, order_number, external_order_id, status, payment_status, total, currency, customer_name, customer_email, item_count, order_date, sales_channel, store_location_id')
        .eq('company_id', ctx.companyId)
      if (args?.status) query = query.eq('status', args.status)
      if (args?.paymentStatus) query = query.eq('payment_status', args.paymentStatus)
      if (args?.outletId === 'none') query = query.is('store_location_id', null)
      else if (args?.outletId) query = query.eq('store_location_id', args.outletId)
      return query
    }
    let rows: any[] = []
    if (q) {
      const { data } = await base().or(`order_number.ilike.%${q}%,customer_name.ilike.%${q}%,customer_email.ilike.%${q}%`).order('order_date', { ascending: false }).limit(limit)
      rows = data || []
      // A misspelt name ("Brayden Pearce" for Braden Pearce): match on any word,
      // then keep the orders that match the most words.
      const words = q.toLowerCase().split(' ').filter(w => w.length >= 3)
      if (!rows.length && words.length > 1) {
        const { data: loose } = await base().or(words.map(w => `customer_name.ilike.%${w}%`).join(',')).order('order_date', { ascending: false }).limit(40)
        const scored = (loose || []).map((o: any) => ({ o, s: words.filter(w => String(o.customer_name || '').toLowerCase().includes(w)).length }))
        const best = Math.max(0, ...scored.map((x: any) => x.s))
        rows = scored.filter((x: any) => x.s === best).map((x: any) => x.o).slice(0, limit)
      }
    } else {
      const { data } = await base().order('order_date', { ascending: false }).limit(limit)
      rows = data || []
    }
    const outlets = await outletNames(D, ctx.companyId, rows.map(o => o.store_location_id))
    return {
      orders: rows.map((o: any) => ({
        id: o.id, orderNumber: o.order_number, status: o.status, paymentStatus: o.payment_status,
        total: money(o.total, o.currency), customer: o.customer_name, items: o.item_count,
        placed: fmtDate(o.order_date), channel: o.sales_channel, canWriteBack: !!o.external_order_id && !notWooOrder(o),
        outlet: o.store_location_id ? outlets[o.store_location_id] || 'Outlet' : null,
      })),
    }
  }
  if (name === 'get_order') {
    const o = await resolveOrder(D, ctx.companyId, args?.orderId || ctx.orderId)
    if (!o) return { error: 'Order not found (try the exact order number).' }
    const { data: items } = await D.from('order_items').select('product_name, sku, quantity, unit_price, total_price').eq('order_id', o.id).limit(50)
    const outlets = await outletNames(D, ctx.companyId, [o.store_location_id])
    return {
      order: {
        id: o.id, orderNumber: o.order_number, status: o.status, paymentStatus: o.payment_status,
        fulfilment: o.fulfilment_status, channel: o.sales_channel,
        outlet: o.store_location_id ? outlets[o.store_location_id] || 'Outlet' : null,
        customer: { name: o.customer_name, email: o.customer_email, phone: o.customer_phone },
        subtotal: money(o.subtotal, o.currency), shipping: money(o.shipping_total, o.currency),
        discount: money(o.discount_total, o.currency), tax: money(o.tax_total, o.currency), total: money(o.total, o.currency),
        placed: fmtDateTime(o.order_date), tracking: o.tracking_number || null, carrier: o.carrier || null,
        canWriteBack: !!o.external_order_id && !notWooOrder(o), contactId: o.contact_id, conversationId: o.conversation_id,
        items: (items || []).map((i: any) => ({ name: i.product_name, sku: i.sku, qty: i.quantity, price: money(i.unit_price, o.currency) })),
      },
    }
  }
  if (name === 'search_conversations') {
    const q = String(args?.query || '').trim()
    let query = D.from('conversations')
      .select('id, subject, status, channel, last_message, last_message_at, contact_id, assigned_name, is_unread')
      .eq('company_id', ctx.companyId)
    if (args?.status) query = query.eq('status', args.status)
    if (q) query = query.ilike('subject', `%${q}%`)
    const { data } = await query.order('last_message_at', { ascending: false }).limit(Math.min(args?.limit || 10, 25))
    return {
      conversations: (data || []).map((c: any) => ({
        id: c.id, subject: c.subject, status: c.status, channel: c.channel,
        lastMessage: String(c.last_message || '').slice(0, 120), when: fmtDateTime(c.last_message_at),
        contactId: c.contact_id, assignedTo: c.assigned_name, unread: c.is_unread,
      })),
    }
  }
  if (name === 'search_calls') {
    const q = String(args?.query || '').trim()
    let query = D.from('calls')
      .select('id, direction, from_number, to_number, status, duration_seconds, agent_name, answered_by, caller_name, contact_name, contact_id, ai_summary, sentiment, created_at')
      .eq('company_id', ctx.companyId)
    if (args?.direction) query = query.eq('direction', args.direction)
    if (args?.contactId) query = query.eq('contact_id', args.contactId)
    if (q) {
      const d9 = norm9(q)
      const conds = [`caller_name.ilike.%${q}%`, `contact_name.ilike.%${q}%`]
      if (d9.length >= 4) { conds.push(`from_number.ilike.%${d9}`); conds.push(`to_number.ilike.%${d9}`) }
      query = query.or(conds.join(','))
    }
    const { data } = await query.order('created_at', { ascending: false }).limit(Math.min(args?.limit || 10, 25))
    return {
      calls: (data || []).map((c: any) => ({
        id: c.id, direction: c.direction, status: c.status,
        who: c.contact_name || c.caller_name || (c.direction === 'inbound' ? c.from_number : c.to_number),
        agent: c.agent_name || c.answered_by || null, duration: fmtDuration(c.duration_seconds),
        when: fmtDateTime(c.created_at), hasSummary: !!c.ai_summary, sentiment: c.sentiment || null,
      })),
    }
  }
  if (name === 'get_call_summary') {
    const { data: c } = await D.from('calls')
      .select('id, direction, from_number, to_number, status, duration_seconds, agent_name, answered_by, caller_name, contact_name, ai_summary, ai_todos, sentiment, transcript_en, transcription, created_at')
      .eq('company_id', ctx.companyId).eq('id', args?.callId).maybeSingle()
    if (!c) return { error: 'Call not found' }
    const todos = Array.isArray(c.ai_todos) ? c.ai_todos : []
    return {
      call: {
        direction: c.direction, status: c.status, duration: fmtDuration(c.duration_seconds),
        who: c.contact_name || c.caller_name || (c.direction === 'inbound' ? c.from_number : c.to_number),
        handledBy: c.agent_name || c.answered_by || null, when: fmtDateTime(c.created_at),
        summary: c.ai_summary || null, todos, sentiment: c.sentiment || null,
        hasTranscript: !!(c.transcript_en || c.transcription),
      },
    }
  }
  if (name === 'search_notes') {
    const q = String(args?.query || '').trim().toLowerCase()
    const rows = (await visibleNotes(D, ctx)).filter((n: any) => !q || [n.title, htmlToText(n.body), ...(Array.isArray(n.checklist) ? n.checklist.map((i: any) => i?.text) : [])].some(t => String(t || '').toLowerCase().includes(q)))
    return {
      notes: rows.slice(0, Math.min(Number(args?.limit) || 10, 25)).map((n: any) => {
        const list = Array.isArray(n.checklist) ? n.checklist : []
        return { id: n.id, title: n.title || 'Untitled', open: n.id === ctx.noteId, items: list.length ? `${list.filter((i: any) => i?.done).length}/${list.length} ticked` : null, updated: fmtDate(n.updated_at), excerpt: htmlToText(n.body).slice(0, 140) }
      }),
    }
  }
  if (name === 'get_note') {
    const n = await loadNote(D, ctx, args?.noteId)
    if (!n) return { error: args?.noteId || ctx.noteId ? 'That note isn’t one you can see.' : 'No note is open. Find it with search_notes.' }
    const list = Array.isArray(n.checklist) ? n.checklist : []
    return {
      note: {
        id: n.id, title: n.title || 'Untitled', text: htmlToText(n.body).slice(0, 3000),
        checklist: list.map((i: any, k: number) => ({ number: k + 1, id: i.id, text: i.text, done: !!i.done, qty: i.qty || null, flagged: !!i.flagged, due: i.due ? fmtDate(i.due) : null })),
        reminder: n.reminder_at ? fmtDate(n.reminder_at) : null, tags: n.tags || [], sharedWithTeam: !!n.shared_with_team,
      },
    }
  }
  if (name === 'search_tasks') {
    let query = D.from('conversation_tasks')
      .select('id, title, text, done, status, priority, due_date, assigned_to_id, assignees')
      .eq('company_id', ctx.companyId)
    if (args?.status) query = query.eq('status', args.status)
    const q = String(args?.query || '').trim()
    if (q) query = query.or(`title.ilike.%${q}%,text.ilike.%${q}%`)
    const { data } = await query.order('due_date', { ascending: true, nullsFirst: false }).limit(Math.min(args?.limit || 15, 40))
    let rows = data || []
    if (args?.mineOnly) rows = rows.filter((t: any) => t.assigned_to_id === ctx.userId || (Array.isArray(t.assignees) && t.assignees.some((a: any) => a?.id === ctx.userId)))
    return {
      tasks: rows.map((t: any) => ({
        id: t.id, title: t.title || t.text, done: t.done || t.status === 'done',
        status: t.status, priority: t.priority, due: t.due_date ? fmtDate(t.due_date) : null,
        assignees: Array.isArray(t.assignees) ? t.assignees.map((a: any) => a?.name).filter(Boolean) : [],
      })),
    }
  }

  if (name === 'get_report') {
    const win = reportWindow(args?.range || '7d')
    let q = D.from('orders')
      .select('status, total, item_count, sales_channel, primary_sku, order_date')
      .eq('company_id', ctx.companyId)
    if (win.start) q = q.gte('order_date', win.start)
    if (win.end) q = q.lt('order_date', win.end)
    const { data } = await q.limit(5000)
    const rows = data || []
    const isCancelled = (s: string) => ['cancelled', 'refunded'].includes(String(s))
    const live = rows.filter((o: any) => !isCancelled(o.status))
    const revenue = live.reduce((a: number, o: any) => a + (Number(o.total) || 0), 0)
    const units = live.reduce((a: number, o: any) => a + (Number(o.item_count) || 0), 0)
    const shipped = rows.filter((o: any) => o.status === 'shipped').length
    const cancelled = rows.filter((o: any) => o.status === 'cancelled').length
    const denom = rows.length - cancelled
    const skuCount: Record<string, number> = {}
    const chanCount: Record<string, number> = {}
    for (const o of live) {
      if (o.primary_sku) skuCount[o.primary_sku] = (skuCount[o.primary_sku] || 0) + 1
      const ch = o.sales_channel || 'manual'; chanCount[ch] = (chanCount[ch] || 0) + 1
    }
    const top = (m: Record<string, number>) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => ({ key: k, count: v }))
    return {
      report: {
        period: win.label,
        orders: live.length,
        revenue: money(revenue), aov: money(live.length ? revenue / live.length : 0), units,
        shipped, cancelled, fulfilmentRate: denom > 0 ? `${Math.round((shipped / denom) * 100)}%` : 'n/a',
        topProducts: top(skuCount), channels: top(chanCount),
        note: rows.length >= 5000 ? 'Showing the most recent 5000 orders in range.' : undefined,
      },
    }
  }
  if (name === 'check_stock') {
    const q = String(args?.query || '').trim()
    if (!q) return { error: 'Give a product name or SKU.' }
    const stockCtx = { companyId: ctx.companyId, conversationId: ctx.conversationId, contactId: ctx.contactId, dialledNumber: ctx.dialledNumber, outletId: ctx.outletId }
    const asked = typeof args?.store === 'string' ? args.store : null
    // Prexty connected: its live stock (the till's and the online store's), first.
    const px = await prextyIntegration(D, ctx.companyId)
    if (px) {
      const r = await prextyCheckStock(D, stockCtx, px, q, { asked, money: (n: any) => money(n) })
      if (r) return r
    }
    const store = await activeWooStore(D, ctx.companyId)
    if (!store?.store_url) {
      // No WooCommerce store: a Shopify one answers, live, in the same shape.
      const shop = await activeShopifyStore(D, ctx.companyId)
      if (shop) return shopifyCheckStock(D, stockCtx, shop, q, { asked, money: (n: any) => money(n) })
      return { error: 'No store is connected, so I can\'t check live stock.' }
    }
    try {
      const woo = new WooCommerceService({ storeUrl: store.store_url, consumerKey: store.consumer_key, consumerSecret: store.consumer_secret, companyId: ctx.companyId })
      const products = await woo.searchProducts(q, 8)
      // Sizes/options have their own stock (a parent is "in stock" if any one is): list them, live, for the first few.
      const opts = await Promise.all(products.map((p: any, i: number) => (p.has_variations && i < 3 ? wooOptions(woo, Number(p.id)) : Promise.resolve(null))))
      // Stock at each store, where it's set up (lib/outlet-stock); otherwise exactly as before.
      return await wooStoreStock(D, stockCtx, store, woo, products, {
        products: products.map((p: any, i: number) => ({
          // productId: what add_to_waitlist takes (the agents and Colvy AI).
          productId: p.id != null ? String(p.id) : null, name: p.name, sku: p.sku || null,
          stockStatus: p.stock_status, stockQty: p.manage_stock ? p.stock_quantity : null,
          price: money(p.price), hasVariations: p.has_variations,
          ...(p.has_variations ? {
            note: 'Has sizes/options: stock is per option. Use the productId of the option the customer wants.',
            ...(opts[i]?.length ? { options: opts[i]!.slice(0, 15).map(o => ({ productId: o.productId, option: o.name, stockStatus: o.inStock == null ? null : o.inStock ? 'instock' : 'outofstock', price: o.price != null ? money(o.price) : null })) } : {}),
          } : {}),
        })),
      }, asked)
    } catch (e: any) { return { error: e?.message || 'Could not reach the store.' } }
  }
  if (name === 'list_out_of_stock') {
    let q = D.from('order_stock_alerts')
      .select('product_name, sku, quantity, order_number, customer_name, store_location_id, updated_at')
      .eq('company_id', ctx.companyId).eq('status', 'pending')
    if (args?.outletId) q = q.eq('store_location_id', args.outletId)
    const { data } = await q.order('updated_at', { ascending: false }).limit(Math.min(args?.limit || 25, 60))
    return {
      count: (data || []).length,
      items: (data || []).map((r: any) => ({
        product: r.product_name, sku: r.sku || null, qty: r.quantity,
        order: r.order_number, customer: r.customer_name, flagged: fmtDate(r.updated_at),
      })),
    }
  }
  if (name === 'search_tickets') {
    const q = String(args?.query || '').trim()
    let qb = D.from('support_tickets').select('id, ticket_number, subject, status, priority, contact_id, updated_at, description')
      .eq('company_id', ctx.companyId).order('updated_at', { ascending: false }).limit(Math.min(Number(args?.limit) || 6, 15))
    if (args?.status) qb = qb.eq('status', args.status)
    if (q) {
      // "TICK-046216", "ticket 46216", "#46216" → match on the digits.
      const digits = q.match(/^(?:tick(?:et)?[-\s#]*)?#?(\d{3,})$/i)?.[1]
      qb = digits ? qb.ilike('ticket_number', `%${digits}`) : qb.or(`subject.ilike.%${q.replace(/[%,()]/g, '')}%,description.ilike.%${q.replace(/[%,()]/g, '')}%`)
    } else if (ctx.ticketId) qb = qb.eq('id', ctx.ticketId)
    const { data } = await qb
    const tickets = data || []
    const ids = tickets.map((t: any) => t.contact_id).filter(Boolean)
    const { data: contacts } = ids.length ? await D.from('contacts').select('id, name, email').eq('company_id', ctx.companyId).in('id', ids) : { data: [] }
    const cMap = new Map((contacts || []).map((c: any) => [c.id, c]))
    const out = []
    for (const t of tickets.slice(0, 6)) {
      const { data: msgs } = await D.from('ticket_messages').select('direction, kind, body, author_name, created_at').eq('ticket_id', t.id).neq('kind', 'note').order('created_at', { ascending: false }).limit(4)
      const c: any = cMap.get(t.contact_id)
      out.push({
        id: t.id, number: t.ticket_number, subject: t.subject, status: t.status, priority: t.priority,
        customer: c?.name || null, email: c?.email || null,
        opening: String(t.description || '').slice(0, 600),
        latest: (msgs || []).reverse().map((m: any) => `${m.direction === 'in' ? 'Customer' : (m.author_name || 'Us')}: ${String(m.body || '').slice(0, 500)}`),
      })
    }
    return { tickets: out }
  }

  if (name === 'search_reviews') {
    const q = String(args?.query || '').trim().replace(/[%,()]/g, '')
    let qb = D.from('google_reviews').select('id, reviewer_name, star_rating, comment, reply_comment, review_created_at')
      .eq('company_id', ctx.companyId).order('review_created_at', { ascending: false }).limit(Math.min(Number(args?.limit) || 6, 15))
    if (args?.unrepliedOnly) qb = qb.is('reply_comment', null)
    if (args?.maxStars) qb = qb.lte('star_rating', Number(args.maxStars))
    if (q) qb = qb.or(`reviewer_name.ilike.%${q}%,comment.ilike.%${q}%`)
    const { data, error } = await qb
    if (error) return { error: 'Google reviews aren\'t set up for this workspace.' }
    return { reviews: (data || []).map((r: any) => ({ id: r.id, reviewer: r.reviewer_name, stars: r.star_rating, text: String(r.comment || '').slice(0, 800), replied: !!r.reply_comment, existingReply: r.reply_comment || null, date: r.review_created_at })) }
  }

  if (name === 'search_social_comments') {
    const q = String(args?.query || '').trim().replace(/[%,()]/g, '')
    let qb = D.from('social_comments').select('id, platform, author_name, message, is_replied, reply_text, commented_at, post_id')
      .eq('company_id', ctx.companyId).eq('is_hidden', false).order('commented_at', { ascending: false }).limit(Math.min(Number(args?.limit) || 6, 15))
    if (args?.platform) qb = qb.eq('platform', args.platform)
    if (args?.unrepliedOnly) qb = qb.eq('is_replied', false)
    if (q) qb = qb.or(`author_name.ilike.%${q}%,message.ilike.%${q}%`)
    const { data, error } = await qb
    if (error) return { error: 'Social comments aren\'t set up for this workspace.' }
    return { comments: (data || []).map((c: any) => ({ id: c.id, platform: c.platform, author: c.author_name, text: String(c.message || '').slice(0, 600), replied: !!c.is_replied, existingReply: c.reply_text || null, date: c.commented_at })) }
  }

  if (name === 'ask_knowledge') {
    // Search by meaning (lib/ai-knowledge): only passages that actually answer it count as found.
    const hits = await smartSearchKnowledge(D, ctx.companyId, String(args?.question || ''), 6).catch(() => [])
    if (!hits.length) return { found: false, note: 'Nothing in the knowledge library covers this. Say so; do not guess.' }
    return { found: true, sources: hits.map(h => ({ source: h.source, title: h.title, text: String(h.content || '').slice(0, 900), url: h.url })) }
  }

  return { error: `Unknown read tool: ${name}` }
}

export type ActionResult = {
  ok: boolean
  error?: string
  entityType?: string
  entityId?: string
  card?: any        // compact card for the UI
  // undo: with `restore` present the client updates the row back to those
  // values; without it, the client deletes the created row.
  // `rows` restores several rows, each to its own prior values.
  undo?: { entityType: string; entityId: string; restore?: Record<string, any>; rows?: { id: string; restore: Record<string, any> }[] } | null
  // A directive for the client to run in the browser (e.g. open the softphone
  // and dial). The server can't place a WebRTC call — the browser does.
  clientAction?: { type: string; [k: string]: any } | null
}

// ── WRITE tools: execute a validated action. Used for 'immediate' inline and for
// 'confirm' tools after the user confirms (via the /execute route). ────────────
export async function executeAction(db: SupabaseClient, ctx: AssistantContext, name: string, args: any): Promise<ActionResult> {
  const D = db as any
  // Every write requires edit rights (viewers are read-only in Colvy).
  if (!canEdit(ctx.role as any)) return { ok: false, error: "You don't have permission to make changes." }
  if (BUILDER_TOOL_NAMES.has(name)) {
    const { link, ...r } = await runBuilderAction(D, ctx, name, args)
    return r
  }

  if (name === 'create_task') {
    const title = String(args?.title || '').trim()
    if (!title) return { ok: false, error: 'A task needs a title.' }
    const assigneeIds: string[] = await staffOnly(D, ctx.companyId, Array.isArray(args?.assigneeUserIds) ? args.assigneeUserIds : [])
    const names = await resolveNames(D, assigneeIds)
    const assignees = assigneeIds.map(id => ({ id, name: names[id] || 'Team member' }))
    let outlet: any = null
    if (args?.outletId) { const { data } = await D.from('company_locations').select('id, label, suburb').eq('company_id', ctx.companyId).eq('id', args.outletId).maybeSingle(); outlet = data }
    const row: any = {
      company_id: ctx.companyId, title, text: title, done: false, status: 'todo',
      priority: ['low', 'high'].includes(args?.priority) ? args.priority : 'normal',
      due_date: args?.dueDate || null,
      assigned_to_id: assignees[0]?.id || null, assigned_to: assignees[0]?.name || null,
      assignees, mentions: [],
      location_id: outlet?.id || ctx.outletId || null,
      location_ids: outlet?.id ? [outlet.id] : [],
      order_id: args?.linkOrderId || ctx.orderId || null,
      conversation_id: args?.linkConversationId ? await ownId(D, 'conversations', ctx.companyId, args.linkConversationId) : (ctx.conversationId || null),
      created_by: ctx.userName, created_by_id: ctx.userId, source: 'colvy_ai',
    }
    // New, or onto the open task it duplicates (lib/task-dedupe). A person
    // asked for it, so no daily cap; createAnyway skips the matching.
    const up = await upsertTask(D, {
      companyId: ctx.companyId, conversationId: row.conversation_id, contactId: row.conversation_id === ctx.conversationId ? ctx.contactId || null : null,
      orderId: row.order_id, title, steps: Array.isArray(args?.steps) ? args.steps.map((x: any) => String(x || '')).slice(0, 20) : [],
      priority: row.priority, dueDate: row.due_date, locationId: row.location_id, assignees,
      createdBy: ctx.userName, createdById: ctx.userId || null, source: 'colvy_ai', mode: args?.createAnyway ? 'create' : 'auto',
      actorName: `${ctx.userName || 'Someone'} via Colvy AI`, actorId: ctx.userId || null, sourceLabel: 'Colvy AI',
    })
    if (up.ok && up.action === 'updated' && up.taskId) {
      const card = {
        kind: 'task', title: up.title,
        lines: [
          up.added.length ? `Added to this open task: ${up.added.join('; ')}` : 'Already an open task — nothing new to add',
          up.keptAssignee ? `Kept with ${up.keptAssignee}, who already has it` : up.assigned ? `Assigned to ${up.assigned}` : null,
        ].filter(Boolean),
        href: '/admin/tasks',
      }
      await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Updated task', tool: name, entityType: 'task', entityId: up.taskId, input: { title, steps: args?.steps || [] }, result: { summary: up.summary, added: up.added, keptAssignee: up.keptAssignee || null } })
      // Undo takes back only what this added (the steps, the note, a field nobody has changed since).
      const u = up.undo
      return { ok: true, entityType: 'task', entityId: up.taskId, card, undo: u && (u.removeChecklistIds.length || u.appendedText || Object.keys(u.restore).length) ? { entityType: 'task_update', entityId: up.taskId, taskAddition: u } as any : null }
    }
    const ins = up.ok && up.taskId ? { id: up.taskId } : { id: undefined, error: up.error }
    if (!ins.id) return { ok: false, error: ins.error || 'Could not create the task.' }
    const card = {
      kind: 'task', title,
      lines: [outlet ? outletName(outlet) : null, args?.dueDate ? `Due ${fmtDate(args.dueDate)}` : null, assignees.length ? `${assignees.length} assignee${assignees.length === 1 ? '' : 's'}` : null].filter(Boolean),
      href: '/admin/tasks',
    }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Created task', tool: name, entityType: 'task', entityId: ins.id, input: row, result: { title } })
    return { ok: true, entityType: 'task', entityId: ins.id, card, undo: { entityType: 'task', entityId: ins.id } }
  }

  if (name === 'create_note') {
    const title = String(args?.title || '').trim()
    if (!title) return { ok: false, error: 'A note needs a title.' }
    const items = (Array.isArray(args?.items) ? args.items : []).map((t: any) => String(t || '').trim()).filter(Boolean).slice(0, 60)
      .map((text: string) => ({ id: newItemId(), text, done: false, ai: true }))
    const tags = (Array.isArray(args?.tags) ? args.tags : []).map((t: any) => String(t || '').trim().replace(/^#/, '')).filter(Boolean).slice(0, 10)
    const row: any = {
      company_id: ctx.companyId, title, body: textToHtml(String(args?.text || '')),
      created_by: ctx.userId || null, created_by_name: ctx.userName || null,
      checklist: items, tags, reminder_at: args?.reminderAt || null,
      edit_log: [aiLogEntry(ctx.userName, 'Created this note')],
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    }
    const ins = await insertResilient(D, 'notes', row, ['edit_log', 'tags', 'reminder_at', 'created_by_name'])
    if (!ins.id) return { ok: false, error: ins.error || 'Could not create the note.' }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Created note', tool: name, entityType: 'note', entityId: ins.id, input: { title, items: items.length }, result: { title } })
    const card = { kind: 'note', title, lines: [items.length ? `${items.length} checklist item${items.length === 1 ? '' : 's'}` : null, args?.reminderAt ? `Reminder ${fmtDate(args.reminderAt)}` : null].filter(Boolean), href: `/admin/notes?open=${ins.id}` }
    return { ok: true, entityType: 'note', entityId: ins.id, card, undo: { entityType: 'note', entityId: ins.id } }
  }

  if (name === 'update_note') {
    const n = await loadNote(D, ctx, args?.noteId)
    if (!n) return { ok: false, error: args?.noteId || ctx.noteId ? 'That note isn’t one you can see.' : 'Which note? Open it on the Notes page, or tell me its name.' }
    const arr = (v: any) => (Array.isArray(v) ? v : v ? [v] : []).map((x: any) => String(x ?? '')).filter(Boolean)
    const change: NoteChange = {
      addItems: arr(args?.addItems), tickItems: arr(args?.tickItems), untickItems: arr(args?.untickItems), removeItems: arr(args?.removeItems),
      flagItems: arr(args?.flagItems), unflagItems: arr(args?.unflagItems), appendText: args?.appendText || '', title: args?.title || '',
      reminderAt: args?.reminderAt || null, clearReminder: !!args?.clearReminder, addTags: arr(args?.addTags),
    }
    const { patch, undo, done, missing } = applyNoteChange(n, change)
    const title = n.title || 'Untitled note'
    if (!Object.keys(patch).length) {
      return { ok: false, error: missing.length ? `I couldn't find ${missing.map(m => `"${m}"`).join(', ')} on "${title}".` : `Nothing to change on "${title}" (${done.join('; ') || 'already like that'}).` }
    }
    const entry = aiLogEntry(ctx.userName, done.join(' · '))
    const log = [...(Array.isArray(n.edit_log) ? n.edit_log : []), entry].slice(-100)
    const up = await updateResilient(D, 'notes', n.id, { ...patch, edit_log: log, updated_at: new Date().toISOString() }, ['edit_log', 'tags', 'reminder_at'])
    if (!up.ok) return { ok: false, error: up.error || 'Could not change the note.' }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Updated note', tool: name, entityType: 'note', entityId: n.id, input: change, result: { done, missing } })
    const card = { kind: 'note', title, lines: [...done, missing.length ? `Couldn't find: ${missing.join('; ')}` : null].filter(Boolean), href: `/admin/notes?open=${n.id}` }
    return { ok: true, entityType: 'note', entityId: n.id, card, undo: { entityType: 'note_update', entityId: n.id, noteChange: { ...undo, logAt: entry.at } } as any }
  }

  if (name === 'add_to_waitlist') {
    const asked = String(args?.productName || '').trim()
    const found = await resolveWaitlistProduct(D, ctx.companyId, { productId: args?.productId, variantId: args?.variantId, name: asked })
    if ('matches' in found) {
      const text = unresolvedText(found, asked, m => `${m.name} (${m.inStock == null ? 'stock unknown' : m.inStock ? 'in stock' : 'out of stock'}, productId ${m.productId})`)
      return { ok: false, error: found.reason === 'needs_variation' ? text : `${text}${found.matches.length ? ' Ask which one they mean.' : ' Check the name with check_stock.'}` }
    }
    const product = found.product
    if (isInStock(product)) return { ok: false, error: `${product.name} is in stock right now${product.price != null ? ` (${money(product.price)})` : ''}, so there’s nothing to wait for. If you still want them on the list, add them from the Waitlists page.` }
    // Who: the contact named, a person who isn't saved yet, or the open conversation's customer.
    let contactId: string | null = args?.contactId ? String(args.contactId) : null
    if (contactId) {
      const { data: c } = await D.from('contacts').select('id').eq('company_id', ctx.companyId).eq('id', contactId).maybeSingle()
      if (!c) return { ok: false, error: 'I couldn’t find that customer — search for them first.' }
    }
    const typed = !contactId && (args?.phone || args?.email)
    let conversationId: string | null = null
    if (!contactId && !typed) {
      contactId = ctx.contactId || null
      if (!contactId && ctx.conversationId) {
        const { data: cv } = await D.from('conversations').select('contact_id').eq('company_id', ctx.companyId).eq('id', ctx.conversationId).maybeSingle()
        contactId = cv?.contact_id || null
      }
      conversationId = ctx.conversationId || null
      if (!contactId && !conversationId) return { ok: false, error: 'Who should I add? Name the customer.' }
      // A name was said: only the open conversation's customer if it's them.
      const said = String(args?.name || '').trim().toLowerCase()
      if (said) {
        const { data: oc } = contactId ? await D.from('contacts').select('name').eq('company_id', ctx.companyId).eq('id', contactId).maybeSingle() : { data: null }
        const theirs = String(oc?.name || '').toLowerCase().split(/\s+/).filter(Boolean)
        if (!said.split(/\s+/).filter(Boolean).every(w => theirs.some(t => t.startsWith(w)))) {
          return { ok: false, error: `The open conversation is with ${oc?.name || 'someone else'}, not “${args.name}”. Find them with search_contacts and pass their contactId.` }
        }
      }
    } else if (contactId && contactId === ctx.contactId) conversationId = ctx.conversationId || null
    const addedBy = assistantAddedBy(ctx.userName)
    const r = await addToWaitlist(D, {
      companyId: ctx.companyId, product, contactId, conversationId,
      customerName: typed ? (String(args?.name || '').trim() || null) : null,
      phone: typed ? args?.phone || null : null, email: typed ? args?.email || null : null,
      note: args?.note || null, source: 'colvy_ai', addedBy, createdBy: ctx.userId || null, siteOrigin: ctx.siteOrigin,
    })
    if ('error' in r) return { ok: false, error: r.error }
    const who = r.customerName || 'They'
    const href = r.entry?.id ? waitlistEntryHref(r.entry.id) : '/admin/waitlists'
    // Already waiting: nothing changed, so no entity (the record mustn't relabel someone else's entry).
    if (!r.added) return { ok: true, card: { kind: 'waitlist', title: `${who} is already on the waiting list`, lines: [product.name], href }, undo: null }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Added to waitlist', tool: name, entityType: 'waitlist', entityId: r.entry?.id, input: { productName: product.name, contactId }, result: { notifyBy: r.notifyBy } })
    return {
      ok: true, entityType: 'waitlist', entityId: r.entry?.id, undo: null,
      card: { kind: 'waitlist', title: `Added ${who} to the waiting list`, lines: [product.name, `${r.notifyBy === 'sms' ? 'Texted' : 'Emailed'} when it’s back · ${addedBy.replace(/^Colvy AI/, 'Added by Colvy AI')}`], href },
    }
  }

  if (name === 'create_reminder') {
    const title = String(args?.title || '').trim()
    if (!title || !args?.remindAt) return { ok: false, error: 'A reminder needs a title and a time.' }
    const row: any = {
      company_id: ctx.companyId, title, text: title, done: false, status: 'todo', priority: 'normal',
      due_date: args.remindAt, assigned_to_id: ctx.userId, assigned_to: ctx.userName,
      assignees: [{ id: ctx.userId, name: ctx.userName }], mentions: [],
      created_by: ctx.userName, created_by_id: ctx.userId, source: 'colvy_ai_reminder',
    }
    const ins = await insertResilient(D, 'conversation_tasks', row, ['title', 'status', 'priority', 'assignees', 'source', 'created_by_id', 'created_by'])
    if (!ins.id) return { ok: false, error: ins.error || 'Could not create the reminder.' }
    const card = { kind: 'reminder', title, lines: [`Reminder · ${fmtDate(args.remindAt)}`], href: '/admin/tasks' }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Created reminder', tool: name, entityType: 'reminder', entityId: ins.id, input: row, result: { title } })
    return { ok: true, entityType: 'reminder', entityId: ins.id, card, undo: { entityType: 'reminder', entityId: ins.id } }
  }

  if (name === 'create_calendar_event') {
    const title = String(args?.title || '').trim()
    if (!title || !args?.startsAt) return { ok: false, error: 'An event needs a title and a start time.' }
    const row: any = {
      company_id: ctx.companyId, event_type: 'appointment', title, starts_at: args.startsAt,
      ends_at: args?.endsAt || null, is_all_day: !!args?.allDay, status: 'scheduled',
      location_id: args?.outletId ? await ownId(D, 'company_locations', ctx.companyId, args.outletId) : (ctx.outletId || null),
      contact_id: args?.contactId ? await ownId(D, 'contacts', ctx.companyId, args.contactId) : (ctx.contactId || null),
      assigned_to_id: ctx.userId, assigned_to_name: ctx.userName, created_by: ctx.userName,
    }
    const ins = await insertResilient(D, 'calendar_events', row, ['assigned_to_id', 'assigned_to_name', 'is_all_day', 'contact_id', 'location_id'])
    if (!ins.id) return { ok: false, error: ins.error || 'Could not create the event.' }
    const when = args?.allDay ? `${fmtDate(args.startsAt)} · All day` : fmtDateTime(args.startsAt) + (args?.endsAt ? `–${fmtTime(args.endsAt)}` : '')
    const card = { kind: 'calendar_event', title, lines: [when], href: '/admin/calendar' }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Created calendar event', tool: name, entityType: 'calendar_event', entityId: ins.id, input: row, result: { title } })
    return { ok: true, entityType: 'calendar_event', entityId: ins.id, card, undo: { entityType: 'calendar_event', entityId: ins.id } }
  }

  if (name === 'record_sale') {
    const amount = Number(args?.amount)
    if (!isFinite(amount) || amount <= 0) return { ok: false, error: 'A sale needs a dollar amount.' }
    // Credit the sale: a named team member if given (matched loosely), else the
    // current user. An unmatched name is still credited by name.
    let soldById: string | null = ctx.userId
    let soldByName = ctx.userName
    if (args?.soldByName) {
      const q = String(args.soldByName).trim()
      const { data } = await D.from('team_members').select('id, name, user_id').eq('company_id', ctx.companyId).or(STAFF_FILTER).ilike('name', `%${q}%`).limit(1)
      if (data?.[0]) { soldById = data[0].id || data[0].user_id || null; soldByName = data[0].name || q }
      else { soldById = null; soldByName = q }
    }
    const row: any = {
      company_id: ctx.companyId,
      conversation_id: ctx.conversationId || null,
      contact_id: ctx.contactId || null,
      amount, currency: 'AUD',
      payment_method: args?.paymentMethod ? String(args.paymentMethod).trim() : null,
      sold_by_user_id: soldById, sold_by_name: soldByName,
      recorded_by_user_id: ctx.userId, recorded_by_name: ctx.userName,
      note: args?.note ? String(args.note).trim() : null,
    }
    const ins = await insertResilient(D, 'conversation_sales', row, ['conversation_id', 'contact_id', 'payment_method', 'sold_by_user_id', 'sold_by_name', 'recorded_by_user_id', 'recorded_by_name', 'note', 'currency'])
    if (!ins.id) return { ok: false, error: ins.error || 'Could not record the sale.' }
    const money = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(amount)
    // Mirror the manual flow: a pill in the message stream + a Timeline entry.
    if (ctx.conversationId) {
      const methodLabel = row.payment_method ? ` · ${row.payment_method}` : ''
      try { await D.from('messages').insert({ conversation_id: ctx.conversationId, company_id: ctx.companyId, sender_type: 'system', content: `Sale recorded · ${money}${methodLabel}`, metadata: { sale_event: true, amount, method: row.payment_method || null, sold_by: soldByName } }) } catch {}
      try { await D.from('conversation_events').insert({ conversation_id: ctx.conversationId, company_id: ctx.companyId, event_type: 'sale', actor_name: ctx.userName, detail: `Sale recorded · ${money}${methodLabel} — credited to ${soldByName}${row.note ? ` · ${row.note}` : ''}` }) } catch {}
    }
    const card = {
      kind: 'sale', title: `${money} sale recorded`,
      lines: [row.payment_method || null, `Credited to ${soldByName}`, row.note || null].filter(Boolean),
      href: '/admin',
    }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Recorded sale', tool: name, entityType: 'sale', entityId: ins.id, input: row, result: { amount } })
    return { ok: true, entityType: 'sale', entityId: ins.id, card, undo: { entityType: 'sale', entityId: ins.id } }
  }

  if (name === 'send_message') {
    const text = String(args?.text || '').trim()
    if (!text) return { ok: false, error: 'The message is empty.' }
    const r = await resolveMessageRecipient(D, ctx, args)
    if (r.error) return { ok: false, error: r.error }
    let { contact, conversationId, phone, name: toName } = r

    if (!conversationId) {
      if (contact?.id) {
        const { data: existing } = await D.from('conversations').select('id').eq('company_id', ctx.companyId).eq('contact_id', contact.id).order('last_message_at', { ascending: false }).limit(1)
        conversationId = existing?.[0]?.id || null
      }
      if (!conversationId) {
        const { data: created } = await D.from('conversations').insert({
          company_id: ctx.companyId, contact_id: contact?.id || null, channel: 'chat', status: 'open',
          subject: toName || 'Conversation',
          sms_number: phone || null, sms_enabled: !!phone,
          last_message: '', last_message_at: new Date().toISOString(),
        }).select('id').maybeSingle()
        conversationId = created?.id || null
      }
    }
    if (!conversationId) return { ok: false, error: 'Could not open a conversation to send into.' }
    const delivery = await deliverAutomatedMessage({
      companyId: ctx.companyId, conversationId, text,
      phone: phone || undefined, email: (contact?.email) || undefined,
      senderName: ctx.companyName, origin: ctx.siteOrigin,
      preferChannel: args?.channel === 'email' ? 'email' : undefined,
      force: true, db: D,
    })
    const channelLabel = delivery.channel === 'sms' ? 'SMS' : delivery.channel === 'email' ? 'Email' : delivery.channel === 'live_chat' ? 'Live chat' : 'message'
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Sent message', tool: name, entityType: 'message', entityId: conversationId, input: { contactId: contact?.id || null, phone: phone || null, text, channel: delivery.channel }, result: { sent: delivery.sent, channel: delivery.channel } })
    if (!delivery.sent) return { ok: false, error: delivery.error || `Could not deliver the ${channelLabel}.` }
    // Record it in the thread so it actually shows in the inbox. deliverAutomated
    // Message sends with skipChatMessage and relies on the caller to log the
    // thread row — without this, the SMS/email goes out but leaves no trace.
    try {
      await D.from('messages').insert({
        conversation_id: conversationId, company_id: ctx.companyId,
        sender_type: 'agent', sender_name: ctx.companyName,
        content: text, message_type: 'text', is_read: true,
        delivery_channel: delivery.channel === 'sms' ? 'sms' : delivery.channel === 'email' ? 'email' : 'chat',
        metadata: { colvy_ai: true, sent_by: ctx.userName },
      })
      await D.from('conversations').update({ last_message: text.slice(0, 200), last_message_at: new Date().toISOString() }).eq('id', conversationId)
      // Attribute it in the thread timeline as a Colvy AI action (sparkle divider
      // in the inbox), consistent with other AI updates.
      await D.from('conversation_events').insert({
        conversation_id: conversationId, company_id: ctx.companyId,
        event_type: 'ai_update', actor_name: 'Colvy AI',
        detail: `Message drafted and sent by Colvy AI · ${channelLabel}`,
      })
    } catch { /* delivered even if the thread write fails */ }
    const card = { kind: 'message', title: `Message sent · ${channelLabel}`, lines: [`To ${toName}`, `“${text.length > 90 ? text.slice(0, 90) + '…' : text}”`], href: `/admin/inbox?conversation=${conversationId}` }
    return { ok: true, entityType: 'message', entityId: conversationId, card, undo: null }
  }

  if (name === 'update_task') {
    const { data: task } = await D.from('conversation_tasks')
      .select('id, title, text, done, status, priority, due_date, assigned_to_id, assigned_to, assignees')
      .eq('company_id', ctx.companyId).eq('id', args?.taskId).maybeSingle()
    if (!task) return { ok: false, error: 'I couldn\'t find that task.' }

    const patch: any = {}
    const restore: any = {}
    const changed: string[] = []
    const remember = (col: string) => { if (!(col in restore)) restore[col] = (task as any)[col] ?? null }

    // done / status kept consistent with each other.
    let status: string | undefined = typeof args?.status === 'string' ? args.status : undefined
    if (typeof args?.done === 'boolean') status = args.done ? 'done' : 'todo'
    if (status) {
      remember('status'); remember('done'); remember('completed_at')
      patch.status = status; patch.done = status === 'done'
      patch.completed_at = status === 'done' ? new Date().toISOString() : null
      changed.push(status === 'done' ? 'marked done' : 'reopened')
    }
    if (typeof args?.priority === 'string' && ['low', 'normal', 'high'].includes(args.priority)) {
      remember('priority'); patch.priority = args.priority; changed.push(`priority ${args.priority}`)
    }
    if (args?.clearDueDate) { remember('due_date'); patch.due_date = null; changed.push('cleared due date') }
    else if (args?.dueDate) { remember('due_date'); patch.due_date = args.dueDate; changed.push(`due ${fmtDate(args.dueDate)}`) }
    if (typeof args?.title === 'string' && args.title.trim()) { remember('title'); remember('text'); patch.title = args.title.trim(); patch.text = args.title.trim(); changed.push('renamed') }
    if (Array.isArray(args?.assigneeUserIds)) {
      const ids = await staffOnly(D, ctx.companyId, args.assigneeUserIds)
      const names = await resolveNames(D, ids)
      const assignees = ids.map((id: string) => ({ id, name: names[id] || 'Team member' }))
      remember('assignees'); remember('assigned_to_id'); remember('assigned_to')
      patch.assignees = assignees; patch.assigned_to_id = assignees[0]?.id || null; patch.assigned_to = assignees[0]?.name || null
      changed.push(assignees.length ? `assigned to ${assignees.map((a: any) => a.name).join(', ')}` : 'unassigned')
    }
    if (!Object.keys(patch).length) return { ok: false, error: 'Tell me what to change on the task.' }

    const upd = await updateResilient(D, 'conversation_tasks', task.id, patch, ['status', 'done', 'completed_at', 'priority', 'title', 'assignees', 'assigned_to_id', 'assigned_to', 'due_date'])
    if (!upd.ok) return { ok: false, error: upd.error || 'Could not update the task.' }
    const title = task.title || task.text || 'Task'
    const card = { kind: 'task', title, lines: [changed.join(' · ')], href: '/admin/tasks' }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Updated task', tool: name, entityType: 'task', entityId: task.id, input: patch, result: { changed } })
    return { ok: true, entityType: 'task', entityId: task.id, card, undo: { entityType: 'task_update', entityId: task.id, restore } }
  }

  if (name === 'assign_order_outlet') {
    const refs: string[] = (Array.isArray(args?.orderIds) ? args.orderIds : [args?.orderIds || ctx.orderId])
      .map((r: any) => String(r || '').trim()).filter(Boolean).slice(0, 50)
    if (!refs.length) return { ok: false, error: 'Tell me which order to assign.' }
    const clear = !!args?.clear || !args?.outletId
    let outlet: any = null
    if (!clear) {
      const { data } = await D.from('company_locations').select('id, label, suburb').eq('company_id', ctx.companyId).eq('id', args.outletId).maybeSingle()
      if (!data) return { ok: false, error: 'I couldn\'t find that outlet.' }
      outlet = data
    }
    const found = await Promise.all(refs.map(r => resolveOrder(D, ctx.companyId, r)))
    const missing = refs.filter((_, i) => !found[i])
    const orders = Array.from(new Map(found.filter(Boolean).map((o: any) => [o.id, o])).values()) as any[]
    if (!orders.length) return { ok: false, error: `Order not found: ${missing.join(', ')}.` }

    const locId = outlet?.id || null
    const toChange = orders.filter(o => (o.store_location_id || null) !== locId)
    const undoRows = toChange.map(o => ({ id: o.id, restore: { store_location_id: o.store_location_id || null } }))
    if (toChange.length) {
      const { error } = await D.from('orders').update({ store_location_id: locId, updated_at: new Date().toISOString() })
        .eq('company_id', ctx.companyId).in('id', toChange.map(o => o.id))
      if (error) return { ok: false, error: 'Could not update the order.' }
      // Same history entry the Orders page writes, so the order's timeline shows it.
      const detail = locId ? `Assigned to ${outletName(outlet)} by Colvy AI` : 'Outlet cleared by Colvy AI'
      try { await D.from('order_events').insert(toChange.map(o => ({ order_id: o.id, company_id: ctx.companyId, type: 'outlet', detail, actor_id: ctx.userId, actor_name: ctx.userName }))) } catch {}
    }
    const label = (o: any) => `#${o.order_number || o.external_order_id || o.id.slice(0, 8)}`
    const title = orders.length === 1
      ? `Order ${label(orders[0])} ${locId ? `assigned to ${outletName(outlet)}` : 'has no outlet now'}`
      : `${orders.length} orders ${locId ? `assigned to ${outletName(outlet)}` : 'cleared of their outlet'}`
    const lines = [
      orders.length === 1 ? [orders[0].customer_name, money(orders[0].total, orders[0].currency)].filter(Boolean).join(' · ') : orders.slice(0, 4).map(label).join(', ') + (orders.length > 4 ? ` +${orders.length - 4} more` : ''),
      toChange.length < orders.length ? `${orders.length - toChange.length} already there` : null,
      missing.length ? `Not found: ${missing.join(', ')}` : null,
    ].filter(Boolean)
    const href = orders.length === 1 ? `/admin/orders/${orders[0].id}` : '/admin/orders'
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: locId ? 'Assigned orders to outlet' : 'Cleared order outlet', tool: name, entityType: 'order', entityId: orders[0].id, input: { orders: orders.map(o => o.order_number), outletId: locId }, result: { changed: toChange.length } })
    return {
      ok: true, entityType: 'order', entityId: orders[0].id, card: { kind: 'order', title, lines, href },
      undo: toChange.length ? { entityType: 'order_outlet', entityId: toChange[0].id, rows: undoRows } : null,
    }
  }

  if (name === 'update_order_status' || name === 'cancel_order') {
    const wooStatus = name === 'cancel_order' ? 'cancelled' : String(args?.status || '')
    if (!['processing', 'completed', 'on-hold', 'cancelled'].includes(wooStatus)) return { ok: false, error: 'Unsupported status.' }
    const order = await resolveOrder(D, ctx.companyId, args?.orderId || ctx.orderId)
    if (!order) return { ok: false, error: 'Order not found.' }
    if (!order.external_order_id) return { ok: false, error: 'That\'s a manual order — change its status on the Orders page.' }
    if (notWooOrder(order)) return { ok: false, error: notWooMessage(order, false) }
    // "Notify customer" unticked on the card (lib/order-notify).
    const quiet = args?.notifyCustomer === false

    const base = ctx.siteOrigin || process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
    let ok = false, err = ''
    try {
      const res = await fetch(`${base}/api/orders/status`, {
        method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ companyId: ctx.companyId, orderId: storeRef(order), status: wooStatus, conversationId: order.conversation_id || undefined, notifyCustomer: quiet ? false : undefined }),
      })
      const data = await res.json().catch(() => ({}))
      ok = res.ok && data?.ok !== false
      if (!ok) err = data?.error || `Update failed (${res.status})`
    } catch (e: any) { err = e?.message || 'Store update failed' }
    if (!ok) return { ok: false, error: err }

    // Reflect it locally straight away (the Woo webhook will also sync back;
    // the Shopify route has already re-read the order from Shopify).
    if (order.sales_channel !== 'shopify') try { await D.from('orders').update({ status: mapWooStatus(wooStatus), payment_status: ['processing', 'completed'].includes(wooStatus) ? 'paid' : order.payment_status, updated_at: new Date().toISOString() }).eq('id', order.id) } catch {}

    const label = wooStatus === 'cancelled' ? 'cancelled' : wooStatus === 'completed' ? 'marked paid & completed' : wooStatus === 'processing' ? 'set to processing' : 'put on hold'
    const card = { kind: 'order', title: `Order ${order.order_number || ''} ${label}`.trim(), lines: [order.customer_name, money(order.total, order.currency), quiet ? 'Customer not notified' : null].filter(Boolean), href: '/admin/orders' }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: name === 'cancel_order' ? 'Cancelled order' : 'Updated order status', tool: name, entityType: 'order', entityId: order.id, input: { orderNumber: order.order_number, status: wooStatus, notifyCustomer: !quiet }, result: { ok: true } })
    return { ok: true, entityType: 'order', entityId: order.id, card, undo: null }
  }

  if (name === 'start_call') {
    let contact: any = null
    if (args?.contactId || ctx.contactId) {
      const { data } = await D.from('contacts').select('id, name, phone').eq('company_id', ctx.companyId).eq('id', args?.contactId || ctx.contactId).maybeSingle()
      contact = data
    }
    const phone = (contact?.phone || args?.phone || '').trim()
    if (!phone) return { ok: false, error: 'I don\'t have a phone number to call — tell me who, or open their contact.' }
    const name2 = contact?.name || 'Contact'
    const card = { kind: 'call', title: `Calling ${name2}…`, lines: [phone], href: null }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Started call', tool: name, entityType: 'call', entityId: contact?.id || null, input: { phone, contactId: contact?.id || null }, result: { dialed: true } })
    // The browser places the WebRTC call — return a directive it will run.
    return { ok: true, entityType: 'call', entityId: contact?.id || undefined, card, undo: null, clientAction: { type: 'dial', number: phone, name: name2, contactId: contact?.id || undefined } }
  }

  if (name === 'refund_order') {
    // Refunds move real money — owner/admin only, on top of the confirmation.
    if (!canAccessBilling(ctx.role as any)) return { ok: false, error: 'Only an owner or admin can issue a refund.' }
    const order = await resolveOrder(D, ctx.companyId, args?.orderId || ctx.orderId)
    if (!order) return { ok: false, error: 'Order not found.' }
    if (!order.external_order_id) return { ok: false, error: 'That\'s a manual order — it can\'t be refunded through the store.' }
    if (notWooOrder(order)) return { ok: false, error: notWooMessage(order, true) }
    const amount = args?.amount != null ? Number(args.amount) : undefined
    if (amount != null && (!isFinite(amount) || amount <= 0)) return { ok: false, error: 'The refund amount looks wrong.' }
    const quietRefund = args?.notifyCustomer === false

    const base = ctx.siteOrigin || process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'
    let ok = false, err = ''
    try {
      const res = await fetch(`${base}/api/orders/refund`, {
        method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ companyId: ctx.companyId, actorUserId: ctx.userId || undefined, orderId: storeRef(order), amount: amount != null ? String(amount) : undefined, reason: args?.reason || undefined, conversationId: order.conversation_id || undefined, notifyCustomer: quietRefund ? false : undefined }),
      })
      const data = await res.json().catch(() => ({}))
      ok = res.ok && data?.ok !== false
      // A refund PIN is set: the assistant can't know it, so send them to the order.
      if (!ok && (data?.code === 'refund_pin_required' || data?.code === 'refund_pin_wrong')) err = `Refunds need the refund PIN, which I can’t enter for you. Open order ${order.order_number || ''} and use Refund.`.replace('  ', ' ')
      else if (!ok) err = data?.error || `Refund failed (${res.status})`
    } catch (e: any) { err = e?.message || 'Refund failed' }
    if (!ok) return { ok: false, error: err }

    const full = amount == null || amount >= Number(order.total || 0)
    if (order.sales_channel !== 'shopify') try { await D.from('orders').update({ payment_status: 'refunded', ...(full ? { status: 'refunded' } : {}), updated_at: new Date().toISOString() }).eq('id', order.id) } catch {}

    const refunded = amount != null ? money(amount, order.currency) : money(order.total, order.currency)
    const card = { kind: 'order', title: `Refunded ${refunded}`, lines: [`Order ${order.order_number || ''}`.trim(), order.customer_name, quietRefund ? 'Customer not notified' : null].filter(Boolean), href: '/admin/orders' }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Refunded order', tool: name, entityType: 'order', entityId: order.id, input: { orderNumber: order.order_number, amount: amount ?? 'full', notifyCustomer: !quietRefund }, result: { ok: true } })
    return { ok: true, entityType: 'order', entityId: order.id, card, undo: null }
  }

  if (name === 'add_fact') {
    const question = String(args?.question || '').trim().slice(0, 300)
    const answer = String(args?.answer || '').trim().slice(0, 3000)
    if (!question || !answer) return { ok: false, error: 'A fact needs a question and an answer.' }
    const { data, error } = await D.from('ai_facts').insert({ company_id: ctx.companyId, question, answer, created_by: ctx.userId }).select('id').maybeSingle()
    if (error || !data) return { ok: false, error: /ai_facts/.test(error?.message || '') ? 'The AI knowledge library isn\'t set up yet (database update V326).' : (error?.message || 'Could not save that.') }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Added AI fact', tool: name, entityType: 'fact', entityId: data.id, input: { question, answer }, result: { ok: true } })
    return { ok: true, entityType: 'fact', entityId: data.id, card: { kind: 'fact', title: 'Colvy AI will remember this', lines: [question, answer.slice(0, 160)], href: '/admin/crm-settings/ai-knowledge' }, undo: null }
  }

  if (name === 'propose_memory') {
    // Only a suggestion: nothing reaches a prompt until the owner keeps it.
    const text = String(args?.text || '').trim().slice(0, 600)
    if (!text) return { ok: false, error: 'Say what Colvy AI should remember.' }
    const kind = args?.kind === 'fact' ? 'policy' : 'instruction'
    const title = kind === 'policy' ? String(args?.title || '').trim().slice(0, 80) : ''
    const r = await proposeMemory(D, ctx.companyId, { kind, text, title, source: 'assistant', evidence: { from: 'assistant', proposed_by: ctx.userId || null, proposed_by_name: ctx.userName || null } })
    if (!r.ok) return { ok: false, error: r.error || 'Could not save that suggestion.' }
    if (r.reason === 'already known') return { ok: true, entityType: 'memory', card: { kind: 'memory', title: 'Already in Business memory', lines: [text.slice(0, 160)], href: '/admin/agents/memory' }, undo: null }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Suggested Business Memory', tool: name, entityType: 'memory', entityId: r.id, input: { kind, title, text }, result: { ok: true } })
    return { ok: true, entityType: 'memory', entityId: r.id, card: { kind: 'memory', title: 'Suggested for Business memory', lines: [title ? `${title}: ${text.slice(0, 140)}` : text.slice(0, 160), 'Waiting for the owner to keep it'], href: '/admin/agents/memory' }, undo: null }
  }

  if (name === 'reply_ticket') {
    const text = String(args?.text || '').trim()
    if (!text) return { ok: false, error: 'The reply is empty.' }
    const t = await resolveTicket(D, ctx, args?.ticketId)
    if (!t) return { ok: false, error: 'Ticket not found.' }
    let d: any = {}
    try {
      const res = await fetch(`${siteBase(ctx)}/api/tickets/${t.id}/reply`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ kind: 'reply', body: text, authorName: ctx.userName }) })
      d = await res.json().catch(() => ({}))
      if (!res.ok) return { ok: false, error: d?.error || `Reply failed (${res.status})` }
    } catch (e: any) { return { ok: false, error: e?.message || 'Reply failed' } }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Replied to ticket', tool: name, entityType: 'ticket', entityId: t.id, input: { text }, result: { emailed: d?.emailed } })
    return { ok: true, entityType: 'ticket', entityId: t.id, card: { kind: 'ticket_reply', title: `Replied to ${t.ticket_number}`, lines: [d?.emailed === false ? (d?.emailNote || 'Saved on the ticket (email not sent).') : 'Emailed to the customer', text.slice(0, 140)], href: `/admin/tickets/${t.id}` }, undo: null }
  }

  if (name === 'reply_review') {
    const text = String(args?.text || '').trim()
    const { data: r } = await D.from('google_reviews').select('id, review_id, reviewer_name').eq('company_id', ctx.companyId).eq('id', String(args?.reviewId || '')).maybeSingle()
    if (!r || !text) return { ok: false, error: 'Review not found.' }
    try { await replyToReview(ctx.companyId, r.review_id, text) }
    catch (e: any) { return { ok: false, error: e?.message || 'Google didn\'t accept the reply.' } }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Replied to Google review', tool: name, entityType: 'review', entityId: r.id, input: { text }, result: { ok: true } })
    return { ok: true, entityType: 'review', entityId: r.id, card: { kind: 'review_reply', title: `Replied to ${r.reviewer_name || 'the'}${r.reviewer_name ? '’s' : ''} review`, lines: [text.slice(0, 140)], href: '/admin/reviews' }, undo: null }
  }

  if (name === 'reply_social_comment') {
    const text = String(args?.text || '').trim()
    const { data: c } = await D.from('social_comments').select('id, author_name, platform').eq('company_id', ctx.companyId).eq('id', String(args?.commentId || '')).maybeSingle()
    if (!c || !text) return { ok: false, error: 'Comment not found.' }
    try {
      const res = await fetch(`${siteBase(ctx)}/api/social/comments`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ companyId: ctx.companyId, action: 'reply', commentId: c.id, message: text, byAi: true }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok || d?.ok === false) return { ok: false, error: d?.error || `Reply failed (${res.status})` }
    } catch (e: any) { return { ok: false, error: e?.message || 'Reply failed' } }
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Replied to social comment', tool: name, entityType: 'social_comment', entityId: c.id, input: { text }, result: { ok: true } })
    return { ok: true, entityType: 'social_comment', entityId: c.id, card: { kind: 'comment_reply', title: `Replied to ${c.author_name || 'the comment'} on ${c.platform === 'instagram' ? 'Instagram' : 'Facebook'}`, lines: [text.slice(0, 140)], href: '/admin/social' }, undo: null }
  }

  if (name === 'send_payment_link' || name === 'request_media' || name === 'send_booking_link') {
    const r = await resolveMessageRecipient(D, ctx, args)
    if (r.error) return { ok: false, error: r.error }
    const email = r.contact?.email || null
    if (!r.phone && !email) return { ok: false, error: `I don't have a phone number or email for ${r.name}.` }
    const conversationId = await ensureConversation(D, ctx, r)
    if (!conversationId) return { ok: false, error: 'Could not open a conversation to send into.' }
    const channel = r.phone ? 'sms' : 'email'
    const href = `/admin/inbox?conversation=${conversationId}`
    const deliver = (text: string, subject: string) => deliverAutomatedMessage({
      companyId: ctx.companyId, conversationId, text, subject, phone: r.phone || undefined, email: email || undefined,
      senderName: ctx.companyName, origin: ctx.siteOrigin, preferChannel: r.phone ? undefined : 'email', force: true, db: D,
    })

    if (name === 'send_payment_link') {
      const amount = Math.round(Number(args?.amount) * 100) / 100
      if (!isFinite(amount) || amount < 1) return { ok: false, error: 'Payment links need an amount of at least $1.' }
      const description = String(args?.description || '').trim().slice(0, 120)
      let link = ''
      try {
        const res = await fetch(`${siteBase(ctx)}/api/stripe/chat-payment`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ companyId: ctx.companyId, conversationId, amount, description: description || undefined, senderName: ctx.companyName, channel }) })
        const d = await res.json().catch(() => ({}))
        if (!res.ok || !(d?.checkoutUrl || d?.fullUrl)) return { ok: false, error: d?.error || 'Could not create the payment link. Is Stripe connected?' }
        link = d.checkoutUrl || d.fullUrl
      } catch (e: any) { return { ok: false, error: e?.message || 'Could not create the payment link.' } }
      // The payment card is already in the thread (chat-payment adds it), so only deliver.
      const sent = await deliver(fillLink(String(args?.text || `Here's your secure payment link${description ? ` for ${description}` : ''}: {link}`), link), `Your payment link from ${ctx.companyName}`)
      await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Sent payment link', tool: name, entityType: 'conversation', entityId: conversationId, input: { amount, description, contactId: r.contact?.id || null }, result: { sent: sent.sent, channel: sent.channel, link } })
      return { ok: true, entityType: 'conversation', entityId: conversationId, card: { kind: 'payment_link', title: `Payment link for ${money(amount)} ${sent.sent ? 'sent' : 'created'}`, lines: [`To ${r.name}${sent.sent ? ` · ${sent.channel === 'email' ? 'Email' : sent.channel === 'live_chat' ? 'Live chat' : 'SMS'}` : ' · not delivered, copy it from the conversation'}`, description || null, link].filter(Boolean), href }, undo: null }
    }

    if (name === 'request_media') {
      const text = String(args?.text || '').trim() || 'Could you send us a few photos?'
      let link = '', texted = false, token = ''
      try {
        const res = await fetch(`${siteBase(ctx)}/api/media-requests`, { method: 'POST', headers: internalHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ companyId: ctx.companyId, conversationId, contactId: r.contact?.id || null, prompt: text, accept: args?.photosOnly ? ['image'] : ['image', 'video'], maxFiles: 10, expiryHours: null, createdBy: ctx.userName, deliveryChannel: channel }) })
        const d = await res.json().catch(() => ({}))
        if (!res.ok || !d?.link) return { ok: false, error: d?.error || 'Could not create the upload link.' }
        link = d.link; texted = !!d.texted; token = d.token || ''
      } catch (e: any) { return { ok: false, error: e?.message || 'Could not create the upload link.' } }
      // The request route texts the link itself when it can (and the customer
      // may be texted); otherwise it's emailed, never texted from here (the
      // route already decided against texting it, e.g. after an opt-out).
      let via = texted ? 'SMS' : 'not delivered'
      if (!texted && email) {
        const sent = await deliverAutomatedMessage({
          companyId: ctx.companyId, conversationId, text: `${text}\nUpload here (private, full quality): ${link}`,
          subject: `${ctx.companyName}: could you send us some photos?`, phone: undefined, email,
          senderName: ctx.companyName, origin: ctx.siteOrigin, preferChannel: 'email', force: true, db: D,
        })
        via = sent.sent && sent.channel === 'email' ? 'Email' : 'not delivered'
      }
      // The thread card says how it really went.
      if (!texted && token) {
        try {
          await D.from('messages').update({ delivery_channel: via === 'Email' ? 'email' : 'chat' })
            .eq('conversation_id', conversationId).eq('message_type', 'media_request').eq('message_payload->>token', token)
        } catch {}
      }
      await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Requested media', tool: name, entityType: 'conversation', entityId: conversationId, input: { text, contactId: r.contact?.id || null }, result: { link, via } })
      return { ok: true, entityType: 'conversation', entityId: conversationId, card: { kind: 'media_request', title: via === 'not delivered' ? `Upload link created for ${r.name}` : `Upload link sent to ${r.name}`, lines: [`${via} · ${text.slice(0, 100)}`, link], href }, undo: null }
    }

    // send_booking_link
    const company = await loadCompanyPublic(D, { id: ctx.companyId })
    if (!company?.slug) return { ok: false, error: 'Set up your workspace address first.' }
    let serviceId: string | null = null, serviceSlug: string | undefined
    if (args?.service) {
      const { data: svcs } = await D.from('booking_services').select('id, slug, name, active').eq('company_id', ctx.companyId).eq('active', true).neq('kind', 'reservation').ilike('name', `%${String(args.service).replace(/[%,()]/g, '')}%`).limit(2)
      if (svcs?.length === 1) { serviceId = svcs[0].id; serviceSlug = svcs[0].slug }
    }
    let url = ''
    try {
      const inv = await createInvite(D, { companyId: ctx.companyId, contactId: r.contact?.id || null, conversationId, serviceId, userId: ctx.userId })
      url = `${bookingPageUrl(company, serviceSlug)}?i=${inv.token}`
    } catch (e: any) { return { ok: false, error: /booking_invites/.test(String(e?.message)) ? 'Online booking isn\'t set up yet.' : (e?.message || 'Could not create the booking link.') } }
    const text = fillLink(String(args?.text || 'You can book a time here: {link}'), url)
    const sent = await deliver(text, `Book a time with ${ctx.companyName}`)
    if (!sent.sent) return { ok: false, error: sent.error || 'Could not deliver the booking link.' }
    try {
      await D.from('messages').insert({ conversation_id: conversationId, company_id: ctx.companyId, sender_type: 'agent', sender_name: ctx.companyName, content: text, message_type: 'text', is_read: true, delivery_channel: sent.channel === 'sms' ? 'sms' : sent.channel === 'email' ? 'email' : 'chat', metadata: { colvy_ai: true, sent_by: ctx.userName } })
      await D.from('conversations').update({ last_message: text.slice(0, 200), last_message_at: new Date().toISOString() }).eq('id', conversationId)
    } catch {}
    await logAiEvent(D, { companyId: ctx.companyId, userId: ctx.userId, action: 'Sent booking link', tool: name, entityType: 'conversation', entityId: conversationId, input: { service: args?.service || null }, result: { url, channel: sent.channel } })
    return { ok: true, entityType: 'conversation', entityId: conversationId, card: { kind: 'booking_link', title: `Booking link sent to ${r.name}`, lines: [sent.channel === 'email' ? 'Email' : sent.channel === 'live_chat' ? 'Live chat' : 'SMS', url], href }, undo: null }
  }

  return { ok: false, error: `Unknown action: ${name}` }
}

// Build the preview shown for a 'confirm' tool before it runs. Resolves the
// recipient + likely channel so the user sees exactly what will happen.
export async function buildConfirmPreview(db: SupabaseClient, ctx: AssistantContext, name: string, args: any): Promise<{ ok: boolean; error?: string; preview?: any }> {
  const D = db as any
  if (name === 'send_message') {
    if (!canEdit(ctx.role as any)) return { ok: false, error: "You don't have permission to send messages." }
    const text = String(args?.text || '').trim()
    if (!text) return { ok: false, error: 'The message is empty.' }
    const r = await resolveMessageRecipient(D, ctx, args)
    if (r.error) return { ok: false, error: r.error }
    const channel = args?.channel === 'email' ? 'Email' : (r.phone ? 'SMS' : (r.contact?.email ? 'Email' : 'message'))
    // Pin the resolved recipient into the confirm args so /execute sends to
    // exactly who the preview showed — never drifting to the open conversation.
    const pinned = r.contact?.id
      ? { text, channel: args?.channel, contactId: r.contact.id }
      : { text, channel: args?.channel, phone: r.phone, name: r.name }
    return { ok: true, preview: { kind: 'send_message', to: r.name, via: channel, text, args: pinned } }
  }

  if (name === 'update_order_status' || name === 'cancel_order' || name === 'refund_order') {
    const financial = name === 'refund_order'
    if (financial ? !canAccessBilling(ctx.role as any) : !canEdit(ctx.role as any)) {
      return { ok: false, error: financial ? 'Only an owner or admin can issue a refund.' : "You don't have permission to change orders." }
    }
    const order = await resolveOrder(D, ctx.companyId, args?.orderId || ctx.orderId)
    if (!order) return { ok: false, error: 'Tell me which order — the order number.' }
    if (!order.external_order_id) return { ok: false, error: financial ? "That's a manual order — it can't be refunded through the store." : "That's a manual order — change its status on the Orders page." }
    if (notWooOrder(order)) return { ok: false, error: notWooMessage(order, financial) }
    const orderLabel = `Order ${order.order_number || ''}`.trim()
    const total = money(order.total, order.currency)
    if (name === 'refund_order') {
      const amt = args?.amount != null ? Number(args.amount) : undefined
      const refundStr = amt != null ? money(amt, order.currency) : `${total} (full)`
      return { ok: true, preview: { kind: 'refund_order', orderLabel, to: order.customer_name, amount: refundStr, warn: 'This refunds money to the customer through the store.', notify: args?.notifyCustomer !== false, args: { orderId: order.id, amount: amt, reason: args?.reason, notifyCustomer: args?.notifyCustomer !== false } } }
    }
    const wooStatus = name === 'cancel_order' ? 'cancelled' : String(args?.status || '')
    const action = name === 'cancel_order' ? 'Cancel this order' : `Set status to “${wooStatus}”`
    return { ok: true, preview: { kind: 'order_status', orderLabel, to: order.customer_name, action, current: statusMeta(order.status).label, amount: total, notify: args?.notifyCustomer !== false, args: { orderId: order.id, notifyCustomer: args?.notifyCustomer !== false, ...(name === 'cancel_order' ? { reason: args?.reason } : { status: wooStatus }) } } }
  }
  if (!canEdit(ctx.role as any)) return { ok: false, error: "You don't have permission to do that." }

  if (name === 'reply_ticket') {
    const text = String(args?.text || '').trim()
    if (!text) return { ok: false, error: 'The reply is empty.' }
    const t = await resolveTicket(D, ctx, args?.ticketId)
    if (!t) return { ok: false, error: 'Which ticket? Give me the ticket number, or open it first.' }
    let to = t.email || ''
    if (t.contact_id) { const { data: c } = await D.from('contacts').select('name, email').eq('id', t.contact_id).maybeSingle(); to = c?.name ? `${c.name}${c.email ? ` (${c.email})` : ''}` : (c?.email || to) }
    return { ok: true, preview: { kind: 'ticket_reply', to: to || 'the customer', via: 'Email', about: `${t.ticket_number} · ${t.subject || 'Ticket'}`, text, args: { ticketId: t.id, text } } }
  }

  if (name === 'reply_review') {
    const text = String(args?.text || '').trim()
    if (!text) return { ok: false, error: 'The reply is empty.' }
    const { data: r } = await D.from('google_reviews').select('id, reviewer_name, star_rating, comment, reply_comment').eq('company_id', ctx.companyId).eq('id', String(args?.reviewId || '')).maybeSingle()
    if (!r) return { ok: false, error: 'I couldn\'t find that review — search for it first.' }
    return { ok: true, preview: {
      kind: 'review_reply', about: `${r.reviewer_name || 'Google reviewer'} · ${r.star_rating} star${r.star_rating === 1 ? '' : 's'}`,
      quote: String(r.comment || '(no written review)').slice(0, 240), text,
      note: r.reply_comment ? 'This replaces your current public reply.' : 'Posted publicly on Google.',
      args: { reviewId: r.id, text },
    } }
  }

  if (name === 'reply_social_comment') {
    const text = String(args?.text || '').trim()
    if (!text) return { ok: false, error: 'The reply is empty.' }
    const { data: c } = await D.from('social_comments').select('id, platform, author_name, message').eq('company_id', ctx.companyId).eq('id', String(args?.commentId || '')).maybeSingle()
    if (!c) return { ok: false, error: 'I couldn\'t find that comment — search for it first.' }
    const platform = c.platform === 'instagram' ? 'Instagram' : 'Facebook'
    return { ok: true, preview: { kind: 'comment_reply', about: `${c.author_name || 'Someone'} on ${platform}`, quote: String(c.message || '').slice(0, 240), text, note: `Posted publicly under their ${platform} comment.`, args: { commentId: c.id, text } } }
  }

  if (name === 'send_payment_link' || name === 'request_media' || name === 'send_booking_link') {
    const r = await resolveMessageRecipient(D, ctx, args)
    if (r.error) return { ok: false, error: r.error }
    if (!r.phone && !r.contact?.email) return { ok: false, error: `I don't have a phone number or email for ${r.name}.` }
    const first = firstName(r.contact?.name || r.name)
    const hi = first && !/^\+?\d/.test(first) ? `Hi ${first}, ` : 'Hi, '
    if (name === 'send_payment_link') {
      const amount = Math.round(Number(args?.amount) * 100) / 100
      if (!isFinite(amount) || amount < 1) return { ok: false, error: 'Payment links need an amount of at least $1.' }
      const description = String(args?.description || '').trim().slice(0, 120)
      const text = String(args?.text || '').trim() || `${hi}here's your secure payment link${description ? ` for ${description}` : ''}: {link}`
      return { ok: true, preview: { kind: 'payment_link', to: r.name, via: viaLabel(r), amount: money(amount), text, note: description ? `For: ${description}. The secure link is added where {link} is.` : 'The secure link is added where {link} is.', args: { ...pinRecipient(r), amount, description, text } } }
    }
    if (name === 'request_media') {
      const text = String(args?.text || '').trim() || `${hi}could you send us a few photos?`
      return { ok: true, preview: { kind: 'media_request', to: r.name, via: viaLabel(r), text, note: 'A private upload link (full quality, photos and videos) is added after your message.', args: { ...pinRecipient(r), text, photosOnly: !!args?.photosOnly } } }
    }
    const text = String(args?.text || '').trim() || `${hi}you can book a time here: {link}`
    return { ok: true, preview: { kind: 'booking_link', to: r.name, via: viaLabel(r), text, note: args?.service ? `Opens straight to “${args.service}”.` : 'The booking link is added where {link} is.', args: { ...pinRecipient(r), service: args?.service || null, text } } }
  }

  return { ok: false, error: `No preview for ${name}` }
}

// Turn certain READ-tool results into a compact card the client renders as rich
// content (a stat grid, a list) — so figures show as a clean card rather than
// the model re-typing them as a markdown table, which is both ugly and slow.
export function readToolCard(name: string, result: any): any | null {
  if (name === 'get_report' && result?.report) {
    const r = result.report
    return {
      kind: 'report', title: r.period,
      stats: [
        { label: 'Revenue', value: r.revenue },
        { label: 'Orders', value: String(r.orders) },
        { label: 'Avg order', value: r.aov },
        { label: 'Units', value: String(r.units) },
        { label: 'Fulfilment', value: r.fulfilmentRate },
        { label: 'Cancelled', value: String(r.cancelled) },
      ],
      lists: [
        (r.topProducts || []).length ? { heading: 'Top products', rows: r.topProducts.slice(0, 5).map((p: any) => ({ label: p.key, value: `${p.count}` })) } : null,
        (r.channels || []).length ? { heading: 'Channels', rows: r.channels.slice(0, 5).map((c: any) => ({ label: c.key, value: `${c.count}` })) } : null,
      ].filter(Boolean),
    }
  }
  if (name === 'search_notes' && Array.isArray(result?.notes)) {
    return {
      kind: 'list', title: result.notes.length ? `${result.notes.length} note${result.notes.length === 1 ? '' : 's'}` : 'No matching notes',
      rows: result.notes.slice(0, 8).map((n: any) => ({ label: n.title, sub: [n.items, n.updated].filter(Boolean).join(' · '), href: `/admin/notes?open=${n.id}` })),
    }
  }
  if (name === 'list_out_of_stock' && Array.isArray(result?.items)) {
    return {
      kind: 'list', title: `${result.count} item${result.count === 1 ? '' : 's'} out of stock`,
      rows: result.items.slice(0, 10).map((i: any) => ({ label: i.product, sub: [i.qty ? `${i.qty}×` : null, i.order].filter(Boolean).join(' · ') })),
    }
  }
  if (name === 'check_stock' && Array.isArray(result?.products)) {
    return {
      kind: 'list', title: result.products.length ? 'Stock' : 'No matching products',
      rows: result.products.slice(0, 8).map((p: any) => ({ label: p.name, sub: [p.stockStatus === 'instock' ? 'In stock' : p.stockStatus === 'outofstock' ? 'Out of stock' : p.stockStatus, p.stockQty != null ? `${p.stockQty} on hand` : null, p.price, p.stores ? storesText(p.stores) : null].filter(Boolean).join(' · ') })),
    }
  }
  return null
}

// ── small utils ──────────────────────────────────────────────────────────────
async function insertResilient(db: any, table: string, row: any, droppable: string[]): Promise<{ id?: string; error?: string }> {
  // Some optional columns may not exist on older schemas — drop them and retry
  // rather than failing the whole insert.
  let cur = { ...row }
  for (let attempt = 0; attempt < 6; attempt++) {
    const { data, error } = await db.from(table).insert(cur).select('id').maybeSingle()
    if (!error) return { id: data?.id }
    const m = /column "?([a-z_]+)"? .* does not exist/i.exec(error.message || '') || /Could not find the '([a-z_]+)' column/i.exec(error.message || '')
    const col = m?.[1]
    if (col && (droppable.includes(col) || col in cur)) { const c = { ...cur }; delete c[col]; cur = c; continue }
    return { error: error.message }
  }
  return { error: 'insert failed' }
}

// Like insertResilient, for updates — drop unknown columns and retry.
async function updateResilient(db: any, table: string, id: string, patch: any, droppable: string[]): Promise<{ ok: boolean; error?: string }> {
  let cur = { ...patch }
  for (let attempt = 0; attempt < 6; attempt++) {
    const { error } = await db.from(table).update(cur).eq('id', id)
    if (!error) return { ok: true }
    const m = /column "?([a-z_]+)"? .* does not exist/i.exec(error.message || '') || /Could not find the '([a-z_]+)' column/i.exec(error.message || '')
    const col = m?.[1]
    if (col && (droppable.includes(col) || col in cur)) { const c = { ...cur }; delete c[col]; cur = c; continue }
    return { ok: false, error: error.message }
  }
  return { ok: false, error: 'update failed' }
}

const fmtDuration = (secs: any) => {
  const s = Math.max(0, Math.round(Number(secs) || 0))
  if (!s) return '0s'
  const m = Math.floor(s / 60), r = s % 60
  return m ? `${m}m ${r}s` : `${r}s`
}

// The server runs in UTC; show dates and times the way the business sees them.
const LOCAL_TZ = 'Australia/Melbourne'
const fmtDate = (v: string) => { const d = new Date(v); return isNaN(+d) ? v : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: LOCAL_TZ }) }
const fmtTime = (v: string) => { const d = new Date(v); return isNaN(+d) ? '' : d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', timeZone: LOCAL_TZ }) }
const fmtDateTime = (v: string) => { const d = new Date(v); return isNaN(+d) ? v : `${fmtDate(v)} · ${fmtTime(v)}` }
