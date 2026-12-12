"use server";

import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { allowRequest } from "@/lib/request-limit";
import { sendEmail } from "@/lib/notify";
import { TEST_EMAIL_SUBJECT, mailSettings, parseSender, testEmailText } from "@/lib/mail-settings";

/**
 * The one action behind Settings → "Email sender" (src/app/dashboard/settings/email): a test email that shows what
 * the mail service says about a sender, before and after AUTH_EMAIL_FROM is changed in Vercel.
 *
 * A server action is a public endpoint, so the rules are fixed here and not in the screen:
 * - an administrator only, and the role is read from the database, not from the session cookie;
 * - the email always goes to that administrator's own address, read from the database. No argument can name a
 *   recipient, so the site's verified sender cannot be pointed at other people's addresses;
 * - the subject and the text are fixed. The only thing the browser may supply is the sender to try, and only when
 *   it reads as one address (`parseSender`); it is handed to the mail service as the From and printed nowhere;
 * - at most 5 emails in 10 minutes per administrator, counted in the database like the other limits;
 * - the answer is `{ success, sent, error, to, from }` and nothing else: no keys, no settings.
 *
 * `success: false`: the site refused or could not ask the mail service (`error` is the site's own wording).
 * `success: true`: the mail service answered; `sent` says whether it accepted the email, and when it did not,
 * `error` is its message word for word (for example "The cri.kr domain is not verified. …").
 */

export type TestEmailResult = { success: boolean; sent: boolean; error: string | null; to: string | null; from: string | null };

const TEST_LIMIT = 5;
const TEST_WINDOW_SECONDS = 600;

/** The signed-in administrator (role from the database) and the address on their own account. */
async function adminActor() {
  const admin = await requireAdmin();
  const account = await prisma.user.findUnique({ where: { id: admin.id }, select: { email: true } });
  return { id: admin.id, email: account?.email?.trim() || null };
}

const refused = (error: string, to: string | null = null, from: string | null = null): TestEmailResult => ({ success: false, sent: false, error, to, from });

export async function sendTestEmail(input?: { from?: unknown }): Promise<TestEmailResult> {
  let actor: { id: string; email: string | null };
  try { actor = await adminActor(); } catch { return refused("Administrator access required."); }

  // The sender to try. Empty means the site's own sender; anything that is not one readable address is refused
  // before a single email is counted or sent.
  const typed = input && typeof input === "object" ? (input as { from?: unknown }).from : undefined;
  let tryFrom: string | null = null;
  if (typed !== undefined && typed !== null && typed !== "") {
    if (typeof typed !== "string") return refused("That sender could not be read. Write it as Name <address@domain> or address@domain.");
    const trimmed = typed.trim();
    if (trimmed) {
      if (!parseSender(trimmed)) return refused("That sender could not be read. Write one address on one line, as Name <address@domain> or address@domain.");
      tryFrom = trimmed;
    }
  }

  const settings = mailSettings();
  const from = tryFrom ?? settings.from;
  if (!settings.apiKeySet) return refused("The site cannot send email: the mail service key (RESEND_API_KEY) is not set on this deployment.", null, from);
  if (!from) return refused("The site has no sender: AUTH_EMAIL_FROM is not set on this deployment. You can still try a sender in the field.");
  if (!actor.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(actor.email)) return refused("Your account has no email address the test could go to.", null, from);

  try {
    if (!await allowRequest("mail-test", actor.id, TEST_LIMIT, TEST_WINDOW_SECONDS)) {
      return refused(`You have sent ${TEST_LIMIT} test emails in the last 10 minutes. Please wait a few minutes and try again.`, actor.email, from);
    }
  } catch {
    return refused("The test could not be started. Please try again.", actor.email, from);
  }

  const replyTo = settings.inboxValid ? settings.inbox : null;
  const result = await sendEmail({
    to: actor.email,
    subject: TEST_EMAIL_SUBJECT,
    text: testEmailText({ siteSender: settings.from, tried: tryFrom !== null, replyTo }),
    ...(replyTo ? { replyTo } : {}),
    ...(tryFrom ? { from: tryFrom } : {}),
  });

  if (result.sent) return { success: true, sent: true, error: null, to: actor.email, from };
  // No answer from the mail service: it may or may not have taken the email, so this is not reported as its verdict.
  if (result.uncertain) return refused("The mail service did not answer, so this test may or may not have gone out. Check your inbox before trying again.", actor.email, from);
  if (!result.error || result.error === "not configured" || result.error === "no valid recipient") return refused("The site could not hand the test to the mail service. Please try again.", actor.email, from);
  return { success: true, sent: false, error: result.error, to: actor.email, from };
}
