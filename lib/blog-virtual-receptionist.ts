import type { BlogPost } from '@/lib/blog'

// Virtual receptionist articles (December 2026): the options compared,
// greeting and "never discuss" examples, tradies, shops, appointment
// businesses and a set-up checklist. Colvy facts as they are today
// (lib/phone-receptionist, lib/phone-agent, components/AiReceptionistCard):
// four modes (test numbers only, out of hours, when nobody answers, always),
// up to 5 test numbers; skills (opening hours, order status, stock, answers
// from AI Knowledge, take a message, text links and details, bookings: free
// times and a link to book, never books on its own); greeting up to 400
// characters with {business}; up to 20 "never discuss" lines; call-back tasks
// assigned, urgent ones high priority by default, due within 1 to 48 hours;
// callers can press 0 for voicemail; the conversation is saved as a note; it
// says it's an AI; it can't transfer a live call, take payment or place
// orders: it takes a message. On the Inbox and Everything plans; its calls use
// call minutes. No third-party prices, statistics, quotes or customer names.

const PURPLE = '#7c5cff', BLUE = '#2b59ff', CORAL = '#ff6a4d', GREEN = '#00a876', TEAL = '#0d9488'

export const VIRTUAL_RECEPTIONIST_POSTS: BlogPost[] = [
  {
    slug: 'virtual-receptionist-australia',
    cover: '/phones/ai-receptionist.jpg',
    title: 'Virtual receptionist options for Australian small businesses: a person, an AI or a phone menu?',
    excerpt: 'A “virtual receptionist” can mean a person at an answering service, an AI that talks with callers, or a menu that sends them to the right place. What each does well, where each falls short, and how to choose for your business.',
    seoDescription: 'Virtual receptionist options for Australian small businesses compared: a human answering service, an AI receptionist or a phone menu, and how to choose.',
    category: 'Buyer’s guide', accent: PURPLE, icon: 'ai',
    date: '2026-12-01T22:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '8 min read', author: 'The Colvy Team',
    takeaways: [
      'A human answering service handles anything a person can, but you pay for each call or minute, and they only know what you’ve told them.',
      'An AI receptionist answers at any hour, looks up hours, orders, stock and free times, and takes a message for the rest.',
      'A phone menu sorts callers quickly, but doesn’t answer anything itself.',
      'Many businesses mix them: the team answers first, and a virtual receptionist takes the calls they miss.',
    ],
    content: `"Virtual receptionist" is used for three quite different things. All of them answer your business calls when you can't, but they work differently, cost differently and suit different businesses.

## The three kinds

### 1. A person at an answering service

A receptionist at another company answers your calls, in your business's name, from a script you agree. They take messages, answer simple questions, and with many services can put a call through to you.

**Good at:** anything that needs a person: an upset caller, an unusual question, a judgement call.

**Watch for:**

- **Cost per call or per minute.** Most services charge for each call, each minute or a monthly bundle, so a busy month costs more.
- **They only know what's in the script.** Today's stock, the caller's order or this week's free times usually aren't in front of them.
- **Hours.** Check whether they cover nights, weekends and public holidays, or only business hours.

### 2. An AI receptionist

An AI talks with the caller in a natural voice, answers questions from what you've taught it, and looks things up while you're on the line.

**Good at:** the common questions, at any hour, without a queue: "Are you open on Saturday?", "Is my order on its way?", "Do you have it in stock?", "When's your next free appointment?"

**Watch for:**

- **It's not a person.** Some callers simply want one. A good AI receptionist says it's an AI, and takes a message when someone asks for a person.
- **It's only as good as what it knows.** Hours, policies and services need to be set up, and kept up to date.
- **It shouldn't make things up.** Check what it does when it doesn't know. The right answer is "I'll take a message", not a guess.

### 3. A phone menu (auto attendant)

A recorded greeting with options: "For bookings, press 1; for accounts, press 2." It doesn't answer anything itself, but it gets callers to the right person or place quickly. See [auto attendants and IVRs](/blog/auto-attendant-vs-ivr).

**Good at:** businesses with a few clear kinds of calls and people to send them to.

## Side by side

| | Answering service | AI receptionist | Phone menu |
|---|---|---|---|
| **Talks with the caller** | Yes | Yes | No |
| **Available** | Their hours | Any time | Any time |
| **Knows today's hours, orders, stock and free times** | Usually not | Yes, if it's connected to them | No |
| **Handles an upset or unusual caller** | Yes | Takes a message | No |
| **Puts the caller through to you** | Often | No: it takes a message | Yes, to whoever you choose |
| **Cost** | Per call, minute or bundle | Usually a monthly plan | Usually part of the phone system |

## How to choose

- **Calls are mostly the same few questions** (hours, orders, bookings, directions): an **AI receptionist** answers them on the spot, any time.
- **Calls need judgement** (legal intake, sensitive enquiries, complex quotes): a **person**, at an answering service or in-house.
- **Calls need sending somewhere** (sales, support, accounts): a **phone menu**, with an AI receptionist or voicemail behind it.
- **You just miss calls on the tools or at lunch**: let your team answer first, and have a virtual receptionist take **only the calls they miss**.

## Colvy's AI receptionist

Colvy's [AI receptionist](/phones/ai-receptionist) answers your business number when you choose:

- **When nobody answers**: your team's phones ring first; the AI answers instead of voicemail.
- **Out of hours**: by your opening hours, holiday hours included.
- **Always**, or only for your **test numbers** while you try it.

It says it's an AI assistant, and can:

- tell callers your **opening hours**
- look up the caller's **orders** and **stock** (with a connected store)
- answer from your **AI Knowledge**: delivery, returns, policies and FAQs
- tell callers **free times** and text a link to book (it never books on its own)
- **text** an address, website or a link to send photos
- **take a message**, creating a call-back task and alerting your team

It never guesses: anything it can't answer becomes a message for your team. It can't put a call through to you live, take payments or place orders. Callers can press 0 for voicemail, and the whole conversation is saved with the caller's details in Colvy.

The AI receptionist is included on the **Inbox plan** (A$179 a month, or A$149 a month billed yearly, plus A$15 a month for each number) and the Everything plan. Its calls use your call minutes like any other call. Our [AI receptionist guide](/blog/ai-receptionist-small-business) goes deeper, and [how to set one up](/blog/set-up-ai-receptionist) walks through the first afternoon.

[Get a business number](/business-phone-number-australia), or compare [plans and pricing](/pricing).`,
  },
  {
    slug: 'ai-receptionist-greeting-examples',
    cover: '/phones/ai-actions.jpg',
    title: 'AI receptionist greeting examples: 12 openings and what to tell it never to discuss',
    excerpt: 'What your AI receptionist says first sets up the whole call. Twelve greetings you can copy, for after hours, missed calls and every call, plus examples of what to tell it never to discuss, and how to write your own.',
    seoDescription: '12 AI receptionist greeting examples for after hours, missed calls and every call, plus “never discuss” lists, and how to write your own.',
    category: 'Templates', accent: CORAL, icon: 'ai',
    date: '2026-12-01T22:10:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Say it’s an AI in the greeting. Callers who know what they’re talking to ask better questions.',
      'Say why it’s answering (you’re closed, or the team’s busy) and what it can help with.',
      'Keep it short: two or three sentences, then “How can I help?”',
      'A “never discuss” list keeps it away from topics that need a person.',
    ],
    content: `The greeting is the first thing a caller hears, and it decides how the rest of the call goes. A good AI receptionist greeting does four things in a few seconds:

1. **Names your business**, so they know they've got the right number.
2. **Says it's an AI.** Callers who know they're talking to an AI keep their questions simple, and don't feel tricked.
3. **Says why** it's answering: you're closed, or the team can't get to the phone.
4. **Says what it can help with**, then asks how it can help.

In Colvy you can type your own greeting (up to 400 characters), and write {business} for your business name. Leave it blank and Colvy uses a standard one that changes with when the AI is answering.

## When the team can't get to the phone

**1. Standard**

> Hi, thanks for calling {business}. The team can't get to the phone right now, so you're speaking with our AI assistant. I can help with opening hours and orders, or take a message. How can I help?

**2. Tradie**

> G'day, you've reached {business}. The team's on the tools, so you're talking with our AI assistant. I can take your details for a quote or a call-back, or text you a link to send photos. What do you need?

**3. Shop**

> Hi, thanks for calling {business}. We're with customers right now, so you're speaking with our AI assistant. I can check stock, find your order, or take a message. What can I do for you?

**4. Salon or studio**

> Hi, thanks for calling {business}. Everyone's with a client, so you're speaking with our AI assistant. I can tell you our next free times and text you a link to book. How can I help?

## When you're closed

**5. Standard**

> Hi, thanks for calling {business}. We're closed right now, so you're speaking with our AI assistant. I can help with opening hours, orders and bookings, or take a message for the morning. How can I help?

**6. With an emergency line**

> Thanks for calling {business}. If this is an emergency, please hang up and call triple zero. We're closed right now, and you're speaking with our AI assistant. I can take a message or help with bookings.

**7. Weekend**

> Hi, you've reached {business}. We're closed for the weekend, so you're speaking with our AI assistant. I can answer questions, check your order, or take a message for Monday. What can I help with?

**8. Holidays**

> Hi, thanks for calling {business}. We're closed for the holidays, so you're speaking with our AI assistant. I can tell you when we reopen, check an order, or take a message. How can I help?

## When it answers every call

**9. Standard**

> Hi, thanks for calling {business}. You're speaking with our AI assistant. I can help with opening hours, orders and stock, or take a message for the team. How can I help?

**10. Online store**

> Hi, you've reached {business}. I'm the AI assistant. I can find your order, check what's in stock, or answer questions about delivery and returns. What can I do for you?

**11. Several stores**

> Hi, thanks for calling {business}. You're speaking with our AI assistant. I can check stock at any of our stores, tell you opening hours, or take a message. Which store are you after?

**12. Short and simple**

> Hi, it's {business}'s AI assistant. How can I help?

## Never discuss: examples

Some topics need a person, or shouldn't be discussed on the phone at all. In Colvy you can list up to 20, one per line. The AI politely says it can't help with those on the phone and moves on.

**A shop**

- Wholesale or trade prices
- Supplier names
- Other shops' prices

**A trade business**

- Quotes or prices for a job
- Whether work is covered by warranty
- Safety advice about electrical or gas faults

**A clinic or allied health practice**

- Clinical or medical advice
- Test results
- Medication

**Any business**

- Staff rosters or who's working today
- Staff members' personal phone numbers
- Legal matters or disputes

The AI already won't ask for card numbers, passwords or one-time codes, and won't share someone else's order without the order number and the email or postcode on it.

## Tips for writing your own

- **Read it out loud.** If it takes more than about 10 seconds, cut it.
- **Promise only what it's switched on for.** If it can't check orders, don't mention orders.
- **Change it for the season.** A holiday greeting in February tells callers nobody's checking.
- **Try it.** Ring from one of your test numbers and listen to how it sounds in your chosen voice.

More on getting started in [how to set up an AI receptionist](/blog/set-up-ai-receptionist). For voicemail, see our [voicemail greeting examples](/blog/business-voicemail-greeting-examples).

[Get a business number](/business-phone-number-australia) with Colvy's AI receptionist.`,
  },
  {
    slug: 'virtual-receptionist-for-tradies',
    cover: '/photos/tasks.jpg',
    title: 'Virtual receptionist for tradies: answer every call while you’re on the tools',
    excerpt: 'You can’t answer the phone halfway up a ladder, and the customer who rang won’t wait. How an AI receptionist answers the calls you miss, takes the job details, texts a link for photos and puts a call-back on your list, and what it shouldn’t do.',
    seoDescription: 'A virtual receptionist for tradies: answer the calls you miss on the tools, take job details, get photos by text and call back from one list.',
    category: 'Industry guides', accent: GREEN, icon: 'ai',
    date: '2026-12-01T22:20:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Let your phone ring first; the AI receptionist answers only the calls you miss.',
      'It takes the caller’s name, suburb and job, and texts them a link to send photos.',
      'Each message becomes a call-back task; urgent ones can be high priority and due within the hour.',
      'Keep quotes, warranty and safety questions for a person: put them on its “never discuss” list.',
    ],
    content: `Every tradie knows the feeling: the phone rings while you're under a sink, on a roof or driving, and by the time you call back, they've rung someone else. Our guide to [missed calls for tradies](/blog/tradies-missed-calls) covers why it matters. Here's how a virtual receptionist fixes it.

## What it does

An AI receptionist answers your business number when you can't. With Colvy's, a typical missed call goes like this:

\`\`\`chat
title: Coastline Electrical · Call
event: Missed by the team · answered by the AI receptionist
them: Hi, half the power points in my kitchen have stopped working.
ai: Sorry to hear that. I can take a message for the team. What's your name and suburb?
them: It's Dana, in Mona Vale.
ai: Thanks, Dana, I'll pass that on. Would you like a text with a link to send photos of the switchboard?
event: Call-back task created · upload link texted
\`\`\`

(The business and caller above are made up.)

Then:

- A **call-back task** lands in Colvy with the caller's name, number and what it's about, and your team is alerted.
- The **photos** come into the same conversation, so you can see the job before you ring back.
- The **whole call** is saved as a note with the customer's details.

## Setting it up for a trade business

**When it answers: "When nobody answers".** Your phone rings first (in the Colvy app, or forwarded to your mobile), and the AI answers only if you don't. You can also have it answer **out of hours**, so after-hours callers get an answer instead of voicemail.

**What it can do:**

- **Take a message**: on. This is most of its job.
- **Text links and details**: on, for the photo link and your address or website.
- **Opening hours**: on.
- **Answers from your AI Knowledge**: on, once you've added the basics: the suburbs you cover, the kinds of jobs you do and don't do, and how quotes work.

**Call-back tasks:**

- **Assign** them to whoever calls customers back, or leave them for the whole team.
- **Urgent messages** (the caller says it's urgent) get **high priority** by default.
- Set a **due time**, like within 1 or 2 hours of the call, so nothing sits overnight.

## What it shouldn't do

A virtual receptionist shouldn't quote, diagnose or give safety advice. Put those on its **never discuss** list, and it will politely say it can't help with that on the phone and take a message instead:

- Quotes or prices for a job
- Whether work is covered by warranty
- Safety advice about electrical, gas or water faults

It also can't put the caller through to you live, take payment or book a job on its own. And for anything dangerous, your greeting should say to call triple zero. Our [greeting examples](/blog/ai-receptionist-greeting-examples) include one.

## A greeting for tradies

> G'day, you've reached {business}. The team's on the tools, so you're talking with our AI assistant. I can take your details for a quote or a call-back, or text you a link to send photos. What do you need?

## What it costs

Colvy's AI receptionist is included on the **Inbox plan** (A$179 a month, or A$149 a month billed yearly, plus A$15 a month for each number), with calls, texts, Facebook messages and email in one place. Its calls use your call minutes like any other call.

Just want calls forwarded to your mobile, with voicemail? The **Business number plan** is A$35 a month, all in, and you can move up to the AI receptionist later. See [business numbers for sole traders](/blog/sole-trader-business-phone-number).

[Get a business number](/business-phone-number-australia), or read [how to set up an AI receptionist](/blog/set-up-ai-receptionist).`,
  },
  {
    slug: 'ai-receptionist-for-shops',
    cover: '/photos/orders.jpg',
    title: 'AI receptionist for shops and online stores: stock, orders and opening hours by phone',
    excerpt: '“Do you have it in stock?”, “Where’s my order?”, “Are you open Sunday?” An AI receptionist connected to your store can answer the calls a shop gets most, at any hour, and pass the rest to your team. How it works, what it won’t do, and how to set it up.',
    seoDescription: 'An AI receptionist for retail and online stores: answer stock, order status and opening hours calls at any hour, and pass the rest to your team.',
    category: 'Industry guides', accent: BLUE, icon: 'cart',
    date: '2026-12-01T22:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Connected to your store, an AI receptionist can check stock and the caller’s own orders while they’re on the line.',
      'It answers stock for the store the caller asks about, and says where else it is.',
      'It matches orders to the caller’s number; anything else needs the order number and the email or postcode.',
      'It can’t take payment, hold stock or place orders: it takes a message so the team can call back.',
    ],
    content: `Most calls to a shop are one of a handful of questions. "Have you got it in stock?" "Where's my order?" "What time do you close?" They're easy to answer, but each one takes someone away from the customer in front of them. An AI receptionist connected to your store answers them on the spot, and passes everything else to your team.

## Stock

With your store connected to Colvy ([Shopify](/integrations/shopify) or [WooCommerce](/integrations/woocommerce)), the AI receptionist can check whether something's in stock, and its price, while the caller waits.

- **Several stores?** It answers for the store the caller asks about (or the one they rang) and says where else it is: "We have three at Richmond and none at Fitzroy."
- **Sizes in feet or inches?** It converts before it searches, so "a four-foot tank" finds the 120 cm one.
- **Not in stock?** It says so plainly, and only suggests something close, never a long list.
- **Misheard names.** Phone lines and accents make product names hard to hear. Colvy gives the AI your product names, so it can work out what the caller most likely meant, and asks if it's genuinely unsure.

## Orders

"Where's my order?" is a call no one needs to take.

- If the caller's number matches a customer, it can look up **their own orders**: what's been sent and when.
- For **any other order**, it asks for the order number and the email address or postcode on it before sharing anything.
- It can **text** the order number, so they have it in writing.

## Opening hours

It reads your hours from Google Business Profile, holiday hours included, so "Are you open on Boxing Day?" gets the right answer.

## What it won't do

- **Take payment, hold stock or place orders.** If someone wants to buy, it confirms exactly what (product, size, price, how many) and takes a message so the team can call back to arrange it.
- **Refunds, returns and complaints** go to a person: it takes a message with the details.
- **Ask for card numbers or passwords.** Never.

Add anything else to its **never discuss** list: wholesale prices, supplier names, other shops' prices.

## When it should answer

- **Busy shop, small team:** **when nobody answers**. The counter phone rings first; the AI takes the calls nobody can.
- **Online store:** **always**, or **out of hours**, so the "where's my order?" calls are answered at any time.

## Setting it up

1. Connect your store to Colvy, and your Google Business Profile for opening hours.
2. Add your delivery, returns and care information to your **AI Knowledge**.
3. Turn on the skills: stock, order status, opening hours, answers from your knowledge, take a message, texts.
4. Write a greeting, like: "Hi, thanks for calling {business}. We're with customers right now, so you're speaking with our AI assistant. I can check stock, find your order, or take a message." More in our [greeting examples](/blog/ai-receptionist-greeting-examples).
5. Try it from a test number, then switch it on for real calls.

Colvy's AI receptionist is included on the **Inbox plan** (A$179 a month, or A$149 a month billed yearly, plus A$15 a month for each number), alongside your shop's live chat, texts, email and Facebook messages. Its calls use your call minutes like any other call. See Colvy for [online stores](/for/ecommerce) and [multi-location retail](/for/multi-location-retail).

[Get a business number](/business-phone-number-australia) for your shop.`,
  },
  {
    slug: 'ai-receptionist-for-appointments',
    cover: '/photos/calendar.jpg',
    title: 'AI receptionist for salons, studios and clinics: booking calls answered while you’re with a client',
    excerpt: 'You can’t stop a haircut, a massage or a session to answer the phone. How an AI receptionist tells callers your next free times and texts them a link to book, what it does with changes and cancellations, and the lines it shouldn’t cross.',
    seoDescription: 'An AI receptionist for salons, studios and clinics: tell callers your free times, text a booking link, and take messages while you’re with a client.',
    category: 'Industry guides', accent: TEAL, icon: 'calendar',
    date: '2026-12-01T22:35:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'The AI receptionist tells callers the next free times for a service, then texts them a link to book.',
      'The caller picks the time and confirms (and pays, if the service needs it). It never books on its own.',
      'Changes and cancellations become a message for your team.',
      'In a clinic, keep clinical questions for a person, and point emergencies to triple zero.',
    ],
    content: `When you work with clients, the phone is always ringing at the wrong moment. You're mid-colour, mid-massage or mid-session, and the caller who wanted to book goes to voicemail, then to someone else. An AI receptionist answers those calls, and turns most of them into bookings.

## How a booking call goes

With [Colvy Bookings](/product/booking) set up, Colvy's AI receptionist can:

1. **Find the service** the caller means, from the services you offer.
2. **Check your free times** and offer two or three: "Saturday at ten, or Tuesday at two thirty."
3. **Text a booking link**, where the caller picks the time and confirms it, and pays if the service needs it.

It **never books on its own**. The caller always chooses and confirms the time themselves, so there are no surprise bookings and no double-ups. Prices, deposits and how long things take come only from your services, never from a guess.

\`\`\`chat
title: Bloom Hair · Call
event: Missed by the team · answered by the AI receptionist
them: Hi, do you have anything free for a cut on Saturday?
ai: Yes, there's ten thirty or two o'clock on Saturday. I'll text you a link so you can pick one and book.
event: Booking link texted
\`\`\`

(The business above is made up.)

## Changes and cancellations

If a caller asks about a booking they already have, the AI can find it. To **move or cancel** one, it takes a message with the booking details, so your team can sort it out, and you're alerted.

## Everything else

- **Opening hours**, holiday hours included, from Google Business Profile.
- **Questions** from your AI Knowledge: parking, what to bring, how to prepare, your cancellation policy.
- **Texts**: your address, or a link to your website.
- **Messages**: anything it can't answer becomes a call-back task for your team.

## Clinics and allied health: the lines it shouldn't cross

An AI receptionist is a front desk, not a practitioner. For a clinic, physio, dentist or other health practice:

- Put **clinical or medical advice**, **test results** and **medication** on its **never discuss** list. It will politely say it can't help with that on the phone, and take a message.
- Start your greeting with: "If this is an emergency, please hang up and call triple zero."
- Think about what callers tell it. The whole conversation is saved as a note with the caller's details in Colvy, so treat it like any other patient record. More on Colvy for [healthcare](/industries/healthcare).

## When it should answer

- **When nobody answers**: the front desk or your phone rings first, and the AI answers only if nobody picks up.
- **Out of hours**: evening and weekend callers can still find a time and get a booking link.

## A greeting for appointment businesses

> Hi, thanks for calling {business}. Everyone's with a client, so you're speaking with our AI assistant. I can tell you our next free times and text you a link to book. How can I help?

More in our [greeting examples](/blog/ai-receptionist-greeting-examples).

## What it costs

Colvy's AI receptionist is included on the **Inbox plan** (A$179 a month, or A$149 a month billed yearly, plus A$15 a month for each number). Its calls use your call minutes like any other call. See Colvy for [bookings](/solutions/bookings).

[Get a business number](/business-phone-number-australia), or read [how to set up an AI receptionist](/blog/set-up-ai-receptionist).`,
  },
  {
    slug: 'set-up-ai-receptionist',
    cover: '/phones/ai-call-intelligence.jpg',
    title: 'How to set up an AI receptionist: a one-afternoon checklist',
    excerpt: 'From opening hours to the first real call: what to set up before an AI receptionist answers your business number, ten test calls to make from your own phone, and what to check in the first week.',
    seoDescription: 'Set up an AI receptionist in an afternoon: hours, knowledge, skills, greeting and call-back tasks, ten test calls, and what to check in week one.',
    category: 'How-to', accent: PURPLE, icon: 'ai',
    date: '2026-12-01T22:40:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '7 min read', author: 'The Colvy Team',
    takeaways: [
      'Get your opening hours and AI Knowledge right first: the AI only knows what you’ve given it.',
      'Start on test numbers only, and ring it yourself with real questions.',
      'Go live with “when nobody answers”, so your team still gets the first chance.',
      'In the first week, read the call notes and add what it couldn’t answer.',
    ],
    content: `An AI receptionist is quick to switch on, but the difference between a good one and an annoying one is the hour you spend before callers hear it. Here's the checklist we'd follow, in Colvy's settings (Settings, then Calls & SMS, then AI receptionist).

## 1. Your opening hours

The AI tells callers your hours, and "out of hours" mode depends on them. Colvy reads them from your **Google Business Profile**, including holiday and special hours, or from the hours saved in Colvy.

- Connect Google Business Profile, and check the hours are right.
- Add holiday hours for the next public holiday.

## 2. What it knows

Add the answers to the questions you get every week to your **AI Knowledge**:

- where you are, and parking
- delivery, returns and refunds
- the services you offer, and the ones you don't
- the suburbs you cover
- anything you find yourself explaining twice a day

It answers only from what you've given it, and **never guesses**: anything else becomes a message. So the more you add, the more calls it can finish on its own.

## 3. What it can do

Turn on the skills that fit your business:

| Skill | What it does |
|---|---|
| **Opening hours** | Today's and the week's hours |
| **Order status** | The caller's own orders, from your connected store |
| **Stock** | Whether something's in stock, and its price |
| **Answers from your AI Knowledge** | Your policies, FAQs and other details |
| **Take a message** | A call-back task, and an alert to your team |
| **Text links and details** | An address, website or a link to send photos |
| **Bookings** | Free times for a service, and a link to book |

Bookings needs at least one active service in [Colvy Bookings](/product/booking).

## 4. What it never discusses

List up to 20 topics that need a person or shouldn't be discussed on the phone, one per line: quotes, clinical advice, staff rosters, wholesale prices. It politely says it can't help with those and moves on. Examples are in our [greeting examples](/blog/ai-receptionist-greeting-examples).

## 5. The greeting

Write what it says first (up to 400 characters), or leave it blank for Colvy's standard greeting. Say it's an AI, say why it's answering, and say what it can help with.

## 6. Call-back tasks

- **Assign to**: one person, or nobody, so the whole team sees them.
- **Urgent messages**: high priority (the default) or normal.
- **Due**: within 1, 2, 4, 8, 24 or 48 hours of the call, or no due time.

Every message also alerts your team.

## 7. The voice

Choose an Australian voice, female or male. Listen to it on a test call before you decide.

## 8. Test numbers first

Set "When the AI answers" to **Test numbers only**, and add your own mobile (up to 5 test numbers). Calls from those numbers get the AI straight away; everyone else's calls carry on as normal.

### Ten test calls

Ring your business number and try:

1. "What time do you close today?"
2. "Are you open on [the next public holiday]?"
3. A question that's in your AI Knowledge.
4. A question that **isn't**, to hear it take a message.
5. "Can I speak to a person?"
6. Something on your **never discuss** list.
7. "Is [a product] in stock?" (with stock on)
8. "Where's my order?" (with order status on)
9. "Can I book for Saturday?" (with bookings on)
10. Press **0**, to check callers can still reach voicemail.

Then check Colvy: is there a **call-back task** for the message, and is the **conversation saved** as a note?

## 9. Go live

Choose when it answers real calls:

- **When nobody answers**: your team's phones ring first; the AI answers instead of voicemail. The best place to start.
- **Out of hours**: when you're closed, by your opening hours. You can also have it answer during opening hours when nobody picks up.
- **Always**: every call, and your team's phones don't ring.

## 10. The first week

- **Read the call notes.** Every conversation is saved. Look for questions it couldn't answer.
- **Add what's missing** to your AI Knowledge.
- **Check the call-back tasks** are being picked up on time.
- **Ask a few customers** how it went.

Colvy's AI receptionist is included on the **Inbox plan** (A$179 a month, or A$149 a month billed yearly, plus A$15 a month for each number). Its calls use your call minutes like any other call. More in our [AI receptionist guide](/blog/ai-receptionist-small-business) and [virtual receptionist options](/blog/virtual-receptionist-australia).

[Get a business number](/business-phone-number-australia) and try it from your own phone.`,
  },
]
