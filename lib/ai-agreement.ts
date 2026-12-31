// "Write it for me" on Agreements: a contract or waiver drafted from a few
// sentences. It only returns a draft. The team reads it, changes it and
// decides to send it, so nothing reaches anyone without a person approving it.
// Server-only. Runs on the 'agreement_writer' job of lib/ai-models.

import Anthropic from '@anthropic-ai/sdk'
import { modelFor, trackAi } from '@/lib/ai-models'
import { cleanBody, cleanChecks, cleanTitle, isEmptyDoc } from '@/lib/agreements/core'

const SYSTEM = `You draft agreements for a small business to send to a customer, staff member or contractor, who reads it on their phone and signs it. Most of these businesses are in Australia.

Rules:
- Plain English. Short sentences. Call the business "we" and the person signing "you". Australian spelling unless the business is clearly elsewhere.
- Cover what the person asked for, plus what a fair agreement of that kind needs. Keep it as short as that allows: usually 5 to 10 short numbered sections.
- Never invent facts. No made-up prices, dates, addresses, names, licence numbers or laws. Where a fact is needed, leave a blank in square brackets named for what goes there, for example [Installation address] or [Removal fee]. The page asks the business to fill each one in. Use the same name for the same fact every time.
- Use these exact blanks where they fit, because the page fills them in by itself: [Business name], [Business ABN], [Business address], [Customer name], [Date]. For staff use [Employee name] instead of [Customer name].
- Be fair and accurate about liability. Never say the business has no liability at all, that nothing can be refunded, or that legal rights are given up: terms like that can be void, and unfair terms are illegal in Australian standard form contracts. Limit responsibility "to the extent the law allows", say what each side is responsible for, and end agreements with customers with a section saying nothing in it takes away their rights under the Australian Consumer Law.
- An employment agreement can't go below the National Employment Standards or the award that applies. Say so, and leave the award as a blank.
- checks: up to 4 short statements in the first person that the signer ticks one by one, only for the points that matter most ("I understand that removing it later costs extra."). Use an empty list when none are needed.
- body format: "## 1. Heading" for sections, blank lines between paragraphs, "- " for lists. No title at the top, no signature lines (the page adds them), no tables, no emoji.
- note: one or two sentences to the business about what to check before sending, such as a point a lawyer should look at. No lists.`

const SCHEMA = {
  type: 'object',
  properties: { title: { type: 'string' }, body: { type: 'string' }, checks: { type: 'array', items: { type: 'string' } }, about_staff: { type: 'boolean' }, note: { type: 'string' } },
  required: ['title', 'body', 'checks', 'about_staff', 'note'],
  additionalProperties: false,
}

export type AiAgreement = { ok: true; title: string; body: string; checks: string[]; adminsOnly: boolean; note: string } | { ok: false; error: string }

/** Shape and clean what the model returned (exported for tests). */
export function parseAgreement(p: any): AiAgreement {
  const title = cleanTitle(p?.title), body = cleanBody(p?.body)
  if (!title || isEmptyDoc(body)) return { ok: false, error: 'Colvy AI didn’t write anything. Please try again.' }
  return { ok: true, title, body, checks: cleanChecks(p?.checks).slice(0, 4), adminsOnly: p?.about_staff === true, note: String(p?.note || '').trim().slice(0, 400) }
}

export async function writeAgreement(o: { describe: string; business: { name?: string | null; industry?: string | null } }, companyId: string, db?: any): Promise<AiAgreement> {
  const describe = String(o.describe || '').trim().slice(0, 4000)
  if (describe.length < 8) return { ok: false, error: 'Say what the agreement is for, and what they need to agree to.' }
  if (!process.env.ANTHROPIC_API_KEY) return { ok: false, error: 'Colvy AI isn’t set up on this server yet.' }
  try {
    const client = new Anthropic()
    const response: any = await client.beta.messages.create({
      model: await modelFor('agreement_writer', db),
      max_tokens: 8000,
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{ role: 'user', content: `BUSINESS\nName: ${o.business.name || 'unknown'}\nIndustry: ${o.business.industry || 'unknown'}\n\nWHAT THEY NEED\n${describe}` }],
    } as any)
    await trackAi('agreement_writer', companyId, response, db)
    if (response.stop_reason === 'refusal') return { ok: false, error: 'Colvy AI can’t help with that one.' }
    if (response.stop_reason === 'max_tokens') return { ok: false, error: 'That came out too long. Try asking for something simpler.' }
    const text = response.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('')
    try { return parseAgreement(JSON.parse(text)) } catch { return { ok: false, error: 'Colvy AI returned something unexpected. Please try again.' } }
  } catch (e: any) {
    console.error('[ai-agreement]', e?.message || e)
    return { ok: false, error: 'Colvy AI is busy right now. Please try again in a moment.' }
  }
}
