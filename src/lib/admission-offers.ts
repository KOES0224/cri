import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ADMISSIONS_EMAIL, SITE_ORIGIN, sendEmail } from "@/lib/notify";
import { splitEmails, validEmail } from "@/lib/contacts";
import { stepOf, stepWhere, type PipelineStep } from "@/lib/application-pipeline";
import { programFacts } from "@/lib/program-policy";
import { applicantRecipients, lockApplication, parseApplicationForm } from "@/lib/interviews";
import { acceptanceLetter, letterName, oneLine, replacesEarlier, scholarshipFromKey, scholarshipFromRow, scholarshipKey, scholarshipLabel, type Scholarship } from "@/lib/admission-offer";

/**
 * Admission offers in the database (wording and rules: src/lib/admission-offer.ts; see docs/admissions-automation.md):
 * - AdmissionOffer: the scholarship decided for an application (no row, or a null kind: none), and the last email
 *   attempt the mail provider refused.
 * - AcceptanceLetter: every acceptance letter, with the exact text, numbered per application.
 *
 * Nothing here runs inside the step-change transaction (src/lib/application-workflow.ts): the tables are new, and a
 * build of an older branch can drop them while they are empty (`prisma db push` runs on every build), which must never
 * block a step change. So list reads fail soft and say so (`available: false`: a screen then shows "unavailable",
 * never "no letter"), while everything on the way to an email reads strictly: when the scholarship or the letters
 * cannot be read for certain, no letter goes out.
 *
 * Sending is always an explicit admin action (the "Acceptance letter" dialog), never a side effect of a step change:
 * 1. Claim: one transaction locks the application, checks what the administrator's dialog showed (the scholarship's
 *    version and the number of letters), builds the letter and writes its row with `sentAt` empty.
 * 2. Send: after the commit, with the row's id as the idempotency key.
 * 3. The provider accepted: `sentAt` is set. The provider refused a first try: the row is deleted and the reason kept
 *    on the offer. The provider did not answer (or failed on its side): the row stays "not confirmed" (it may have
 *    reached the family) and can be sent again with the same key, which the provider drops as a repeat within a day.
 *    A refusal of such a second try proves nothing about the first, so the row stays "not confirmed" then too.
 * So a letter never reaches a family without a record, and a repeated or overlapping click cannot send a second copy.
 * Inside a transaction only the transaction's client is used (the pooled connection limit is one).
 */

export type OfferActor = { id: string; name: string };

const STALE = "This changed since you opened this window (another administrator may have saved it). Close the window and open it again.";
const TABLES_MISSING = "Scholarships and acceptance letters are not available on this deployment yet (their database tables are missing). Try again after the next deploy; nothing was emailed.";
const PREVIEW_ONLY = "This is a preview deployment: scholarships are saved and letters are emailed on criglobal.org only.";
export const NO_ADDRESS = "This application has no valid email address, so no letter can be emailed. Accept without emailing and tell the family another way.";
/** A claim this young is another request still sending; an older one is a send that was never confirmed. */
const SENDING_FOR_MS = 90_000;

export function offerTablesMissing(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2021" || error.code === "P2022");
}

/** An error as a message an administrator can act on: this module's own wording, never a database error's. */
export function offerErrorMessage(error: unknown, fallback: string): string {
  if (offerTablesMissing(error)) return TABLES_MISSING;
  if (!(error instanceof Error) || !error.message || error.name.startsWith("PrismaClient")) return fallback;
  return error.message;
}

/** Preview deployments share the production database: they must not write offers or email families. */
function refuseOnPreview() {
  if (process.env.VERCEL_ENV === "preview") throw new Error(PREVIEW_ONLY);
}

const addressesOf = (sentTo: string) => sentTo.split(",").map((address) => address.trim()).filter(Boolean);
const versionOf = (offer: { updatedAt: Date } | null | undefined) => (offer ? offer.updatedAt.toISOString() : "");
const logged = (what: string) => (error: unknown) => console.error(`[offers] ${what}:`, error instanceof Error ? error.message : error);

// ── what lists show ─────────────────────────────────────────────────────────────────────────────────────────────

export type OfferSummary = {
  /** The dialog was used for this application (a row exists), with or without a scholarship. */
  decided: boolean;
  scholarship: Scholarship | null;
  /** The last letter the mail provider accepted, the scholarship it named and a bounce reported for it. */
  letter: { number: number; sentAt: Date; sentTo: string[]; scholarship: Scholarship | null; bouncedTo: string | null } | null;
  /** A letter went out and the scholarship is no longer what that letter said. */
  changedSinceLetter: boolean;
  /** The newest letter was started but its sending was never confirmed: it may have reached the family. */
  unconfirmed: boolean;
  /** The last attempt was refused by the mail provider (nothing reached the family), and why. */
  failure: { error: string; at: Date | null } | null;
};

