import type { BlogPost } from '@/lib/blog'

// SMS articles, part two (December 2026): the character limit, what business
// SMS costs, two-way texting, appointment reminders, customer service
// templates and texting from a computer. Colvy facts as they are today:
// segments (lib/sms-segments: 160/153 GSM-7, 70/67 Unicode, ^{}\[~]|€ count
// twice, 1,600 characters at most); prices (lib/sms-pricing DEFAULT_PRICING,
// GST inclusive: A$0.15 a part, A$0.13 from 500 parts in one send, A$0.115
// from 2,000, A$0.105 from 5,000, the tier earned by the whole send and the
// included texts used first: lib/sms-credits-core quoteParts); top-ups
// (A$50/100/250/500 packs, A$20 to A$5,000 custom, auto top-up below A$10 by
// A$50 by default); the campaign checks (lib/sms-checks); booking texts
// (lib/booking, lib/booking-sweep: confirmation, 24-hour and 2-hour
// reminders, reply C or R, review request, rebook nudge, no-show when marked);
// opt-outs (lib/inbound-sms: a STOP gets no reply). Only 04 numbers text. No
// third-party prices, statistics, quotes or customer names; example numbers in
// ACMA's ranges for fiction.

const CORAL = '#ff6a4d', BLUE = '#2b59ff', GREEN = '#00a876', PURPLE = '#7c5cff', TEAL = '#0d9488'

