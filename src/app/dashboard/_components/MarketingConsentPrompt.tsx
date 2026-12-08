"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { Mail, X } from "lucide-react";
import { answerMarketingPrompt } from "@/app/actions/marketing-consent";
import MarketingConsentFields, { NO_MARKETING, type MarketingChoices } from "@/app/auth/MarketingConsentFields";
import { useT } from "@/i18n/client";

const HIDDEN_KEY = "cri_marketing_prompt_hidden";

/** "Close" hides the card for this browser session (sessionStorage); the server render always shows it. */
function subscribeToStorage(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}
function closedThisVisit() {
  try { return window.sessionStorage.getItem(HIDDEN_KEY) === "1"; } catch { return false; }
}

/**
 * A small card asking a member who was never asked (older accounts, Google users who skipped onboarding) whether they
 * want CRI news by email: the same two optional consents as sign-up, plus "No thanks". Asking happens only here, inside
 * the site: an email that only asks for consent would itself count as an unconsented advertisement.
 *
 * Mount it on the member dashboard when marketingPromptFor(session.user.id) (src/lib/marketing-consent.ts) returns a
 * role, e.g. `{prompt && <MarketingConsentPrompt role={prompt.role} />}`. "Agree" records the ticked boxes,
 * "No thanks" records both as declined, and either way the card does not come back. Close hides it for this visit.
 */
export default function MarketingConsentPrompt({ role }: { role: "STUDENT" | "PARENT" }) {
  const { t, locale } = useT();
  const p = t.member.prompt;
  const [choices, setChoices] = useState<MarketingChoices>(NO_MARKETING);
  const [closed, setClosed] = useState(false);
  const closedBefore = useSyncExternalStore(subscribeToStorage, closedThisVisit, () => false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (closed || closedBefore) return null;
  if (done) {
    return <div role="status" className="mb-6 rounded-2xl border border-blue-100 bg-blue-50/60 px-5 py-4 text-sm text-blue-900">{done}</div>;
  }

  function answer(agree: boolean) {
    setError(null);
    const input = agree ? { MARKETING_USE: choices.marketingUse, EMAIL: choices.marketingEmail } : { MARKETING_USE: false, EMAIL: false };
    startTransition(async () => {
      try {
        const result = await answerMarketingPrompt(input, locale);
        if (!result.ok) { setError(p.error); return; }
        setDone(!agree ? p.declined : choices.marketingUse && choices.marketingEmail ? p.thanks : p.partial);
      } catch {
        setError(p.error);
      }
    });
  }

  function close() {
    try { window.sessionStorage.setItem(HIDDEN_KEY, "1"); } catch {}
    setClosed(true);
  }

  const anyTicked = choices.marketingUse || choices.marketingEmail;
  return (
    <section aria-labelledby="marketing-prompt-title" className="relative mb-6 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
      <button type="button" onClick={close} aria-label={p.close} className="absolute right-3 top-3 rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
        <X className="h-4 w-4" />
      </button>
      <div className="flex items-start gap-3 pr-8">
        <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600"><Mail className="h-5 w-5" aria-hidden="true" /></span>
        <div className="min-w-0">
          <h2 id="marketing-prompt-title" className="text-base font-bold text-gray-900">{p.title}</h2>
          <p className="mt-1 text-sm text-gray-600">{p.body}</p>
        </div>
      </div>
      <div className="mt-4">
        <MarketingConsentFields role={role} value={choices} onChange={setChoices} idPrefix="prompt-marketing" compact />
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <button type="button" disabled={pending || !anyTicked} onClick={() => answer(true)} className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50">{p.agree}</button>
        <button type="button" disabled={pending} onClick={() => answer(false)} className="rounded-xl border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50">{p.decline}</button>
      </div>
    </section>
  );
}