/**
 * Scholarship and letters per application, for lists (applications without a row or a letter are simply absent).
 * Fail-soft: when the tables cannot be read the lists keep working and `available` is false, so a screen says
 * "unavailable" instead of implying that nothing was sent.
 */
export async function offerSummariesFor(applicationIds: string[]): Promise<{ available: boolean; byId: Map<string, OfferSummary> }> {
  const byId = new Map<string, OfferSummary>();
  if (!applicationIds.length) return { available: true, byId };
  try {
    const [offers, letters] = await Promise.all([
      prisma.admissionOffer.findMany({ where: { applicationId: { in: applicationIds } }, select: { applicationId: true, scholarshipKind: true, scholarshipAmount: true, scholarshipCurrency: true, scholarshipPercent: true, letterError: true, letterTriedAt: true } }),
      prisma.acceptanceLetter.findMany({ where: { applicationId: { in: applicationIds } }, orderBy: { number: "desc" }, select: { applicationId: true, number: true, sentAt: true, sentTo: true, scholarship: true, bouncedTo: true } }),
    ]);
    const entry = (id: string) => {
      if (!byId.has(id)) byId.set(id, { decided: false, scholarship: null, letter: null, changedSinceLetter: false, unconfirmed: false, failure: null });
      return byId.get(id)!;
    };
    for (const offer of offers) {
      const summary = entry(offer.applicationId);
      summary.decided = true;
      summary.scholarship = scholarshipFromRow(offer);
      summary.failure = offer.letterError ? { error: offer.letterError, at: offer.letterTriedAt } : null;
    }
    const newest = new Set<string>();
    for (const letter of letters) {
      const summary = entry(letter.applicationId);
      if (!newest.has(letter.applicationId)) { newest.add(letter.applicationId); summary.unconfirmed = !letter.sentAt; }
      if (summary.letter || !letter.sentAt) continue; // newest first: the first accepted one is the last letter
      summary.letter = { number: letter.number, sentAt: letter.sentAt, sentTo: addressesOf(letter.sentTo), scholarship: scholarshipFromKey(letter.scholarship), bouncedTo: letter.bouncedTo };
      summary.changedSinceLetter = scholarshipKey(summary.scholarship) !== letter.scholarship;
    }
    return { available: true, byId };
  } catch (error) {
    logged("scholarship and letter details unavailable")(error);
    return { available: false, byId: new Map() };
  }
}

/** Applications with a scholarship ("Scholarship recipients" filter); null when the table cannot be read. */
export async function scholarshipApplicationIds(): Promise<string[] | null> {
  try {
    return (await prisma.admissionOffer.findMany({ where: { scholarshipKind: { not: null } }, select: { applicationId: true } })).map((row) => row.applicationId);
  } catch (error) { logged("scholarship list unavailable")(error); return null; }
}

/**
 * Applications whose acceptance letter needs a look now ("letter needs attention" filter): the last attempt was
 * refused, the newest letter was never confirmed, or the last letter that went out bounced. A newer letter that went
 * out clears the older ones' troubles. Null when the tables cannot be read.
 */
export async function letterAttentionApplicationIds(): Promise<string[] | null> {
  try {
    const [failed, letters] = await Promise.all([
      prisma.admissionOffer.findMany({ where: { letterError: { not: null } }, select: { applicationId: true } }),
      prisma.acceptanceLetter.findMany({ where: { OR: [{ sentAt: null }, { bouncedAt: { not: null } }] }, select: { applicationId: true } }),
    ]);
    const candidates = Array.from(new Set(letters.map((row) => row.applicationId)));
    const ids = new Set(failed.map((row) => row.applicationId));
    if (candidates.length) {
      const all = await prisma.acceptanceLetter.findMany({ where: { applicationId: { in: candidates } }, orderBy: { number: "desc" }, select: { applicationId: true, sentAt: true, bouncedAt: true } });
      const newest = new Set<string>(), lastSent = new Set<string>();
      for (const letter of all) {
        if (!newest.has(letter.applicationId)) { newest.add(letter.applicationId); if (!letter.sentAt) ids.add(letter.applicationId); }
        if (letter.sentAt && !lastSent.has(letter.applicationId)) { lastSent.add(letter.applicationId); if (letter.bouncedAt) ids.add(letter.applicationId); }
      }
    }
    if (!ids.size) return [];
    // Only while the application is accepted: a letter can be sent again, or a newer one emailed, from an accepted row
    // alone, so a failure left behind on an applicant who was moved elsewhere would ask for a look for ever.
    const accepted = await prisma.application.findMany({ where: { id: { in: Array.from(ids) }, OR: [stepWhere("OFFERED"), stepWhere("ENROLLED")] }, select: { id: true } });
    return accepted.map((row) => row.id);
  } catch (error) { logged("letter list unavailable")(error); return null; }
}

