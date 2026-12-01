import type { BlogPost } from '@/lib/blog'

// SMS marketing and the automation builder (December 2026). Every feature
// named is Colvy's as it is today: campaign audiences (lib/campaign-audience-
// rules), merge tags {{first_name}} {{store_name}} {{coupon_code}}
// {{short_link}} (lib/campaign-credits campaignVars), quiet hours 9am to 8pm
// (lib/campaign-control), tracked links with orders and revenue, the report's
// delivered / clicked / ordered / replied / STOP (lib/sms-campaign-report),
// Campaign Insights, the AI campaign builder (lib/ai-campaign), the SMS
// allowance and prepaid credit (lib/campaign-credits), GSM-7 / Unicode parts
// (lib/sms-segments); the automation builder's triggers, checks, actions,
// Wait, cool-down, first-message-only, placeholders {first_name} {name}
// {business_name}, Try it, Runs, the daily cap, and STOP checked before any
// automated text (lib/automations). No third-party statistics, quotes or
// customer names; businesses in examples are made up.
//
// The example texts in 'sms-marketing-examples-australia' each fit one
// ordinary text once filled in (scripts/blog-sms.test.mjs checks them).

const CORAL = '#ff6a4d', BLUE = '#2b59ff', PURPLE = '#7c5cff', GREEN = '#00a876'

