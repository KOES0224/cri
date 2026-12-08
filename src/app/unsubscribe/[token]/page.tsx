import type { Metadata } from "next";
import Link from "@/i18n/link";
import { getDictionary, getLocale } from "@/i18n";
import { maskEmail, verifyUnsubscribeToken } from "@/lib/marketing-consent";
import UnsubscribeForm from "./UnsubscribeForm";

/**
 * One-click withdrawal of advertising consent from the link in CRI's consent notices and 2-year reminders. Works
 * without login (the token is the proof); opening the page changes nothing, the button does, so mail scanners that
 * open links cannot unsubscribe anyone. Korean or English by the visitor's language.
 */
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLocale()).member.unsubscribe;
  return { title: t.metaTitle, robots: { index: false, follow: false } };
}

export default async function UnsubscribePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = getDictionary(await getLocale()).member.unsubscribe;
  const email = verifyUnsubscribeToken(token);
  return (
    <div className="mx-auto max-w-lg px-6 pt-40 pb-24">
      <h1 className="text-3xl font-bold tracking-tight text-gray-900">{t.title}</h1>
      {email ? (
        <>
          <p className="mt-4 leading-relaxed text-gray-600">{t.body(maskEmail(email))}</p>
          <UnsubscribeForm token={token} />
        </>
      ) : (
        <p role="alert" className="mt-4 rounded-2xl bg-amber-50 p-5 text-amber-900">{t.invalid}</p>
      )}
      <Link href="/dashboard/profile" className="mt-8 inline-block text-sm text-blue-700 underline">{t.profileLink}</Link>
    </div>
  );
}
