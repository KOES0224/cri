import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SITE_ORIGIN } from "@/lib/notify";
import { splitEmails, validEmail } from "@/lib/contacts";
import { stepFields, stepOf, stepWhere } from "@/lib/application-pipeline";
import { AUTOMATIC_ACTOR, changeApplication } from "@/lib/application-workflow";
import { BOOKING_LEAD_MS, REMINDER_MIN_LEAD_MS, REMINDER_WINDOW_MS, applicantCanChange, buildSlots, findOverlap, formatSlotEn, reminderDue, type SlotPlan, type SlotPlanError } from "@/lib/interview-slots";
import { RELEASED_SLOT } from "@/lib/interview-rules";
import { buildIcs } from "@/lib/ics";
import { cancelInterviewEvent, createInterviewEvent, moveInterviewEvent } from "@/lib/google-calendar";
import { notifyAdmissionsInterview, sendInterviewBookedMail, sendInterviewCancelledMail, sendInterviewInviteMail, sendInterviewReminderMail, type InterviewMailApp, type InterviewMailSlot } from "@/lib/interview-mail";

/**
 * In-house interview scheduling (a small Calendly):
 * 1. Admissions offers times at /dashboard/interviews (InterviewSlot rows, one applicant each).
 * 2. "Pass screening & send interview link" moves an application to Passed screening and emails a link
 *    /interview/<token> (InterviewInvite). Sending a new link switches the older ones off.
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

export function validInviteToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}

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
  return { id: app.id, programTitle: app.programTitle, studentName: studentNameOf(app), recipients: applicantRecipients(app), accountEmail: app.accountEmail };
}

// ── invitations ─────────────────────────────────────────────────────────────────────────────────────────────────

export async function activeInvite(applicationId: string) {
  return prisma.interviewInvite.findFirst({ where: { applicationId, revokedAt: null }, orderBy: { sentAt: "desc" } });
}

/** A new link for the application; older links stop working. `sentTo` is filled when the link is emailed. */
export async function createInvite(applicationId: string, options: { createdBy?: string | null; sentTo?: string[] } = {}): Promise<{ token: string; url: string }> {
  const token = newInviteToken();
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    // One at a time per application, so two clicks never leave two live links.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`interview-invite:${applicationId}`}))`;
    await tx.interviewInvite.updateMany({ where: { applicationId, revokedAt: null }, data: { revokedAt: now } });
    await tx.interviewInvite.create({ data: { token, applicationId, sentTo: options.sentTo?.length ? options.sentTo.join(", ") : null, sentAt: now, createdBy: options.createdBy ?? null } });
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
 * it, or when there is none, a new link replaces the old ones.
 */
export async function sendInvite(applicationId: string, options: { createdBy?: string | null; reuse?: boolean } = {}): Promise<{ token: string; url: string; recipients: string[]; sent: boolean; error?: string }> {
  const app = await requireScreened(applicationId);
  const recipients = applicantRecipients(app);
  if (!recipients.length) throw new Error("This application has no valid email address. Use Copy link and send it another way.");
  const current = options.reuse ? await activeInvite(applicationId) : null;
  let token: string;
  if (current) {
    token = current.token;
    await prisma.interviewInvite.update({ where: { token }, data: { sentAt: new Date(), sentTo: recipients.join(", ") } });
  } else {
    token = (await createInvite(applicationId, { createdBy: options.createdBy, sentTo: recipients })).token;
  }
  const mail = await sendInterviewInviteMail({ app: mailApp(app), url: interviewUrl(token), token });
  return { token, url: interviewUrl(token), recipients, sent: mail.sent, error: mail.error };
}

// ── slots ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Times this application may book: far enough ahead, its program's or any program's, not taken. */
export async function openSlotsFor(app: { programId: string }, now = new Date()) {
  return prisma.interviewSlot.findMany({
    where: { applicationId: null, startsAt: { gt: new Date(now.getTime() + BOOKING_LEAD_MS) }, OR: [{ programId: null }, { programId: app.programId }] },
    orderBy: { startsAt: "asc" },
    take: 300,
    select: { id: true, startsAt: true, endsAt: true },
  });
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

type SlotRow = { id: string; startsAt: Date; endsAt: Date; meetingUrl: string | null; meetLink: string | null; calendarEventId: string | null; bookedAt: Date | null };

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
        data: { applicationId: app.id, bookedAt: now, calendarEventId: null, meetLink: null, reminderSentAt: null },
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
      await sendInterviewCancelledMail({ app: mail, slot: mailSlot, url: interviewUrl(token), by });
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
    const result = await sendInterviewReminderMail({ app: mailApp(app), slot: { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, bookedAt: slot.bookedAt, meetingLink: meetingLinkOf(slot) }, url });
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
  /** `path` is the site-relative link (/interview/<token>) for in-app buttons; `url` the absolute one for emails. */
  invite: { token: string; url: string; path: string; sentAt: Date; emailed: boolean } | null;
  slot: { id: string; startsAt: Date; endsAt: Date; meetingLink: string | null } | null;
};

/** Link and booking per application (admin list, applicant dashboards). */
export async function interviewInfoFor(applicationIds: string[]): Promise<Map<string, InterviewInfo>> {
  const map = new Map<string, InterviewInfo>();
  if (!applicationIds.length) return map;
  const [invites, slots] = await Promise.all([
    prisma.interviewInvite.findMany({ where: { applicationId: { in: applicationIds }, revokedAt: null }, orderBy: { sentAt: "desc" } }),
    prisma.interviewSlot.findMany({ where: { applicationId: { in: applicationIds } } }),
  ]);
  for (const id of applicationIds) map.set(id, { invite: null, slot: null });
  for (const invite of invites) {
    const info = map.get(invite.applicationId);
    if (info && !info.invite) info.invite = { token: invite.token, url: interviewUrl(invite.token), path: `/interview/${invite.token}`, sentAt: invite.sentAt, emailed: Boolean(invite.sentTo) };
  }
  for (const slot of slots) {
    const info = slot.applicationId ? map.get(slot.applicationId) : undefined;
    if (info) info.slot = { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, meetingLink: meetingLinkOf(slot) };
  }
  return map;
}

/** What the applicant's dashboard shows for the interview step (null outside "Passed screening"). Serializable. */
export type ApplicantInterviewView = { chooseUrl: string | null; booked: { startsAt: string; endsAt: string; meetingLink: string | null; changeUrl: string | null; ended: boolean } | null };

export function applicantInterviewView(step: ReturnType<typeof stepOf>, info: InterviewInfo | undefined, now = new Date()): ApplicantInterviewView | null {
  if (step !== "SCREENED") return null;
  if (info?.slot) return { chooseUrl: null, booked: { startsAt: info.slot.startsAt.toISOString(), endsAt: info.slot.endsAt.toISOString(), meetingLink: info.slot.meetingLink, changeUrl: info.invite?.path ?? null, ended: info.slot.endsAt.getTime() <= now.getTime() } };
  return { chooseUrl: info?.invite?.path ?? null, booked: null };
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

/** Admin interviews page: upcoming times (and today's earlier ones) plus booked interviews of the last two weeks. */
export async function getInterviewBoard(now = new Date()): Promise<{ upcoming: BoardSlot[]; past: BoardSlot[] }> {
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
  // A booking whose application was deleted with its account or program (no foreign key): free the time again.
  const orphaned = upcomingRows.filter((row) => row.applicationId && !appById.has(row.applicationId));
  if (orphaned.length) {
    await prisma.interviewSlot.updateMany({ where: { id: { in: orphaned.map((row) => row.id) }, applicationId: { in: orphaned.map((row) => row.applicationId!) } }, data: RELEASED_SLOT });
    for (const row of orphaned) Object.assign(row, RELEASED_SLOT);
  }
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
