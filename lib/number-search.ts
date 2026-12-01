// Searching Colvy's carrier (Twilio) for Australian numbers to offer: a local
// landline in the city chosen, or a mobile. Shared by the buy screen in the
// app (app/api/twilio/number, signed in) and the public number picker on
// /business-phone-number-australia (app/api/public/numbers).
//
// Twilio's AreaCode filter only works for US/Canada numbers, so a city alone
// was ignored and a Melbourne shop could be offered a Sydney 02 number. Numbers
// are kept only when they carry the city's area code (lib/number-types ndcFor).

import { monthlyPriceAud, ndcFor, type NumberKind } from '@/lib/number-types'

export type FoundNumber = { phone_number: string; region: string; monthly: number }

type Searcher = { searchAvailableNumbers: (p: { country?: string; type?: any; areaCode?: string; contains?: string; inLocality?: string; limit?: number }) => Promise<any[]> }

export async function searchAuNumbers(svc: Searcher, o: { type: Exclude<NumberKind, 'tollfree'>; city?: string | null; areaCode?: string | null; max?: number }): Promise<{ numbers: FoundNumber[]; error?: string }> {
  const type = o.type
  const city = String(o.city || '')
  const ndc = type === 'local' ? ndcFor(city, o.areaCode) : ''
  let raw: any[] = []
  if (ndc) {
    const inArea = (list: any[]) => list.filter(n => String(n.phone_number || '').startsWith(`+61${ndc}`))
    raw = inArea(await svc.searchAvailableNumbers({ country: 'AU', type, limit: 50 }))
    // Not enough in the first page: ask for the city by name, then by pattern.
    // Either can be refused for a country, so failures just fall through.
    if (raw.length < 3 && city) {
      try { raw = [...raw, ...inArea(await svc.searchAvailableNumbers({ country: 'AU', type, inLocality: city, limit: 30 }))] } catch {}
    }
    if (raw.length < 3) {
      try { raw = [...raw, ...inArea(await svc.searchAvailableNumbers({ country: 'AU', type, contains: `+61${ndc}********`, limit: 30 }))] } catch {}
    }
    raw = raw.filter((n, i, a) => a.findIndex(m => m.phone_number === n.phone_number) === i)
  } else {
    raw = await svc.searchAvailableNumbers({ country: 'AU', type, areaCode: o.areaCode || undefined, limit: 12 })
  }
  const monthly = monthlyPriceAud(type)
  const numbers = raw
    // A complete AU number only (nine digits after +61).
    .filter((n: any) => /^\+61\d{9}$/.test(String(n.phone_number || '')))
    .slice(0, o.max ?? 6)
    .map((n: any) => ({
      phone_number: n.phone_number,
      region: n.locality || n.region || (String(n.phone_number).replace(/^\+61/, '').startsWith('4') ? 'MOBILE' : 'AU'),
      monthly,
    }))
  if (numbers.length) return { numbers }
  return {
    numbers: [],
    error: type === 'mobile'
      ? 'No mobile numbers are available right now. Please try again shortly.'
      : ndc && city ? `No ${city} (0${ndc}) numbers are free right now. Try a nearby city with the same area code, or a mobile number.`
      : 'No numbers available right now — please try again shortly.',
  }
}