// ── the application as a letter sees it ─────────────────────────────────────────────────────────────────────────

type Client = Prisma.TransactionClient | typeof prisma;

type OfferApplication = {
  id: string;
  userId: string;
  studentId: string | null;
  step: PipelineStep;
  updatedAt: Date;
  programTitle: string;
  programCategory: string;
  programTuition: number | null;
  finalRegisteredCourse: string | null;
  accountEmail: string;
  accountName: string | null;
  accountRole: string;
  agency: string | null;
  form: Record<string, unknown>;
};

async function loadOfferApplication(client: Client, id: string): Promise<OfferApplication | null> {
  const app = await client.application.findUnique({
    where: { id },
    select: { id: true, userId: true, studentId: true, status: true, stage: true, updatedAt: true, content: true, finalRegisteredCourse: true, program: { select: { title: true, category: true, tuition: true } }, user: { select: { email: true, name: true, role: true, isAgency: true, agencyName: true } } },
  });
  if (!app) return null;
  return {
    id: app.id, userId: app.userId, studentId: app.studentId, step: stepOf(app.status, app.stage), updatedAt: app.updatedAt,
    programTitle: app.program.title, programCategory: app.program.category, programTuition: app.program.tuition, finalRegisteredCourse: app.finalRegisteredCourse,
    accountEmail: app.user.email, accountName: app.user.name, accountRole: app.user.role, agency: app.user.isAgency ? app.user.agencyName?.trim() || "agency account" : null,
    form: parseApplicationForm(app.content),
  };
}

const accepted = (step: PipelineStep) => step === "OFFERED" || step === "ENROLLED";

/** The CRI program a course belongs to, as programFacts names it; null for kinds it does not know. */
function programNameOf(category: string): string | null {
  const facts = programFacts({ category });
  return facts.kind === "other" ? null : facts.name;
}

/**
 * The course a letter names: the final course admissions set for the applicant (the sheet's "Final course", a program
 * title) when there is one, otherwise the program applied to; `appliedTitle` is set when they differ.
 */
async function letterCourse(client: Client, app: OfferApplication): Promise<{ course: { title: string; programName: string | null }; appliedTitle: string | null }> {
  const applied = oneLine(app.programTitle, 200);
  const final = oneLine(app.finalRegisteredCourse, 200);
  if (!final || final === applied) return { course: { title: applied, programName: programNameOf(app.programCategory) }, appliedTitle: null };
  // "Final course" is a title, not a program id: the CRI program is named only when every program of that title is of
  // the same kind (otherwise the letter uses the generic CRI wording).
  const titled = await client.program.findMany({ where: { title: app.finalRegisteredCourse ?? "" }, select: { category: true }, take: 20 });
  const names = new Set(titled.map((program) => programNameOf(program.category)));
  return { course: { title: final, programName: names.size === 1 ? Array.from(names)[0] : null }, appliedTitle: applied };
}

/**
 * The student's name on a letter: as typed in the application form. Without one, the account name only when the
 * account is the student's own (a guardian's or agency's account carries their name, not the student's).
 */
export function letterNameOf(app: { accountName: string | null; accountRole: string; form: Record<string, unknown> }) {
  return letterName({ first: app.form.studentFirstName, last: app.form.studentLastName, fallback: app.accountRole === "STUDENT" ? app.accountName : null, accountName: app.accountName });
}

export type LetterRecipient = { address: string; sources: Array<"account" | "student" | "parent"> };

/** Everyone the application names, each with where the address comes from (the dialog labels them). */
export function letterRecipients(app: { accountEmail: string | null; form: Record<string, unknown> }): LetterRecipient[] {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const parts: Array<["account" | "student" | "parent", string]> = [
    ["account", app.accountEmail?.trim().toLowerCase() ?? ""],
    ["student", splitEmails(text(app.form.studentEmail)).primary ?? ""],
    ["parent", splitEmails(text(app.form.parentEmail)).primary ?? ""],
  ];
  return applicantRecipients(app).map((address) => ({ address, sources: parts.filter(([, value]) => validEmail(value) && value === address).map(([source]) => source) }));
}

