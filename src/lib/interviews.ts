import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SITE_ORIGIN } from "@/lib/notify";
import { splitEmails, validEmail } from "@/lib/contacts";
import { stepFields, stepOf, stepWhere } from "@/lib/application-pipeline";
import { AUTOMATIC_ACTOR, changeApplication } from "@/lib/application-workflow";
import { BOOKING_LEAD_MS, REMINDER_MIN_LEAD_MS, REMINDER_WINDOW_MS, applicantCanChange, buildSlots, findOverlap, formatSlotEn, kstDateKey, reminderDue, validTimeZone, type SlotPlan, type SlotPlanError } from "@/lib/interview-slots";
import { RELEASED_SLOT } from "@/lib/interview-rules";
import { validInviteToken } from "@/lib/interview-link";
import { buildIcs } from "@/lib/ics";
import { cancelInterviewEvent, createInterviewEvent, moveInterviewEvent } from "@/lib/google-calendar";
import { notifyAdmissionsInterview, sendInterviewBookedMail, sendInterviewCancelledMail, sendInterviewInviteMail, sendInterviewReminderMail, type InterviewMailApp, type InterviewMailSlot } from "@/lib/interview-mail";

/**
 * In-house interview scheduling (a small Calendly):
 * 1. Admissions offers times at /dashboard/interviews (InterviewSlot rows, one applicant each).
 * 2. "Pass screening & send interview link" moves an application to Passed screening and emails a link
 *    /interview/<token> (InterviewInvite). Sending a new link switches the older ones off. The link only sets a cookie
 *    and redirects to /interview?v=<ref> (src/lib/interview-link.ts), so the token never sits in a page address.
 * 3. The applicant books a time there: at least 12 hours ahead, and may change or cancel it until 6 hours before.
 *    Booking claims the slot with one conditional update, so two people can never hold the same time, and an
 *    application holds at most one slot (unique applicationId). After the commit (best effort): a Google Calendar
 *    event with a Meet link (or the slot's fixed link), a confirmation email (with an .ics file when Google did not
 *    send an invitation) and a note to admissions.
 * 4. Every 15 minutes (/api/cron/interviews), and whenever an admin opens Applications or Interviews: applications
 *    whose booked interview has ended move to Interview done (actor "Automatic"), and bookings made more than a day
 *    ahead get one reminder about 24 hours before.
 * Step changes made by admins release or keep bookings by the rules in src/lib/interview-rules.ts.
 */

// ── links ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** 32 random bytes, base64url: 43 characters. */
export function newInviteToken(): string {
  return randomBytes(32).toString("base64url");
}

export { validInviteToken };

export function interviewUrl(token: string): string {
  return `${SITE_ORIGIN}/interview/${token}`;
}

/** Slot ids are cuids; anything else is refused before a database read. */
export function validSlotId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z0-9]{8,40}$/i.test(id);
}

// ── application context ─────────────────────────────────────────────────────────────────────────────────────────

export type InterviewApplication = {
  id: string;
  userId: string;
  programId: string;
  status: string;
  stage: string;
  updatedAt: Date;
  programTitle: string;
  accountEmail: string;
  accountName: string | null;
  form: Record<string, unknown>;
};

