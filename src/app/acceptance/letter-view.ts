import { letterName } from "@/lib/admission-offer";
import { kstParts } from "@/lib/interview-slots";

/**
 * Small pure pieces of the family's acceptance-letter page (/acceptance/<application id>) and of the link to it on
 * the applicant's list (/dashboard/applications). No database and no server imports, so they can be tested alone
 * (tests/acceptance-page.test.ts). Who may read a letter is decided in src/lib/admission-offers.ts (portalLetterFor).
 *
 * The page's few strings are written in both languages at once, Korean first, like the letter itself: the family that
 * opens it may read either, and the page is printed as one document.
 */

/** The same shape /interview/open/<application id> accepts: anything else is answered "not found" without a lookup. */
const APPLICATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isApplicationId(value: unknown): value is string {
  return typeof value === "string" && APPLICATION_ID.test(value);
}

/** Where the letter of an application is read (the address printed in the letter: portalLetterUrl). */
export const acceptancePath = (applicationId: string) => `/acceptance/${applicationId}`;

const EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/**
 * "발송일 2026년 12월 11일 · Sent 11 December 2026": the day the letter was emailed, as a calendar day in Korea time
 * (the office's day: a letter emailed at 08:00 on the 12th in Seoul is dated the 12th for every reader).
 */
export function letterSentLine(sentAt: Date): string {
  const day = kstParts(sentAt);
  return `발송일 ${day.year}년 ${day.month}월 ${day.day}일 · Sent ${day.day} ${EN_MONTHS[day.month - 1]} ${day.year}`;
}

export const LETTER_LINK_TEXT = "합격 안내 보기 · View acceptance letter";

/**
 * The student's name shown beside the link on the applicant's list ("" when the form has none). A parent may hold two
 * children's applications, so the name follows the link in brackets. It goes through the letter's own rule
 * (letterName: Korean names family name first, and a "name" that does not have the shape of one is left out), so the
 * list shows the name the way the letter prints it; the account name is never used here, because the account may be
 * the parent's. The name is NOT part of the link's own text: the page it stands on runs the advertising tags, and a
 * tag that reports clicked text must not be handed a student's name (src/lib/letter-privacy.ts).
 * `accountName`: the name on the account the list belongs to. It is never printed; it only settles the one pair of
 * Korean name fields that can be read two ways, exactly as it does in the letter (joinName in admission-offer.ts).
 */
export function letterLinkName(form: Record<string, unknown>, accountName?: string | null): string {
  return letterName({ first: form.studentFirstName, last: form.studentLastName, accountName }).name;
}