/** The letter page of an application in the family's portal (the link printed in the letter). */
export const portalLetterUrl = (applicationId: string) => `${SITE_ORIGIN}/acceptance/${applicationId}`;

// ── the dialog ──────────────────────────────────────────────────────────────────────────────────────────────────

export type LetterRecord = { id: string; number: number; startedAt: Date; sentAt: Date | null; sentTo: string[]; sentBy: string | null; scholarship: Scholarship | null; subject: string; body: string; bouncedTo: string | null; /** started less than 90 seconds ago and not confirmed yet */ sending: boolean };

/** Everything the "Acceptance letter" dialog shows. Strict: throws when the offer tables cannot be read. */
export type AcceptanceOffer = {
  applicationId: string;
  /** The name the letter prints ("" when it is worded without one) and a name that was left out as unusual. */
  studentName: string;
  nameLeftOut: string | null;
  /** The other way the form's two Korean name fields can be read (김민 + 김: 김민 or 김김민), when code cannot tell; else null. */
  nameCheck: string | null;
  accountName: string;
  /** Set when the account that applied is an agency: its letter copy and portal page go to the agency. */
  agency: string | null;
  course: { title: string; programName: string | null };
  appliedTitle: string | null;
  /** The program's tuition in US dollars, when it has one (to catch an unlikely scholarship amount). */
  tuition: number | null;
  step: PipelineStep;
  /** The tokens the dialog sends back: the application's `updatedAt` and the scholarship's version. */
  updatedAt: Date;
  offerVersion: string;
  recipients: LetterRecipient[];
  portalUrl: string;
  scholarship: Scholarship | null;
  /** Letters so far, newest first. */
  letters: LetterRecord[];
};

export async function acceptanceOfferFor(applicationId: string, now = new Date()): Promise<AcceptanceOffer | null> {
  const app = await loadOfferApplication(prisma, applicationId);
  if (!app) return null;
  const [offer, letters, named] = await Promise.all([
    prisma.admissionOffer.findUnique({ where: { applicationId } }),
    prisma.acceptanceLetter.findMany({ where: { applicationId }, orderBy: { number: "desc" }, take: 20 }),
    letterCourse(prisma, app),
  ]);
  const name = letterNameOf(app);
  return {
    applicationId,
    studentName: name.name,
    nameLeftOut: name.leftOut,
    nameCheck: name.check ?? null,
    accountName: oneLine(app.accountName, 120) || app.accountEmail,
    agency: app.agency,
    course: named.course,
    appliedTitle: named.appliedTitle,
    tuition: app.programTuition,
    step: app.step,
    updatedAt: app.updatedAt,
    offerVersion: versionOf(offer),
    recipients: letterRecipients(app),
    portalUrl: portalLetterUrl(applicationId),
    scholarship: scholarshipFromRow(offer),
    letters: letters.map((letter) => ({
      id: letter.id, number: letter.number, startedAt: letter.createdAt, sentAt: letter.sentAt, sentTo: addressesOf(letter.sentTo), sentBy: letter.sentBy,
      scholarship: scholarshipFromKey(letter.scholarship), subject: letter.subject, body: letter.body, bouncedTo: letter.bouncedTo,
      sending: !letter.sentAt && now.getTime() - letter.createdAt.getTime() < SENDING_FOR_MS,
    })),
  };
}

// ── scholarship ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Saves the scholarship decision (null: none). `expectedVersion` is the scholarship version the administrator's dialog
 * loaded ("" when there was no row): when someone else saved meanwhile, this is refused instead of overwriting their
 * decision or sending a letter with yesterday's scholarship. A row is written even for "none", so the lists can tell
 * an application decided through the dialog from one accepted before it existed. Returns the new version.
 */
