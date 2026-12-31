import type { Metadata } from 'next'
import { tenantPageMetadata } from '@/lib/tenant-brand'

// Someone's private agreement to sign: the tab shows the business's name and
// icon, it's never in search results, and links in it don't give its address away.
export async function generateMetadata(): Promise<Metadata> {
  const m = await tenantPageMetadata('sign', '/sign', { noIndex: true })
  return { ...(m || { title: 'Read and sign' }), robots: { index: false, follow: false, nocache: true }, referrer: 'no-referrer' }
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
