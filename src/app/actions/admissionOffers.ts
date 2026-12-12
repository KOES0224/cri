"use server";

import { getServerSession } from "next-auth";
import { revalidatePath } from "next/cache";
import { authOptions } from "@/lib/auth";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { stepOf } from "@/lib/application-pipeline";
import { changeApplicationStep } from "@/lib/application-workflow";
import { applicantRecipients, parseApplicationForm } from "@/lib/interviews";
import { parseScholarship, scholarshipLabel } from "@/lib/admission-offer";
import { offerCellData, type OfferCellData } from "@/lib/admission-offer-view";
import { NO_ADDRESS, offerSummariesFor, acceptanceOfferFor, assertLettersAsSeen, discardUnconfirmedLetter, emailAcceptanceLetter, offerErrorMessage, offerTablesMissing, resendUnconfirmedLetter, saveScholarship, type LetterOutcome } from "@/lib/admission-offers";
import { mailSettings } from "@/lib/mail-settings";

/**
 * Admin actions behind the "Acceptance letter" dialog (src/app/dashboard/applications-admin/AcceptanceDialog.tsx):
 * the scholarship panel and the letter emailed when an application becomes Passed interview (2차 인터뷰 합격).
 * Rules and storage: src/lib/admission-offers.ts; wording: src/lib/admission-offer.ts.
 * Every action checks for an administrator first and takes nothing the browser built on trust: the letter's text,
 * subject and recipients are always made on the server from the application.
 */

async function adminActor() {
  const admin = await requireAdmin();
  const session = await getServerSession(authOptions);
  return { id: admin.id, name: session?.user.name || "Administrator" };
}

function refreshApplicationViews() {
  revalidatePath("/dashboard", "layout");
  revalidatePath("/admin/applications-sheet");
}

const message = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);
const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const text = (value: unknown, max: number) => (typeof value === "string" && value.length <= max ? value : null);
const unauthorized = (error: unknown) => ({ success: false as const, error: message(error, "Unauthorized") });

/**
 * What the dialog shows: who the letter goes to, the course it names, the saved scholarship, the letters so far (with
 * their text) and whether this server can send email at all. Dates come back as ISO strings. `unavailable`: the
 * scholarship and letter tables are missing on this deployment; the dialog then offers the plain step change only.
 */
export async function getAcceptanceOffer(applicationId: string) {
  try { await adminActor(); } catch (error) { return { ...unauthorized(error), unavailable: false }; }
  if (!validId(applicationId)) return { success: false as const, error: "Application not found.", unavailable: false };
  try {
    const offer = await acceptanceOfferFor(applicationId);
    if (!offer) return { success: false as const, error: "Application not found.", unavailable: false };
    const mail = mailSettings();
    return {
      success: true as const,
      offer: {
        ...offer,
        updatedAt: offer.updatedAt.toISOString(),
        letters: offer.letters.map(letter => ({ ...letter, startedAt: letter.startedAt.toISOString(), sentAt: letter.sentAt ? letter.sentAt.toISOString() : null })),
        emailReady: mail.configured,
        sender: mail.from,
        replyTo: mail.inbox,
        preview: process.env.VERCEL_ENV === "preview",
      },
    };
  } catch (error) {
    return { success: false as const, error: offerErrorMessage(error, "The acceptance letter could not be loaded."), unavailable: offerTablesMissing(error) };
  }
}

export type AcceptanceOfferData = Extract<Awaited<ReturnType<typeof getAcceptanceOffer>>, { success: true }>["offer"];

/** A list row's scholarship and letter state, read again after the dialog changed something (null for non-admins or a bad id). */
export async function getOfferCell(applicationId: string): Promise<OfferCellData | null> {
  try { await adminActor(); } catch { return null; }
  if (!validId(applicationId)) return null;
  const offers = await offerSummariesFor([applicationId]);
  return offerCellData(offers.available, offers.byId.get(applicationId));
}

/**
 * "Save without emailing" on an application that is already accepted: stores the scholarship (or none) and emails
 * nothing. `offerVersion` is the scholarship version the dialog loaded.
 */
