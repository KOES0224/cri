/**
 * Keeping the acceptance letter's address away from the advertising and analytics tags.
 *
 * The letter page is /acceptance/<application id> (src/app/acceptance). Its reader is often a minor and the address
 * alone says that an application was accepted, so the Meta Pixel and the Google Tag Manager container (GA4, Google
 * Ads, Kakao, Naver) are not to learn it. Both report the address of the page AND the address the visitor came from,
 * and once loaded both follow navigation inside the page by themselves: seen on criglobal.org on 2026-12-12, Meta's
 * script sends its own PageView, with the page's title, for every address change, Back and Forward included. Leaving
 * out one page view is therefore not enough. Two rules together keep the address out:
 *
 * 1. A browser tab that has shown a letter address loads no tag from then on. That covers the letter page, a page
 *    that carries the address in its query (sign-in, sign-up, password reset and onboarding with
 *    callbackUrl=/acceptance/...), a page opened straight from one of those (its referrer names it), and every page
 *    loaded later in the same tab, also after a reload. Two things carry that from one page load to the next: a mark
 *    in the tab's session storage, and the tab's own history as the browser lists it (the Navigation API), for a
 *    browser that brings a tab back without its session storage (a phone browser closed in the background).
 *    `letterDocument` answers this; MetaPixel and GoogleTagManager ask it before they load anything.
 * 2. A document whose tags are already running never changes its address to the letter page: every way in is a full
 *    page load (the emailed link, and a plain <a> on My Applications, never a client-side <Link>). After a sign-in the
 *    address does change inside the document, but that document started on the sign-in page with the letter's address
 *    in its query, so rule 1 already kept the tags out of it.
 * 3. Every link OUT of a page whose address names the letter is a full page load too (LetterExitGuard in
 *    src/components, `leavesLetterAddress` here). Back and Forward move inside one document only between addresses
 *    that were reached without a page load, so an ordinary address never shares such a group with the letter: a page
 *    that is loaded again later, with the tags, cannot be walked back into the letter without a new page load.
 *
 * What this does not cover:
 * - Vercel Web Analytics (the site's own page-view count) records the path like any other page, and so would the
 *   stand-alone GA tag if NEXT_PUBLIC_GA_ID were set (it is not: GA4 runs inside the container).
 * - Meta's "automatic events" (Events Manager: track events automatically without code). When that is on, the pixel
 *   reports every clicked button or link with its text and target, on every page it runs on, the dashboard included.
 *   On 2026-12-12 a click on a link and on a button of the live site sent no such event. It must stay off; the link
 *   to the letter keeps the student's name outside its clickable text all the same.
 * - A browser that has neither session storage nor the Navigation API: rule 1 then holds for the document only, and
 *   rule 3 is what keeps Back from stepping into the letter.
 */
const LETTER_ADDRESS = /(?:\/|%2F|%252F)acceptance(?:\/|%2F|%252F)/i;

/** True when the text (a path, a query string, a referrer) names the letter page, written plainly or URL-encoded. */
export function mentionsLetterAddress(text: string | null | undefined): boolean {
  return LETTER_ADDRESS.test(text ?? "");
}

/** The key of the tab's mark in session storage. */
export const LETTER_TAB_KEY = "cri.letter-tab";

/**
 * What a gate reads: the address bar, the referrer, the tab's session storage (null when the browser refuses it), and
 * the addresses of the tab's history entries when the browser lists them (the Navigation API; empty without it).
 */
export type LetterGateEnv = { address: () => string; referrer: () => string; storage: Pick<Storage, "getItem" | "setItem"> | null; history?: () => string[] };

/**
 * The rule for ONE browser document: returns the function `letterDocument` calls. True once the document has shown a
 * letter address, or was loaded in a tab that had; it then stays true, and marks the tab. Made a factory so the rule
 * can be tested without a browser (tests/acceptance-page.test.ts): one gate is one document, one storage is one tab.
 */
export function createLetterGate(env: LetterGateEnv): (pathname?: string | null) => boolean {
  let sealed = false;
  const marked = () => { try { return env.storage?.getItem(LETTER_TAB_KEY) === "1"; } catch { return false; } };
  const mark = () => { try { env.storage?.setItem(LETTER_TAB_KEY, "1"); } catch { /* storage refused: this document only */ } };
  const inHistory = () => { try { return (env.history?.() ?? []).some(mentionsLetterAddress); } catch { return false; } };
  return (pathname) => {
    if (sealed) return true;
    if (mentionsLetterAddress(pathname) || mentionsLetterAddress(env.address()) || mentionsLetterAddress(env.referrer()) || inHistory()) { sealed = true; mark(); }
    else if (marked()) sealed = true;
    return sealed;
  };
}

/**
 * Rule 3: true when following a link from `from` to `to` (both as path plus query, same site) must be a full page
 * load: the page being left names the letter and the page being opened does not. A move between two addresses that
 * both name it (sign-in to sign-up with the same callbackUrl, sign-in to the letter) stays inside the document.
 */
export function leavesLetterAddress(from: string, to: string): boolean {
  return mentionsLetterAddress(from) && !mentionsLetterAddress(to) && from !== to;
}

let gate: ((pathname?: string | null) => boolean) | null = null;

/**
 * True in a browser tab that has shown a letter address (rule 1 above): no advertising or analytics tag may be loaded
 * there. `pathname`: the route the caller is rendering, checked as well as the address bar. Always false on the server.
 */
export function letterDocument(pathname?: string | null): boolean {
  if (typeof window === "undefined") return false;
  if (!gate) {
    let storage: Storage | null = null;
    try { storage = window.sessionStorage; } catch { storage = null; }
    // The Navigation API lists the tab's same-site history entries, also the ones made before this page was loaded.
    type TabHistory = { entries?: () => Array<{ url?: string | null }> };
    const history = () => ((window as unknown as { navigation?: TabHistory }).navigation?.entries?.() ?? []).map((entry) => entry.url ?? "");
    gate = createLetterGate({ address: () => window.location.pathname + window.location.search, referrer: () => document.referrer, storage, history });
  }
  return gate(pathname);
}