export function parseApplicationForm(content: string | null | undefined): Record<string, unknown> {
  try {
    const parsed = JSON.parse(content || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export async function loadInterviewApplication(id: string): Promise<InterviewApplication | null> {
  const app = await prisma.application.findUnique({
    where: { id },
    select: { id: true, userId: true, programId: true, status: true, stage: true, updatedAt: true, content: true, program: { select: { title: true } }, user: { select: { email: true, name: true } } },
  });
  if (!app) return null;
  return { id: app.id, userId: app.userId, programId: app.programId, status: app.status, stage: app.stage, updatedAt: app.updatedAt, programTitle: app.program.title, accountEmail: app.user.email, accountName: app.user.name, form: parseApplicationForm(app.content) };
}

/** Everyone the application names: the account email plus the student and parent emails typed in the form. */
export function applicantRecipients(app: { accountEmail: string | null; form: Record<string, unknown> }): string[] {
  const all = [app.accountEmail?.trim().toLowerCase() ?? "", splitEmails(text(app.form.studentEmail)).primary ?? "", splitEmails(text(app.form.parentEmail)).primary ?? ""];
  return Array.from(new Set(all.filter(validEmail)));
}

/** The student's name as typed in the form, else the account name. */
export function studentNameOf(app: { accountName: string | null; form: Record<string, unknown> }): string {
  return `${text(app.form.studentFirstName)} ${text(app.form.studentLastName)}`.trim() || app.accountName?.trim() || "";
}

function mailApp(app: InterviewApplication): InterviewMailApp {
  return { id: app.id, programTitle: app.programTitle, studentName: studentNameOf(app), recipients: applicantRecipients(app), accountEmail: app.accountEmail, userId: app.userId };
}

// ── invitations ─────────────────────────────────────────────────────────────────────────────────────────────────

export async function activeInvite(applicationId: string) {
  return prisma.interviewInvite.findFirst({ where: { applicationId, revokedAt: null }, orderBy: { sentAt: "desc" } });
}

/** A new link for the application; older links stop working. `sentTo` stays empty until an email with it went out. */
export async function createInvite(applicationId: string, options: { createdBy?: string | null } = {}): Promise<{ token: string; url: string }> {
  const token = newInviteToken();
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    // One at a time per application, so two clicks never leave two live links.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`interview-invite:${applicationId}`}))`;
    await tx.interviewInvite.updateMany({ where: { applicationId, revokedAt: null }, data: { revokedAt: now } });
    await tx.interviewInvite.create({ data: { token, applicationId, sentTo: null, sentAt: now, createdBy: options.createdBy ?? null } });
  });
  return { token, url: interviewUrl(token) };
}

async function requireScreened(applicationId: string): Promise<InterviewApplication> {
  const app = await loadInterviewApplication(applicationId);
  if (!app) throw new Error("Application not found.");
  if (stepOf(app.status, app.stage) !== "SCREENED") throw new Error("Move the application to Passed screening first.");
  return app;
}

/** The current link, or a new one when there is none (for "Copy link": nothing is emailed). */
export async function ensureInvite(applicationId: string, createdBy: string | null = null): Promise<{ token: string; url: string }> {
  await requireScreened(applicationId);
  const current = await activeInvite(applicationId);
  return current ? { token: current.token, url: interviewUrl(current.token) } : createInvite(applicationId, { createdBy });
}

/**
 * Emails the scheduling link. With `reuse`, the current link is sent again (so earlier emails keep working); without
 * it, or when there is none, a new link replaces the old ones. `sentTo` and `sentAt` are written only once the email
 * went out, so the admin list never shows a link as emailed when the send failed ("Link made, not emailed").
 */
export async function sendInvite(applicationId: string, options: { createdBy?: string | null; reuse?: boolean } = {}): Promise<{ token: string; url: string; recipients: string[]; sent: boolean; error?: string }> {
  const app = await requireScreened(applicationId);
  const recipients = applicantRecipients(app);
  if (!recipients.length) throw new Error("This application has no valid email address. Use Copy link and send it another way.");
  const current = options.reuse ? await activeInvite(applicationId) : null;
  const token = current ? current.token : (await createInvite(applicationId, { createdBy: options.createdBy })).token;
  const mail = await sendInterviewInviteMail({ app: mailApp(app), url: interviewUrl(token), token });
  if (mail.sent) await prisma.interviewInvite.updateMany({ where: { token }, data: { sentAt: new Date(), sentTo: recipients.join(", ") } });
  return { token, url: interviewUrl(token), recipients, sent: mail.sent, error: mail.error };
}

// ── slots ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The times an application of this program may book: far enough ahead, its program's or any program's, not taken. */
function openSlotWhere(programId: string, now: Date): Prisma.InterviewSlotWhereInput {
  return { applicationId: null, startsAt: { gt: new Date(now.getTime() + BOOKING_LEAD_MS) }, OR: [{ programId: null }, { programId }] };
}

export async function openSlotsFor(app: { programId: string }, now = new Date()) {
  return prisma.interviewSlot.findMany({ where: openSlotWhere(app.programId, now), orderBy: { startsAt: "asc" }, take: 300, select: { id: true, startsAt: true, endsAt: true } });
}

/** How many times an applicant of this program could book right now (the same filter as the applicant's page). */
export async function openSlotCount(programId: string, now = new Date()): Promise<number> {
  return prisma.interviewSlot.count({ where: openSlotWhere(programId, now) });
}

/** openSlotCount for several programs at once (admin list): program id → bookable times. */
export async function openSlotCounts(programIds: string[], now = new Date()): Promise<Map<string, number>> {
  const ids = Array.from(new Set(programIds));
  const counts = new Map(ids.map((id) => [id, 0]));
  if (!ids.length) return counts;
  const rows = await prisma.interviewSlot.groupBy({
    by: ["programId"],
    where: { applicationId: null, startsAt: { gt: new Date(now.getTime() + BOOKING_LEAD_MS) }, OR: [{ programId: null }, { programId: { in: ids } }] },
    _count: { _all: true },
  });
  const any = rows.find((row) => row.programId === null)?._count._all ?? 0;
  for (const id of ids) counts.set(id, any + (rows.find((row) => row.programId === id)?._count._all ?? 0));
  return counts;
}

const PLAN_ERRORS: Record<SlotPlanError, string> = {
  date: "Enter a valid date.",
  time: "Enter the start and end times as HH:MM.",
  order: "The end time must be after the start time.",
  length: "Choose an interview length of 15, 20, 30, 45 or 60 minutes.",
  gap: "Choose a gap of 0, 5, 10 or 15 minutes.",
  none: "No interview fits between those times. Make the window longer or the interviews shorter.",
  tooMany: "That makes more than 48 interviews. Add them in two parts.",
  past: "Those times have already passed.",
};

/** Admin: times from one "date, from, to, length, gap" entry. Refused as a whole when any of them overlaps a time that exists. */
export async function createSlots(input: SlotPlan & { programId: string | null; meetingUrl: string | null; note: string | null; createdBy: string | null }, now = new Date()): Promise<{ ok: true; created: number } | { ok: false; error: string }> {
  const built = buildSlots(input, now);
  if ("error" in built) return { ok: false, error: PLAN_ERRORS[built.error] };
  const first = built.slots[0], last = built.slots[built.slots.length - 1];
  try {
    return await prisma.$transaction(async (tx) => {
      // Two admins adding times at once must not both pass the overlap check.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('interview-slots'))`;
      const existing = await tx.interviewSlot.findMany({ where: { startsAt: { lt: last.endsAt }, endsAt: { gt: first.startsAt } }, select: { id: true, startsAt: true, endsAt: true } });
      const clash = findOverlap(built.slots, existing);
      if (clash) return { ok: false as const, error: `${formatSlotEn(clash.candidate.startsAt, clash.candidate.endsAt)} overlaps an existing time (${formatSlotEn(clash.existing.startsAt, clash.existing.endsAt)}). Nothing was added.` };
      const created = await tx.interviewSlot.createMany({ data: built.slots.map((slot) => ({ startsAt: slot.startsAt, endsAt: slot.endsAt, programId: input.programId, meetingUrl: input.meetingUrl, note: input.note, createdBy: input.createdBy })) });
      return { ok: true as const, created: created.count };
    });
  } catch (error) {
    console.error("[interviews] create slots failed:", error instanceof Error ? error.message : error);
    return { ok: false, error: "The times could not be saved. Please try again." };
  }
}

/** Admin: removes a time nobody booked. */
export async function deleteOpenSlot(id: string): Promise<boolean> {
  if (!validSlotId(id)) return false;
  const removed = await prisma.interviewSlot.deleteMany({ where: { id, applicationId: null } });
  return removed.count === 1;
}

// ── booking ─────────────────────────────────────────────────────────────────────────────────────────────────────

export type BookingCode = "invalidLink" | "linkInactive" | "notScreened" | "slotTaken" | "tooLateToChange" | "failed";
export type BookedSlot = { id: string; startsAt: Date; endsAt: Date; meetingLink: string | null };
export type BookingResult = { ok: true; unchanged: boolean; changed: boolean; slot: BookedSlot } | { ok: false; code: BookingCode };

class Refused extends Error {
  constructor(readonly code: BookingCode | CancelCode) { super(code); }
}

type LockedApplication = { id: string; userId: string; programId: string; status: string; stage: string; updatedAt: Date };

async function lockApplication(tx: Prisma.TransactionClient, id: string): Promise<LockedApplication | null> {
  const rows = await tx.$queryRaw<LockedApplication[]>`SELECT "id", "userId", "programId", "status", "stage", "updatedAt" FROM "Application" WHERE "id" = ${id} FOR UPDATE`;
  return rows[0] ?? null;
}

type SlotRow = { id: string; startsAt: Date; endsAt: Date; meetingUrl: string | null; meetLink: string | null; calendarEventId: string | null; bookedAt: Date | null; bookedTimeZone: string | null };

function meetingLinkOf(slot: { meetingUrl: string | null; meetLink: string | null }): string | null {
  return slot.meetingUrl || slot.meetLink || null;
}

/** The .ics for a booking: the same UID in the email attachment and the download, so adding both updates one entry. */
export function interviewIcs(input: { slot: { id: string; startsAt: Date; endsAt: Date; bookedAt: Date | null; meetingLink: string | null }; programTitle: string; url: string }): string {
  const { slot } = input;
  return buildIcs({
    uid: `interview-${slot.id}-${slot.bookedAt ? slot.bookedAt.getTime() : 0}@criglobal.org`,
    start: slot.startsAt,
    end: slot.endsAt,
    summary: "CRI admissions interview",
    description: [`CRI admissions interview · ${input.programTitle}`, slot.meetingLink ? `Join: ${slot.meetingLink}` : "The meeting link will be emailed before the interview.", `Change or cancel (until 6 hours before): ${input.url}`].join("\n"),
    location: slot.meetingLink,
    url: slot.meetingLink || input.url,
  });
}

/**
 * Books (or moves) the applicant's interview. One transaction: the application row is locked, so bookings of one
 * application run one at a time; an earlier booking is released first (refused within 6 hours of its start) and the
 * new slot is claimed with a conditional update. When the claim fails the transaction rolls back and the earlier
 * booking stays.
 */
export async function bookSlot(token: string, slotId: string, options: { now?: Date; timeZone?: string | null } = {}): Promise<BookingResult> {
  if (!validInviteToken(token)) return { ok: false, code: "invalidLink" };
  if (!validSlotId(slotId)) return { ok: false, code: "slotTaken" };
  const now = options.now ?? new Date();
  let outcome: { app: LockedApplication; slot: SlotRow; previous: SlotRow | null; unchanged: boolean };
  try {
    outcome = await prisma.$transaction(async (tx) => {
      const invite = await tx.interviewInvite.findUnique({ where: { token } });
      if (!invite || invite.revokedAt) throw new Refused("linkInactive");
      const app = await lockApplication(tx, invite.applicationId);
      if (!app) throw new Refused("linkInactive");
      if (stepOf(app.status, app.stage) !== "SCREENED") throw new Refused("notScreened");
      const held = await tx.interviewSlot.findUnique({ where: { applicationId: app.id } });
      if (held?.id === slotId) return { app, slot: held, previous: null, unchanged: true };
      if (held) {
        if (!applicantCanChange(held.startsAt, now)) throw new Refused("tooLateToChange");
        await tx.interviewSlot.update({ where: { id: held.id }, data: RELEASED_SLOT });
      }
      const claimed = await tx.interviewSlot.updateMany({
        where: { id: slotId, applicationId: null, startsAt: { gt: new Date(now.getTime() + BOOKING_LEAD_MS) }, OR: [{ programId: null }, { programId: app.programId }] },
        data: { applicationId: app.id, bookedAt: now, bookedTimeZone: options.timeZone && validTimeZone(options.timeZone) ? options.timeZone : null, calendarEventId: null, meetLink: null, reminderSentAt: null },
      });
      if (claimed.count !== 1) throw new Refused("slotTaken");
      const slot = await tx.interviewSlot.findUniqueOrThrow({ where: { id: slotId } });
      await tx.application.update({ where: { id: app.id }, data: { interviewDate: slot.startsAt, updatedAt: new Date(Math.max(now.getTime(), app.updatedAt.getTime() + 1)) } });
      await tx.userActivity.create({ data: { userId: app.userId, adminName: "Applicant", action: "INTERVIEW", content: held ? `Interview moved by the applicant: ${formatSlotEn(held.startsAt, held.endsAt)} → ${formatSlotEn(slot.startsAt, slot.endsAt)} (application ${app.id}).` : `Interview booked by the applicant: ${formatSlotEn(slot.startsAt, slot.endsAt)} (application ${app.id}).` } });
      return { app, slot, previous: held, unchanged: false };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code as BookingCode };
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { ok: false, code: "slotTaken" };
    console.error("[interviews] booking failed:", error instanceof Error ? error.message : error);
    return { ok: false, code: "failed" };
  }
  if (outcome.unchanged) return { ok: true, unchanged: true, changed: false, slot: { id: outcome.slot.id, startsAt: outcome.slot.startsAt, endsAt: outcome.slot.endsAt, meetingLink: meetingLinkOf(outcome.slot) } };
  const meetingLink = await afterBooking(outcome.app.id, outcome.slot, outcome.previous, token, options.timeZone ?? null);
  return { ok: true, unchanged: false, changed: Boolean(outcome.previous), slot: { id: outcome.slot.id, startsAt: outcome.slot.startsAt, endsAt: outcome.slot.endsAt, meetingLink } };
}

/** Calendar event and emails after a booking committed. Never throws; returns the meeting link known now. */
async function afterBooking(applicationId: string, slot: SlotRow, previous: SlotRow | null, token: string, timeZone: string | null): Promise<string | null> {
  try {
    const app = await loadInterviewApplication(applicationId);
    if (!app) return meetingLinkOf(slot);
    const url = interviewUrl(token);
    const mail = mailApp(app);
    let eventId: string | null = null, meetLink: string | null = null;
    // A moved booking keeps its Google event (and Meet room) when the meeting setup is the same.
    if (previous?.calendarEventId) {
      if ((previous.meetingUrl || null) === (slot.meetingUrl || null) && (await moveInterviewEvent(previous.calendarEventId, slot.startsAt, slot.endsAt))) {
        eventId = previous.calendarEventId;
        meetLink = previous.meetLink;
      } else {
        await cancelInterviewEvent(previous.calendarEventId);
      }
    }
    if (!eventId) {
      const created = await createInterviewEvent({
        requestId: `cri-${slot.id}-${slot.bookedAt ? slot.bookedAt.getTime() : Date.now()}`,
        summary: `CRI admissions interview${mail.studentName ? ` · ${mail.studentName}` : ""}`,
        description: [`CRI admissions interview · ${app.programTitle}`, `Change or cancel (until 6 hours before): ${url}`].join("\n"),
        start: slot.startsAt,
        end: slot.endsAt,
        attendees: mail.recipients,
        meetingUrl: slot.meetingUrl,
      });
      if (created) { eventId = created.eventId; meetLink = created.meetLink; }
    }
    if (eventId) {
      // Stored only while this booking still stands; otherwise the event just made is removed again.
      const stored = await prisma.interviewSlot.updateMany({ where: { id: slot.id, applicationId, bookedAt: slot.bookedAt }, data: { calendarEventId: eventId, meetLink } });
      if (stored.count !== 1) { await cancelInterviewEvent(eventId); return meetingLinkOf(slot); }
    }
    const link = slot.meetingUrl || meetLink;
    const mailSlot: InterviewMailSlot = { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, bookedAt: slot.bookedAt, meetingLink: link };
    const ics = eventId ? null : interviewIcs({ slot: mailSlot, programTitle: app.programTitle, url });
    const before = previous ? { startsAt: previous.startsAt, endsAt: previous.endsAt } : null;
    await sendInterviewBookedMail({ app: mail, slot: mailSlot, url, previous: before, calendarInvite: Boolean(eventId), ics, timeZone });
    await notifyAdmissionsInterview({ kind: previous ? "changed" : "booked", by: "applicant", app: mail, slot: mailSlot, previous: before });
    return link;
  } catch (error) {
    console.error("[interviews] after-booking steps failed:", error instanceof Error ? error.message : error);
    return meetingLinkOf(slot);
  }
}

export type CancelCode = "invalidLink" | "linkInactive" | "notScreened" | "noBooking" | "tooLateToChange" | "started" | "failed";

/**
 * Cancels a booking. The applicant (through their link) may do it until 6 hours before; admissions until it starts.
 * The slot is free again, the Google event is deleted (Google tells the attendees) and the applicant is emailed the
 * same link to choose another time while the application is still at Passed screening.
 */
async function cancelBooking(applicationId: string, by: "applicant" | "admin", actorName: string, now: Date): Promise<{ ok: true } | { ok: false; code: CancelCode }> {
  let outcome: { app: LockedApplication; slot: SlotRow };
  try {
    outcome = await prisma.$transaction(async (tx) => {
      const app = await lockApplication(tx, applicationId);
      if (!app) throw new Refused("noBooking");
      if (by === "applicant" && stepOf(app.status, app.stage) !== "SCREENED") throw new Refused("notScreened");
      const slot = await tx.interviewSlot.findUnique({ where: { applicationId } });
      if (!slot) throw new Refused("noBooking");
      if (by === "applicant" && !applicantCanChange(slot.startsAt, now)) throw new Refused("tooLateToChange");
      if (by === "admin" && slot.startsAt.getTime() <= now.getTime()) throw new Refused("started");
      await tx.interviewSlot.update({ where: { id: slot.id }, data: RELEASED_SLOT });
      await tx.application.update({ where: { id: app.id }, data: { interviewDate: null, updatedAt: new Date(Math.max(now.getTime(), app.updatedAt.getTime() + 1)) } });
      await tx.userActivity.create({ data: { userId: app.userId, adminName: actorName, action: "INTERVIEW", content: `Interview booking cancelled by ${by === "admin" ? `admissions (${actorName})` : "the applicant"}: ${formatSlotEn(slot.startsAt, slot.endsAt)} (application ${app.id}).` } });
      return { app, slot };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code as CancelCode };
    console.error("[interviews] cancel failed:", error instanceof Error ? error.message : error);
    return { ok: false, code: "failed" };
  }
  try {
    const screened = stepOf(outcome.app.status, outcome.app.stage) === "SCREENED";
    if (outcome.slot.calendarEventId) await cancelInterviewEvent(outcome.slot.calendarEventId, { notify: screened });
    const app = await loadInterviewApplication(applicationId);
    if (app && screened) {
      const invite = await activeInvite(applicationId);
      const token = invite?.token ?? (await createInvite(applicationId, { createdBy: by === "admin" ? actorName : null })).token;
      const mail = mailApp(app);
      const mailSlot: InterviewMailSlot = { id: outcome.slot.id, startsAt: outcome.slot.startsAt, endsAt: outcome.slot.endsAt, bookedAt: outcome.slot.bookedAt, meetingLink: meetingLinkOf(outcome.slot) };
      await sendInterviewCancelledMail({ app: mail, slot: mailSlot, url: interviewUrl(token), by, timeZone: outcome.slot.bookedTimeZone });
      if (by === "applicant") await notifyAdmissionsInterview({ kind: "cancelled", by, app: mail, slot: mailSlot });
    }
  } catch (error) {
    console.error("[interviews] after-cancel steps failed:", error instanceof Error ? error.message : error);
  }
  return { ok: true };
}

export async function cancelBookingByToken(token: string, now = new Date()): Promise<{ ok: true } | { ok: false; code: CancelCode }> {
  if (!validInviteToken(token)) return { ok: false, code: "invalidLink" };
  const invite = await prisma.interviewInvite.findUnique({ where: { token } });
  if (!invite || invite.revokedAt) return { ok: false, code: "linkInactive" };
  return cancelBooking(invite.applicationId, "applicant", "Applicant", now);
}

export async function cancelBookingByAdmin(applicationId: string, actorName: string, now = new Date()): Promise<{ ok: true } | { ok: false; code: CancelCode }> {
  return cancelBooking(applicationId, "admin", actorName, now);
}

// ── automation ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Applications at Passed screening whose booked interview has ended move to Interview done (actor "Automatic").
 * Idempotent: a moved application is no longer at Passed screening. A record that changed meanwhile is left for the
 * next run.
 */
export async function completePastInterviews(now = new Date()): Promise<{ completed: number; failed: number }> {
  const screened = await prisma.application.findMany({ where: stepWhere("SCREENED"), select: { id: true } });
  if (!screened.length) return { completed: 0, failed: 0 };
  const ended = await prisma.interviewSlot.findMany({ where: { applicationId: { in: screened.map((app) => app.id) }, endsAt: { lte: now } }, select: { applicationId: true } });
  let completed = 0, failed = 0;
  for (const { applicationId } of ended) {
    if (!applicationId) continue;
    try {
      const current = await prisma.application.findUnique({ where: { id: applicationId }, select: { status: true, stage: true, updatedAt: true } });
      if (!current || stepOf(current.status, current.stage) !== "SCREENED") continue;
      await changeApplication(applicationId, stepFields("INTERVIEWED"), AUTOMATIC_ACTOR, current.updatedAt);
      completed++;
    } catch (error) {
      failed++;
      console.error("[interviews] could not mark an interview done:", error instanceof Error ? error.message : error);
    }
  }
  return { completed, failed };
}

/**
 * One reminder per booking: when the interview starts within the next 24 hours and more than 2 hours from now, and only
 * for bookings made more than a day ahead (a booking made later has just had its confirmation). The slot is claimed
 * (reminderSentAt) before sending, so overlapping runs never send twice; a send that fails for a reason worth
 * retrying gives the claim back for the next run.
 */
export async function sendDueReminders(now = new Date()): Promise<{ sent: number; failed: number }> {
  const due = await prisma.interviewSlot.findMany({
    where: { applicationId: { not: null }, reminderSentAt: null, startsAt: { gt: new Date(now.getTime() + REMINDER_MIN_LEAD_MS), lte: new Date(now.getTime() + REMINDER_WINDOW_MS) } },
    orderBy: { startsAt: "asc" },
  });
  let sent = 0, failed = 0;
  for (const slot of due) {
    if (!slot.applicationId || !reminderDue(slot, now)) continue;
    const app = await loadInterviewApplication(slot.applicationId);
    if (!app || stepOf(app.status, app.stage) !== "SCREENED") continue;
    const claimed = await prisma.interviewSlot.updateMany({ where: { id: slot.id, applicationId: slot.applicationId, bookedAt: slot.bookedAt, reminderSentAt: null }, data: { reminderSentAt: now } });
    if (claimed.count !== 1) continue;
    const invite = await activeInvite(app.id);
    const url = invite ? interviewUrl(invite.token) : `${SITE_ORIGIN}/dashboard/applications`;
    const result = await sendInterviewReminderMail({ app: mailApp(app), slot: { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, bookedAt: slot.bookedAt, meetingLink: meetingLinkOf(slot) }, url, timeZone: slot.bookedTimeZone });
    if (result.sent) { sent++; continue; }
    failed++;
    if (result.error !== "not configured" && result.error !== "no valid recipient") {
      await prisma.interviewSlot.updateMany({ where: { id: slot.id, reminderSentAt: now }, data: { reminderSentAt: null } });
    }
  }
  return { sent, failed };
}

// ── read models for pages ───────────────────────────────────────────────────────────────────────────────────────

export type InterviewInfo = {
  /**
   * `path` is the in-app link for the applicant's dashboards (/interview/open/<application id>: signed in, no token in
   * the page); `url` the absolute emailed link (/interview/<token>), for admins to copy. `emailed`: an email with this
   * link went out (sentTo is written only after a successful send).
   */
  invite: { token: string; url: string; path: string; sentAt: Date; emailed: boolean } | null;
  slot: { id: string; startsAt: Date; endsAt: Date; meetingLink: string | null } | null;
  /** Application.interviewDate when no booking sets it: a date admissions typed by hand (the process before links). */
  manualDate: Date | null;
};

/** Link, booking and hand-set interview date per application (admin list and sheet, applicant dashboards). */
export async function interviewInfoFor(applicationIds: string[]): Promise<Map<string, InterviewInfo>> {
  const map = new Map<string, InterviewInfo>();
  if (!applicationIds.length) return map;
  for (const id of applicationIds) map.set(id, { invite: null, slot: null, manualDate: null });
  // Fail soft: dashboards keep working without interview details if the interview tables are ever missing (every build
  // runs prisma db push on the live database, and an older branch's build drops new tables while they are empty).
  const [invites, slots, dated] = await Promise.all([
    prisma.interviewInvite.findMany({ where: { applicationId: { in: applicationIds }, revokedAt: null }, orderBy: { sentAt: "desc" } }),
    prisma.interviewSlot.findMany({ where: { applicationId: { in: applicationIds } } }),
    prisma.application.findMany({ where: { id: { in: applicationIds }, interviewDate: { not: null } }, select: { id: true, interviewDate: true } }),
  ]).catch((error) => {
    console.error("[interviews] interview details unavailable:", error instanceof Error ? error.message : error);
    return [[], [], []] as [never[], never[], never[]];
  });
  for (const invite of invites) {
    const info = map.get(invite.applicationId);
    if (info && !info.invite) info.invite = { token: invite.token, url: interviewUrl(invite.token), path: `/interview/open/${invite.applicationId}`, sentAt: invite.sentAt, emailed: Boolean(invite.sentTo) };
  }
  for (const slot of slots) {
    const info = slot.applicationId ? map.get(slot.applicationId) : undefined;
    if (info) info.slot = { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, meetingLink: meetingLinkOf(slot) };
  }
  for (const app of dated) {
    const info = map.get(app.id);
    if (info && !info.slot) info.manualDate = app.interviewDate;
  }
  return map;
}

/**
 * What the applicant's dashboard shows for the interview step (null outside "Passed screening"). Serializable.
 * `manual`: no link and no booking, but admissions set an interview date by hand (applications screened before the
 * scheduling links); the dashboard shows that date instead of promising a link. `over`: its Korean day has passed.
 */
export type ApplicantInterviewView = { chooseUrl: string | null; booked: { startsAt: string; endsAt: string; meetingLink: string | null; changeUrl: string | null; ended: boolean } | null; manual: { date: string; over: boolean } | null };

export function applicantInterviewView(step: ReturnType<typeof stepOf>, info: InterviewInfo | undefined, now = new Date()): ApplicantInterviewView | null {
  if (step !== "SCREENED") return null;
  if (info?.slot) return { chooseUrl: null, booked: { startsAt: info.slot.startsAt.toISOString(), endsAt: info.slot.endsAt.toISOString(), meetingLink: info.slot.meetingLink, changeUrl: info.invite?.path ?? null, ended: info.slot.endsAt.getTime() <= now.getTime() }, manual: null };
  const manual = !info?.invite && info?.manualDate ? { date: info.manualDate.toISOString(), over: kstDateKey(info.manualDate) < kstDateKey(now) } : null;
  return { chooseUrl: info?.invite?.path ?? null, booked: null, manual };
}

/** The applicant's own dashboards may open an application's interview page: its account, its student, or their linked guardian. */
export async function mayFollowApplication(userId: string, app: { userId: string; studentId: string | null }): Promise<boolean> {
  if (app.userId === userId || app.studentId === userId) return true;
  const people = [app.userId, app.studentId].filter((id): id is string => Boolean(id));
  return (await prisma.user.count({ where: { id: { in: people }, parentId: userId } })) > 0;
}

export type BoardSlot = {
  id: string;
  startsAt: Date;
  endsAt: Date;
  programId: string | null;
  programTitle: string | null;
  meetingUrl: string | null;
  meetLink: string | null;
  note: string | null;
  booking: { applicationId: string; userId: string; studentName: string; accountEmail: string; programTitle: string; step: ReturnType<typeof stepOf> } | null;
};

/**
 * Before applications are deleted (the application itself, or with its account or program; the slot has no foreign key):
 * their times are freed and their links deleted (with the addresses they were sent to), inside the caller's
 * transaction. The applications are locked first, in id order, like bookSlot and changeApplication do (application
 * first, then slots), so a booking made at the same moment either finishes first and is released here or finds the
 * application gone. Returns the Google events to delete after the commit: only those of interviews that have not started
 * (earlier ones stay on the calendar as history). Released quietly, like any booking freed by admissions.
 */
export async function releaseInterviewsOf(tx: Prisma.TransactionClient, applicationIds: string[], now = new Date()): Promise<string[]> {
  if (!applicationIds.length) return [];
  await tx.$queryRaw`SELECT "id" FROM "Application" WHERE "id" = ANY(${applicationIds}) ORDER BY "id" FOR UPDATE`;
  const slots = await tx.interviewSlot.findMany({ where: { applicationId: { in: applicationIds } }, select: { id: true, startsAt: true, calendarEventId: true } });
  if (slots.length) await tx.interviewSlot.updateMany({ where: { id: { in: slots.map((slot) => slot.id) } }, data: RELEASED_SLOT });
  await tx.interviewInvite.deleteMany({ where: { applicationId: { in: applicationIds } } });
  return slots.filter((slot) => slot.calendarEventId && slot.startsAt.getTime() > now.getTime()).map((slot) => slot.calendarEventId!);
}

/** Deletes released bookings' Google events without notifying anyone (after the transaction committed). */
export async function cancelReleasedEvents(eventIds: string[]): Promise<void> {
  for (const eventId of eventIds) await cancelInterviewEvent(eventId, { notify: false });
}

/**
 * Safety net for applications deleted some other way (a script, the database console): a booking whose application no
 * longer exists is freed and its Google event deleted, once (each slot is released with a conditional update, so two
 * runs never delete one event twice), and links whose application is gone are deleted with the addresses they were sent
 * to. Runs with the cron and when the interviews page opens.
 */
export async function releaseOrphanedBookings(now = new Date()): Promise<number> {
  await deleteOrphanedInvites();
  const booked = await prisma.interviewSlot.findMany({ where: { applicationId: { not: null }, endsAt: { gt: now } }, select: { id: true, applicationId: true, startsAt: true, calendarEventId: true } });
  if (!booked.length) return 0;
  const existing = new Set((await prisma.application.findMany({ where: { id: { in: booked.map((slot) => slot.applicationId!) } }, select: { id: true } })).map((app) => app.id));
  let released = 0;
  for (const slot of booked) {
    if (existing.has(slot.applicationId!)) continue;
    const freed = await prisma.interviewSlot.updateMany({ where: { id: slot.id, applicationId: slot.applicationId }, data: RELEASED_SLOT });
    if (freed.count !== 1) continue;
    released++;
    if (slot.calendarEventId && slot.startsAt.getTime() > now.getTime()) await cancelInterviewEvent(slot.calendarEventId, { notify: false });
  }
  return released;
}

/** Scheduling links of applications that no longer exist: nothing can use them, and they hold email addresses. */
async function deleteOrphanedInvites(): Promise<number> {
  const deleted = await prisma.$executeRaw`DELETE FROM "InterviewInvite" i WHERE NOT EXISTS (SELECT 1 FROM "Application" a WHERE a."id" = i."applicationId")`;
  return Number(deleted);
}

/** Admin interviews page: upcoming times (and today's earlier ones) plus booked interviews of the last two weeks. */
export async function getInterviewBoard(now = new Date()): Promise<{ upcoming: BoardSlot[]; past: BoardSlot[] }> {
  await releaseOrphanedBookings(now).catch((error) => console.error("[interviews] orphan cleanup failed:", error instanceof Error ? error.message : error));
  const [upcomingRows, pastRows] = await Promise.all([
    prisma.interviewSlot.findMany({ where: { endsAt: { gt: now } }, orderBy: { startsAt: "asc" }, take: 500 }),
    prisma.interviewSlot.findMany({ where: { endsAt: { lte: now, gt: new Date(now.getTime() - 14 * 86400_000) }, applicationId: { not: null } }, orderBy: { startsAt: "desc" }, take: 100 }),
  ]);
  const rows = [...upcomingRows, ...pastRows];
  const appIds = rows.map((row) => row.applicationId).filter((id): id is string => Boolean(id));
  const programIds = Array.from(new Set(rows.map((row) => row.programId).filter((id): id is string => Boolean(id))));
  const [apps, programs] = await Promise.all([
    appIds.length ? prisma.application.findMany({ where: { id: { in: appIds } }, select: { id: true, userId: true, status: true, stage: true, content: true, program: { select: { title: true } }, user: { select: { email: true, name: true } } } }) : [],
    programIds.length ? prisma.program.findMany({ where: { id: { in: programIds } }, select: { id: true, title: true } }) : [],
  ]);
  const appById = new Map(apps.map((app) => [app.id, app]));
  const programById = new Map(programs.map((program) => [program.id, program.title]));
  const toBoard = (row: (typeof rows)[number]): BoardSlot => {
    const app = row.applicationId ? appById.get(row.applicationId) : undefined;
    return {
      id: row.id, startsAt: row.startsAt, endsAt: row.endsAt, programId: row.programId, programTitle: row.programId ? programById.get(row.programId) ?? null : null,
      meetingUrl: row.meetingUrl, meetLink: row.meetLink, note: row.note,
      booking: app ? { applicationId: app.id, userId: app.userId, studentName: studentNameOf({ accountName: app.user.name, form: parseApplicationForm(app.content) }), accountEmail: app.user.email, programTitle: app.program.title, step: stepOf(app.status, app.stage) } : null,
    };
  };
  return { upcoming: upcomingRows.map(toBoard), past: pastRows.map(toBoard) };
}

/** Applications at Passed screening without a booked time: they wait for a time that suits them (or for times to open). */
export async function waitingToBook(): Promise<number> {
  const screened = await prisma.application.findMany({ where: stepWhere("SCREENED"), select: { id: true } });
  if (!screened.length) return 0;
  return screened.length - (await prisma.interviewSlot.count({ where: { applicationId: { in: screened.map((app) => app.id) } } }));
}

/**
 * Applications at Passed screening that never had a scheduling link or a booking: screened before the links existed
 * (stage INTERVIEW in the old sheet, interview arranged by hand) or moved there without a link. `dayOver`: the
 * interview date set by hand is a Korean day that has passed, so the interview most likely took place.
 * scripts/interview-stage-check.ts lists them and can move the `dayOver` ones to Interview done.
 */
export async function screenedWithoutLinks(now = new Date()) {
  const apps = await prisma.application.findMany({ where: stepWhere("SCREENED"), orderBy: { createdAt: "asc" }, select: { id: true, updatedAt: true, createdAt: true, interviewDate: true, user: { select: { email: true } }, program: { select: { title: true } } } });
  if (!apps.length) return [];
  const ids = apps.map((app) => app.id);
  const [invited, booked] = await Promise.all([
    prisma.interviewInvite.findMany({ where: { applicationId: { in: ids } }, select: { applicationId: true } }),
    prisma.interviewSlot.findMany({ where: { applicationId: { in: ids } }, select: { applicationId: true } }),
  ]);
  const handled = new Set([...invited.map((invite) => invite.applicationId), ...booked.map((slot) => slot.applicationId!)]);
  const today = kstDateKey(now);
  return apps.filter((app) => !handled.has(app.id)).map((app) => ({ ...app, dayOver: Boolean(app.interviewDate && kstDateKey(app.interviewDate) < today) }));
}

/** Booked interviews starting in the next `days` days (admin overview). */
export async function upcomingInterviews(days: number, now = new Date()) {
  const slots = await prisma.interviewSlot.findMany({ where: { applicationId: { not: null }, startsAt: { gte: now, lte: new Date(now.getTime() + days * 86400_000) } }, orderBy: { startsAt: "asc" }, take: 12 });
  const ids = slots.map((slot) => slot.applicationId!).filter(Boolean);
  const apps = ids.length ? await prisma.application.findMany({ where: { id: { in: ids } }, select: { id: true, content: true, user: { select: { id: true, name: true, email: true } }, program: { select: { title: true } } } }) : [];
  const byId = new Map(apps.map((app) => [app.id, app]));
  return slots.flatMap((slot) => {
    const app = byId.get(slot.applicationId!);
    if (!app) return [];
    return [{ slotId: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, userId: app.user.id, name: studentNameOf({ accountName: app.user.name, form: parseApplicationForm(app.content) }) || app.user.email, programTitle: app.program.title }];
  });
}