export async function saveScholarship(applicationId: string, scholarship: Scholarship | null, actor: OfferActor, expectedVersion: string): Promise<{ offerVersion: string; changed: boolean }> {
  refuseOnPreview();
  return prisma.$transaction(async (tx) => {
    const app = await lockApplication(tx, applicationId);
    if (!app) throw new Error("Application not found.");
    const current = await tx.admissionOffer.findUnique({ where: { applicationId } });
    if (versionOf(current) !== expectedVersion) throw new Error(STALE);
    const before = scholarshipFromRow(current);
    const same = scholarshipKey(before) === scholarshipKey(scholarship) && Boolean(current?.scholarshipKind) === Boolean(scholarship);
    if (current && same) return { offerVersion: versionOf(current), changed: false };
    const fields = {
      scholarshipKind: scholarship?.kind ?? null,
      scholarshipAmount: scholarship?.kind === "AMOUNT" ? scholarship.amount : null,
      scholarshipCurrency: scholarship?.kind === "AMOUNT" ? scholarship.currency : null,
      scholarshipPercent: scholarship?.kind === "PERCENT" ? scholarship.percent : null,
      setBy: actor.name,
    };
    const saved = current
      ? await tx.admissionOffer.update({ where: { applicationId }, data: fields })
      : await tx.admissionOffer.create({ data: { applicationId, ...fields } });
    if (!same) {
      await tx.userActivity.create({ data: { userId: app.userId, adminName: actor.name, action: "SCHOLARSHIP", content: `Scholarship for application ${applicationId} changed by ${actor.name} (${actor.id}): ${scholarshipLabel(before) || "none"} → ${scholarshipLabel(scholarship) || "none"}.` } });
    }
    return { offerVersion: versionOf(saved), changed: !same };
  });
}

// ── acceptance letter ───────────────────────────────────────────────────────────────────────────────────────────

/** The highest letter number of an application, 0 when it has none (strict). */
async function lastLetterNumber(client: Client, applicationId: string): Promise<number> {
  return (await client.acceptanceLetter.aggregate({ where: { applicationId }, _max: { number: true } }))._max.number ?? 0;
}

const LETTER_JUST_SENT = "An acceptance letter was emailed for this application a moment ago, so nothing more was sent. Open this window again to see it; you can email another one from there.";

/**
 * Before anything is changed for an "Accept & email": the letter tables can be read and no letter was started since
 * the administrator's dialog counted them. Throws otherwise, so a step is never moved for a letter that cannot go out.
 */
export async function assertLettersAsSeen(applicationId: string, expectedLetters: number): Promise<void> {
  refuseOnPreview();
  const soFar = await lastLetterNumber(prisma, applicationId);
  if (soFar !== expectedLetters) throw new Error(soFar > expectedLetters ? LETTER_JUST_SENT : STALE);
}

export type LetterOutcome =
  | { sent: true; number: number; sentAt: Date; recipients: string[]; scholarship: Scholarship | null }
  /**
   * `unconfirmed`: the letter may have reached the family (the provider did not answer, or this was a second try of a
   * letter that was never confirmed); otherwise nothing did. `refused`: on such a second try, the provider did answer
   * and refused it, which says nothing about the first try.
   */
  | { sent: false; error: string; recipients: string[]; unconfirmed: boolean; refused?: boolean };

type Claim = { id: string; userId: string; number: number; subject: string; body: string; recipients: string[]; scholarship: Scholarship | null };

/**
 * Sends a claimed letter and settles its row: accepted, refused (row deleted, reason kept) or not confirmed (row kept).
 * `retry`: a second try of a letter that was never confirmed. A refusal then says nothing about the first try (the
 * daily limit may have been reached since, or the sender changed, which the mail service refuses under the same key),
 * so the row stays "not confirmed" and only the reason is noted.
 */
async function deliver(applicationId: string, claim: Claim, actor: OfferActor, now: Date, retry = false): Promise<LetterOutcome> {
  const mail = await sendEmail({ to: claim.recipients, subject: claim.subject, text: claim.body, replyTo: ADMISSIONS_EMAIL, idempotencyKey: `acceptance-${claim.id}` });
  if (mail.sent) {
    // The row already holds everything that was emailed; only the confirmation is added.
    await prisma.acceptanceLetter.update({ where: { id: claim.id }, data: { sentAt: now, resendId: mail.id ?? null }, select: { id: true } }).catch(logged("acceptance letter emailed, confirmation not stored"));
    await prisma.userActivity.create({ data: { userId: claim.userId, adminName: actor.name, action: "ACCEPTANCE_LETTER", content: `Acceptance letter${claim.number > 1 ? ` no. ${claim.number}` : ""} for application ${applicationId} emailed to ${claim.recipients.join(", ")} by ${actor.name} (${actor.id}). Scholarship named in it: ${scholarshipLabel(claim.scholarship) || "none"}.` } }).catch(logged("audit line of a letter"));
    return { sent: true, number: claim.number, sentAt: now, recipients: claim.recipients, scholarship: claim.scholarship };
  }
  const error = (mail.error || "unknown reason").slice(0, 300);
  if (mail.uncertain) return { sent: false, error, recipients: claim.recipients, unconfirmed: true };
  if (retry) {
    await prisma.admissionOffer.update({ where: { applicationId }, data: { letterTriedAt: now }, select: { applicationId: true } }).catch(logged("letter retry not noted"));
    return { sent: false, error, recipients: claim.recipients, unconfirmed: true, refused: true };
  }
  // Refused for certain: nothing reached the family. The claim goes, the reason stays on the offer for the lists.
  await prisma.acceptanceLetter.deleteMany({ where: { id: claim.id, sentAt: null } }).catch(logged("refused letter not removed"));
  await prisma.admissionOffer.update({ where: { applicationId }, data: { letterError: error, letterTriedAt: now }, select: { applicationId: true } }).catch(logged("letter failure not stored"));
  return { sent: false, error, recipients: claim.recipients, unconfirmed: false };
}