export const SMS_POSTS_2: BlogPost[] = [
  {
    slug: 'sms-character-limit',
    cover: '/photos/broadcasts.jpg',
    title: 'SMS character limit: why 160 characters, and how one emoji turns a text into three',
    excerpt: 'One text holds 160 characters, until it doesn’t. How SMS length really works, why emoji and curly quotes cut a text to 70 characters, which symbols count twice, and how to keep every message to one part.',
    seoDescription: 'The SMS character limit explained: 160 characters, 153 per part when split, 70 with emoji or curly quotes, the symbols that count twice, and how to stay in one.',
    category: 'Guide', accent: CORAL, icon: 'chat',
    date: '2026-12-01T11:00:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'One text holds 160 plain characters. Longer texts are split into parts of 153, and each part is charged as a text.',
      'One emoji, curly quote or long dash switches the whole text to Unicode: 70 characters, or 67 per part.',
      'A few symbols, like € [ ] { } ~ ^ | and \\, count as two characters.',
      'Write in plain text, check the part count before you send, and watch text pasted from Word or Google Docs.',
    ],
    content: `Your phone shows a long text as one message, so it's easy to think length doesn't matter. To the carrier, it does: long texts travel as several **parts**, and every part is charged as a text. A campaign you expected to cost one text per customer can quietly cost three.

## The short version

| | One part | Each part, once it's split |
|---|---|---|
| **Plain text (GSM-7)** | 160 characters | 153 characters |
| **Unicode (emoji, curly quotes and more)** | 70 characters | 67 characters |

## Plain text: 160 characters

Ordinary letters, numbers and common punctuation use a character set called **GSM-7**. One text holds **160** of them.

Go over and the text is split into parts of **153** characters each (the missing seven carry the instructions for joining the parts back together on the phone):

- 160 characters: **1 part**
- 161 characters: **2 parts**
- 306 characters: **2 parts**
- 307 characters: **3 parts**

## The symbols that count twice

A handful of characters are in GSM-7 but take two spaces each: **€ [ ] { } ~ ^ |** and **\\**. A text of 155 plain characters and three euro signs is 161 characters as far as the carrier's concerned: two parts.

## Unicode: 70 characters

If even **one** character isn't in GSM-7, the whole text is sent as **Unicode**, and the limits drop to **70** characters for one part and **67** per part after that. The usual culprits:

- **emoji** (and most count as two characters on their own)
- **curly quotes and apostrophes**: ‘ ’ “ ”
- **long dashes and ellipses**: – — …
- letters and symbols from other alphabets

So a 150-character text is one part. Add a single 😊 at the end, and it's **three**.

## Where curly quotes come from

You rarely type a curly quote on purpose. They arrive when you:

- write the text in **Word, Google Docs or Notes** and paste it in
- type on a phone that turns ' into ’ automatically
- copy a sentence from your website

They look almost identical to straight quotes, which is why they're easy to miss. Swap ’ for ', “ ” for ", and – for -, and the text goes back to 160 characters a part.

## Does a long text still arrive as one message?

Usually, yes. Modern phones join the parts back together, so the customer sees one message. Long texts aren't a problem for the reader. They just cost more, because each part counts as a text, and that includes the texts in a monthly allowance.

## How to keep texts to one part

- **Lead with the point.** "Your order's ready for pickup" before the pleasantries.
- **Use plain characters.** No emoji, curly quotes or long dashes in bulk texts.
- **Allow for merge tags.** "Hi {{first_name}}" is longer for Alexandra than for Jo. Test with a long name.
- **Shorten links.** A tracked short link is much shorter than a full web address.
- **Cut, don't split.** A two-part text is twice the cost for the same customer.

## How Colvy helps

When you write a campaign in Colvy, the checks beside the message show:

- how many **parts** each text will be, with sample values in the merge tags
- when it's **Unicode**, which characters caused it, and, for curly quotes and dashes, that straight ones will fit more in
- the **cost** before you send

One text sent from Colvy can carry up to 1,600 characters, around ten parts, for the times a long message is worth it. For texts that fit, see our [SMS marketing examples](/blog/sms-marketing-examples-australia): every one fits in a single part.

[Text customers from your business number](/channels/sms), or read [what business SMS costs](/blog/business-sms-cost-australia).`,
  },
  {
    slug: 'business-sms-cost-australia',
    cover: '/photos/payments.jpg',
    title: 'How much does business SMS cost in Australia?',
    excerpt: 'Per-text prices, parts, included texts, volume rates and top-ups: what goes into the cost of business texting, what Colvy charges, and four worked examples, from everyday replies to a campaign to thousands of customers.',
    seoDescription: 'What business SMS costs in Australia: per-text prices, parts, included texts, volume rates and top-ups, with what Colvy charges and worked examples.',
    category: 'Buyer’s guide', accent: GREEN, icon: 'chat',
    date: '2026-12-01T11:10:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'You pay per part, not per message: a long or emoji-filled text can cost two or three.',
      'Check what’s included each month, the price after that, and whether bigger sends get a lower rate.',
      'Prepaid credit with a stop when it runs out means no surprise bill.',
      'On Colvy’s Inbox plan, 3,000 texts a month are included; after that, from A$0.15 a text, down to A$0.105 in volume.',
    ],
    content: `Business texting is cheap per message, but the price on a website is only part of the story. Here's what makes up the cost, what Colvy charges, and what real sends come to.

## What you're paying for

**1. A number that can text.** In Australia only **04 mobile numbers** send and receive texts. Landline and 1800 numbers can't.

**2. Each part of each text.** Carriers charge per **part**. A plain text holds 160 characters; longer ones are split into parts of 153, and one emoji or curly quote drops a part to 70 characters. Our guide to the [SMS character limit](/blog/sms-character-limit) explains.

**3. What's included.** Many plans include a number of texts each month. Check whether "a text" means a part or a whole message.

**4. The rate after that,** and whether larger sends get a lower one.

**5. How you pay.** Prepaid credit that stops when it runs out, or a bill at the end of the month for whatever was sent.

**6. Texts overseas.** International texts are usually priced separately.

## What it costs with Colvy

Texting is part of Colvy's **Inbox plan** (A$179 a month, or A$149 a month billed yearly), and the Everything plan.

- **3,000 texts a month are included.** Each part counts as one text.
- **After that, prepaid SMS credit.** Prices include GST:

| Parts in one send | Price per part |
|---|---|
| 1 to 499 | A$0.15 |
| 500 or more | A$0.13 |
| 2,000 or more | A$0.115 |
| 5,000 or more | A$0.105 |

The rate is set by the **whole send**: a campaign of 2,500 parts gets the 2,000+ rate on every part that isn't covered by your included texts.

- **Topping up:** packs of A$50, A$100, A$250 or A$500 by card, or any amount from A$20 to A$5,000.
- **Auto top-up** (optional): add credit when your balance drops below a set amount. By default, A$50 when it falls below A$10.
- **No surprise bill.** When credit runs out, texts stop until you top up.
- **Campaigns show the cost first.** Colvy works out the parts and the price before you send, holds that much credit, and gives back whatever isn't used (for example, if some customers opted out before it sent).
- **International** texts are priced separately.
- You'll also need an **04 number**: A$15 a month.

## Four worked examples

**Everyday replies, within the allowance**
A shop sends about 1,200 one-part texts a month: replies, order updates and missed-call texts.
→ **Included.** No extra cost.

**A campaign after the allowance is used**
800 customers, one-part text, with no included texts left this month.
→ 800 parts at the 500+ rate, A$0.13: **A$104**.

**A two-part campaign, partly covered**
1,500 customers, a two-part text, with 1,000 included texts left.
→ 3,000 parts: 1,000 included, 2,000 charged at the 2,000+ rate, A$0.115: **A$230**.

**The same campaign, cut to one part**
1,500 customers, one-part text, 1,000 included texts left.
→ 1,500 parts: 1,000 included, 500 charged at A$0.13: **A$65**.

The last two are the same customers and the same offer. Cutting the text to one part saves A$165.

## How to keep the cost down

- **Keep texts to one part.** Plain characters, the point first, a short link.
- **Send to people who want it.** A smaller, interested list beats texting everyone. Our [SMS marketing playbook](/blog/sms-marketing-small-business-australia) covers who to send to.
- **Honour opt-outs.** Colvy leaves out anyone who replied STOP; it's the law, and texting them costs money for nothing.
- **Use the allowance for conversations.** Replies and updates customers asked for are where texting earns its keep.

[See plans and pricing](/pricing), or [text customers from your business number](/blog/text-customers-from-business-number-australia).`,
  },
  {
    slug: 'two-way-sms-business',
    cover: '/photos/inbox.jpg',
    title: 'Two-way SMS for business: text customers and see every reply in one inbox',
    excerpt: 'Sending a text is easy. Seeing the reply, knowing who answered it, and finding the conversation next month is where business texting gets hard. What two-way SMS is, why a shared inbox beats a work phone, and how it works in Colvy.',
    seoDescription: 'Two-way SMS for business: text customers from your number, see every reply in a shared inbox with their history, and answer as a team.',
    category: 'Guide', accent: BLUE, icon: 'chat',
    date: '2026-12-01T11:20:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Two-way SMS means customers can reply to your business texts, and you see and answer the replies.',
      'Texts from a name instead of a number usually can’t be replied to; an 04 business number can.',
      'In a shared inbox, every reply sits with the customer’s calls, emails and chats, and anyone on the team can answer.',
      'Automatic replies can answer common questions, and a STOP is always honoured.',
    ],
    content: `A lot of business texting only goes one way. An appointment reminder from a name, a delivery update you can't reply to, a marketing text from a short code. Customers want to answer ("can I come at 3 instead?", "is it the blue one?") and find they can't.

**Two-way SMS** means they can. You text from a number, they reply to it, and the reply comes back to you.

## One-way vs two-way

| | One-way | Two-way |
|---|---|---|
| **Sent from** | Often a name, like "Colvy" | A number, like 0491 570 156 |
| **Customers can reply** | Usually not | Yes |
| **Good for** | Notifications nobody needs to answer | Conversations, questions, bookings, quotes |

(0491 570 156 is a number set aside for examples.)

## Why not just use a work phone?

A spare mobile in the drawer does two-way texting. It also means:

- **One person has the conversations.** When they're away, so are the replies.
- **Nothing is with the customer's history.** The text thread lives on the phone, the email in someone's inbox, the call in a notebook.
- **No record when people leave.** The phone goes with them, or gets wiped.
- **Typing on a phone all day.** Fine for a quick reply, slow for twenty.

## Two-way SMS in a shared inbox

In Colvy, texts go from your business's **04 number** and every reply lands in a **shared inbox**:

- **One thread per customer**, with their texts, calls, voicemails, emails, chats and Facebook messages together.
- **Anyone on the team can answer**, from a browser at the counter or the Colvy app on their phone. The customer always sees the business number.
- **Assign** a conversation to someone, and leave **internal notes** the customer doesn't see.
- **Matched to the customer**: their orders, bookings and past conversations are beside the thread.
- **Missed calls start a conversation.** A [missed-call text](/blog/missed-call-text-back) goes out from the same number, and the reply comes into the same thread.

## Automatic replies

Some questions arrive by text every day: "Where are you?", "What time do you close?", "Do you deliver?" With **Automatic replies**, you set a reply for a common question, and Colvy sends it when a customer's text matches, before anyone on the team has to. It checks that the customer is actually asking that question first, so a text that only mentions "location" in passing doesn't get your address back.

## Opt-outs

If a customer texts **STOP**, Colvy doesn't send them anything back, and they're left out of your campaigns from then on. More in our guide to [SMS consent](/blog/sms-marketing-consent-australia).

## What you need

- An **04 mobile number**. Only mobile numbers can text in Australia. New mobile numbers need an ID check, which can take a day or two; you can also [move an existing mobile number](/blog/port-business-phone-number-australia).
- The **Inbox plan**: A$179 a month (A$149 billed yearly), with **3,000 texts a month** included and the number A$15 a month.

[Text customers from your business number](/blog/text-customers-from-business-number-australia), or see [SMS in Colvy](/channels/sms).`,
  },
  {
    slug: 'sms-appointment-reminders',
    cover: '/photos/calendar.jpg',
    title: 'SMS appointment reminders: what to send, when, and what to do with the replies',
    excerpt: 'A reminder text is the simplest way to cut no-shows. When to send them, what a good one says, letting customers confirm or reschedule by reply, what to send after a missed appointment, and how it all works in Colvy Bookings.',
    seoDescription: 'SMS appointment reminders for small businesses: when to send them, what to say, confirming by reply, after a no-show, and templates you can copy.',
    category: 'Playbooks', accent: TEAL, icon: 'calendar',
    date: '2026-12-01T11:30:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Send a reminder the day before, and a short one a couple of hours before.',
      'Say what, when and where, and make changing the time easy: a rescheduled booking beats a no-show.',
      'Let customers reply to confirm or reschedule, so the reminder does the work.',
      'After a missed appointment, a friendly “book another time?” brings many people back.',
    ],
    content: `Most no-shows aren't rude. People forget, get the day wrong, or can't make it and don't want the awkward call. A text at the right time fixes most of that, and gives the people who can't make it an easy way to say so.

## When to send

- **When they book:** a confirmation with the date, time and place, and a link to change it.
- **The day before:** the main reminder. Enough notice to rearrange their day, or yours.
- **A couple of hours before:** a short nudge, for the people who confirmed yesterday and forgot today.

More than that starts to feel like nagging.

## What a good reminder says

1. **Who it's from.** Your business name.
2. **What and when.** The service, the day and the time. "Tomorrow at 10:30am" beats a date they have to work out.
3. **Where**, if it's not obvious (or if you have more than one location).
4. **How to change it.** A link, or "reply R". Make rescheduling easier than not turning up.

Keep it to one text: under 160 plain characters, before the link.

## Templates you can copy

**Confirmation**

> Hi Sam, you're booked for a haircut at Bloom Hair on Sat 14 Dec at 10:30am. To change it, use this link: [link]

**The day before**

> Reminder: your haircut at Bloom Hair is tomorrow at 10:30am. Reply C to confirm or R to reschedule.

**Two hours before**

> See you at 10:30am for your haircut at Bloom Hair, 12 Example St.

**After a no-show**

> Hi Sam, we missed you at Bloom Hair today. Want to pick another time? [link]

**Time for the next one**

> Hi Sam, it's been six weeks since your haircut at Bloom Hair. Ready for the next one? Book a time: [link]

(Bloom Hair and Sam are made up.)

## Let replies do the work

A reminder that says "reply C to confirm or R to reschedule" turns the replies into actions:

- **C** marks the booking as confirmed, so you know who's coming.
- **R** sends the customer a link to choose another time.

Anything else they write ("running 10 minutes late!") is a normal message for your team to answer.

## How it works in Colvy Bookings

[Colvy Bookings](/product/booking) sends these for you, by text and email:

- **When they book:** a confirmation with a link to manage or reschedule.
- **24 hours before:** a reminder by text and email, asking them to reply **C** to confirm or **R** to reschedule.
- **2 hours before:** a short reminder by text.
- **Replies:** C confirms and R sends the reschedule link, for customers with a reminded booking in the next few days. Other replies land in your inbox.
- **No-shows:** when you mark a booking as a no-show, you can send a "sorry we missed you, book another time?" text.
- **After the visit:** a review request, if you use them, and a "time for the next one?" nudge for services you set it on, unless they've already booked again.

You can turn each reminder off in Booking settings. Texts count towards your monthly texts (3,000 are included on the Inbox plan). See Colvy for [bookings](/solutions/bookings).

For the calls you miss while you're with a client, see [AI receptionist for salons, studios and clinics](/blog/ai-receptionist-for-appointments).`,
  },
  {
    slug: 'customer-service-text-templates',
    cover: '/photos/notes.jpg',
    title: 'Text message templates for customer service: 20 replies you can copy',
    excerpt: 'Twenty short texts for the messages small businesses send every week: replying to an enquiry, sending a quote, running late, job done, a payment reminder, asking for a review and more. Each fits in one text.',
    seoDescription: '20 customer service text message templates for small businesses: enquiries, quotes, running late, job done, payment reminders and reviews.',
    category: 'Templates', accent: PURPLE, icon: 'chat',
    date: '2026-12-01T11:40:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '6 min read', author: 'The Colvy Team',
    takeaways: [
      'Say who you are, get to the point, and say what happens next.',
      'Keep each text under 160 plain characters, so it’s one text, not two.',
      'Use straight quotes and no emoji in templates: they cut a text to 70 characters.',
      'These are service texts customers expect. Marketing texts need consent and an opt-out.',
    ],
    content: `Most business texting isn't marketing. It's the everyday stuff: "got your message", "here's the quote", "running ten minutes late". These twenty templates cover the messages small businesses send every week. Replace the parts in [square brackets].

Every one fits in **one text** (under 160 plain characters, before the link), with straight quotes and no emoji. Our guide to the [SMS character limit](/blog/sms-character-limit) explains why that matters.

## Enquiries

**1. First reply**

> Hi [Name], thanks for getting in touch with [Business]. We'll get back to you today with an answer.

**2. Need more details**

> Hi [Name], it's [Business]. To help with this, could you send a photo and tell us your suburb?

**3. After a missed call**

> Hi, it's [Business]. Sorry we missed your call. How can we help? Reply here or we'll call you back soon.

## Quotes and bookings

**4. Quote sent**

> Hi [Name], your quote from [Business] is in your email. Any questions, just reply to this text.

**5. Quote follow-up**

> Hi [Name], it's [Business]. Just checking you got our quote. Happy to answer any questions.

**6. Booking confirmed**

> Hi [Name], you're booked with [Business] for [day] at [time]. Reply here if anything changes.

**7. Rescheduling**

> Hi [Name], it's [Business]. Sorry, we need to move your [day] booking. Does [new day] at [time] suit?

## On the day

**8. On the way**

> Hi [Name], it's [Business]. We're on our way and should be with you by [time].

**9. Running late**

> Hi [Name], sorry, we're running about [minutes] minutes late. We'll be there by [time].

**10. Can't find the address**

> Hi [Name], it's [Business]. We're outside but can't find the entrance. Could you give us a call?

**11. Job done**

> Hi [Name], all done at your place. Thanks for having us. Any questions, just reply here.

## Orders

**12. Order ready**

> Hi [Name], your order from [Business] is ready to collect. We're open until [time] today.

**13. Order sent**

> Hi [Name], your [Business] order is on its way. Tracking: [link]

**14. Delay**

> Hi [Name], sorry, your [Business] order is delayed. It should ship by [day]. We'll text you when it's on its way.

**15. Out of stock**

> Hi [Name], it's [Business]. The [item] is out of stock until [day]. Would you like us to hold one for you?

## Payments

**16. Invoice sent**

> Hi [Name], your invoice from [Business] is in your email. You can pay online here: [link]

**17. Friendly reminder**

> Hi [Name], a quick reminder that your invoice from [Business] was due on [date]. Pay here: [link]

**18. Payment received**

> Hi [Name], thanks, we've received your payment. [Business]

## After the job

**19. Review request**

> Hi [Name], thanks for choosing [Business]. If you were happy with us, a quick Google review would mean a lot: [link]

**20. Checking in**

> Hi [Name], it's [Business]. Just checking everything's still working well. Let us know if you need anything.

## A few rules of thumb

- **Say who you are.** Customers might not have your number saved.
- **One message, one point.** Two topics means two texts and a confused customer.
- **Say what happens next.** "We'll call you back today" beats "noted".
- **Reply from the business number.** Customers should never get your personal mobile.
- **Service texts, not marketing.** These are texts customers expect. Promotions need consent and a way to opt out; see our guide to [SMS consent](/blog/sms-marketing-consent-australia).

More on asking for reviews in [how to get more Google reviews](/blog/how-to-get-more-google-reviews). For promotional texts, see our [SMS marketing examples](/blog/sms-marketing-examples-australia).

[Text customers from your business number](/blog/text-customers-from-business-number-australia) with Colvy.`,
  },
  {
    slug: 'send-text-messages-from-computer',
    cover: '/photos/crm.jpg',
    title: 'How to send text messages from your computer with your business number',
    excerpt: 'Typing customer replies on a phone all day is slow. Three ways to text from a computer, what each sends from, and how to send and receive texts with your business number in a browser, with the whole team.',
    seoDescription: 'How to send texts from your computer: phone-linked apps that use your own mobile, or a browser inbox that texts from your business number.',
    category: 'How-to', accent: CORAL, icon: 'chat',
    date: '2026-12-01T11:50:00+11:00', dateLabel: 'Dec 1, 2026', readTime: '5 min read', author: 'The Colvy Team',
    takeaways: [
      'Phone-linked apps text from your computer, but through your own phone and your own number.',
      'A business texting inbox in a browser sends from the business’s number, and the whole team can use it.',
      'In Australia only 04 mobile numbers can send and receive texts.',
      'Pick the one that keeps your personal number private and the conversations with the customer’s history.',
    ],
    content: `A keyboard is faster than a thumb. If you text customers all day, or want to reply from the desk without picking up your phone, you can text from your computer. The question is **which number** the texts come from.

## Option 1: link your phone to your computer

Your computer can send texts through your own phone:

- **iPhone and Mac:** Messages on the Mac can send and receive texts through the iPhone (Text Message Forwarding, in the iPhone's Messages settings).
- **Android and Windows:** Microsoft's Phone Link app, or Google Messages for web, sends texts through the phone.

**Good:** free, and it uses the phone you already have.

**But:**

- The texts come from **your own number**, so customers get your personal mobile.
- Your phone has to be nearby and connected.
- It's **one person's** conversations. Nobody else can pick them up.
- Business texts and personal texts are mixed together.

## Option 2: a business texting inbox in your browser

A service like Colvy gives your business its own **04 number** and an inbox you open in a browser. You type at your desk; the customer gets a text from the business number; their reply comes back to the same inbox.

- **The business number, always.** Your personal mobile stays private.
- **The whole team.** Anyone can answer from their computer, or from the Colvy app on their phone, and you can assign conversations.
- **With the customer's history.** Their texts sit with their calls, emails and chats.
- **No phone needed.** Close the laptop and the conversation is still there tomorrow, on any device.

## Option 3: bulk SMS websites

Some websites send texts to a list, from a name or a shared number. They're built for one-way notifications and campaigns, and replies can be hard or impossible to see. Fine for a "we're closed Monday" blast; not for conversations. Our guide to [two-way SMS](/blog/two-way-sms-business) explains the difference.

## How to text from your computer with Colvy

1. **Get an 04 number.** Only mobile numbers can text in Australia. A new mobile number needs an ID check, which can take a day or two. Or [move your existing number](/blog/port-business-phone-number-australia) to Colvy.
2. **Open the inbox** at your desk, in any browser.
3. **Start a text** to a customer, or reply to theirs. Their replies arrive in the same thread.
4. **Bring the team in**, so whoever's free can answer.

Texts are part of the **Inbox plan**: A$179 a month (A$149 billed yearly), with **3,000 texts a month** included, and the number A$15 a month.

## Which should you choose?

- **Just you, and you don't mind customers having your mobile:** link your phone.
- **A business number, a team, or both:** a business texting inbox.

[Text customers from your business number](/blog/text-customers-from-business-number-australia), or see [SMS in Colvy](/channels/sms).`,
  },
]
