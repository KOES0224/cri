import { Suspense } from 'react';
import { GoogleAnalytics } from '@next/third-parties/google';
import { Analytics as VercelAnalytics } from '@vercel/analytics/next';
import MetaPixel, { type MetaMatching } from './MetaPixel';
import GoogleTagManager from './GoogleTagManager';
import LetterExitGuard from './LetterExitGuard';

/**
 * Page-view tracking for every provider that is configured. Rendered once in the root layout.
 * - Vercel Web Analytics: no key needed; enable it on the project in the Vercel dashboard.
 * - Google Analytics 4: NEXT_PUBLIC_GA_ID
 * - Meta Pixel: NEXT_PUBLIC_META_PIXEL_ID (browser events only on NEXT_PUBLIC_META_ALLOWED_HOSTS; see src/lib/meta)
 * - Google Tag Manager: NEXT_PUBLIC_GTM_ID (production hostnames only; see src/lib/gtm.ts)
 * Funnel events go through trackEvent() in src/lib/analytics.ts (GA + Vercel + GTM dataLayer) and src/lib/meta (Meta standard events).
 * The Meta Pixel and the GTM container stay off in a browser tab that has shown the acceptance letter's address, and
 * LetterExitGuard makes every link out of such a page a full page load (src/lib/letter-privacy.ts).
 */
export default function Analytics({ matching }: { matching?: MetaMatching }) {
  const gaId = process.env.NEXT_PUBLIC_GA_ID;
  const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID;
  return (
    <>
      <LetterExitGuard />
      <VercelAnalytics />
      {gaId && <GoogleAnalytics gaId={gaId} />}
      <GoogleTagManager />
      {pixelId && <Suspense fallback={null}><MetaPixel matching={matching} /></Suspense>}
    </>
  );
}