/**
 * Emails the acceptance letter of an accepted application (Passed interview, or Enrolled) with the scholarship saved
 * for it, to the addresses the administrator left ticked (`to`: a subset of what the application names; all of them
 * when left out). `expectedLetters`: how many letters the dialog listed; `expectedVersion`: the scholarship version it
 * holds; `expectedUpdatedAt`: the application's `updatedAt` it previewed the letter from. Throws for what must stop before any email (wrong step, no address, a change since the dialog loaded, a
 * letter being sent right now, missing tables, a preview deployment); otherwise returns what the mail provider did.
 */
export async function emailAcceptanceLetter(applicationId: string, actor: OfferActor, options: { expectedLetters: number; expectedVersion: string; expectedUpdatedAt?: Date | string; to?: string[]; now?: Date }): Promise<LetterOutcome> {
  refuseOnPreview();
  const now = options.now ?? new Date();
  const claim = await prisma.$transaction(async (tx): Promise<Claim> => {
    const locked = await lockApplication(tx, applicationId);
    if (!locked) throw new Error("Application not found.");
    // The letter is built from the application (name, course, addresses): when it changed since the window showed its
    // preview (the final course set in the sheet, for instance), the administrator reads the new preview first.
    if (options.expectedUpdatedAt !== undefined && new Date(options.expectedUpdatedAt).getTime() !== locked.updatedAt.getTime()) throw new Error(STALE);
    const app = await loadOfferApplication(tx, applicationId);
    if (!app) throw new Error("Application not found.");
    if (!accepted(app.step)) throw new Error("Only an accepted application (Passed interview or Enrolled) gets an acceptance letter.");
    // Strict reads under the lock: a failure stops the letter. It is never sent on a guess that there is no scholarship.
    const offer = await tx.admissionOffer.findUnique({ where: { applicationId } });
    if (versionOf(offer) !== options.expectedVersion) throw new Error(STALE);
    const letters = await tx.acceptanceLetter.findMany({ where: { applicationId }, orderBy: { number: "desc" }, select: { number: true, createdAt: true, sentAt: true, scholarship: true, body: true } });
    const soFar = letters[0]?.number ?? 0;
    if (soFar !== options.expectedLetters) throw new Error(soFar > options.expectedLetters ? LETTER_JUST_SENT : STALE);
    if (letters.some((letter) => !letter.sentAt && now.getTime() - letter.createdAt.getTime() < SENDING_FOR_MS)) throw new Error("A letter for this application is being sent right now. Wait a minute and open this window again.");
    const scholarship = scholarshipFromRow(offer);
    if (offer?.scholarshipKind && !scholarship) throw new Error("The saved scholarship could not be read, so no letter was emailed. Choose the scholarship again.");
    const allowed = applicantRecipients(app);
    const recipients = options.to ? allowed.filter((address) => options.to!.includes(address)) : allowed;
    if (options.to && options.to.some((address) => !allowed.includes(address))) throw new Error("The email addresses of this application changed since you opened this window. Close it and open it again.");
    if (!recipients.length) throw new Error(allowed.length ? "Tick at least one address to email the letter to." : NO_ADDRESS);
    const { course, appliedTitle } = await letterCourse(tx, app);
    const last = letters.find((letter) => letter.sentAt);
    const letter = acceptanceLetter({
      studentName: letterNameOf(app).name, course, appliedTitle, scholarship,
      portalUrl: portalLetterUrl(applicationId), registered: app.step === "ENROLLED",
      replaces: last ? { sentAt: last.sentAt!, changed: replacesEarlier(last, { scholarship, course }) } : null,
    });
    const number = soFar + 1;
    const row = await tx.acceptanceLetter.create({ data: { applicationId, number, createdAt: now, sentTo: recipients.join(", "), sentBy: actor.name, subject: letter.subject, body: letter.text, scholarship: scholarshipKey(scholarship) }, select: { id: true } });
    // The attempt is noted on the offer (its version moves, so a dialog opened before this letter cannot change the
    // scholarship unseen); an earlier failure is cleared.
    if (offer) await tx.admissionOffer.update({ where: { applicationId }, data: { letterError: null, letterTriedAt: now } });
    else await tx.admissionOffer.create({ data: { applicationId, setBy: actor.name, letterTriedAt: now } });
    return { id: row.id, userId: app.userId, number, subject: letter.subject, body: letter.text, recipients, scholarship };
  });
  return deliver(applicationId, claim, actor, now);
}