export const SMS_AUTOMATION_POSTS: BlogPost[] = [
  {
    slug: 'sms-marketing-small-business-australia',
    cover: '/photos/broadcasts.jpg',
    title: 'SMS marketing for small businesses in Australia: a practical playbook',
    excerpt: 'Who to text, what to send, when to send it, how to write a text that fits in 160 characters, what it costs and how to tell whether it worked. A plain-English playbook for SMS campaigns, from the list to the report.',
    seoDescription: 'A practical SMS marketing playbook for Australian small businesses: audiences, what to send, timing, writing to 160 characters, costs and measuring results.',
    category: 'Guide', accent: CORAL, icon: 'megaphone',
    date: '2026-12-01T11:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '9 min read', author: 'The Colvy Team',
    takeaways: [
      'Text people who said yes, about something they care about, and say who it’s from and how to opt out.',
      'Send to a slice of your list (lapsed, bought a product, your regulars), not everyone, every time.',
      'Write to 160 characters, and avoid emoji and curly quotes, which halve what fits in one text.',
      'Judge a campaign on clicks, orders and replies against its cost, not on how many it went to.',
    ],
    content: `A text is short, it's personal, and it arrives on the phone your customer already has in their hand. That's what makes SMS marketing work for small businesses, and also what makes it easy to get wrong. Send the wrong thing, to the wrong people, at the wrong time, and you'll mostly collect STOP replies.

This is a practical playbook: who to text, what to send, when, how to write it, what it costs, and how to tell whether it worked.

## Before you send anything: consent

In Australia, a marketing text needs three things: the person's **consent**, your **business name** in the message, and a working way to **opt out**, such as replying STOP. Texts about a customer's own order or booking are different from promotions, but anything selling something counts as marketing.

We've written a whole guide to this: [SMS marketing in Australia: consent, STOP and the Spam Act](/blog/sms-marketing-consent-australia). The short version: only text people who've agreed, keep a record of how they agreed, and honour STOP straight away. In Colvy, a customer who replies STOP is opted out of your texts automatically, and campaigns and automations won't text them again unless they reply START.

## Who to text: send to a slice, not the whole list

The single biggest improvement most businesses can make is to stop texting everyone. A campaign to the right fifty people does more than a blast to five thousand, and it costs less.

In Colvy's campaign editor you can send to:

- **Customers who haven't ordered in a while**: no order in the last 60, 90 or 120 days.
- **People who bought a product or category**: "everyone who bought a 4ft tank" for a filter sale.
- **Your best customers**: segments such as Champions, Loyal Customers, At Risk and Lost, worked out from how recently, how often and how much they buy.
- **A tag**: "SMS club", "wholesale", "VIP", or any tag your team or [an automation](/blog/sms-automation-recipes) adds.
- **One store or outlet**: news that only matters to people near it.
- **People who clicked last time**: a follow-up to the ones who showed interest.
- **Abandoned carts**: people who left something in their online cart.

You can narrow any of these further by minimum spend, number of orders, state or postcode. Start with one well-chosen audience and see how it goes.

## What to send

Good marketing texts are about one thing the customer would actually want to know:

1. **New stock or a launch**, for people who bought something similar.
2. **A sale or an offer**, with a clear end date.
3. **An event**, such as a tasting, a workshop or a new store opening.
4. **A win-back**, for customers you haven't seen in a while.
5. **Early access**, for your best customers.
6. **Spare capacity**, like "two spots opened up on Friday", for service businesses.

For ready-to-use wording, see our [15 SMS marketing examples](/blog/sms-marketing-examples-australia).

## When to send

- **Keep to sensible hours.** Colvy's campaigns keep quiet hours of 9am to 8pm in your time zone. If you schedule one outside that, it waits until sending opens.
- **Send when people can act.** A Saturday sale works best as a text on Friday or Saturday morning. A booking reminder for a quiet afternoon works best that morning.
- **Don't overdo it.** There's no magic number, but a text every week or two is about as often as most customers want from a shop. Watch your STOP replies: if they jump after a campaign, slow down.

You can schedule a campaign for later, move it, or stop it part-way if something's wrong.

## How to write a text that works

**Lead with who you are.** "Harbour Plants: ..." or "Hi Sam, it's Harbour Plants." People ignore texts from senders they can't place.

**One message, one link.** One offer and one thing to do. Colvy gives each person their own tracked link, so you know who clicked.

**Fit it in one text.** A standard text holds **160 characters**. Longer messages are split into parts, and each part is charged.

**Watch the characters that cost double.** One emoji, a curly quote (’ instead of ') or certain symbols switch the whole message to Unicode, where each part holds only **70 characters**. Colvy's editor shows the character count and how many parts the text will be before you send.

**End with the opt-out.** "Reply STOP to opt out" is short, clear and does the job.

**Personalise lightly.** \`{{first_name}}\` and \`{{store_name}}\` are enough. If you have a coupon, \`{{coupon_code}}\` drops it in.

## What it costs

The cost of a campaign is the number of people times the number of parts in the text. A one-part text to 400 people is 400 parts; a two-part text is 800.

On Colvy's Inbox and Everything plans, **3,000 SMS a month are included**. Beyond that, campaigns use prepaid SMS credit, topped up from Billing. Before a campaign sends, Colvy shows what it will cost and sets that aside, so you're never surprised, and anything not sent goes back.

## How to tell whether it worked

Ignore "sent to 2,000 people". What matters is what people did:

- **Delivered**: did the texts arrive? Failures usually mean old or wrong numbers.
- **Clicked**: who opened the link.
- **Orders and revenue**: what was bought through the campaign's links.
- **Replied**: who texted back. Replies land in your shared inbox as normal conversations, so the team can answer them.
- **Replied STOP**: who opted out. A few is normal; a lot means the audience or the message was off.
- **Cost and return**: what the campaign cost, next to what it brought in.

Colvy's campaign report shows all of these per campaign, and Campaign Insights puts every campaign side by side, so you can see which audiences and messages work for your business.

## Setting it up in Colvy

1. **Get your contacts in one place.** Connect your online store and your channels, so customers, orders and consent are together.
2. **Get a number customers can text back.** An 04 mobile number lets them reply. ([How to get a business number with an inbox](/blog/get-business-number-with-inbox-australia).)
3. **Create a campaign.** Pick the audience, write the text, add a link and check the character count and cost.
4. **Or let Colvy AI draft it.** Describe it in a sentence, like "20% off indoor plants this weekend for people who bought pots", and Colvy AI suggests an audience, the text and a time, all for you to review. It always includes the opt-out, and it won't schedule in quiet hours.
5. **Send or schedule**, then read the report.

## A quick checklist

- [ ] Everyone on the list agreed to hear from you
- [ ] The audience is a slice, not everyone
- [ ] Your business name is in the first few words
- [ ] One offer, one link, one clear end date
- [ ] 160 characters or fewer, no emoji or curly quotes
- [ ] "Reply STOP to opt out" at the end
- [ ] Scheduled between 9am and 8pm
- [ ] You know what it costs, and what you'll count as success

SMS campaigns are part of Colvy's [Inbox and Everything plans](/pricing), with a 14-day free trial.`,
  },
  {
    slug: 'sms-marketing-examples-australia',
    cover: '/photos/links.jpg',
    title: '15 SMS marketing examples Australian small businesses can copy',
    excerpt: 'Fifteen ready-to-use marketing texts for new stock, sales, events, win-backs, regulars, abandoned carts, spare appointments and more. Each one fits in a single text, says who it’s from, and ends with the opt-out.',
    seoDescription: '15 SMS marketing examples for Australian small businesses: sales, new stock, events, win-backs and abandoned carts, each fitting in one text with an opt-out.',
    category: 'Templates', accent: GREEN, icon: 'megaphone',
    date: '2026-12-01T11:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '7 min read', author: 'The Colvy Team',
    takeaways: [
      'Every example names the business, has one offer and one link, and ends with “Reply STOP to opt out”.',
      'Each fits in one standard 160-character text, even with a tracked link and a first name filled in.',
      'Pick the audience first: the same words work far better sent to the right slice of customers.',
      'Use straight quotes and no emoji, or the text switches to Unicode and costs double.',
    ],
    content: `Here are fifteen marketing texts you can copy, grouped by what they're for. They're written for shops, cafés, salons, clinics and service businesses, so swap in your own details.

**How to read them**

- \`{{first_name}}\` is the customer's first name (or "there" if you don't have it).
- \`{{store_name}}\` is your business name.
- \`{{short_link}}\` becomes a tracked link, unique to each person, about 40 characters long.
- \`{{coupon_code}}\` is a code you attach to the campaign.

Each example fits in **one standard text (160 characters)** with those filled in. With a long business name, trim a word or two. They use straight quotes and no emoji on purpose: one emoji or a curly ’ switches a text to Unicode, where only 70 characters fit in each part.

Every one ends with **"Reply STOP to opt out"**. Marketing texts in Australia need consent, your business name and a way to opt out; our [consent guide](/blog/sms-marketing-consent-australia) explains the rules.

## New stock and launches

**1. New arrivals** (to people who bought from that range before)

> {{store_name}}: new season plants just landed. First pick before they go: {{short_link}} Reply STOP to opt out

**2. Back in stock** (to people who asked about it)

> Hi {{first_name}}, the ceramic pots are back in stock at {{store_name}}: {{short_link}} Reply STOP to opt out

## Sales and offers

**3. Weekend sale**

> {{store_name}}: 20% off indoor plants this weekend only. Shop now: {{short_link}} Reply STOP to opt out

**4. A thank-you code**

> Hi {{first_name}}, $10 off your next order at {{store_name}} with code {{coupon_code}}, until Sunday: {{short_link}} Reply STOP to opt out

**5. Last day**

> {{store_name}}: last day of the sale, ends midnight. See what's left: {{short_link}} Reply STOP to opt out

## Events and local news

**6. An event night**

> {{store_name}}: free tasting night this Thursday 6pm, all welcome. Save a spot: {{short_link}} Reply STOP to opt out

**7. A new store** (to customers near it)

> {{store_name}} opens in Geelong this Saturday 9am. Come say hi, coffee's on us: {{short_link}} Reply STOP to opt out

## Winning customers back

**8. It's been a while** (no order in 90 days)

> Hi {{first_name}}, it's been a while! Here's 15% off at {{store_name}}, code {{coupon_code}}: {{short_link}} Reply STOP to opt out

**9. Book your next visit** (for services)

> {{first_name}}, due for your next visit? Book this month at {{store_name}}: {{short_link}} Reply STOP to opt out

## Your best customers

**10. Early access**

> {{first_name}}, as a regular you get early access to the {{store_name}} sale, from today: {{short_link}} Reply STOP to opt out

**11. A quiet thank-you**

> Thanks for being a regular, {{first_name}}. Your next coffee at {{store_name}} is on us, just show this text. Reply STOP to opt out

## Carts, bookings and follow-ups

**12. Abandoned cart**

> Hi {{first_name}}, you left something in your {{store_name}} cart. It's saved here: {{short_link}} Reply STOP to opt out

**13. Spare spots** (for salons, clinics and classes)

> {{store_name}}: two spots just opened up this Friday. Want one, {{first_name}}? Book here: {{short_link}} Reply STOP to opt out

**14. Still thinking about it?** (to people who clicked the last campaign)

> {{first_name}}, still thinking about it? The {{store_name}} sale ends tonight: {{short_link}} Reply STOP to opt out

**15. Order-by date**

> {{store_name}}: order by 18 Dec for delivery before Christmas. Get yours in: {{short_link}} Reply STOP to opt out

## Who to send each one to

The words matter less than the audience. In Colvy you can send each of these to a slice of your customers:

| Example | Send to |
|---|---|
| New arrivals, back in stock | People who bought that product or category |
| Weekend sale, last day | Everyone who's opted in, or a segment |
| Event night, new store | Customers of one outlet, or in a postcode or state |
| It's been a while | No order in the last 90 days |
| Early access, thank-you | Your Champions or Loyal Customers segment, or a VIP tag |
| Abandoned cart | People with an unrecovered cart |
| Still thinking about it? | People who clicked a previous campaign |

## Before you send

- Check the character count and parts in the editor, and send yourself a test.
- Schedule between 9am and 8pm. Colvy holds a campaign scheduled outside those hours until sending opens.
- Afterwards, look at clicks, orders, replies and STOP replies, not just how many it went to.

For the full approach, from choosing an audience to reading the report, see our [SMS marketing playbook](/blog/sms-marketing-small-business-australia). Want Colvy AI to write the first draft? Describe the campaign in a sentence and it suggests the audience, the text and a time to send.`,
  },
  {
    slug: 'sms-automation-recipes',
    cover: '/photos/automation.jpg',
    title: 'SMS automations: 8 flows to build in Colvy’s automation builder',
    excerpt: 'Eight ready-to-build flows for customers who text you: a text-to-join list, quote and booking requests, order questions, complaints, a two-step escalation, campaign replies and a missed-call text-back. Each one step by step, with the exact blocks to drag in.',
    seoDescription: 'Eight SMS automations to build in Colvy’s drag-and-drop builder: text-to-join, quotes, bookings, order questions, complaints, escalation and missed calls.',
    category: 'Automation', accent: PURPLE, icon: 'bolt',
    date: '2026-12-01T12:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '8 min read', author: 'The Colvy Team',
    takeaways: [
      'An automation reacts to one customer at a time: a text that comes in, or a call that’s missed.',
      'Use the “Came in on SMS” and “Message mentions…” checks to send each text to the right place.',
      'Tags added by an automation become audiences for your SMS campaigns.',
      'Try it before you switch it on, and read the runs afterwards. STOP opt-outs are always respected.',
    ],
    content: `Colvy's [automation builder](/blog/automations-builder-guide) lets you draw what happens when a customer gets in touch: a trigger, some checks, and the actions that follow. Our [seven customer service flows](/blog/customer-service-automation-small-business) cover the basics, like after-hours replies and nudging the team.

These eight are for **texts**: customers who message your business number. Each one lists the blocks to drag onto the canvas, in order.

**The blocks you'll use**

- **When**: *A customer sends a message* (you can limit it to SMS, and to their first message only), or *A call is missed*
- **Checks**: *Came in on…*, *Message mentions…*, *Customer has tag*, *New customer*, *Open or closed*, *Still waiting for a reply*
- **Actions**: *Send a reply*, *Assign to*, *Tag the customer*, *Create a task*, *Add a note*, *Notify the team*, *Hand to Colvy AI*, *Pause Colvy AI here*, *Close the conversation*
- **Timing**: *Wait* (up to 7 days)

Replies can use \`{first_name}\` and \`{business_name}\`.

## 1. Text-to-join list

Let customers join your SMS list by texting a word, and tag them so you can send them campaigns.

1. **When** a customer sends a message (SMS)
2. **Message mentions…** "JOIN"
   - **Yes** → **Tag the customer** "SMS club" → **Send a reply**: "Thanks {first_name}, you're on the {business_name} SMS club. We'll text the odd offer. Reply STOP any time to opt out."

Put "Text JOIN to 0491 570 156" on your counter, receipts or website. In your campaign, send to the **SMS club** tag. Keep in mind that the person texting JOIN is their consent, and the tag and their message are your record of it. Our [consent guide](/blog/sms-marketing-consent-australia) has the details.

## 2. Quote requests

Get quote requests to the person who prices jobs, with what they need.

1. **When** a customer sends a message (SMS)
2. **Message mentions…** "quote", "price", "how much", "cost"
   - **Yes** → **Tag the customer** "Quote" → **Assign to** your estimator → **Send a reply**: "Thanks {first_name}! Send us a photo and a few details and we'll come back with a price today."
   - **No** → **Hand to Colvy AI**

## 3. Booking requests

1. **When** a customer sends a message (SMS)
2. **Message mentions…** "book", "booking", "appointment", "available"
   - **Yes** → **Hand to Colvy AI**, which can answer from your business details and share your booking link
   - **No** → carry on with your other flows

If you'd rather a person handles bookings, use **Assign to** instead.

## 4. "Where's my order?"

1. **When** a customer sends a message (SMS)
2. **Message mentions…** "order", "delivery", "tracking", "parcel"
   - **Yes** → **Hand to Colvy AI**

With your online store connected, Colvy shows the customer's orders beside the conversation, so whoever picks it up has the answer to hand.

## 5. Complaints go straight to a person

Some texts shouldn't get an automatic answer at all.

1. **When** a customer sends a message (SMS)
2. **Message mentions…** "broken", "damaged", "wrong", "complaint", "not happy"
   - **Yes** → **Pause Colvy AI here** → **Assign to** your manager → **Add a note**: "Possible complaint by text. Call them if you can." → **Notify the team**

## 6. A two-step escalation

Make sure no text waits too long, without nagging the whole team straight away.

1. **When** a customer sends a message (SMS)
2. **Wait** 10 minutes
3. **Still waiting for a reply?**
   - **Yes** → **Notify the team**: "A customer has been waiting 10 minutes"
4. **Wait** 30 minutes
5. **Still waiting for a reply?**
   - **Yes** → **Assign to** your manager → **Create a task**: "Reply to this customer" (due today)

Set the trigger's cool-down to an hour or so, so a customer who sends three texts in a row starts one escalation, not three.

## 7. Replies to your SMS campaigns

When a campaign goes out, some people text back. Catch the interested ones.

1. **When** a customer sends a message (SMS)
2. **Customer has tag** "SMS club"
   - **Yes** → **Message mentions…** "yes", "keen", "interested", "how much"
     - **Yes** → **Tag the customer** "Interested" → **Assign to** your sales person

Next campaign, send a follow-up to the **Interested** tag. (Customers who reply STOP are opted out automatically; you don't need a flow for that.)

## 8. Missed call text-back

1. **When** a call is missed
2. **Send a reply**: "Sorry we missed your call, {first_name}. Reply here and we'll help, or we'll call you back shortly. - {business_name}"
3. **Create a task**: "Call back" (due today)

After a missed call, *Send a reply* texts the number that rang. Colvy also has a built-in [missed-call text](/blog/missed-call-text-back) you can switch on without building anything; use one or the other, so nobody gets two texts.

## Rules that keep it friendly

- **One automatic reply per message.** If several flows match, only the first reply is sent.
- **Cool-down.** Each trigger has a cool-down per conversation (12 hours unless you change it), so regulars don't get the same reply every time.
- **First message only.** Tick it on the trigger for greetings meant for someone's first text.
- **STOP is always respected.** An automation won't text anyone who has opted out.
- **Try it first.** *Try it* walks a made-up text through the flow and lights up the path, without sending anything.
- **Read the runs.** *Runs* shows each time the flow ran and what every step did.
- **There's a ceiling.** A flow runs at most 500 times a day, so a mistake can't run away with your SMS.

The automation builder is part of Colvy's [Inbox and Everything plans](/pricing). New to it? Start with [how to build an automation in Colvy](/blog/automations-builder-guide).`,
  },
  {
    slug: 'sms-campaigns-vs-automations',
    cover: '/photos/insights.jpg',
    title: 'SMS campaigns vs automations: which one should send that text?',
    excerpt: 'A campaign sends one message to many people when you choose. An automation answers one customer when they get in touch. Then there are the automatic texts for orders, carts and missed calls. Which to use for what, and how they work together.',
    seoDescription: 'SMS campaigns vs SMS automations: when to send a campaign, when to build an automation, when to use automatic order, cart and missed-call texts.',
    category: 'Guide', accent: BLUE, icon: 'bolt',
    date: '2026-12-01T12:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Campaigns are you starting the conversation with many people at once; automations react to one customer.',
      'Order updates, abandoned carts and missed calls already have automatic texts you switch on, not build.',
      'Marketing (selling something) belongs in campaigns, with consent and an opt-out; automations answer and route.',
      'They work together: automations tag people, campaigns send to tags, and campaign replies run through automations.',
    ],
    content: `There are three ways a text can go out from Colvy without someone typing it: a **campaign**, an **automation**, or one of the **built-in automatic texts**. They overlap a little, which makes it easy to build the wrong thing. Here's how to choose.

## The short answer

| | Campaign | Automation (the builder) | Built-in automatic texts |
|---|---|---|---|
| **Who starts it** | You | A customer's text, chat or email, or a missed call | An order, a cart, a missed call or a keyword |
| **Who gets it** | An audience: many people at once | The one customer who got in touch | The one customer involved |
| **When** | When you choose (now or scheduled), 9am to 8pm | Straight away, or after a Wait | When the event happens |
| **Typical use** | Sales, new stock, events, win-backs | Routing, quick replies, escalation, tagging | Order updates, cart reminders, "sorry we missed you" |
| **Marketing?** | Yes: needs consent and an opt-out | No: it answers and routes | Mostly service messages |
| **Measured by** | Clicks, orders, revenue, replies, STOPs | Runs: what each step did | Delivery, and the conversation |

## Use a campaign when you start the conversation

A campaign is one message to many people, at a time you pick. It's the right tool when:

- you've got something to tell customers: a sale, new stock, an event, a new store
- you want to reach a group: people who haven't ordered in 90 days, your best customers, everyone who bought a certain product
- you want to know what it earned: clicks, orders and revenue through each person's tracked link

Campaigns are marketing, so they go to people who've opted in, they say who they're from, and they end with how to opt out. Colvy keeps them to 9am to 8pm and shows the cost before sending. Our [SMS marketing playbook](/blog/sms-marketing-small-business-australia) covers the rest.

## Use an automation when the customer starts it

An automation reacts to one customer, the moment they get in touch (or after a wait you set). It's the right tool when:

- texts about certain things should go to certain people (quotes to your estimator, complaints to the manager)
- you want a quick reply out of hours, or to a customer's first message
- nobody should be left waiting: notify the team after 10 minutes, assign it after 40
- you want to tag people by what they say, like "JOIN", "quote" or "wholesale"

Automations aren't for sending promotions to people who didn't ask. They answer, route and organise. See [8 SMS automations to build](/blog/sms-automation-recipes) for ready-made flows.

## Use the built-in texts for orders, carts and missed calls

Some automatic texts are common enough that Colvy has them ready. You switch them on and edit the wording, with no flow to draw:

- **Order updates**: "Thanks for your order", "your order's been dispatched", with the tracking link for Shopify orders ([order update texts](/blog/order-update-notifications)).
- **Abandoned cart reminders**: a text to someone who left items in your online cart ([abandoned cart texts](/blog/abandoned-cart-sms-woocommerce-shopify)).
- **Missed-call text**: "Sorry we missed your call" to the number that rang ([missed call text back](/blog/missed-call-text-back)).
- **Keyword auto-replies**: a set reply when a customer's message is a keyword, like your opening hours ([keywords worth automating](/blog/keyword-automation-ideas)).

If one of these does the job, use it rather than rebuilding it in the automation builder. If you do build your own (say, a missed-call flow that also creates a task), switch the built-in one off, so customers don't get two texts.

## How they work together

The three are strongest together:

1. **An automation builds your list.** A customer texts JOIN; the automation tags them "SMS club" and confirms.
2. **A campaign sends to the tag.** Next month's offer goes to everyone tagged "SMS club".
3. **An automation handles the replies.** Someone texts back "yes, keen"; it's tagged "Interested" and assigned to your sales person.
4. **The built-in texts keep customers updated.** When they order, they get the order texts without you lifting a finger.

Everything lands in the same shared inbox, on the customer's record, so whoever picks up the conversation sees the campaign they got, what they replied and what they've ordered.

## Quick decision guide

- *"I want to tell people about our sale."* → **Campaign**
- *"I want new enquiries about quotes to go to Sam."* → **Automation**
- *"I want customers to know their order shipped."* → **Built-in order texts**
- *"I want a text after a missed call."* → **Built-in missed-call text**, or an automation if you also want a task
- *"I want to win back customers who haven't been in for a while."* → **Campaign** to a "no order in 90 days" audience
- *"I want to make sure no text waits more than 15 minutes."* → **Automation** with a Wait and *Still waiting for a reply*

Campaigns, the automation builder and the built-in texts all come with Colvy's [Inbox and Everything plans](/pricing), free for 14 days.`,
  },
]