export async function saveApplicationScholarship(applicationId: string, input: { scholarship?: unknown; offerVersion?: unknown }) {
  let actor: { id: string; name: string };
  try { actor = await adminActor(); } catch (error) { return unauthorized(error); }
  if (!validId(applicationId)) return { success: false as const, error: "Application not found." };
  const parsed = parseScholarship(input?.scholarship);
  if (!parsed.ok) return { success: false as const, error: parsed.error };
  const version = text(input?.offerVersion, 40);
  if (version === null) return { success: false as const, error: "Close this window and open it again." };
  try {
    const saved = await saveScholarship(applicationId, parsed.scholarship, actor, version);
    refreshApplicationViews();
    return { success: true as const, offerVersion: saved.offerVersion, changed: saved.changed, scholarship: scholarshipLabel(parsed.scholarship) };
  } catch (error) {
    return { success: false as const, error: offerErrorMessage(error, "The scholarship could not be saved.") };
  }
}

type AcceptInput = {
  /** The application's `updatedAt` the dialog loaded (the step change checks it). */
  updatedAt?: unknown;
  /** The scholarship version the dialog loaded ("" when there was none). */
  offerVersion?: unknown;
  scholarship?: unknown;
  /** false: "Accept without emailing". */
  email?: unknown;
  /** How many letters the dialog listed. */
  expectedLetters?: unknown;
  /** The addresses left ticked (a subset of the application's). */
  to?: unknown;
};

function letterWarning(outcome: Extract<LetterOutcome, { sent: false }>, moved: boolean): string {
  const lead = moved ? "Moved to Passed interview, but the" : "The";
  // A second try the mail service refused: that says nothing about the first try, so the letter stays "not confirmed".
  if (outcome.unconfirmed && outcome.refused) return `The mail service refused this try (${outcome.error}). That says nothing about the first try: the letter stays “not confirmed” and may have reached the family. Send again once the cause is fixed, or remove the letter if you know it did not arrive.`;
  return outcome.unconfirmed
    ? `${lead} acceptance letter may not have gone out: the mail service did not answer (${outcome.error}). It may still have reached the family. Open “Letter & scholarship” on the row and use Send again: a letter that did go out is not sent twice.`
    : `${lead} acceptance letter was not emailed (${outcome.error}). Nothing reached the family: open “Letter & scholarship” on the row to try again.`;
}

/**
 * "Accept & email the letter" / "Accept without emailing" / "Email the letter (again)", from the dialog. In order:
 * 1. Nothing happens when the scholarship typed is incomplete, when email is wanted and the application has no valid
 *    address, when a letter was started since the dialog counted them, or when the tables cannot be read.
 * 2. The scholarship shown in the dialog is saved (refused when someone else saved one meanwhile), so the letter says
 *    exactly what the preview showed.
 * 3. An application not yet accepted moves to Passed interview (the shared workflow, with the dialog's `updatedAt`).
 * 4. With `email` (the default), the letter is recorded, then emailed to the ticked addresses.
 * A failed email leaves the step moved and says so in `warning`, like a failed interview invitation. While the tables
 * are missing (a deploy mishap), an acceptance without a scholarship and without an email still goes through.
 */