/**
 * "Send again" for a letter whose sending was never confirmed: the same row, text and recipients with the same key,
 * so the provider drops it as a repeat when the first try did reach it (within a day). The row is claimed again first
 * (its start time moves to now), so two "Send again" clicks, or a "Remove" beside one, never run at once. Refused
 * while the application is not accepted, while that letter is still being sent, and when the scholarship on record is
 * no longer what the letter says (then it is removed and a new letter emailed instead).
 */
export async function resendUnconfirmedLetter(letterId: string, actor: OfferActor, now = new Date()): Promise<LetterOutcome> {
  refuseOnPreview();
  const letter = await prisma.acceptanceLetter.findUnique({ where: { id: letterId } });
  if (!letter || letter.sentAt) throw new Error("That letter is not waiting to be sent again. Close this window and open it again.");
  const app = await loadOfferApplication(prisma, letter.applicationId);
  if (!app || !accepted(app.step)) throw new Error("Only an accepted application (Passed interview or Enrolled) gets an acceptance letter.");
  const offer = await prisma.admissionOffer.findUnique({ where: { applicationId: letter.applicationId } });
  if (scholarshipKey(scholarshipFromRow(offer)) !== letter.scholarship) throw new Error("The scholarship was changed after this letter was started, so it is not sent again as it is. Remove it (if you know it did not arrive) and email a new letter.");
  const claimed = await prisma.acceptanceLetter.updateMany({ where: { id: letterId, sentAt: null, createdAt: { lt: new Date(now.getTime() - SENDING_FOR_MS) } }, data: { createdAt: now } });
  if (claimed.count !== 1) throw new Error("This letter is being sent right now. Wait a minute and open this window again.");
  const outcome = await deliver(letter.applicationId, { id: letter.id, userId: app.userId, number: letter.number, subject: letter.subject, body: letter.body, recipients: addressesOf(letter.sentTo), scholarship: scholarshipFromKey(letter.scholarship) }, actor, now, true);
  // The try is over without a confirmation: release the claim, so the window shows the letter as "not confirmed" with
  // its buttons at once instead of "being sent right now" for another minute and a half. Only this try's own claim
  // (`createdAt: now`): when another try has claimed the row meanwhile, that try is still sending and keeps its claim.
  // The time written is never a recent one: the earlier time when it is old enough, else just past the sending window.
  if (!outcome.sent) {
    const idle = new Date(now.getTime() - SENDING_FOR_MS - 1000);
    await prisma.acceptanceLetter.updateMany({ where: { id: letterId, sentAt: null, createdAt: now }, data: { createdAt: letter.createdAt < idle ? letter.createdAt : idle } }).catch(logged("letter claim not released"));
  }
  return outcome;
}

/** Removes a letter whose sending was never confirmed, when admissions knows it did not arrive; the person record keeps a line about it. */
export async function discardUnconfirmedLetter(letterId: string, actor: OfferActor, now = new Date()): Promise<void> {
  refuseOnPreview();
  const letter = await prisma.acceptanceLetter.findUnique({ where: { id: letterId }, select: { applicationId: true, number: true, sentTo: true, scholarship: true, application: { select: { userId: true } } } });
  const removed = await prisma.acceptanceLetter.deleteMany({ where: { id: letterId, sentAt: null, createdAt: { lt: new Date(now.getTime() - SENDING_FOR_MS) } } });
  if (!letter || removed.count !== 1) throw new Error("That letter cannot be removed. Close this window and open it again.");
  await prisma.userActivity.create({ data: { userId: letter.application.userId, adminName: actor.name, action: "ACCEPTANCE_LETTER", content: `Acceptance letter no. ${letter.number} for application ${letter.applicationId}, whose sending was never confirmed, was removed from the record by ${actor.name} (${actor.id}) as not delivered. It was addressed to ${letter.sentTo} and named this scholarship: ${scholarshipLabel(scholarshipFromKey(letter.scholarship)) || "none"}.` } }).catch(logged("audit line of a removed letter"));
}

/**
 * The letter on record that a family may hold, for the question asked before an application leaves Passed interview:
 * the last one that went out, else one whose sending was never confirmed (`sentAt` null: it may have arrived).
 * Null when there is none, and when the tables cannot be read.
 */
