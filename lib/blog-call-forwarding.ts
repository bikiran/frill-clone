import type { BlogPost } from '@/lib/blog'

// Call forwarding articles (December 2026): call diversion, a landline to a
// mobile, after hours, several phones, caller ID and troubleshooting. Colvy
// facts as they are today (lib/call-routing): forward to an Australian mobile
// or landline, plus up to 4 more rung at the same time; every call or only
// when closed (opening hours from Google Business Profile, holiday and special
// hours included, else the hours saved in Colvy; no hours at all is treated as
// open: lib/phone-agent businessClosedNow); ring 5 to 60 seconds (25 by
// default); press 1 to accept on by default ("Call for {business} from
// {who}. Press 1 to take the call."); the business number shown by default,
// or the caller's own when it's an Australian number; ring in order up to 8
// people, 5 to 60 seconds each (15 by default), then everyone, then an outside
// number; a press-1 menu with a different menu when closed. Prices: the
// Business number plan A$35 (lib/plan). General Australian phone facts are
// kept to the well established, with no carrier prices, statistics, quotes or
// customer names. Example numbers are in ACMA's ranges for fiction.

const GREEN = '#00a876', BLUE = '#2b59ff', TEAL = '#0d9488', PURPLE = '#7c5cff', CORAL = '#ff6a4d'