export async function acceptAndEmailLetter(applicationId: string, input: AcceptInput) {
  let actor: { id: string; name: string };
  try { actor = await adminActor(); } catch (error) { return unauthorized(error); }
  if (!validId(applicationId)) return { success: false as const, error: "Application not found." };
  const parsed = parseScholarship(input?.scholarship);
  if (!parsed.ok) return { success: false as const, error: parsed.error };
  const email = input?.email !== false;
  const version = text(input?.offerVersion, 40);
  const expectedLetters = typeof input?.expectedLetters === "number" && Number.isInteger(input.expectedLetters) && input.expectedLetters >= 0 ? input.expectedLetters : null;
  const to = input?.to === undefined ? undefined : Array.isArray(input.to) && input.to.length <= 10 && input.to.every(address => typeof address === "string" && address.length <= 254) ? (input.to as string[]) : null;
  if (version === null || to === null || (email && expectedLetters === null)) return { success: false as const, error: "Close this window and open it again." };
  const expectedUpdatedAt = typeof input?.updatedAt === "string" ? input.updatedAt : undefined;

  const current = await prisma.application.findUnique({ where: { id: applicationId }, select: { status: true, stage: true, updatedAt: true, content: true, user: { select: { email: true } } } });
  if (!current) return { success: false as const, error: "Application not found." };
  const from = stepOf(current.status, current.stage);
  const moved = from !== "OFFERED" && from !== "ENROLLED";
  // The step change and the letter's claim check this again; checked here first so that nothing at all is saved from
  // an out-of-date window. A letter is built from the application (name, course, addresses), so emailing one needs the
  // current view too, also when the step does not move.
  if ((moved || email) && (!expectedUpdatedAt || new Date(expectedUpdatedAt).getTime() !== current.updatedAt.getTime())) return { success: false as const, error: "This record changed since you opened it. Close this window, refresh the list and try again." };
  if (email && !applicantRecipients({ accountEmail: current.user.email, form: parseApplicationForm(current.content) }).length) return { success: false as const, error: NO_ADDRESS };
  if (email) {
    try { await assertLettersAsSeen(applicationId, expectedLetters ?? 0); }
    catch (error) { return { success: false as const, error: offerErrorMessage(error, "The acceptance letters could not be read, so nothing was changed or emailed.") }; }
  }

  let offerVersion = version;
  let unavailable = false;
  try {
    ({ offerVersion } = await saveScholarship(applicationId, parsed.scholarship, actor, version));
  } catch (error) {
    // The tables are missing: an acceptance that needs neither a scholarship nor a letter must still be possible.
    if (!(offerTablesMissing(error) && !email && !parsed.scholarship && moved)) return { success: false as const, error: offerErrorMessage(error, "The scholarship could not be saved, so nothing was changed or emailed.") };
    unavailable = true;
  }
  let status = current.status, stage = current.stage, updatedAt = current.updatedAt;
  if (moved) {
    try {
      ({ updatedAt, status, stage } = await changeApplicationStep(applicationId, "OFFERED", actor, expectedUpdatedAt));
    } catch (error) {
      refreshApplicationViews();
      return { success: false as const, error: `${message(error, "Unable to change the step.")} The step was not changed and nothing was emailed${parsed.scholarship ? "; the scholarship you chose was saved" : ""}.` };
    }
  }
  refreshApplicationViews();
  const base = { success: true as const, status, stage, step: stepOf(status, stage), updatedAt: updatedAt.toISOString(), moved, scholarship: scholarshipLabel(parsed.scholarship) };
  if (!email) return { ...base, emailed: false, unconfirmed: false, recipients: [] as string[], letter: null, warning: unavailable ? "Moved to Passed interview. Scholarships and letters are not available on this deployment yet, so nothing else was saved or emailed." : null };
  try {
    const outcome = await emailAcceptanceLetter(applicationId, actor, { expectedLetters: expectedLetters ?? 0, expectedVersion: offerVersion, expectedUpdatedAt: updatedAt, to });
    refreshApplicationViews();
    if (!outcome.sent) return { ...base, emailed: false, unconfirmed: outcome.unconfirmed, recipients: outcome.recipients, letter: null, warning: letterWarning(outcome, moved) };
    return { ...base, emailed: true, unconfirmed: false, recipients: outcome.recipients, letter: { number: outcome.number, sentAt: outcome.sentAt.toISOString() }, warning: null };
  } catch (error) {
    return { ...base, emailed: false, unconfirmed: false, recipients: [] as string[], letter: null, warning: `${moved ? "Moved to Passed interview, but the" : "The"} acceptance letter was not emailed: ${offerErrorMessage(error, "it could not be sent.")}` };
  }
}

/** "Send again" for a letter whose sending was never confirmed (same text, same recipients; never a second copy within a day). */
export async function resendUnconfirmedAcceptanceLetter(letterId: string) {
  let actor: { id: string; name: string };
  try { actor = await adminActor(); } catch (error) { return unauthorized(error); }
  if (!validId(letterId)) return { success: false as const, error: "Letter not found." };
  try {
    const outcome = await resendUnconfirmedLetter(letterId, actor);
    refreshApplicationViews();
    if (!outcome.sent) return { success: false as const, error: letterWarning(outcome, false) };
    return { success: true as const, recipients: outcome.recipients, number: outcome.number };
  } catch (error) {
    return { success: false as const, error: offerErrorMessage(error, "The letter could not be sent again.") };
  }
}

/** Removes a letter whose sending was never confirmed, when admissions knows it did not reach the family. */
export async function discardUnconfirmedAcceptanceLetter(letterId: string) {
  let actor: { id: string; name: string };
  try { actor = await adminActor(); } catch (error) { return unauthorized(error); }
  if (!validId(letterId)) return { success: false as const, error: "Letter not found." };
  try {
    await discardUnconfirmedLetter(letterId, actor);
    refreshApplicationViews();
    return { success: true as const };
  } catch (error) {
    return { success: false as const, error: offerErrorMessage(error, "The letter could not be removed.") };
  }
}
