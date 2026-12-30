// Starting points for an agreement. General on purpose: every business sees the
// same ones, so nothing here is about one trade or one business's own work.
// A business keeps its own wording as a template. Written in the light
// formatting lib/safe-html textToHtml reads. [Blanks] are filled in on the page.

export type Starter = { key: string; name: string; about: string; title: string; body: string; checks: string[]; adminsOnly?: boolean }

export const STARTERS: Starter[] = [
  {
    key: 'onsite', name: 'Work at a customer’s property',
    about: 'Access, building approval, hidden problems, damage, and extra costs later.',
    title: 'Agreement for work at [Property address]',
    body: `This agreement is between [Business name] (ABN [Business ABN]) ("we", "us") and [Customer name] ("you"). It covers the work described below.

## 1. The work
[What we will do]

Address: [Property address]
Price: [Price]

## 2. Your approvals
You confirm that you own the property, or have the owner's permission for this work. Any approval needed from a landlord, building manager, owners corporation or council is yours to get before we start.

## 3. Access
You will make sure we can reach the work area safely, including parking, lifts, stairs and doorways. If we can't get in, or the access is different from what you told us, extra time may be charged. We will tell you the cost first.

## 4. The building
You are responsible for the building being suitable for the work, including floors, walls, power and water. If you are not sure, please get advice from a qualified person, such as a structural engineer, before we start.

## 5. Problems nobody could see
Sometimes a problem only shows up once work has started. If that happens we will stop, explain it, and agree any extra cost with you before going on.

## 6. Damage
We will take reasonable care. To the extent the law allows, we are not responsible for damage caused by existing faults in the building, by information that was wrong or left out, or by events outside our control.

## 7. Changes and removal later
Moving, changing or removing the work later is not included in the price. We can quote for it when you need it.

## 8. Your rights
Nothing in this agreement takes away any right you have under the Australian Consumer Law or any other law that can't be excluded.`,
    checks: [
      'I have the approvals needed for this work at the property.',
      'I understand that moving or removing the work later costs extra.',
    ],
  },
  {
    key: 'service', name: 'Service agreement',
    about: 'What you’ll do, what it costs, and how either side can end it.',
    title: 'Service agreement with [Business name]',
    body: `This agreement is between [Business name] (ABN [Business ABN]) ("we", "us") and [Customer name] ("you").

## 1. What we will do
[Services]

## 2. When
We will start on [Start date]. [How long it runs for]

## 3. Price and payment
The price is [Price]. Payment is due [When payment is due].

## 4. What we need from you
You will give us the information, access and decisions we need in reasonable time. Delays on your side may move the dates.

## 5. Changes
If you want something different from what is written here, we will agree the change and any cost in writing first.

## 6. Cancelling
Either of us can end this agreement with [Notice period] notice in writing. You pay for the work done up to that day.

## 7. Your rights
Nothing in this agreement takes away any right you have under the Australian Consumer Law or any other law that can't be excluded.`,
    checks: [],
  },
  {
    key: 'waiver', name: 'Risk acknowledgement and waiver',
    about: 'For activities, classes and events that carry some risk.',
    title: '[Activity] risk acknowledgement',
    body: `Please read this before taking part in [Activity] with [Business name].

## 1. The risks
[Activity] carries some risk, including [Main risks]. By signing you confirm you understand this and choose to take part.

## 2. Your health
You will tell us about any injury, illness or condition that could affect your safety, and stop if you feel unwell.

## 3. Following instructions
You will follow our staff's instructions and use any safety gear we give you. We may ask someone to stop if they are putting themselves or others at risk.

## 4. Responsibility
To the extent the law allows, we are not responsible for loss or injury that comes from the ordinary risks of [Activity], or from not following instructions.

## 5. Your rights
Nothing here takes away any right you have under the Australian Consumer Law or any other law that can't be excluded.`,
    checks: ['I have told the team about any health condition that could affect my safety.'],
  },
  {
    key: 'employment', name: 'Employment agreement', adminsOnly: true,
    about: 'Role, pay, hours, leave and notice for a new staff member.',
    title: 'Employment agreement: [Employee name]',
    body: `This agreement is between [Business name] (ABN [Business ABN]) ("the employer") and [Employee name] ("you").

## 1. Your role
Position: [Position]
Type of work: [Full time, part time or casual]
Start date: [Start date]
Place of work: [Place of work]
You report to: [Manager]

## 2. Pay
Your pay is [Pay rate], paid [How often you are paid]. Superannuation is paid on top as the law requires.

## 3. Hours
Your ordinary hours are [Ordinary hours].

## 4. Award and minimum entitlements
Your employment is covered by [Award that applies]. The National Employment Standards and that award apply to you. If anything here gives you less than they do, they apply instead.

## 5. Leave
You receive leave as set out in the National Employment Standards.

## 6. Probation
The first [Probation period] is a probation period.

## 7. Confidential information
You will keep the employer's and its customers' private information confidential, during and after your employment.

## 8. Ending employment
Either side can end this employment by giving [Notice period] notice in writing, or any longer period the law requires.`,
    checks: ['I have received a copy of the Fair Work Information Statement.'],
  },
  {
    key: 'contractor', name: 'Contractor agreement', adminsOnly: true,
    about: 'For someone who works for you under their own ABN.',
    title: 'Contractor agreement with [Contractor name]',
    body: `This agreement is between [Business name] (ABN [Business ABN]) ("we", "us") and [Contractor name] (ABN [Contractor ABN]) ("you").

## 1. The work
[What the contractor will do]

It starts on [Start date] and finishes on [End date].

## 2. Payment
We will pay [Rate or fixed price] after receiving a valid tax invoice, within [Payment terms].

## 3. How you work
You are an independent contractor, not an employee. You decide how to do the work, supply your own tools unless we agree otherwise, and look after your own tax and superannuation where the law says that is yours to pay.

## 4. Insurance
You hold the insurance and licences this work needs, and will show us proof if we ask.

## 5. Confidentiality and ownership
You will keep our information private. Once paid for, the work you make for us belongs to us.

## 6. Ending this agreement
Either of us can end this agreement with [Notice period] notice in writing. We pay for work completed up to that day.`,
    checks: [],
  },
  {
    key: 'nda', name: 'Confidentiality agreement',
    about: 'Before you share plans, prices or other private information.',
    title: 'Confidentiality agreement with [Business name]',
    body: `This agreement is between [Business name] (ABN [Business ABN]) and [Full name].

## 1. Why we are sharing information
[Reason for sharing]

## 2. What is confidential
Any information either of us shares for that reason that is not already public, whether spoken, written or shown.

## 3. What we each agree
- To use it only for the reason above.
- To keep it safe and not pass it to anyone who does not need it for that reason.
- To return or delete it when asked.

## 4. What is not covered
Information that is already public, that you already knew, or that the law requires you to disclose.

## 5. How long this lasts
This agreement lasts for [How long] from the day it is signed.`,
    checks: [],
  },
]