export const CALL_FORWARDING_POSTS: BlogPost[] = [
  {
    slug: 'call-diversion-australia',
    cover: '/phones/mobile-app.jpg',
    title: 'Call diversion in Australia: divert calls when you’re busy, don’t answer or are out of range',
    excerpt: 'The four kinds of call diversion, the standard codes most Australian mobiles accept, the catch with diverting a personal mobile for business, and when a business number with forwarding is the better choice.',
    seoDescription: 'Call diversion in Australia: divert all calls, or only when busy, unanswered or out of range. The standard mobile codes, and when a business number is better.',
    category: 'Guide', accent: BLUE, icon: 'phone',
    date: '2026-12-01T19:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '7 min read', author: 'The Colvy Team',
    takeaways: [
      'There are four kinds of diversion: all calls, when busy, when not answered, and when out of range.',
      'Most Australian mobiles accept the standard codes, like **21* to divert every call; ##002# turns them all off.',
      'Your voicemail is a diversion too. A new divert on “no answer” replaces it.',
      'Diverting a personal phone can’t follow your business hours or keep a record your team can see; a business number can.',
    ],
    content: `In Australia, call forwarding usually goes by another name: **call diversion**. Divert your calls and they ring another phone instead: your mobile, a colleague's, or the office. Here's how diversion works, how to turn it on, and where it falls short for a business.

## The four kinds of diversion

| Divert | What it does |
|---|---|
| **All calls** | Every call goes straight to the other number. Your phone doesn't ring. |
| **When busy** | Calls go to the other number while you're on a call. |
| **When not answered** | Your phone rings first; if you don't pick up, the call moves on. |
| **When out of range** | Calls go to the other number when your phone is off or has no signal. |

Most people use the last three together, so the phone rings normally and only the missed calls move on.

## Your voicemail is a diversion too

When you miss a call on a mobile, it usually goes to voicemail. That's a diversion: your carrier sends unanswered, busy and out-of-range calls to your voicemail number. So when you set a new divert for "not answered", it **replaces** your voicemail for those calls. If you turn the divert off later, you may need to set voicemail up again (your carrier's voicemail number puts it back).

## The standard codes

Most Australian mobiles accept the standard codes below. Type them into the phone app as if you were dialling a number, then press call. Replace the example number with yours.

| Divert | Turn it on | Turn it off |
|---|---|---|
| **All calls** | \`**21*0491570156#\` | \`##21#\` |
| **When busy** | \`**67*0491570156#\` | \`##67#\` |
| **When not answered** | \`**61*0491570156#\` | \`##61#\` |
| **When out of range** | \`**62*0491570156#\` | \`##62#\` |

- **Check what's on:** \`*#21#\` shows whether every call is being diverted.
- **Turn every diversion off:** \`##002#\`. This turns voicemail off too, until you set it up again.
- **Choose the ring time:** many networks let you add it for "not answered", in seconds (5 to 30): \`**61*0491570156**20#\`.

(0491 570 156 is a number set aside for examples, so it doesn't ring anyone.)

If a code doesn't work, look in your phone's settings: on an iPhone, Call Forwarding is in the Phone settings and diverts every call; on Android, it's usually in the phone app's settings, under Calls or Supplementary services. Your carrier's app or website will have the same options.

**Check your plan.** A diverted call can be charged to you as a call from your phone, even though you didn't answer it. Many plans include them; some don't.

## Landlines

Landline and NBN phone services usually offer diversion too, but the codes and costs vary by provider, and some are switched on in an online account instead. Your provider's help pages or bill will say how. Our guide to [forwarding a business landline to your mobile](/blog/forward-landline-to-mobile-australia) covers the options.

## Where diversion falls short for a business

Diversion is built for one person's phone. When it's your business line, the gaps show:

- **Customers have your personal number.** Diversion moves calls from your mobile; it doesn't give you a separate business number.
- **It can't follow your hours.** A divert is on or off. It doesn't know you close at 5, or that it's a public holiday.
- **You can't tell a business call from a personal one.** Your phone shows the caller's number either way.
- **The other phone's voicemail takes the call.** Divert to a colleague's mobile, and if they don't answer, their personal voicemail does. The message is in their voicemail, not yours.
- **There's no shared record.** Missed calls and voicemails live on whichever phone took them.
- **Only one phone rings.** Each divert goes to a single number.

## A business number that forwards instead

A business number from Colvy lives online and rings wherever you set it to. With [call forwarding](/phones/call-forwarding):

- Forward **every call**, or **only when you're closed** by your opening hours (holiday hours included).
- Ring **up to five phones at once**; whoever answers first takes the call.
- **Press 1 to accept** is on by default, so a phone's own voicemail can't take the call: the caller goes to your business voicemail instead.
- Your mobile shows the **business number**, so you know it's a work call before you answer.
- Every call, missed call and voicemail is listed in the Colvy app, for everyone on your team.

One number that rings your mobile is **A$35 a month, all in**, on the Business number plan, with the first 14 days free. Our [call forwarding guide](/blog/call-forwarding-small-business-australia) covers the settings in detail.

[Choose your business number](/business-phone-number-australia).`,
  },
  {
    slug: 'forward-landline-to-mobile-australia',
    cover: '/phones/call-forwarding.jpg',
    title: 'How to forward your business landline to your mobile',
    excerpt: 'Your landline is on the sign, the website and every invoice, but you’re not always next to it. Three ways to get its calls on your mobile: your provider’s diversion, moving the number to an online phone service, or both while you switch.',
    seoDescription: 'Three ways to forward a business landline to your mobile in Australia: your provider’s diversion, moving the number online, or both while you switch.',
    category: 'How-to', accent: TEAL, icon: 'phone',
    date: '2026-12-01T19:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Your landline provider’s call diversion is the quickest fix, but it’s all or nothing and your mobile’s voicemail takes missed calls.',
      'Moving the number to an online phone service keeps the number and lets you forward by your opening hours.',
      'Never cancel the landline before the number has moved: you can lose it for good.',
      'Test from someone else’s phone, during and outside your hours.',
    ],
    content: `Your landline number is on your shopfront, your website, your Google profile and years of invoices. But you're on site, at the wholesaler or home with a sick kid, and the phone on the counter rings out. You want those calls on your mobile.

There are three ways to do it.

## 1. Ask your landline provider to divert it

Most landline and NBN phone services offer **call diversion**. Depending on the provider, you switch it on with a code dialled from the landline, in your online account, or by asking them.

**Good:** quick, and nothing changes for customers.

**Watch for:**

- **It's on or off.** Most diversions can't follow your opening hours, so you remember to switch it every evening, or leave it on all the time.
- **Your mobile's voicemail takes missed calls.** The message ends up in your personal voicemail, with the rest.
- **Cost.** A diverted call is often charged to the landline as a call to your mobile. Check your plan.
- **You can't tell it's a business call.** Your mobile shows the caller's number, not the landline's.
- **Switching it off may need you at the phone.** Some services only change diversion from the handset itself.

If a simple "every call to my mobile" is all you need, this may be enough. The standard codes and the different kinds of diversion are in our [call diversion guide](/blog/call-diversion-australia).

## 2. Move the number to an online phone service

You can **port** your landline number to a provider like Colvy. Customers ring the same number; it now rings wherever you set it to.

With the number in Colvy:

- Calls ring your mobile **every time**, or **only when you're closed**: by your opening hours from Google Business Profile, holiday hours included.
- While you're open, calls can ring the Colvy app on your phone or computer, or your team's.
- **Press 1 to accept** means your mobile's voicemail can't take the call; a missed call goes to your **business voicemail**, transcribed in the app.
- Your mobile shows the business number, so you know it's work.
- Calls you make from the Colvy app show the business number too.
- Every call is listed in the app, with who answered.

Porting a landline usually takes **1 to 3 weeks**. You'll need the account details exactly as your provider has them, a recent bill and a signed authority. The full steps are in [how to keep your business number when you change provider](/blog/port-business-phone-number-australia).

**The one rule:** don't cancel the landline first. Keep it active until you're told the number has moved; cancelling early can lose the number for good.

## 3. Both, while you switch

You don't have to wait weeks for calls on your mobile:

1. [Get a Colvy number](/business-phone-number-australia) today and set it to forward to your mobile.
2. Ask your landline provider to divert the landline to that number. Calls now reach you with your business hours, press 1 and business voicemail. (The landline provider may charge for the diverted calls.)
3. Request the port. When it completes, the landline number arrives in Colvy, and you can remove the diversion and the temporary number.

## Which should you choose?

| | Provider diversion | Number moved to Colvy |
|---|---|---|
| **Keeps your number** | Yes | Yes |
| **Follows your opening hours** | Usually not | Yes, holiday hours included |
| **Missed calls go to** | Your mobile's voicemail | Your business voicemail |
| **Shows it's a business call** | No | Yes |
| **Rings more than one phone** | Usually not | Up to five at once |
| **Record of every call** | On the phones | In the Colvy app |
| **How long to set up** | Minutes | 1 to 3 weeks (a new number in minutes) |

On Colvy, one number that rings your mobile is **A$35 a month, all in** on the Business number plan, with 100 call minutes and the first 14 days free. A ported number is billed the same way.

## Test it

Whichever you choose, ring your business number **from someone else's phone**, not the mobile it forwards to (that phone can't ring you while it's the one calling). Try it during your hours, after them, and once without answering, to hear what a caller hears when you miss it.

[See the numbers available now](/business-phone-number-australia), or read more about [moving your number to Colvy](/phones/numbers-porting).`,
  },
  {
    slug: 'after-hours-call-forwarding',
    cover: '/phones/ivr.jpg',
    title: 'After-hours call forwarding: what to do with business calls when you’re closed',
    excerpt: 'Some after-hours calls are emergencies, most can wait until morning, and every one deserves an answer. Four ways to handle calls when you’re closed, example menus for a plumber, a property manager and a vet clinic, and how to make sure your phone knows when you’re open.',
    seoDescription: 'After-hours call forwarding for Australian businesses: forward urgent calls to an on-call phone, take messages for the rest, with example menus.',
    category: 'Playbooks', accent: PURPLE, icon: 'phone',
    date: '2026-12-01T20:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '7 min read', author: 'The Colvy Team',
    takeaways: [
      'Decide which after-hours calls are urgent. Forward those; take a message for the rest.',
      'A short after-hours menu lets callers choose: press 1 if it’s urgent, press 2 to leave a message.',
      'Your phones follow your opening hours, so keep them right, holiday hours included.',
      'Whatever happens after hours, the caller should hear when you’ll get back to them.',
    ],
    content: `Calls don't stop at 5 o'clock. A burst pipe at 9 pm, a tenant locked out on Sunday, a customer who only has time to ring after work. Some of those calls can't wait. Most of them can, as long as the caller knows someone will get back to them.

Good after-hours handling does both: it gets the urgent calls to someone who can help, and it takes a proper message for everything else.

## First, decide what counts as urgent

Write it down. For a plumber it might be "water where it shouldn't be, or no hot water". For a property manager, "anything that makes the property unsafe or unlivable". For many businesses the honest answer is "nothing": every after-hours call can wait for the morning.

That decides which of these options you need.

## Option 1: forward to a mobile only when you're closed

The simplest set-up. During your hours, calls ring your team as normal; when you're closed, Colvy forwards them to a mobile, yours or whoever is on call.

- **Press 1 to accept** is on by default: whoever answers hears "Call for [your business] from [the caller]. Press 1 to take the call." If their own voicemail answers instead, it can't press 1, so the caller goes to your **business voicemail**.
- Set how long the mobile rings, from 5 to 60 seconds.
- Ring **up to five phones at once**, if more than one person is on call.

**Good for:** businesses where every after-hours call might be urgent, or where there are only a few.

## Option 2: an after-hours menu

A [phone menu](/phones/ivr) for when you're closed lets callers sort themselves. The menu starts: "Thanks for calling [your business]. We're closed right now." Then each key does one thing:

- **forward** to an on-call mobile
- **voicemail**
- **play a message** (your hours, or where to go)
- **text the caller** a link, such as your booking page (this needs a way to send texts in Colvy, like an 04 number)
- **ring the team** anyway, or the **AI receptionist**

By default, if the caller presses nothing, the call goes to voicemail.

### Example: a plumber

> Thanks for calling Harbour Plumbing. We're closed right now. For an emergency, like a burst pipe or a leak you can't stop, press 1. To leave a message for the morning, press 2.

1 forwards to the on-call plumber's mobile; 2 goes to voicemail.

### Example: a property manager

> Thanks for calling Bayside Property. We're closed right now. For urgent repairs, press 1. To leave a message, press 2. For our office hours, press 3.

1 forwards to the after-hours mobile; 2 goes to voicemail; 3 plays your hours, then the menu again.

### Example: a vet clinic

> Thanks for calling Northside Vet. We're closed right now. If your pet needs urgent care tonight, press 1. To book an appointment, press 2 and we'll text you our booking link. To leave a message, press 3.

1 forwards to the on-call vet (or plays the nearest emergency hospital's details); 2 texts the booking link; 3 goes to voicemail.

The names above are made up. Our guide to [auto attendants and IVRs](/blog/auto-attendant-vs-ivr) has more on writing menus.

## Option 3: let the AI receptionist answer

On the Inbox plan, Colvy's [AI receptionist](/blog/ai-receptionist-small-business) can answer when you're closed: it talks with the caller, answers common questions from what you've told it about your business, and takes a message you can read in the morning.

## Option 4: voicemail and a text back

If nothing is urgent, keep it simple. Let calls go to a **business voicemail** that says when you'll call back (our [voicemail greeting examples](/blog/business-voicemail-greeting-examples) include after-hours ones), and send a **[missed-call text](/blog/missed-call-text-back)** so the caller gets a reply straight away.

## Make sure your phone knows when you're closed

Everything above depends on your opening hours. Colvy reads them from your **Google Business Profile**, including **holiday and special hours**, or uses the hours saved in Colvy if Google isn't connected.

- **Keep holiday hours up to date on Google.** The same hours customers see in Google search then decide how your phones behave, so one change does both.
- **No hours anywhere?** Colvy can't tell you're closed, so calls are handled as if you're open. "Only when you're closed" and the after-hours menu need your hours first.

## Rosters and on-call

If the on-call person changes, change the forwarding number in Settings, then Calls & SMS, when the roster does. Or ring all of the on-call team at once: the first to answer and press 1 takes the call, and the other phones stop ringing.

## Test it

After you set it up, ring your business number from someone else's phone outside your hours. Try each menu option, and try not answering, to hear what a caller hears.

[Get a business number](/business-phone-number-australia) and set up your after-hours calls in a few minutes.`,
  },
  {
    slug: 'forward-calls-to-multiple-phones',
    cover: '/phones/simultaneous-ring.jpg',
    title: 'How to forward calls to more than one phone: ring at once, or in order',
    excerpt: 'One business number, several people who can answer. How to ring everyone at once, ring people in order (a “hunt group”), or both, with set-ups for a two-person business, a shop and a busy front desk.',
    seoDescription: 'How to forward one business number to several phones: ring everyone at once, ring in order (a hunt group), or both, with example set-ups.',
    category: 'How-to', accent: GREEN, icon: 'phone',
    date: '2026-12-01T20:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Ring everyone at once when anyone can help; whoever answers first takes the call.',
      'Ring in order when one person should get the first chance, like the front desk.',
      'Combine them: a few people in order, then everyone, then a mobile.',
      'Keep the total ringing short. Most callers won’t wait much more than a minute.',
    ],
    content: `Call diversion sends a call to **one** other phone. Once two or three people can answer, you want the business number to ring more than one. There are two ways to do it, and most businesses end up using a mix.

## Ring everyone at once

Every phone rings together, and **whoever answers first takes the call**. The other phones stop ringing. It's also called **simultaneous ring** or a **ring group**.

**Good for:** small teams where anyone can help, and getting calls answered fast.

In Colvy you can do this two ways:

- **Ring your team in Colvy.** Everyone available rings at once in their browser and the Colvy app. This is the default. See [simultaneous ring](/phones/simultaneous-ring).
- **Forward to several outside phones at once.** Forward to a mobile, and add **up to four more** Australian mobiles or landlines that ring at the same time. With press 1 to accept, the call goes to the first person to answer **and press 1**, so a phone's voicemail can't win the race.

## Ring in order

One person rings first. If they don't answer, the next person rings, and so on. It's also called **sequential ring**, a **hunt group** or **cascade ring**.

**Good for:** when one person should normally answer (the front desk, the owner), with back-up.

In Colvy, **Ring in order** takes up to **eight people**, each ringing for 5 to 60 seconds (15 by default). Anyone offline or already on a call is skipped, so callers don't wait on a phone that can't answer. Then you choose what happens if nobody has picked up:

- **ring everyone at once**, for one last chance
- **then forward to an outside number**, like the owner's mobile
- then the usual: business voicemail, a missed-call text or the AI receptionist

See [cascade ring](/phones/cascade-ring).

## Example set-ups

### A two-person business

Both owners are out most of the day. **Forward to a mobile** (one owner's), and add the other owner's mobile to ring at the same time. Whoever is free presses 1 and takes it. Missed calls go to the business voicemail, which both can read in the app.

### A shop

The counter answers in the browser; the owner's mobile is the back-up. **Ring in order:** the counter for 20 seconds, then **forward** to the owner's mobile for 20 seconds, then voicemail.

### A busy front desk

Two receptionists and a practice manager. **Ring in order:** reception 1, then reception 2, 15 seconds each, then **everyone at once** for 20 seconds. Because people on a call are skipped, a second caller goes straight to whoever is free.

### Different calls, different people

If calls are about different things, a [phone menu](/phones/ivr) can send each kind to the right people: "For bookings, press 1; for accounts, press 2." Each option can ring one person, several in order, everyone, or a mobile. Our guide to [auto attendants and IVRs](/blog/auto-attendant-vs-ivr) explains more.

## How long should it ring?

Less than you think. Most callers give up after a minute or so of ringing. Colvy keeps a set-up's total ringing under four minutes, but aim for well under one or two. If nobody's picked up by then, a business voicemail or a text back serves the caller better than more ringing.

## What it costs

On Colvy's Business number plan (**A$35 a month, all in**), you can have up to 3 team members ringing in Colvy, and forward to outside phones with 100 call minutes a month, then 20c a minute. For bigger teams, the Inbox plan has calls, texts, chat and email for everyone in one shared inbox.

[Choose your business number](/business-phone-number-australia), or read our [call forwarding guide](/blog/call-forwarding-small-business-australia).`,
  },
  {
    slug: 'call-forwarding-caller-id',
    cover: '/phones/browser-dialer.jpg',
    title: 'Call forwarding and caller ID: whose number shows when a call is forwarded?',
    excerpt: 'When a business call is forwarded to your mobile, should your phone show the caller’s number or the business number? What each choice means, why some callers always show as your business number, and how to call back without giving away your personal number.',
    seoDescription: 'Whose number shows when a business call is forwarded to your mobile? The caller’s or your business number, what each means, and how to call back safely.',
    category: 'Guide', accent: CORAL, icon: 'phone',
    date: '2026-12-01T21:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '5 min read', author: 'The Colvy Team',
    takeaways: [
      'Showing your business number tells you it’s a work call before you answer.',
      'Showing the caller’s number lets you recognise regulars, but looks like any other call.',
      'Private and overseas callers can’t be passed through, so they show as your business number.',
      'Call back from the business app, not your mobile’s dialler, or customers get your personal number.',
    ],
    content: `When a call to your business number is forwarded to your mobile, your phone has to show *some* number. There are two choices, and each changes how you answer.

## Choice 1: show your business number

Your mobile shows the **business number** for every forwarded call. This is Colvy's default.

- **You know it's work before you answer.** Save the business number in your contacts as something like "Work call", and your phone will say so when it rings.
- **Press 1 to accept tells you who it is.** When you answer, you hear "Call for [your business] from [the caller]. Press 1 to take the call." If the caller is a customer in Colvy, you hear their name; otherwise, their number. If they've hidden it, you hear "a private number".
- **Silence Unknown Callers can't catch it.** iPhones (and many Android phones) can send calls from numbers that aren't in your contacts straight to voicemail. With the business number saved as a contact, forwarded calls ring through.

## Choice 2: show the caller's number

Your mobile shows the **caller's own number**, as if they'd rung you directly.

- **You recognise regulars**, if their number is in your contacts.
- **It looks like any other call.** Without press 1 to accept, you can't tell a business call from a personal one before you answer.

Two limits apply:

- **Only Australian numbers can be passed through.** Callers with a hidden (private) number, or calling from overseas, show as your business number instead.
- **Some networks may not show it.** The caller's number is passed on, but not every network displays it.

## The trap: calling back

If your mobile shows the caller's number and you call them back from your mobile's own dialler, **they see your personal number**. That's the number you set up a business line to keep private.

Call back from the **Colvy app** on your phone or computer instead, or from a missed call in the app. The customer sees your business number, and the call is listed with the rest of their history.

## What about call diversion?

With a carrier's [call diversion](/blog/call-diversion-australia) on your personal mobile, the phone you divert to usually shows the caller's number. There's no business number to show, because the calls are to your personal number in the first place.

## Which should you choose?

| | Business number | Caller's number |
|---|---|---|
| **Know it's work before answering** | Yes | Not without press 1 |
| **Recognise a regular from your contacts** | No, but press 1 says their name if they're a customer | Yes |
| **Private and overseas callers** | Business number | Business number |
| **Gets past Silence Unknown Callers** | Yes, once saved as a contact | Only callers in your contacts |

For most businesses, **show the business number and keep press 1 to accept on**: you know it's a work call, and you still hear who's calling before you take it.

In Colvy you'll find the setting with your forwarding number, in Settings, then Calls & SMS. More on the other settings in our [call forwarding guide](/blog/call-forwarding-small-business-australia).

[Get a business number](/business-phone-number-australia) that rings your mobile, for A$35 a month, all in.`,
  },
  {
    slug: 'call-forwarding-not-working',
    cover: '/phones/command-centre.jpg',
    title: 'Call forwarding not working? 10 common causes and how to fix them',
    excerpt: 'Calls going to the wrong voicemail, not ringing at all, or ringing at the wrong times. Ten common reasons business call forwarding doesn’t work the way you expect, and the fix for each.',
    seoDescription: 'Business call forwarding not working? Ten common causes, from voicemail and Silence Unknown Callers to opening hours, and how to fix each one.',
    category: 'How-to', accent: BLUE, icon: 'phone',
    date: '2026-12-01T21:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Always test from someone else’s phone, not the one calls forward to.',
      'If calls end up in your personal voicemail, turn on press 1 to accept.',
      'Save your business number as a contact so Silence Unknown Callers lets it through.',
      '“Only when you’re closed” needs your opening hours, holiday hours included.',
    ],
    content: `You've set your business number to forward to your mobile, and something's not right: it doesn't ring, it rings at the wrong times, or the calls vanish into your voicemail. Here are the usual causes, roughly in the order we'd check them.

## 1. You're testing from the phone it forwards to

Ring your business number from your own mobile, and it forwards the call... to your own mobile, which is busy making the call. It can't ring.

**Fix:** test from someone else's phone, or a landline.

## 2. Calls go to your personal voicemail

If you don't answer quickly, your mobile's own voicemail picks up. The caller leaves a message in your personal voicemail, and as far as the phone system knows, the call was answered.

**Fix:** turn on **press 1 to accept** (it's on by default in Colvy). Whoever answers has to press 1 to take the call. A voicemail can't, so the call comes back and goes to your business voicemail instead.

## 3. Your phone silences the call

Settings like **Silence Unknown Callers** on an iPhone, call screening on Android, Focus or Do Not Disturb send calls from numbers that aren't in your contacts straight to voicemail, without ringing.

**Fix:** save your business number as a contact (forwarded calls show it by default), or allow it through your Focus settings. Read more in [call forwarding and caller ID](/blog/call-forwarding-caller-id).

## 4. It doesn't ring for long enough

If the forwarded call rings for only a few seconds, it's gone before you've found your phone.

**Fix:** in Colvy you can set it from 5 to 60 seconds; 25 is the default. Somewhere between 20 and 30 works for most people.

## 5. "Only when you're closed" never forwards

Colvy goes by your opening hours, from your **Google Business Profile** (holiday and special hours included) or the hours saved in Colvy. With no hours anywhere, it can't tell you're closed, so calls are handled as if you're open.

**Fix:** add your hours to Google Business Profile and connect it, or save them in Colvy.

## 6. It forwards at the wrong times

Usually the hours are out of date: a public holiday that isn't on Google, or summer hours that ended.

**Fix:** update your holiday and special hours on Google Business Profile. They change what customers see in search too.

## 7. The number can't be forwarded to

Colvy forwards to **Australian mobiles and landlines**. An overseas number, or one with a digit missing, won't work.

**Fix:** check the number in Settings, then Calls & SMS, and make a test call.

## 8. You're on another call

If you're already on the phone, the forwarded call may not get through, depending on your mobile's call waiting setting.

**Fix:** turn call waiting on, or forward to more than one phone so someone else can answer. You can ring **up to five phones at once**; see [how to forward calls to more than one phone](/blog/forward-calls-to-multiple-phones).

## 9. Something else answers first

If the **AI receptionist** is set to answer every call, it answers before forwarding gets a turn. If it's set to answer after hours, it answers first when you're closed.

**Fix:** check the AI receptionist's setting, alongside call routing in Settings, then Calls & SMS.

## 10. Your mobile is diverting calls somewhere else

A carrier divert left on your mobile (to a colleague, an old office or a voicemail service) can send the forwarded call on again.

**Fix:** dial \`*#21#\` to see whether every call is diverted, or \`##002#\` to clear all diversions (then set your voicemail up again). Our [call diversion guide](/blog/call-diversion-australia) explains the codes.

## A five-minute test

1. Ask someone to ring your business number during your hours. Does the right phone ring?
2. Answer and press 1. Can you both hear each other?
3. Ring again and don't answer. Does the caller hear your business voicemail?
4. Ring outside your hours. Does it forward, or go to the after-hours menu?
5. Check the Colvy app. Is every call listed?

Still stuck? Message us from the Colvy app and we'll look at the call with you.

[Get a business number](/business-phone-number-australia) with forwarding, press 1 to accept and business voicemail, for A$35 a month, all in.`,
  },
]
