import type { Metadata } from 'next'
import JsonLd from '@/components/JsonLd'
import { BUSINESS_NUMBER_FAQS } from '@/lib/business-number-faqs'
import Client from './Client'
import { pageMeta } from '@/lib/seo'
import { breadcrumbJsonLd } from '@/lib/seo-faqs'

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://colvy.com'

export const metadata: Metadata = pageMeta({
  title: 'Get a Business Phone Number Online in Australia',
  description: 'Get an Australian business phone number online: a local 02, 03, 07 or 08 number or an 04 mobile that rings your mobile. A$35 a month all in, 14 days free.',
  path: 'business-phone-number-australia',
})

const faqLd = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: BUSINESS_NUMBER_FAQS.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
}

// The Business number plan as an offer (lib/plan `phone`, app/pricing).
const offerLd = {
  '@context': 'https://schema.org',
  '@type': 'Service',
  name: 'Australian business phone number',
  serviceType: 'Business phone number',
  areaServed: { '@type': 'Country', name: 'Australia' },
  provider: { '@type': 'Organization', name: 'Colvy', url: SITE_URL },
  url: `${SITE_URL}/business-phone-number-australia`,
  description: 'A local 02, 03, 07 or 08 number or an 04 mobile that rings your mobile and the Colvy app, with voicemail and 100 call minutes a month.',
  offers: { '@type': 'Offer', price: '35', priceCurrency: 'AUD', availability: 'https://schema.org/InStock', url: `${SITE_URL}/business-phone-number-australia`,
    priceSpecification: { '@type': 'UnitPriceSpecification', price: '35', priceCurrency: 'AUD', unitCode: 'MON', referenceQuantity: { '@type': 'QuantitativeValue', value: 1, unitCode: 'MON' } } },
}

export default function Page() {
  return (
    <>
      <JsonLd data={[faqLd, offerLd, breadcrumbJsonLd(SITE_URL, [{ name: 'Business Phone Number Australia', path: 'business-phone-number-australia' }])]} />
      <Client />
    </>
  )
}
