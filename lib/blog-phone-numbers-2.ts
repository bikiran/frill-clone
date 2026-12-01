import type { BlogPost } from '@/lib/blog'

// Business phone numbers in Australia, part two (December 2026): 1300 vs 1800,
// porting, cost, voicemail greetings, area codes and sole traders. Colvy facts
// as they are today: numbers A$15 a month (1800 A$25, calls only, when in
// stock; 1300 coming soon: lib/number-types), the Business number plan A$35
// all in (14 days free, 100 minutes then 20c, up to 3 team members), the
// Inbox plan A$179 (A$149 yearly) with 3,000 SMS; porting by request, typically
// 1 to 3 weeks, landlines / mobiles / 1800, not 13 or 1300 yet, any one-off
// fee shown on the form (lib/number-porting); voicemail greetings typed (500
// characters) and read in an Australian voice, up to 3 minutes recorded,
// transcribed, ring for 20 to 60 seconds (components/CallAnswerSettings);
// forwarding every call or only when closed, press 1 to accept, a different
// menu when closed (components/CallRoutingSettings). General Australian
// numbering facts are kept to what is well established, with no third-party
// prices, statistics, quotes or customer names.

const GREEN = '#00a876', BLUE = '#2b59ff', TEAL = '#0d9488', PURPLE = '#7c5cff', CORAL = '#ff6a4d'

