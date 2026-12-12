"use client";

import { useEffect, useState } from "react";
import { GoogleTagManager as NextGoogleTagManager } from "@next/third-parties/google";
import { GTM_ID, gtmEnabled } from "@/lib/gtm";
import { letterDocument } from "@/lib/letter-privacy";

/**
 * Loads the GTM container (NEXT_PUBLIC_GTM_ID) after hydration, on production hostnames only (see src/lib/gtm.ts).
 * Not in a browser tab that has shown the acceptance letter's address, a sign-in page that carries it, or a page
 * opened straight from one of those: that tab stays without the container (src/lib/letter-privacy.ts), so GA4 and
 * the advertising tags inside it never read that address.
 */
export default function GoogleTagManager() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => setEnabled(gtmEnabled() && !letterDocument()), []);
  return enabled ? <NextGoogleTagManager gtmId={GTM_ID} /> : null;
}
