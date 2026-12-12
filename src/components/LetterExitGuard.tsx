"use client";

import { useEffect } from "react";
import { leavesLetterAddress } from "@/lib/letter-privacy";

/**
 * On a page whose address names the acceptance letter (the letter itself, or a sign-in page that carries it as
 * callbackUrl), a click on a link to any other page of the site becomes a full page load instead of a move inside the
 * page (rule 3 in src/lib/letter-privacy.ts). The site header and footer around the letter are ordinary in-page
 * links; without this, the page opened from them would share one history group with the letter, and after a later
 * reload of that page, with the advertising tags running, Back would step into the letter inside the running page.
 * Rendered once for the whole site (src/components/Analytics.tsx); it does nothing on every other address.
 */
export default function LetterExitGuard() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      let to: URL;
      try { to = new URL(link.href, window.location.href); } catch { return; }
      if (to.origin !== window.location.origin) return;
      if (!leavesLetterAddress(window.location.pathname + window.location.search, to.pathname + to.search)) return;
      // Before the page's own link handling sees the click: a plain navigation, nothing else.
      event.preventDefault();
      event.stopPropagation();
      window.location.assign(to.href);
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