export const PHONE_NUMBER_POSTS_2: BlogPost[] = [
  {
    slug: '1300-vs-1800-vs-local-number-australia',
    cover: '/phones/voip.jpg',
    title: '1300 vs 1800 vs a local number: which should an Australian business choose?',
    excerpt: 'An 1800 number is free for callers, a 1300 number costs them a local call, and an 02, 03, 07 or 08 number says you’re around the corner. What each one costs you and your customers, who each suits, and when a mobile number is the better choice.',
    seoDescription: '1300 vs 1800 vs local numbers in Australia: who pays for the call, what each costs a business, who each suits, and when a mobile number is better.',
    category: 'Buyer’s guide', accent: BLUE, icon: 'phone',
    date: '2026-12-01T13:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '7 min read', author: 'The Colvy Team',
    takeaways: [
      '1800 numbers are free for callers; the business pays for the incoming calls, so they cost more to run.',
      '1300 numbers cost callers about a local call; they’re national, like 1800, but cheaper for the business.',
      'A local 02, 03, 07 or 08 number is the simplest and cheapest, and tells customers you’re nearby.',
      'Only 04 mobile numbers can text, so many businesses pair a local or 1800 number with a mobile.',
    ],
    content: `Australian businesses can choose from a handful of number types, and the differences come down to two questions: **who pays for the call**, and **what the number says about you**.

## The short version

| | 1800 | 1300 | Local (02, 03, 07, 08) | Mobile (04) |
|---|---|---|---|---|
| **The caller pays** | Nothing | About a local call | A normal call | A normal call |
| **The business pays** | The number, plus incoming calls | The number, plus part of the call | The number | The number |
| **Says** | "Call us free, from anywhere" | "We're national" | "We're local" | "Text us too" |
| **Texts** | No | No | No | Yes |
| **On Colvy** | A$25 a month, when in stock | Coming soon | A$15 a month | A$15 a month |

## 1800 numbers: free for your callers

An 1800 number costs the caller nothing to ring, from a landline or a mobile, anywhere in Australia. That's the whole point: customers are more willing to call, and to stay on hold.

The catch is that someone pays, and it's you. Incoming 1800 calls cost more to carry than calls to an ordinary number, so 1800 numbers cost more each month, and a business with very high call volumes may pay for minutes too. On Colvy an 1800 number is **A$25 a month**, takes calls only (no texting), and is offered whenever our carrier has 1800 numbers in stock. Very high volumes may need an Enterprise plan.

**Good for:** national businesses, online stores selling across Australia, support and sales lines where you want people to call.

## 1300 numbers: a local call from anywhere

A 1300 number is also national and not tied to a place, but the caller pays roughly the cost of a local call from a landline (from a mobile, it depends on their plan). The business pays less than for an 1800 number.

There are also six-digit **13** numbers (13 xx xx). They're short, memorable and scarce, so they cost far more to get. Memorable 13, 1300 and 1800 numbers ("smartnumbers") are allocated by the Australian Communications and Media Authority (ACMA), often by online auction.

On Colvy, **1300 numbers are coming soon** and aren't available yet.

**Good for:** larger businesses that want one national number without paying for every call.

## Local numbers: 02, 03, 07 and 08

A local landline number carries an area code: **02** for NSW and the ACT, **03** for Victoria and Tasmania, **07** for Queensland, and **08** for South Australia, WA and the NT. (Our guide to [Australian area codes](/blog/australian-area-codes-business-numbers) has the detail.)

A local number tells customers you're nearby, which matters for trades, shops, clinics and anyone who serves an area. Callers pay a normal call. It's the cheapest option to run, and on Colvy it's **A$15 a month**, or included in the **A$35 Business number plan**.

Local numbers take calls, but they can't send or receive texts.

**Good for:** most small businesses, especially ones with a shopfront or a service area.

## Mobile numbers: the only kind that texts

An **04** number works anywhere in Australia, and it's the only kind that can **send and receive texts**. If customers want to text you (and many do), you need one. On Colvy it's A$15 a month, or included in the A$35 plan.

**Good for:** businesses whose customers would rather text, and anyone who wants to [text from a shared inbox](/blog/text-customers-from-business-number-australia).

## Which should you choose?

- **You serve one city or region**: a **local number**. Add a **mobile** if customers want to text.
- **You sell Australia-wide and want people to call**: an **1800 number**, with a mobile for texting.
- **You want one national number but not the 1800 call costs**: a **1300 number** (coming soon on Colvy).
- **You're a sole trader who just wants calls on your mobile**: one local or mobile number, forwarded to your phone (see [business numbers for sole traders](/blog/sole-trader-business-phone-number)).

You don't have to pick one forever. Plenty of businesses have a local number on the shopfront, an 1800 number in their ads and a mobile for texting, all answered from the same place. And if you already have a number customers know, you can [keep it](/blog/port-business-phone-number-australia).

[See the numbers available now](/business-phone-number-australia).`,
  },
  {
    slug: 'port-business-phone-number-australia',
    cover: '/phones/numbers-porting.jpg',
    title: 'How to keep your business phone number when you change provider (porting in Australia)',
    excerpt: 'Your number is part of your business, and in Australia you can take it with you. What porting is, what you need, how long it takes, the one mistake that can lose the number for good, and how it works with Colvy.',
    seoDescription: 'How to port a business phone number in Australia: what you need, how long it takes, what to avoid, and how to move a landline, mobile or 1800 number to Colvy.',
    category: 'Guide', accent: TEAL, icon: 'phone',
    date: '2026-12-01T13:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '7 min read', author: 'The Colvy Team',
    takeaways: [
      'Porting moves your existing number to a new provider, so customers keep calling the number they know.',
      'You’ll need the account details exactly as your current provider has them, a recent bill and a signed authority.',
      'Don’t cancel with your old provider first: cancelling before the port is done can lose the number for good.',
      'Most ports take 1 to 3 weeks; keep your current service running until you’re told it’s complete.',
    ],
    content: `A business phone number collects years of value: it's on your website, your van, your Google profile, old invoices and every customer's phone. When you change provider, you don't want to start again. In Australia you don't have to. You can **port** the number: move it to the new provider and keep it.

## What porting is

Porting moves a phone number from one provider (the "losing" carrier) to another (the "gaining" one). Your customers keep ringing the same number. Behind the scenes, the call now goes to your new provider instead of the old one.

You can port:

- **landline numbers** (02, 03, 07, 08)
- **mobile numbers** (04)
- **1800 numbers** (with Colvy, checked case by case)

On Colvy, **13 and 1300 numbers can't be moved yet**.

## What you'll need

The losing carrier needs proof that the number is yours and that you want it moved. Have these ready:

1. **The number or numbers** you want to move.
2. **Your current provider's name.**
3. **The account details exactly as your provider has them**: the account holder's name, the account number, and your ABN if the account is in the business's name.
4. **A recent bill** from that provider, showing the number.
5. **A signed authority** (often called a Letter of Authority) from the account holder, saying you want the number moved.

The most common reason a port is held up is details that don't match: a business name spelled differently, an old address, or the wrong account number. Copy them straight from a recent bill.

## The one mistake to avoid

**Don't cancel with your old provider first.**

It feels natural to cancel the old service and then set up the new one. With a phone number, that can lose the number for good: once a service is cancelled, the number can go back to the carrier and be given to someone else.

Instead, keep your current service running until your new provider tells you the move is done. When the port completes, your old provider closes the service for that number. If you have other services on the same account (internet, other numbers), ask them what happens to those.

## Porting a mobile you use on your own phone

If you port the 04 number that's in your own phone, that SIM stops using the number once the port completes. That's often what you want: the business number moves into a system where it rings your mobile, your browser and your team. Just know it's coming, and keep your personal number separate.

## How long it takes

Most ports take **1 to 3 weeks**. Simple landline and mobile ports are usually quicker; numbers on complex accounts, or several numbers at once, can take longer. You'll get a date once the carriers have scheduled it.

## How it works with Colvy

1. **Request it in Colvy**: Settings, then Calls & SMS, then move a number to Colvy. One form asks for the details above and the signed authority. Any one-off porting fee is shown on the form before you send it.
2. **We check it.** Our team reviews the details and documents, and gets back to you if anything doesn't match, before it goes to the carriers.
3. **We lodge it with the carriers**, and email you at each step: submitted, in review, lodged, scheduled, done.
4. **The number arrives** and is attached to your business in Colvy, ready to ring your team, your browser and the Colvy app.
5. **It's billed like any Colvy number** from then on (A$15 a month, an 1800 number A$25; or the one included in the A$35 Business number plan).

You can withdraw the request any time before it's lodged with the carriers.

## While you wait

You don't have to wait to start using Colvy. Many businesses [get a new number](/business-phone-number-australia) straight away, use it for a few weeks, and then add the ported number when it arrives, so both ring in the same place. Our guide to [moving your phone number to Colvy](/phones/numbers-porting) covers the details.`,
  },
  {
    slug: 'business-phone-number-cost-australia',
    cover: '/phones/call-reporting.jpg',
    title: 'How much does a business phone number cost in Australia?',
    excerpt: 'The number itself is only part of the bill. What a business phone number really costs: the number, the plan, call minutes, texts, 1800 calls, porting and hardware, with worked examples for a sole trader, a small team and a business with two stores.',
    seoDescription: 'What a business phone number costs in Australia: the number, plan, call minutes, texts, 1800 calls, porting and hardware, with worked examples.',
    category: 'Buyer’s guide', accent: GREEN, icon: 'phone',
    date: '2026-12-01T14:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Add up every part: the number, the plan, call minutes, texts and any one-off fees.',
      'An 1800 number costs more each month because the business pays for incoming calls.',
      'With an online number there’s no hardware to buy: calls ring your mobile, browser or app.',
      'Check what’s included and what happens past it, and whether there’s a lock-in contract.',
    ],
    content: `"How much is a business phone number?" sounds like a simple question, but the monthly fee for the number is usually only part of what you pay. Here's everything that goes into the bill, and what it comes to with Colvy.

## The parts of the bill

**1. The number.** A monthly fee for each number. Local and mobile numbers are the cheapest; 1800 numbers cost more because incoming calls cost more to carry.

**2. The plan or platform.** What lets you answer the number: an app, a phone system, a shared inbox. Some providers charge per user, some per business.

**3. Call minutes.** Calls forwarded to your mobile and calls you make out usually use minutes. Check how many are included and the rate after that.

**4. Texts.** If your number can text (only 04 mobiles can), check how many SMS are included and what extra ones cost. A long or emoji-filled text counts as more than one.

**5. One-off fees.** Set-up fees, and a fee to move (port) an existing number.

**6. Hardware.** Desk phones and headsets, if the system needs them. Online numbers usually don't.

**7. The contract.** A lock-in contract can make a cheap monthly price expensive if you need to leave.

## What it costs with Colvy

| | Price |
|---|---|
| **Business number plan** (one number that rings your mobile) | A$35 a month, all in; first 14 days free |
| Call minutes on that plan | 100 a month (forwarded calls and calls you make), then 20c a minute |
| **Inbox plan** (calls and texts in a shared inbox) | A$179 a month, or A$149 a month billed yearly; 14 days free, no card needed (a number you add is charged from the day you add it) |
| Each local or mobile number | A$15 a month (one is included in the Business number plan) |
| Each 1800 number | A$25 a month, calls only, when in stock |
| Texts | 3,000 SMS a month on the Inbox plan, then prepaid SMS credit from A$0.15 a text |
| Moving your number in | Any one-off fee is shown on the request form |
| Hardware | None: answer on your mobile, in a browser or in the Colvy app |
| Contract | None; cancel any time |

## Three worked examples

**A sole trader who wants calls on their mobile**
One local number, forwarded to their mobile, with voicemail.
→ **Business number plan: A$35 a month.** That's it, unless they go over 100 minutes in a month (then 20c a minute).

**A team of three who answer calls and texts together**
An 04 mobile number for calls and texts, in a shared inbox with their emails, chats and Facebook messages.
→ **Inbox plan A$179 + one number A$15 = A$194 a month** (or A$149 + A$15 = A$164 a month billed yearly), with 3,000 SMS a month included.

**A business with two stores**
A local number for each store, plus a mobile for texting, all answered in one inbox.
→ **Inbox plan A$179 + three numbers × A$15 = A$224 a month** (A$194 billed yearly).

## How to keep the cost down

- **Start with what you need.** One number that rings your mobile is enough for many businesses. Move up to a [shared inbox](/blog/get-business-number-with-inbox-australia) when more than one person answers.
- **Only get an 1800 number if free calls matter to your customers.** A local number is cheaper to run. Our [1300 vs 1800 vs local guide](/blog/1300-vs-1800-vs-local-number-australia) helps you choose.
- **Answer in the app.** On the Business number plan, calls you answer in the Colvy app or your browser don't count towards your 100 minutes; forwarded calls and calls you make do.
- **Keep texts to one part**: 160 characters, without emoji or curly quotes. Our [SMS marketing playbook](/blog/sms-marketing-small-business-australia) explains why.
- **Avoid lock-in.** A month-to-month plan lets you change your mind.

[See the numbers available now](/business-phone-number-australia), or compare [plans and pricing](/pricing).`,
  },
  {
    slug: 'business-voicemail-greeting-examples',
    cover: '/phones/voicemail.jpg',
    title: 'Business voicemail greeting examples: 15 scripts you can copy',
    excerpt: 'Fifteen voicemail greetings for Australian businesses: standard, after hours, holidays, tradies on a job, clinics, shops, real estate and more. What a good greeting says, how long it should be, and how to set one up.',
    seoDescription: '15 professional voicemail greeting examples for Australian businesses: standard, after hours, holidays, tradies, clinics and shops, plus how to write your own.',
    category: 'Templates', accent: PURPLE, icon: 'phone',
    date: '2026-12-01T14:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Say who they’ve reached, when you’ll call back, and what to leave: name, number and what it’s about.',
      'Keep it under about 20 seconds. Callers who wanted a person don’t want a speech.',
      'Change it for holidays and closures, and never promise a call-back time you can’t keep.',
      'Pair voicemail with a text after a missed call, so the caller hears back straight away.',
    ],
    content: `Your voicemail greeting is often the first thing a new customer hears from your business. A good one is short, friendly and tells the caller exactly what to do. Here are fifteen you can copy. Replace the parts in [square brackets] with your own details.

## What a good greeting says

1. **Who they've reached**: your business name, so they know they've got the right number.
2. **When they'll hear back**: today, by tomorrow morning, within the hour. Be honest.
3. **What to leave**: their name, number and what it's about.
4. **Optional, one alternative**: a website or a text number, if it'll help.

Keep it to about 20 seconds when read aloud. That's roughly 40 to 60 words.

## Everyday greetings

**1. Standard**

> Hi, you've reached [Business]. Sorry we missed you. Leave your name, number and what it's about, and we'll call you back today.

**2. Short and simple**

> Thanks for calling [Business]. Please leave your name and number and we'll get back to you soon.

**3. With a text option** (if your number is an 04 mobile)

> Hi, it's [Business]. We can't pick up right now. Leave a message, or text this number and we'll reply as soon as we can.

**4. Sole trader**

> G'day, you've reached [Name] at [Business]. I'm probably with a customer. Leave your name, number and what you need, and I'll call you back.

## After hours and holidays

**5. After hours**

> Thanks for calling [Business]. We're closed right now. Our hours are [days and times]. Leave a message and we'll call you back when we open.

**6. Weekend**

> Hi, you've reached [Business]. We're closed for the weekend and back on Monday at [time]. Leave your details and we'll call you first thing.

**7. Christmas closure**

> Thanks for calling [Business]. We're closed from [date] and back on [date]. Leave a message and we'll be in touch when we return. Merry Christmas!

**8. Public holiday**

> Hi, it's [Business]. We're closed today for the public holiday and open again tomorrow at [time]. Leave a message and we'll call you back.

## By kind of business

**9. Tradie on a job**

> You've reached [Business]. We're on a job right now. Leave your name, suburb and what you need done, and we'll call you back today.

**10. Clinic** (with an emergency line)

> Thanks for calling [Clinic]. If this is an emergency, hang up and call triple zero. Otherwise, leave your name and number and we'll call you back.

**11. Shop or showroom**

> Hi, you've reached [Business]. We're with customers right now. Leave a message, or visit us at [address], open [hours].

**12. Bookings**

> Thanks for calling [Business]. To make a booking, leave your name, number and the day you're after, and we'll call to confirm. You can also book on our website.

**13. Real estate or property**

> Hi, you've reached [Name] at [Agency]. I'm at an inspection. Leave your name, number and the property you're calling about, and I'll call you back.

**14. Several locations**

> Thanks for calling [Business] in [Suburb]. Leave your name, number and what it's about, and our [Suburb] team will call you back.

**15. Support line**

> You've reached [Business] support. Leave your name, number and a short description of the problem, and we'll call you back within [time].

## Mistakes to avoid

- **A long speech.** Opening hours, your website, three phone numbers and a sales pitch: callers hang up.
- **Promises you can't keep.** "We'll call you back within the hour" is great, until you don't.
- **Out-of-date greetings.** A Christmas message in February tells customers nobody's checking.
- **Asking for card details or passwords.** Never.

## Setting it up in Colvy

In Colvy you **type** your greeting (up to 500 characters) under Settings, then Calls & SMS, and it's read to callers in an Australian voice. There's nothing to record, and you can change it in seconds for a holiday.

- Choose how long calls ring before voicemail: **20 to 60 seconds**.
- Callers can leave up to **3 minutes**.
- Every voicemail is **transcribed**, and you're notified, so you can read it before you call back.
- Add a **[missed-call text](/blog/missed-call-text-back)** so the caller gets a "sorry we missed you" straight away.
- Want a different message when you're closed? Set up a [phone menu](/blog/auto-attendant-vs-ivr) with a separate after-hours menu that goes straight to voicemail. It follows your opening hours from Google Business Profile, holiday hours included.

Prefer that calls are always answered? An [AI receptionist](/blog/ai-receptionist-small-business) can take the call instead.

[Get a business number](/business-phone-number-australia) with voicemail included.`,
  },
  {
    slug: 'australian-area-codes-business-numbers',
    cover: '/phones/click-to-dial.jpg',
    title: 'Australian area codes for business numbers: 02, 03, 07, 08 and 04 explained',
    excerpt: 'Which area code covers which state and city, how Australian numbers are written, how they look to callers overseas, and how to choose an area code (or a mobile, or an 1800 number) for your business.',
    seoDescription: 'Australian area codes for business numbers: 02, 03, 07 and 08 by state and city, 04 mobiles, how numbers are written, and how to choose one.',
    category: 'Guide', accent: CORAL, icon: 'phone',
    date: '2026-12-01T15:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '5 min read', author: 'The Colvy Team',
    takeaways: [
      'Australia has four landline area codes: 02, 03, 07 and 08, each covering a state or group of states.',
      '04 numbers are mobiles: they work anywhere in Australia and are the only kind that can text.',
      'Choose the area code your customers are in; a number for each location if you have several.',
      'From overseas, drop the 0 and add +61: (03) 5550 1234 becomes +61 3 5550 1234.',
    ],
    content: `Australia has just four landline area codes, which makes choosing one for your business easier than it sounds. Here's what each covers, how numbers are written, and how to pick.

## The four area codes

| Area code | Covers |
|---|---|
| **02** | New South Wales and the ACT |
| **03** | Victoria and Tasmania |
| **07** | Queensland |
| **08** | South Australia, Western Australia and the Northern Territory |

A few border towns use their neighbour's code. Broken Hill, in New South Wales, uses 08, for example.

## Area codes by city

| City | Area code |
|---|---|
| Sydney | 02 |
| Canberra | 02 |
| Newcastle | 02 |
| Wollongong | 02 |
| Melbourne | 03 |
| Geelong | 03 |
| Hobart | 03 |
| Brisbane | 07 |
| Gold Coast | 07 |
| Cairns | 07 |
| Townsville | 07 |
| Adelaide | 08 |
| Perth | 08 |
| Darwin | 08 |

## Numbers without an area code

- **04: mobiles.** Not tied to a place. The only Australian numbers that can **send and receive texts**.
- **1800: free for callers**, anywhere in Australia.
- **1300 and 13: national numbers** that cost callers about a local call.

Our [1300 vs 1800 vs local guide](/blog/1300-vs-1800-vs-local-number-australia) compares them.

## How Australian numbers are written

| | Written in Australia | From overseas |
|---|---|---|
| **Landline** | (03) 5550 1234 | +61 3 5550 1234 |
| **Mobile** | 0491 570 156 | +61 491 570 156 |
| **1800** | 1800 xxx xxx | Usually can't be called from overseas |

From overseas, drop the leading 0 and add Australia's country code, **+61**. (The numbers above are examples from the ranges set aside for fiction, so they don't ring anyone.)

## How to choose an area code for your business

- **You serve one city or region**: the area code your customers are in. A Melbourne 03 for a Melbourne business tells customers you're local.
- **You have several locations**: a local number for each, so each store's customers ring their own. With Colvy, every number is answered in the same place.
- **You sell Australia-wide**: an [1800 number](/blog/1300-vs-1800-vs-local-number-australia) or a mobile, so no state looks like "home".
- **Customers want to text**: add an **04 mobile**, whatever landline you choose.

## Does the area code limit who can call?

No. Anyone in Australia, or overseas, can ring a local number. The area code just says where you are. With an online business number, calls ring wherever you set them to, like your mobile, a browser or the Colvy app, so you can answer your Sydney number from anywhere.

## Getting a number in your area

On Colvy you choose the city and pick from the numbers available right now: **Sydney 02, Melbourne 03, Brisbane 07, Adelaide 08, Perth 08**, or a **mobile 04**. In the app you can also choose Canberra, Gold Coast, Hobart and Darwin. Each number is A$15 a month, or included in the A$35 Business number plan.

[Choose your number](/business-phone-number-australia).`,
  },
  {
    slug: 'sole-trader-business-phone-number',
    cover: '/phones/call-forwarding.jpg',
    title: 'Business phone numbers for sole traders: keep your mobile, look established',
    excerpt: 'Most sole traders run the business from their personal mobile until it gets too much. How a separate business number keeps your own number private, lets you switch off after hours and makes you look established, and how to set one up in an afternoon.',
    seoDescription: 'A business phone number for sole traders in Australia: keep your mobile private, switch off after hours, look established, and set it up in an afternoon.',
    category: 'Guide', accent: GREEN, icon: 'phone',
    date: '2026-12-01T15:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'A business number rings your mobile, so you don’t need a second phone, and your own number stays private.',
      'Forward calls all the time, or only outside business hours, and let voicemail take the rest.',
      'A local area code and a proper voicemail greeting make a one-person business look established.',
      'One number that rings your mobile costs A$35 a month on Colvy, all in, with 14 days free.',
    ],
    content: `Most sole traders start with their personal mobile. It's free, it's in your pocket, and customers can always get you. That last part is the problem. Clients ring at dinner, text on Sunday, and your number ends up on every flyer, website and invoice for years.

A separate business number fixes that without carrying a second phone.

## Why a sole trader needs a business number

- **Your personal number stays private.** Customers ring the business number. When you call them back from the app, they see the business number too.
- **You can switch off.** Decide when calls reach you, and let voicemail take the rest.
- **You look established.** A local 02, 03, 07 or 08 number reads as "proper business"; a personal mobile reads as "one person".
- **You know it's a work call before you answer.** No more answering a customer as if it's your mum.
- **It can grow with you.** When you take on a helper, they can answer the business number too, and your personal mobile never has to be handed over.

## How it works

A business number from Colvy isn't a second SIM. It lives online and rings wherever you set it to:

1. A customer rings your business number.
2. Colvy forwards the call to your mobile. You see it's a business call, and you press 1 to take it. (If you don't, your personal voicemail never swallows it: the caller goes to your business voicemail instead.)
3. If you don't answer, the caller hears your business greeting and leaves a message, which is transcribed in the Colvy app.
4. Every call, missed call and voicemail is listed in the app, so nothing's lost.
5. When you call a customer back from the Colvy app, they see the business number.

## Setting your hours

You choose when calls are forwarded:

- **Every call**: the business number always rings your mobile.
- **Only when you're closed**: Colvy uses your opening hours (from your Google Business Profile). While you're open, calls ring the Colvy app on your phone or computer; when you're closed, they're forwarded to your mobile.

Don't want to take calls at dinner? Just don't answer. With press 1 to accept, your phone's own voicemail can't take the call, so the caller goes to your business voicemail and the message is waiting in the app. Write a greeting that says when you'll call back: our [voicemail greeting examples](/blog/business-voicemail-greeting-examples) have ones you can copy.

## What it costs

On Colvy, one number that rings your mobile is the **Business number plan: A$35 a month, all in**:

- one Australian number: 02, 03, 07, 08 or an 04 mobile
- calls forwarded to your mobile, always or only after hours
- press 1 to accept, business voicemail and every call in the app
- 100 call minutes a month (forwarded calls and calls you make from Colvy), then 20c a minute
- up to 3 team members, for when you take someone on
- the first 14 days free, no lock-in contract

There's nothing to install on a desk and no hardware to buy.

## Setting it up in an afternoon

1. **Pick your number.** A local number for your area, or a mobile if customers will want to text. ([Which area code?](/blog/australian-area-codes-business-numbers))
2. **Add your details.** Australian rules need your name, business name and proof of an Australian street address before a number is connected.
3. **Write your voicemail greeting.** Type it in and Colvy reads it to callers.
4. **Choose your forwarding**: every call, or only when you're closed.
5. **Update everywhere your number appears**: website, Google profile, email signature, invoices, van and cards. Keep answering your old number for a while and give regulars the new one.

Already printed your mobile everywhere? You can [move your existing number](/blog/port-business-phone-number-australia) to Colvy instead, and get a new personal number for yourself.

## When you'd want more

If customers start texting, messaging on Facebook and emailing as well as calling, or you hire someone to help answer, look at a [business number with a shared inbox](/blog/get-business-number-with-inbox-australia): every call and message in one place for the whole team.

[Choose your business number](/business-phone-number-australia) and try it free for 14 days.`,
  },
]