export async function letterFamilyMayHold(applicationId: string): Promise<{ number: number; sentAt: Date | null; sentTo: string[] } | null> {
  try {
    const letters = await prisma.acceptanceLetter.findMany({ where: { applicationId }, orderBy: { number: "desc" }, select: { number: true, sentAt: true, sentTo: true } });
    const letter = letters.find((row) => row.sentAt) ?? letters[0];
    return letter ? { number: letter.number, sentAt: letter.sentAt, sentTo: addressesOf(letter.sentTo) } : null;
  } catch (error) { logged("acceptance letters unavailable")(error); return null; }
}

/**
 * A bounce reported by the mail provider for one of our letters (src/app/api/webhooks/resend), found by the id the
 * provider gave the email. The day of the first report is kept; an address reported later for the same letter is added
 * to the list, and a repeated report changes nothing. Returns how many letters were changed.
 */
export async function markLetterBounced(resendId: string, addresses: string[], now = new Date()): Promise<number> {
  if (!resendId) return 0;
  try {
    const reported = addresses.map((address) => address.trim().toLowerCase()).filter(Boolean);
    const letters = await prisma.acceptanceLetter.findMany({ where: { resendId }, select: { id: true, bouncedAt: true, bouncedTo: true } });
    let changed = 0;
    for (const letter of letters) {
      const known = addressesOf(letter.bouncedTo ?? "");
      const all = Array.from(new Set([...known, ...reported]));
      if (letter.bouncedAt && all.length === known.length) continue;
      await prisma.acceptanceLetter.update({ where: { id: letter.id }, data: { bouncedAt: letter.bouncedAt ?? now, bouncedTo: all.join(", ").slice(0, 500) || null } });
      changed += 1;
    }
    return changed;
  } catch (error) { logged("letter bounce not stored")(error); return 0; }
}

// ── the family's portal ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Which letters the family may read: the last one the provider accepted, while the scholarship is still what that
 * letter says (after a change the old letter is hidden until the new one is emailed).
 */
async function currentLetters(applicationIds: string[]): Promise<Map<string, { sentAt: Date; subject: string; body: string }>> {
  const map = new Map<string, { sentAt: Date; subject: string; body: string }>();
  if (!applicationIds.length) return map;
  const [letters, offers] = await Promise.all([
    prisma.acceptanceLetter.findMany({ where: { applicationId: { in: applicationIds }, sentAt: { not: null } }, orderBy: { number: "desc" }, select: { applicationId: true, sentAt: true, subject: true, body: true, scholarship: true } }),
    prisma.admissionOffer.findMany({ where: { applicationId: { in: applicationIds } }, select: { applicationId: true, scholarshipKind: true, scholarshipAmount: true, scholarshipCurrency: true, scholarshipPercent: true } }),
  ]);
  const saved = new Map(offers.map((offer) => [offer.applicationId, scholarshipKey(scholarshipFromRow(offer))]));
  const seen = new Set<string>();
  for (const letter of letters) {
    if (seen.has(letter.applicationId)) continue;
    seen.add(letter.applicationId);
    if (letter.scholarship === (saved.get(letter.applicationId) ?? "")) map.set(letter.applicationId, { sentAt: letter.sentAt!, subject: letter.subject, body: letter.body });
  }
  return map;
}

/**
 * The letter page of the family's portal: for the account that applied or the student account the application is
 * for, while it is accepted. Guardians linked later, agency accounts among them, do not get it: it may name a
 * scholarship. Null for every refusal alike (and when the tables cannot be read), so the page answers them the same.
 */
export async function portalLetterFor(applicationId: string, viewerId: string): Promise<{ sentAt: Date; subject: string; body: string } | null> {
  const app = await prisma.application.findUnique({ where: { id: applicationId }, select: { userId: true, studentId: true, status: true, stage: true } });
  if (!app || (app.userId !== viewerId && app.studentId !== viewerId) || !accepted(stepOf(app.status, app.stage))) return null;
  try { return (await currentLetters([applicationId])).get(applicationId) ?? null; }
  catch (error) { logged("acceptance letter unavailable")(error); return null; }
}

/** Which of these (accepted) applications have a letter the family may read: the applicant's list links to them. Fail-soft. */
export async function applicationsWithPortalLetter(applicationIds: string[]): Promise<Set<string>> {
  try { return new Set((await currentLetters(applicationIds)).keys()); }
  catch (error) { logged("acceptance letters unavailable")(error); return new Set(); }
}
