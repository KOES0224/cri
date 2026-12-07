import { headers } from "next/headers";
import { Check, Lock } from "lucide-react";
import Link from "@/i18n/link";
import { getDictionary, type Locale } from "@/i18n";
import { GateGoogleButton, GateTracker } from "./MembersOnlyGateClient";

/** In-app browsers (Instagram, Facebook, KakaoTalk, Naver, LINE): Google blocks its sign-in inside these webviews. */
const IN_APP_BROWSER = /Instagram|FBAN|FBAV|KAKAOTALK|NAVER\(inapp|Line\//i;
const MAX_HEADINGS = 6;
/** Closing sections that say nothing about the content. */
const DULL_HEADING = /^(sources?|references?|bibliography|further reading|notes?|참고\s*(자료|문헌)|출처)$/i;

/**
 * The sign-up box a signed-out reader sees after the lead-in of a members-only article (server component). It gets
 * only what it shows: the reading time, the hidden section titles and where to come back to. The hidden text itself
 * never reaches it.
 */
export default async function MembersOnlyGate({ kind, slug, returnTo, minutes, headings, locale }: {
  kind: "post" | "story";
  slug: string;
  /** Locale-aware canonical path of the article plus "#continue", e.g. /ko/blog/<slug>#continue. */
  returnTo: string;
  minutes: number;
  headings: string[];
  locale: Locale;
}) {
  const dictionary = getDictionary(locale).member;
  const t = dictionary.gate;
  let userAgent = "";
  try { userAgent = (await headers()).get("user-agent") || ""; } catch {}
  const content = `${kind === "post" ? "blog" : "success"}:${slug}`;
  // Plain /auth paths: the localized Link never prefixes them with /ko.
  const registerHref = `/auth/register?callbackUrl=${encodeURIComponent(returnTo)}`;
  const loginHref = `/auth/login?callbackUrl=${encodeURIComponent(returnTo)}`;
  const shown = headings.filter((heading) => !DULL_HEADING.test(heading.trim())).slice(0, MAX_HEADINGS);
  return (
    <div data-members-gate className="relative mx-auto max-w-[44rem]">
      {/* Fades the last lines of the lead-in into the box. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 -top-28 h-28 bg-gradient-to-b from-white/0 to-white" />
      <section aria-labelledby="members-gate-title" className="relative mt-4 rounded-2xl border border-blue-100 bg-gradient-to-b from-blue-50/70 to-white px-6 py-8 text-center sm:px-10">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1 text-xs font-bold text-blue-700 ring-1 ring-blue-100">
          <Lock className="h-3.5 w-3.5" aria-hidden="true" /> {dictionary.badge}
        </span>
        <h2 id="members-gate-title" className="mt-4 text-2xl font-black tracking-tight text-gray-900">{kind === "post" ? t.titlePost : t.titleStory}</h2>
        <p className="mx-auto mt-3 max-w-md leading-relaxed text-gray-600">{kind === "post" ? t.bodyPost : t.bodyStory}</p>
        <p className="mt-2 text-sm text-gray-500">{t.length(minutes)}</p>
        {shown.length > 0 && (
          <div className="mx-auto mt-6 max-w-md rounded-xl bg-white px-5 py-4 text-left ring-1 ring-gray-100">
            <p className="text-xs font-bold uppercase tracking-widest text-gray-500">{t.inFull}</p>
            <ul className="mt-3 space-y-2 text-sm text-gray-700">
              {shown.map((heading, index) => (
                <li key={`${index}-${heading}`} className="flex items-start gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />
                  <span>{heading}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-7 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
          <Link href={registerHref} data-gate-action="sign_up" prefetch={false} className="inline-flex items-center justify-center rounded-xl bg-blue-600 px-6 py-3 text-sm font-bold text-white shadow-sm transition-colors hover:bg-blue-700 click-press">
            {t.signUp}
          </Link>
          {!IN_APP_BROWSER.test(userAgent) && <GateGoogleButton callbackUrl={`/onboarding?callbackUrl=${encodeURIComponent(returnTo)}`} label={t.google} />}
        </div>
        <p className="mt-5 text-sm text-gray-600">
          {t.haveAccount}{" "}
          <Link href={loginHref} data-gate-action="log_in" prefetch={false} className="font-bold text-blue-700 underline-offset-4 hover:underline">{t.logIn}</Link>
        </p>
        <p className="mt-3 text-xs text-gray-400">{t.note}</p>
      </section>
      <GateTracker content={content} />
    </div>
  );
}
