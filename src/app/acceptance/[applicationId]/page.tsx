import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import Link from "@/i18n/link";
import { authOptions } from "@/lib/auth";
import { authHref } from "@/lib/auth-input";
import { COMPANY } from "@/lib/company";
import { portalLetterFor } from "@/lib/admission-offers";
import { acceptancePath, isApplicationId, letterSentLine } from "../letter-view";
import PrintButton from "./PrintButton";

export const dynamic = "force-dynamic";

/**
 * A fixed title for every letter: nothing about the student, the course or a scholarship reaches the browser tab, the
 * history or an analytics tool through the title. Never indexed. `referrer`: a page opened from here is not told this
 * address (it names an application); the advertising tags are kept off this page altogether (src/lib/letter-privacy.ts).
 */
export const metadata: Metadata = { title: "Acceptance letter | CRI", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** One font for the whole page, Korean and English alike (Pretendard is loaded by the root layout in both languages). */
const LETTER_FONT = `"Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, system-ui, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif`;

/**
 * Printing gives the letter and nothing else. The root layout draws the site's header and footer around this page for
 * signed-in families, so on paper everything is removed that is not the letter block, inside it or around it (the
 * first rule). Browsers that do not know `:has()` drop that rule; the second one still removes the header and footer
 * for them, and the buttons below the letter carry `print:hidden`. The page's own height and padding are for the
 * screen only. Kept free of the characters HTML escapes.
 */
const PRINT_RULES = `
@media print {
  body *:not(#acceptance-letter):not(#acceptance-letter *):not(:has(#acceptance-letter)) { display: none !important; }
  nav, footer { display: none !important; }
  body { min-height: 0 !important; }
  .cri-page { padding-top: 0 !important; }
  @page { margin: 20mm; }
}
`;

/**
 * The acceptance letter, read again after signing in (the emailed letter links here: portalLetterUrl in
 * src/lib/admission-offers.ts).
 *
 * - This page is outside /dashboard on purpose, so no dashboard layout stands in front of it: the session check below
 *   is the only gate, and every path through the function passes it before anything is read.
 * - A signed-out visitor goes to the sign-in page and comes back here. Every other refusal (no such application, not
 *   theirs, not accepted, no letter yet, a letter that no longer matches the scholarship on file) gets the same "not
 *   found", so the page never tells anyone whether an application was accepted. portalLetterFor decides; it returns
 *   only the text and the day it was emailed, never the recipients, the sender or admissions' notes.
 * - The letter is shown exactly as it was emailed, as plain text: line breaks kept, nothing turned into a link, no
 *   HTML taken from it (it holds text typed by the applicant). No server action and no API route return a letter.
 * - The look is a plain document: one font, three type sizes, no boxes or icons.
 */
export default async function AcceptanceLetterPage({ params }: { params: Promise<{ applicationId: string }> }) {
  const { applicationId } = await params;
  if (!isApplicationId(applicationId)) notFound();
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect(authHref("/auth/login", acceptancePath(applicationId)));
  const letter = await portalLetterFor(applicationId, session.user.id);
  if (!letter) notFound();

  return (
    <div className="min-h-screen bg-white px-5 pb-24 pt-32 text-gray-900 sm:px-8 print:min-h-0 print:p-0" style={{ fontFamily: LETTER_FONT }}>
      <style>{PRINT_RULES}</style>
      <div className="mx-auto max-w-2xl">
        <article id="acceptance-letter" className="text-base leading-7 [word-break:keep-all]">
          <h1 className="text-xl font-bold">합격 안내 · Acceptance letter</h1>
          <p className="mt-1 text-sm text-gray-600">{letterSentLine(letter.sentAt)}</p>
          <div className="mt-8 whitespace-pre-wrap [overflow-wrap:anywhere]">{letter.body}</div>
          <p className="mt-8 text-sm text-gray-600">문의 · Questions: {COMPANY.email}</p>
        </article>
        <div className="mt-10 flex flex-wrap gap-x-6 gap-y-3 border-t border-gray-200 pt-6 text-sm print:hidden">
          <PrintButton className="font-bold text-gray-900 underline underline-offset-4 hover:text-black">인쇄 · Print</PrintButton>
          <Link href="/dashboard/applications" className="text-gray-700 underline underline-offset-4 hover:text-black">지원 현황으로 · Back to applications</Link>
        </div>
      </div>
    </div>
  );
}
