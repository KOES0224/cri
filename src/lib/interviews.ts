import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SITE_ORIGIN } from "@/lib/notify";
import { splitEmails, validEmail } from "@/lib/contacts";
import { stepFields, stepOf, stepWhere } from "@/lib/application-pipeline";
import { AUTOMATIC_ACTOR, changeApplication } from "@/lib/application-workflow";
import { BOOKING_LEAD_MS, MAX_OFFERED_TIMES, REMINDER_MIN_LEAD_MS, REMINDER_WINDOW_MS, applicantCanChange, buildSlots, findOverlap, formatSlotEn, formatSlotPlainEn, kstDateKey, reminderDue, validTimeZone, windowEnd, type SlotPlan, type SlotPlanError } from "@/lib/interview-slots";
import { KOREA_TIME_ZONE, formatSlotPlainIn, isKoreaTimeZone, resolveZonedTime, zoneTag } from "@/lib/time-zones";
import { RELEASED_SLOT } from "@/lib/interview-rules";
import { validInviteToken } from "@/lib/interview-link";
import { buildIcs } from "@/lib/ics";
import { GOOGLE_EMAILS_GUESTS, cancelInterviewEvent, createInterviewEvent, googleCalendarConfigured, moveInterviewEvent } from "@/lib/google-calendar";
import { bookingLink, defaultMeeting, defaultMeetingState, effectiveMeetingLink, isZoomUrl, meetingKind, offerMedium, type DefaultMeetingState, type MeetingKind } from "@/lib/interview-meeting";
import { letterName, oneLine, joinName, courseLabel } from "@/lib/admission-offer";
import { programFacts } from "@/lib/program-policy";
import { notifyAdmissionsInterview, notifyAdmissionsOffersRunOut, sendInterviewBookedMail, sendInterviewCancelledMail, sendInterviewInviteMail, sendInterviewReminderMail, type InterviewMailApp, type InterviewMailSlot } from "@/lib/interview-mail";

/**
 * In-house interview scheduling (a small Calendly):
 * 1. Admissions adds times to a shared pool at /dashboard/interviews (InterviewSlot rows, one applicant each), or
 *    straight from the "Interview times" dialog on Applications.
 * 2. "Pass screening & send interview link" (or Send link / Change offered times on a Passed screening row) opens that
 *    dialog: admissions ticks the times this applicant may choose from (InterviewInvite.slotIds, at least one) and
 *    emails the link /interview/<token> with those times, or copies it for KakaoTalk. An application has one live link:
 *    new times replace the offered set on the same token, so earlier emails keep working. A time may be offered to
 *    several applicants; the first booking takes it and it disappears from the others' choices. The link only sets a
 *    cookie and redirects to /interview?v=<ref> (src/lib/interview-link.ts), so the token never sits in a page address.
 * 3. The applicant books one of the offered times there: at least 12 hours ahead, and may change (to another offered
 *    time) or cancel until 6 hours before. Booking claims the slot with one conditional update, so two people can never
 *    hold the same time, and an application holds at most one slot (unique applicationId). After the commit (best
 *    effort): a Google Calendar event on the admissions calendar (Google emails nobody: google-calendar.ts), the
 *    booking's meeting link (the time's fixed link, else the default interview link, else a Google Meet room:
 *    src/lib/interview-meeting.ts), a confirmation email with the link and an .ics file, and a note to admissions,
 *    which also names the other applicants that time was the last open one for.
 * 4. Every 15 minutes (/api/cron/interviews), and whenever an admin opens Applications or Interviews: applications
 *    whose booked interview has ended move to Interview done (actor "Automatic"), and bookings made more than a day
 *    ahead get one reminder about 24 hours before. The cron also tells admissions about applicants whose last open
 *    offered time just passed the 12-hour line without a booking. Everyone waiting for times is listed on the
 *    Interviews page, the admin overview and Applications (Passed screening, "need times").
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
  programCategory: string;
  accountEmail: string;
  accountName: string | null;
  /** The account's role: only a student's own account name may stand in for a missing student name in a family email. */
  accountRole: string | null;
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
    select: { id: true, userId: true, programId: true, status: true, stage: true, updatedAt: true, content: true, program: { select: { title: true, category: true } }, user: { select: { email: true, name: true, role: true } } },
  });
  if (!app) return null;
  return { id: app.id, userId: app.userId, programId: app.programId, status: app.status, stage: app.stage, updatedAt: app.updatedAt, programTitle: app.program.title, programCategory: app.program.category, accountEmail: app.user.email, accountName: app.user.name, accountRole: app.user.role, form: parseApplicationForm(app.content) };
}

/** Everyone the application names: the account email plus the student and parent emails typed in the form. */
export function applicantRecipients(app: { accountEmail: string | null; form: Record<string, unknown> }): string[] {
  const all = [app.accountEmail?.trim().toLowerCase() ?? "", splitEmails(text(app.form.studentEmail)).primary ?? "", splitEmails(text(app.form.parentEmail)).primary ?? ""];
  return Array.from(new Set(all.filter(validEmail)));
}

/** The student's name as typed in the form, else the account name. */
export function studentNameOf(app: { accountName: string | null; form: Record<string, unknown> }): string {
  return joinName(text(app.form.studentFirstName), text(app.form.studentLastName), app.accountName) || app.accountName?.trim() || "";
}

/**
 * The application as the interview emails name it. `studentName` is what a family reads: the form's name through
 * letterName (src/lib/admission-offer.ts), so a Korean name is written family name first (김민준) and a "name" that
 * does not have the shape of a name (a sentence, a link, digits, signs) is left out (the emails are then worded without a name), because
 * text typed by an applicant must never add a line to an email that carries CRI's name. `adminName` is the name as
 * the admin screens show it (studentNameOf), on one line, for the notices to admissions only. The calendar entry is
 * shown to the family as well (its guests see it in their own calendar), so it uses `studentName`.
 * Without a student name in the form, the account's name stands in only when the account is the student's own: a
 * parent's or an agency's name is never printed as "{name} 학생" (the acceptance letter follows the same rule).
 */
/**
 * The student's name as the interview emails print it, and what was left out when the typed name does not have the
 * shape of a name. The "Interview times" window shows this before the first email goes out: the interview emails
 * have no preview of their own.
 */
export function interviewMailName(app: InterviewApplication): { name: string; leftOut: string | null } {
  const { name, leftOut } = letterName({ first: app.form.studentFirstName, last: app.form.studentLastName, fallback: app.accountRole === "STUDENT" ? app.accountName : null, accountName: app.accountName });
  return { name, leftOut };
}

function mailApp(app: InterviewApplication): InterviewMailApp {
  const { name } = interviewMailName(app);
  // The emails to the family never name the course by its bare title ("Oxford Psychology" alone reads as the university's own
  // admission): it says which CRI program the course belongs to, as the acceptance letter does.
  const facts = programFacts({ category: app.programCategory });
  const course = courseLabel({ title: app.programTitle, programName: facts.kind === "other" ? null : facts.name });
  return { id: app.id, programTitle: app.programTitle, course, studentName: name, adminName: oneLine(studentNameOf(app), 120), recipients: applicantRecipients(app), accountEmail: app.accountEmail, userId: app.userId };
}

// ── invitations ─────────────────────────────────────────────────────────────────────────────────────────────────

const NO_TIMES_CHOSEN = "Choose at least one interview time to offer.";

export async function activeInvite(applicationId: string) {
  return prisma.interviewInvite.findFirst({ where: { applicationId, revokedAt: null }, orderBy: { sentAt: "desc" } });
}

/**
 * Saves the times offered to an application on its scheduling link (ids already checked with checkOfferedTimes). The
 * live link keeps its token, so emails sent earlier keep working, and gets the new selection in place of the old one;
 * a new link is made only when none is live. `sentTo` stays empty until an email with it went out. `previous`: what the
 * live link offered before and whether an email with it had gone out (null for a new link).
 */
export async function createInvite(applicationId: string, slotIds: string[], options: { createdBy?: string | null } = {}): Promise<{ token: string; url: string; created: boolean; previous: { slotIds: string[]; emailed: boolean } | null }> {
  const offered = Array.from(new Set(slotIds));
  if (!offered.length) throw new Error(NO_TIMES_CHOSEN);
  const result = await prisma.$transaction(async (tx) => {
    // The application row is locked as bookSlot and cancelBooking lock it: changes of the offered times run one at a
    // time (two clicks never leave two live links) and never interleave with a booking, which reads the list under
    // the same lock.
    const app = await lockApplication(tx, applicationId);
    if (!app) throw new Error("Application not found.");
    if (stepOf(app.status, app.stage) !== "SCREENED") throw new Error("Move the application to Passed screening first.");
    const [live, ...older] = await tx.interviewInvite.findMany({ where: { applicationId, revokedAt: null }, orderBy: { sentAt: "desc" } });
    // Should more than one link ever be live, the older ones stop, so the applicant has one list of times.
    if (older.length) await tx.interviewInvite.updateMany({ where: { token: { in: older.map((invite) => invite.token) } }, data: { revokedAt: new Date() } });
    if (live) {
      await tx.interviewInvite.update({ where: { token: live.token }, data: { slotIds: offered } });
      return { token: live.token, created: false, previous: { slotIds: live.slotIds, emailed: Boolean(live.sentTo) } };
    }
    const token = newInviteToken();
    await tx.interviewInvite.create({ data: { token, applicationId, sentTo: null, sentAt: new Date(), createdBy: options.createdBy ?? null, slotIds: offered } });
    return { token, created: true, previous: null };
  });
  return { ...result, url: interviewUrl(result.token) };
}

const sameSet = (a: string[], b: string[]) => {
  const left = new Set(a), right = new Set(b);
  return left.size === right.size && Array.from(left).every((id) => right.has(id));
};

async function requireScreened(applicationId: string): Promise<InterviewApplication> {
  const app = await loadInterviewApplication(applicationId);
  if (!app) throw new Error("Application not found.");
  if (stepOf(app.status, app.stage) !== "SCREENED") throw new Error("Move the application to Passed screening first.");
  return app;
}

/** `meetingUrl`: each time's own fixed link (null without one), so the invitation can tell whether every time is on Zoom. */
export type OfferedTimes = { ok: true; ids: string[]; slots: Array<{ id: string; startsAt: Date; endsAt: Date; meetingUrl: string | null }>; dropped: number } | { ok: false; error: string };

/**
 * The times admissions chose to offer an application, checked against the pool: each must exist, be open (not booked),
 * start more than 12 hours from now (so it can still be booked) and be for the application's program or any program.
 * Ids that fail are left out (`dropped`); refused when none is left, when nothing was chosen, or when more than
 * MAX_OFFERED_TIMES were.
 */
export async function checkOfferedTimes(programId: string, slotIds: unknown, now = new Date()): Promise<OfferedTimes> {
  if (!Array.isArray(slotIds)) return { ok: false, error: NO_TIMES_CHOSEN };
  const requested = Array.from(new Set(slotIds.filter((id): id is string => typeof id === "string")));
  const candidates = requested.filter(validSlotId);
  if (!candidates.length) return { ok: false, error: NO_TIMES_CHOSEN };
  if (candidates.length > MAX_OFFERED_TIMES) return { ok: false, error: `Offer at most ${MAX_OFFERED_TIMES} times with one link.` };
  const slots = await prisma.interviewSlot.findMany({ where: { id: { in: candidates }, ...openSlotWhere(programId, now) }, orderBy: { startsAt: "asc" }, select: { id: true, startsAt: true, endsAt: true, meetingUrl: true } });
  if (!slots.length) return { ok: false, error: "None of the chosen times can be offered any more: they were booked, start within 12 hours, were deleted or belong to another program. Choose other times." };
  return { ok: true, ids: slots.map((slot) => slot.id), slots, dropped: requested.length - slots.length };
}

/**
 * "Copy link with N times": the application's link now offering these times (the live link, or a new one when there
 * is none). Nothing is emailed.
 */
export async function ensureInvite(applicationId: string, slotIds: unknown, createdBy: string | null = null): Promise<{ token: string; url: string; offered: number; dropped: number }> {
  const app = await requireScreened(applicationId);
  const offer = await checkOfferedTimes(app.programId, slotIds);
  if (!offer.ok) throw new Error(offer.error);
  const invite = await createInvite(applicationId, offer.ids, { createdBy });
  return { token: invite.token, url: invite.url, offered: offer.ids.length, dropped: offer.dropped };
}

/**
 * Emails the scheduling link with the times offered (the live link with its new set of times, or a new link when
 * there is none). The first email with a link is the invitation (screening passed, congratulations); once one went out,
 * later emails with the same link only give the times again, as new times replacing the earlier ones when the set
 * changed. The times are listed in Korea time, and also in `timeZone` when admissions chose another zone in the dialog.
 * The email says the interview is on Zoom only when that is true of every offered time (its own link, else the
 * default interview link) and of the booking the applicant already holds, if any (offerMedium); otherwise it keeps
 * "online interview".
 * `sentTo` and `sentAt` are written only once the email went out, so the admin list never shows a link as emailed
 * when the send failed ("Link made, not emailed"); the offered times are saved either way.
 */
export async function sendInvite(applicationId: string, slotIds: unknown, options: { createdBy?: string | null; timeZone?: string | null } = {}): Promise<{ token: string; url: string; recipients: string[]; sent: boolean; error?: string; offered: number; dropped: number }> {
  const app = await requireScreened(applicationId);
  const offer = await checkOfferedTimes(app.programId, slotIds);
  if (!offer.ok) throw new Error(offer.error);
  const recipients = applicantRecipients(app);
  if (!recipients.length) throw new Error("This application has no valid email address. Use Copy link and send it another way.");
  const { token, url, previous } = await createInvite(applicationId, offer.ids, { createdBy: options.createdBy });
  const followUp = previous?.emailed ? { newTimes: !sameSet(previous.slotIds, offer.ids) } : null;
  const held = await prisma.interviewSlot.findUnique({ where: { applicationId }, select: { meetingUrl: true, meetLink: true } });
  const medium = offerMedium(offer.slots, held);
  // `timeZone`: the zone admissions viewed the times in; the email then gives each time in it too (checked there).
  const mail = await sendInterviewInviteMail({ app: mailApp(app), url, token, slots: offer.slots, followUp, timeZone: options.timeZone ?? null, medium });
  if (mail.sent) await prisma.interviewInvite.updateMany({ where: { token }, data: { sentAt: new Date(), sentTo: recipients.join(", ") } });
  return { token, url, recipients, sent: mail.sent, error: mail.error, offered: offer.ids.length, dropped: offer.dropped };
}

// ── slots ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The times an application of this program may book: far enough ahead, its program's or any program's, not taken. */
function openSlotWhere(programId: string, now: Date): Prisma.InterviewSlotWhereInput {
  return { applicationId: null, startsAt: { gt: new Date(now.getTime() + BOOKING_LEAD_MS) }, OR: [{ programId: null }, { programId }] };
}

/**
 * The applicant's page: the times offered with their link that can still be booked (open, 12+ hours ahead).
 * `meetingUrl` (the time's own fixed link) is for the server only, to decide whether the page may say "Zoom": the
 * link of a time that is not booked never goes to the browser.
 */
export async function openSlotsFor(app: { programId: string }, slotIds: string[], now = new Date()) {
  if (!slotIds.length) return [];
  return prisma.interviewSlot.findMany({ where: { id: { in: slotIds }, ...openSlotWhere(app.programId, now) }, orderBy: { startsAt: "asc" }, take: 300, select: { id: true, startsAt: true, endsAt: true, meetingUrl: true } });
}

export type OfferedTo = { applicationId: string; name: string; booked: boolean };

/**
 * For each of these times: the other applications whose live link offers it, by student name, and whether that
 * applicant already booked a time (they may still change to this one). Revoked links do not count.
 */
export async function offeredElsewhere(slotIds: string[], exceptApplicationId: string | null = null): Promise<Map<string, OfferedTo[]>> {
  const map = new Map<string, OfferedTo[]>();
  if (!slotIds.length) return map;
  const invites = await prisma.interviewInvite.findMany({
    where: { revokedAt: null, slotIds: { hasSome: slotIds }, ...(exceptApplicationId ? { applicationId: { not: exceptApplicationId } } : {}) },
    select: { applicationId: true, slotIds: true },
  });
  if (!invites.length) return map;
  const appIds = Array.from(new Set(invites.map((invite) => invite.applicationId)));
  const [apps, booked] = await Promise.all([
    prisma.application.findMany({ where: { id: { in: appIds } }, select: { id: true, content: true, user: { select: { name: true, email: true } } } }),
    prisma.interviewSlot.findMany({ where: { applicationId: { in: appIds } }, select: { applicationId: true } }),
  ]);
  const names = new Map(apps.map((app) => [app.id, studentNameOf({ accountName: app.user.name, form: parseApplicationForm(app.content) }) || app.user.email]));
  const withBooking = new Set(booked.map((slot) => slot.applicationId));
  const wanted = new Set(slotIds);
  for (const invite of invites) {
    const name = names.get(invite.applicationId);
    if (!name) continue; // a link whose application is gone (cleaned up by releaseOrphanedBookings)
    for (const id of invite.slotIds) {
      if (!wanted.has(id)) continue;
      const list = map.get(id) ?? [];
      if (!list.some((entry) => entry.applicationId === invite.applicationId)) list.push({ applicationId: invite.applicationId, name, booked: withBooking.has(invite.applicationId) });
      map.set(id, list);
    }
  }
  return map;
}

/** The "Interview times" dialog: what admissions can offer this application now, and what its link offers. */
export type InterviewOffer = {
  applicationId: string;
  studentName: string;
  programTitle: string;
  step: ReturnType<typeof stepOf>;
  /** The live link: whether an email with it went out, and how many times it offers in all. */
  link: { emailed: boolean; sentAt: Date; offered: number } | null;
  /** The booking the applicant holds; `zoom`: its meeting link is a Zoom link (it counts for what the email says). */
  booked: { startsAt: Date; endsAt: Date; zoom: boolean } | null;
  /** The link's offered times that can still be offered (preselected; a new link starts with none). */
  offeredIds: string[];
  /**
   * Bookable open times: not booked, more than 12 hours ahead, this program's or any program's. `meeting`: what a
   * booking of this applicant on that time gets (MeetingKind, after applying the default link; never the link itself).
   */
  times: Array<{ id: string; startsAt: Date; endsAt: Date; programId: string | null; note: string | null; alsoOfferedTo: OfferedTo[]; meeting: MeetingKind }>;
  /** For "Add times": whether a booking without any link gets a Google Meet room, and the fixed meeting link used last. */
  google: boolean;
  lastMeetingUrl: string | null;
  /** The default interview link (INTERVIEW_MEETING_URL): set or not, a Zoom link or not, or why it is ignored. Not the link. */
  defaultLink: DefaultMeetingState;
};

export async function interviewOfferFor(applicationId: string, now = new Date()): Promise<InterviewOffer | null> {
  const app = await loadInterviewApplication(applicationId);
  if (!app) return null;
  const [invite, held, pool, lastFixed] = await Promise.all([
    activeInvite(applicationId),
    prisma.interviewSlot.findUnique({ where: { applicationId }, select: { startsAt: true, endsAt: true, meetingUrl: true, meetLink: true } }),
    prisma.interviewSlot.findMany({ where: openSlotWhere(app.programId, now), orderBy: { startsAt: "asc" }, take: 500, select: { id: true, startsAt: true, endsAt: true, programId: true, note: true, meetingUrl: true } }),
    prisma.interviewSlot.findFirst({ where: { meetingUrl: { not: null } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { meetingUrl: true } }),
  ]);
  const others = await offeredElsewhere(pool.map((slot) => slot.id), applicationId);
  const open = new Set(pool.map((slot) => slot.id));
  const meeting = defaultMeeting(), google = googleCalendarConfigured();
  return {
    applicationId,
    studentName: studentNameOf(app) || app.accountEmail,
    programTitle: app.programTitle,
    step: stepOf(app.status, app.stage),
    link: invite ? { emailed: Boolean(invite.sentTo), sentAt: invite.sentAt, offered: new Set(invite.slotIds).size } : null,
    booked: held ? { startsAt: held.startsAt, endsAt: held.endsAt, zoom: isZoomUrl(effectiveMeetingLink(held, meeting.url)) } : null,
    offeredIds: invite ? Array.from(new Set(invite.slotIds)).filter((id) => open.has(id)) : [],
    // The times' own links stay on the server: the dialog only needs to know what each booking would get.
    times: pool.map(({ meetingUrl, ...slot }) => ({ ...slot, alsoOfferedTo: others.get(slot.id) ?? [], meeting: meetingKind({ meetingUrl }, { held, fallback: meeting.url, google }) })),
    google,
    lastMeetingUrl: lastFixed?.meetingUrl ?? null,
    defaultLink: defaultMeetingState(meeting),
  };
}

const PLAN_ERRORS: Record<SlotPlanError, string> = {
  date: "Enter a valid date.",
  time: "Enter the start and end times as HH:MM.",
  order: "The end time must be after the start time. A window can run past midnight into the next day for up to 12 hours (e.g. 19:00 to 04:00).",
  length: "Choose an interview length of 15, 20, 30, 45 or 60 minutes.",
  gap: "Choose a gap of 0, 5, 10 or 15 minutes.",
  none: "No interview fits between those times. Make the window longer or the interviews shorter.",
  tooMany: "That makes more than 48 interviews. Add them in two parts.",
  past: "Those times have already passed.",
  nonexistent: "That time does not exist on that date in the chosen time zone: the clocks go forward that night. Choose times outside the skipped hour.",
  zone: "Choose a valid time zone.",
};

/**
 * What the admin is told, naming the times the clocks skip and their days ("02:30 on 2027-03-14 does not exist in US
 * Eastern …"; the end of a window past midnight is on the next day).
 */
function planError(plan: SlotPlan, error: SlotPlanError): string {
  if (error !== "nonexistent") return PLAN_ERRORS[error];
  const zone = plan.timeZone || KOREA_TIME_ZONE;
  const endDate = windowEnd(plan)?.date ?? plan.date;
  const ends = [{ date: plan.date, time: plan.from }, { date: endDate, time: plan.to }];
  const skipped = ends
    .filter((end, index) => !(index === 1 && end.date === ends[0].date && end.time === ends[0].time))
    .filter((end) => {
      const resolved = resolveZonedTime(end.date, end.time, zone);
      return !resolved.ok && resolved.error === "nonexistent";
    });
  if (!skipped.length) return PLAN_ERRORS.nonexistent;
  const named = skipped.every((end) => end.date === skipped[0].date)
    ? `${skipped.map((end) => end.time).join(" and ")} on ${skipped[0].date}`
    : skipped.map((end) => `${end.time} on ${end.date}`).join(" and ");
  return `${named} ${skipped.length === 1 ? "does" : "do"} not exist in ${zoneTag(zone, "en")} (${zone}): the clocks go forward an hour that night. Choose times outside the skipped hour.`;
}

/** A time for admin messages: Korea time, with the zone the admin typed in first when it is another one. */
function adminSlotText(start: Date, end: Date, zone: string): string {
  return isKoreaTimeZone(zone) ? formatSlotEn(start, end) : `${formatSlotPlainIn(start, end, zone)} ${zoneTag(zone, "en")} (${formatSlotPlainEn(start, end)} Korea time)`;
}

/**
 * Admin: times from one "date, from, to, length, gap" entry (the interviews page, or "Add times" in the offer dialog),
 * typed in `timeZone` (Korea time when left out) and stored as instants. Refused as a whole when any of them overlaps
 * a time that exists. Returns the new times' ids, oldest first.
 */
export async function createSlots(input: SlotPlan & { programId: string | null; meetingUrl: string | null; note: string | null; createdBy: string | null }, now = new Date()): Promise<{ ok: true; created: number; ids: string[] } | { ok: false; error: string }> {
  const built = buildSlots(input, now);
  if ("error" in built) return { ok: false, error: planError(input, built.error) };
  const zone = input.timeZone || KOREA_TIME_ZONE;
  const first = built.slots[0], last = built.slots[built.slots.length - 1];
  try {
    return await prisma.$transaction(async (tx) => {
      // Two admins adding times at once must not both pass the overlap check.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('interview-slots'))`;
      const existing = await tx.interviewSlot.findMany({ where: { startsAt: { lt: last.endsAt }, endsAt: { gt: first.startsAt } }, select: { id: true, startsAt: true, endsAt: true } });
      const clash = findOverlap(built.slots, existing);
      if (clash) return { ok: false as const, error: `${adminSlotText(clash.candidate.startsAt, clash.candidate.endsAt, zone)} overlaps an existing time (${adminSlotText(clash.existing.startsAt, clash.existing.endsAt, zone)}). Nothing was added.` };
      const created = await tx.interviewSlot.createMany({ data: built.slots.map((slot) => ({ startsAt: slot.startsAt, endsAt: slot.endsAt, programId: input.programId, meetingUrl: input.meetingUrl, note: input.note, createdBy: input.createdBy })) });
      // No time overlapped the new ones (checked under the lock), so their start times find exactly them.
      const rows = await tx.interviewSlot.findMany({ where: { startsAt: { in: built.slots.map((slot) => slot.startsAt) } }, orderBy: { startsAt: "asc" }, select: { id: true } });
      return { ok: true as const, created: created.count, ids: rows.map((row) => row.id) };
    });
  } catch (error) {
    console.error("[interviews] create slots failed:", error instanceof Error ? error.message : error);
    return { ok: false, error: "The times could not be saved. Please try again." };
  }
}

/** Admin: removes a time nobody booked. It is also taken off every link that offered it, so their counts stay true. */
export async function deleteOpenSlot(id: string): Promise<boolean> {
  if (!validSlotId(id)) return false;
  return prisma.$transaction(async (tx) => {
    const removed = await tx.interviewSlot.deleteMany({ where: { id, applicationId: null } });
    if (removed.count !== 1) return false;
    await tx.$executeRaw`UPDATE "InterviewInvite" SET "slotIds" = array_remove("slotIds", ${id}::text) WHERE ${id}::text = ANY("slotIds")`;
    return true;
  });
}

// ── booking ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** `notOffered`: the time exists but is not one admissions offered with this link (the offer changed meanwhile). */
export type BookingCode = "invalidLink" | "linkInactive" | "notScreened" | "notOffered" | "slotTaken" | "tooLateToChange" | "failed";
export type BookedSlot = { id: string; startsAt: Date; endsAt: Date; meetingLink: string | null };
export type BookingResult = { ok: true; unchanged: boolean; changed: boolean; slot: BookedSlot } | { ok: false; code: BookingCode };

class Refused extends Error {
  constructor(readonly code: BookingCode | CancelCode) { super(code); }
}

export type LockedApplication = { id: string; userId: string; programId: string; status: string; stage: string; updatedAt: Date };

/** Locks the application row for the rest of the transaction (bookings, offered times and scholarship saves take it first). */
export async function lockApplication(tx: Prisma.TransactionClient, id: string): Promise<LockedApplication | null> {
  const rows = await tx.$queryRaw<LockedApplication[]>`SELECT "id", "userId", "programId", "status", "stage", "updatedAt" FROM "Application" WHERE "id" = ${id} FOR UPDATE`;
  return rows[0] ?? null;
}

type SlotRow = { id: string; startsAt: Date; endsAt: Date; programId: string | null; meetingUrl: string | null; meetLink: string | null; calendarEventId: string | null; bookedAt: Date | null; bookedTimeZone: string | null };

/**
 * The meeting link of a time as every email and page gives it: its own fixed link, else the link stored for its
 * booking (a Google Meet room, or the default as it was when booked), else the default interview link
 * (src/lib/interview-meeting.ts).
 */
function meetingLinkOf(slot: { meetingUrl: string | null; meetLink: string | null }, fallback: string | null = defaultMeeting().url): string | null {
  return effectiveMeetingLink(slot, fallback);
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
 * application run one at a time; only a time offered with this link may be booked (checked here, not just on the
 * page); an earlier booking is released first (refused within 6 hours of its start) and the new slot is claimed with
 * a conditional update. When the claim fails the transaction rolls back and the earlier booking stays.
 */
export async function bookSlot(token: string, slotId: string, options: { now?: Date; timeZone?: string | null } = {}): Promise<BookingResult> {
  if (!validInviteToken(token)) return { ok: false, code: "invalidLink" };
  if (!validSlotId(slotId)) return { ok: false, code: "slotTaken" };
  const now = options.now ?? new Date();
  let outcome: { app: LockedApplication; slot: SlotRow; previous: SlotRow | null; unchanged: boolean };
  try {
    outcome = await prisma.$transaction(async (tx) => {
      const link = await tx.interviewInvite.findUnique({ where: { token }, select: { applicationId: true, revokedAt: true } });
      if (!link || link.revokedAt) throw new Refused("linkInactive");
      const app = await lockApplication(tx, link.applicationId);
      if (!app) throw new Refused("linkInactive");
      // Read again under the lock: admissions changes the offered times (createInvite) and cancels bookings (which takes
      // the time off the offer) under the same lock, so this is the committed list, not one read before such a change.
      const invite = await tx.interviewInvite.findUnique({ where: { token }, select: { revokedAt: true, slotIds: true } });
      if (!invite || invite.revokedAt) throw new Refused("linkInactive");
      if (stepOf(app.status, app.stage) !== "SCREENED") throw new Refused("notScreened");
      const held = await tx.interviewSlot.findUnique({ where: { applicationId: app.id } });
      if (held?.id === slotId) return { app, slot: held, previous: null, unchanged: true };
      if (!invite.slotIds.includes(slotId)) throw new Refused("notOffered");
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

/**
 * Calendar event and emails after a booking committed. Never throws; returns the meeting link known now.
 *
 * The booking's link (bookingLink, src/lib/interview-meeting.ts): the time's own fixed link; else, for a moved
 * booking that has a Google Meet room, that room; else the default interview link as it is now; else a Google Meet
 * room, when Google makes one. A link known beforehand goes into the Google event as its location, and no Meet room
 * is requested.
 *
 * A link that is not the time's own is stored on the booked slot (meetLink) together with the event id, with or
 * without a Google event, so a booking keeps the link it was confirmed with when INTERVIEW_MEETING_URL changes later
 * (a slot that is released loses it: RELEASED_SLOT). The store is conditional on this very booking still standing
 * (same slot, application and bookedAt). When the applicant moved or cancelled in the meantime, nothing is written
 * over the newer state, the event made or moved here is deleted (the newer booking makes its own: it saw no event on
 * this slot), and no confirmation goes out for a booking that no longer exists.
 */
async function afterBooking(applicationId: string, slot: SlotRow, previous: SlotRow | null, token: string, timeZone: string | null): Promise<string | null> {
  const fallback = defaultMeeting().url;
  try {
    const app = await loadInterviewApplication(applicationId);
    if (!app) return meetingLinkOf(slot, fallback);
    const url = interviewUrl(token);
    const mail = mailApp(app);
    // The link as far as it is known before Google is asked; null: a Meet room, if Google makes one.
    let link = bookingLink(slot, previous, fallback);
    let eventId: string | null = null;
    if (previous?.calendarEventId) {
      // A moved booking keeps its Google event (and with it a Meet room) when that event already carries the link the
      // booking has at its new time: its Meet room, the same fixed link, or the same default. Otherwise the event is
      // replaced: another fixed link, a default that changed, or an event without a link when there is one now.
      const carried = previous.meetingUrl || previous.meetLink || null;
      if (carried === link && (await moveInterviewEvent(previous.calendarEventId, slot.startsAt, slot.endsAt))) {
        eventId = previous.calendarEventId;
      } else {
        await cancelInterviewEvent(previous.calendarEventId);
        // The old event is gone, and a Meet room goes with it: the link is the new time's own or the default again.
        link = bookingLink(slot, null, fallback);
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
        meetingUrl: link,
      });
      if (created) { eventId = created.eventId; link = link || created.meetLink; }
    }
    // Stored with the booking: the event, and the link when it is not the time's own (a Meet room or the default).
    const issued = slot.meetingUrl ? null : link;
    if (eventId || issued) {
      const stored = await prisma.interviewSlot.updateMany({ where: { id: slot.id, applicationId, bookedAt: slot.bookedAt }, data: { calendarEventId: eventId, meetLink: issued } });
      if (stored.count !== 1) {
        if (eventId) await cancelInterviewEvent(eventId);
        return meetingLinkOf(slot, fallback);
      }
    }
    const mailSlot: InterviewMailSlot = { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, bookedAt: slot.bookedAt, meetingLink: link };
    // Google emails the guests nothing (GOOGLE_EMAILS_GUESTS is off), so the confirmation always carries the calendar
    // file; were Google's own invitations turned on again, only when Google made no event.
    const calendarInvite = GOOGLE_EMAILS_GUESTS && Boolean(eventId);
    const ics = calendarInvite ? null : interviewIcs({ slot: mailSlot, programTitle: app.programTitle, url });
    const before = previous ? { startsAt: previous.startsAt, endsAt: previous.endsAt } : null;
    await sendInterviewBookedMail({ app: mail, slot: mailSlot, url, previous: before, calendarInvite, ics, timeZone });
    // The time may have been the last open one offered to other applicants: admissions is asked to send them new times.
    const othersWithoutTimes = await strandedBy(slot, applicationId).catch((error) => {
      console.error("[interviews] could not check the other applicants offered this time:", error instanceof Error ? error.message : error);
      return [];
    });
    await notifyAdmissionsInterview({ kind: previous ? "changed" : "booked", by: "applicant", app: mail, slot: mailSlot, previous: before, othersWithoutTimes });
    return link;
  } catch (error) {
    console.error("[interviews] after-booking steps failed:", error instanceof Error ? error.message : error);
    return meetingLinkOf(slot, fallback);
  }
}

export type CancelCode = "invalidLink" | "linkInactive" | "notScreened" | "noBooking" | "tooLateToChange" | "started" | "failed";
/**
 * What the cancellation email told the applicant: "chooseAgain" (the link, to choose another offered time that is
 * open), "newTimesFollow" (none is open: admissions will send new times), "none" (no email: the application is not at
 * Passed screening) or "failed" (the email did not go out).
 */
export type CancelEmail = "chooseAgain" | "newTimesFollow" | "none" | "failed";
/** `offered` / `offeredOpen`: the application's live link after the cancellation (0 when it has none). */
export type CancelResult = { ok: true; email: CancelEmail; offered: number; offeredOpen: number } | { ok: false; code: CancelCode };

/**
 * Cancels a booking. The applicant (through their link) may do it until 6 hours before; admissions until it starts.
 * The slot is free again (for anyone it is offered to), the Google event is deleted (Google emails nobody while
 * GOOGLE_EMAILS_GUESTS is off; the family hears it from the site's email) and,
 * while the application is still at Passed screening, the applicant is emailed: the same link to choose another of
 * the offered times, or, when none of them is open, that new times will follow. When admissions cancels, that time is
 * also taken off this applicant's offered times: the email asks them for another one.
 */
async function cancelBooking(applicationId: string, by: "applicant" | "admin", actorName: string, now: Date): Promise<CancelResult> {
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
      if (by === "admin") await tx.$executeRaw`UPDATE "InterviewInvite" SET "slotIds" = array_remove("slotIds", ${slot.id}::text) WHERE "applicationId" = ${applicationId} AND "revokedAt" IS NULL`;
      await tx.application.update({ where: { id: app.id }, data: { interviewDate: null, updatedAt: new Date(Math.max(now.getTime(), app.updatedAt.getTime() + 1)) } });
      await tx.userActivity.create({ data: { userId: app.userId, adminName: actorName, action: "INTERVIEW", content: `Interview booking cancelled by ${by === "admin" ? `admissions (${actorName})` : "the applicant"}: ${formatSlotEn(slot.startsAt, slot.endsAt)} (application ${app.id}).` } });
      return { app, slot };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, code: error.code as CancelCode };
    console.error("[interviews] cancel failed:", error instanceof Error ? error.message : error);
    return { ok: false, code: "failed" };
  }
  const screened = stepOf(outcome.app.status, outcome.app.stage) === "SCREENED";
  let email: CancelEmail = screened ? "failed" : "none", offered = 0, offeredOpen = 0;
  try {
    if (outcome.slot.calendarEventId) await cancelInterviewEvent(outcome.slot.calendarEventId, { notify: screened });
    const app = await loadInterviewApplication(applicationId);
    if (app && screened) {
      const invite = await activeInvite(applicationId);
      const open = invite ? await openSlotsFor(app, invite.slotIds, now) : [];
      offered = invite ? new Set(invite.slotIds).size : 0;
      offeredOpen = open.length;
      const mail = mailApp(app);
      const mailSlot: InterviewMailSlot = { id: outcome.slot.id, startsAt: outcome.slot.startsAt, endsAt: outcome.slot.endsAt, bookedAt: outcome.slot.bookedAt, meetingLink: meetingLinkOf(outcome.slot) };
      const chooseUrl = invite && open.length ? interviewUrl(invite.token) : null;
      const sent = await sendInterviewCancelledMail({ app: mail, slot: mailSlot, url: chooseUrl, by, timeZone: outcome.slot.bookedTimeZone });
      if (sent.sent) email = chooseUrl ? "chooseAgain" : "newTimesFollow";
      if (by === "applicant") await notifyAdmissionsInterview({ kind: "cancelled", by, app: mail, slot: mailSlot, noTimesLeft: !open.length });
    }
  } catch (error) {
    console.error("[interviews] after-cancel steps failed:", error instanceof Error ? error.message : error);
  }
  return { ok: true, email, offered, offeredOpen };
}

export async function cancelBookingByToken(token: string, now = new Date()): Promise<CancelResult> {
  if (!validInviteToken(token)) return { ok: false, code: "invalidLink" };
  const invite = await prisma.interviewInvite.findUnique({ where: { token } });
  if (!invite || invite.revokedAt) return { ok: false, code: "linkInactive" };
  return cancelBooking(invite.applicationId, "applicant", "Applicant", now);
}

export async function cancelBookingByAdmin(applicationId: string, actorName: string, now = new Date()): Promise<CancelResult> {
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
   * link went out (sentTo is written only after a successful send). `offered`: how many times the link offers;
   * `offeredOpen`: how many of them the applicant can still book now (the same filter as their page).
   */
  invite: { token: string; url: string; path: string; sentAt: Date; emailed: boolean; offered: number; offeredOpen: number } | null;
  slot: { id: string; startsAt: Date; endsAt: Date; meetingLink: string | null } | null;
  /** Application.interviewDate when no booking sets it: a date admissions typed by hand (the process before links). */
  manualDate: Date | null;
};

const emptyInfo = (): InterviewInfo => ({ invite: null, slot: null, manualDate: null });

/** Link (with its offered times), booking and hand-set interview date per application (admin list and sheet, applicant dashboards). */
export async function interviewInfoFor(applicationIds: string[], now = new Date()): Promise<Map<string, InterviewInfo>> {
  try {
    return await loadInterviewInfo(applicationIds, now);
  } catch (error) {
    // Fail soft: dashboards keep working without interview details if the interview tables are ever missing (every
    // build runs prisma db push on the live database, and an older branch's build drops new tables while they are empty).
    console.error("[interviews] interview details unavailable:", error instanceof Error ? error.message : error);
    return new Map(applicationIds.map((id) => [id, emptyInfo()]));
  }
}

/** interviewInfoFor without the fail-soft: throws when the interview tables cannot be read. */
async function loadInterviewInfo(applicationIds: string[], now: Date): Promise<Map<string, InterviewInfo>> {
  const map = new Map<string, InterviewInfo>();
  if (!applicationIds.length) return map;
  for (const id of applicationIds) map.set(id, emptyInfo());
  const [invites, slots, apps] = await Promise.all([
    prisma.interviewInvite.findMany({ where: { applicationId: { in: applicationIds }, revokedAt: null }, orderBy: { sentAt: "desc" } }),
    prisma.interviewSlot.findMany({ where: { applicationId: { in: applicationIds } } }),
    prisma.application.findMany({ where: { id: { in: applicationIds } }, select: { id: true, programId: true, interviewDate: true } }),
  ]);
  const offeredIds = Array.from(new Set(invites.flatMap((invite) => invite.slotIds)));
  const openOffered = offeredIds.length
    ? await prisma.interviewSlot.findMany({ where: { id: { in: offeredIds }, applicationId: null, startsAt: { gt: new Date(now.getTime() + BOOKING_LEAD_MS) } }, select: { id: true, programId: true } })
    : [];
  const openById = new Map(openOffered.map((slot) => [slot.id, slot.programId]));
  const programOf = new Map(apps.map((app) => [app.id, app.programId]));
  const fallback = defaultMeeting().url;
  for (const invite of invites) {
    const info = map.get(invite.applicationId);
    if (!info || info.invite) continue;
    const offered = Array.from(new Set(invite.slotIds));
    const offeredOpen = offered.filter((id) => openById.has(id) && (openById.get(id) === null || openById.get(id) === programOf.get(invite.applicationId))).length;
    info.invite = { token: invite.token, url: interviewUrl(invite.token), path: `/interview/open/${invite.applicationId}`, sentAt: invite.sentAt, emailed: Boolean(invite.sentTo), offered: offered.length, offeredOpen };
  }
  for (const slot of slots) {
    const info = slot.applicationId ? map.get(slot.applicationId) : undefined;
    if (info) info.slot = { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, meetingLink: meetingLinkOf(slot, fallback) };
  }
  for (const app of apps) {
    const info = map.get(app.id);
    if (info && !info.slot && app.interviewDate) info.manualDate = app.interviewDate;
  }
  return map;
}

/**
 * What the applicant's dashboard shows for the interview step (null outside "Passed screening"). Serializable.
 * `chooseUrl`: only while one of the offered times can still be booked. `waitingForTimes`: a link exists but none of
 * its times is open any more, so the dashboard says admissions will send new times instead of offering a button.
 * `manual`: no link and no booking, but admissions set an interview date by hand (applications screened before the
 * scheduling links); the dashboard shows that date instead of promising a link. `over`: its Korean day has passed.
 */
export type ApplicantInterviewView = { chooseUrl: string | null; booked: { startsAt: string; endsAt: string; meetingLink: string | null; changeUrl: string | null; ended: boolean } | null; manual: { date: string; over: boolean } | null; waitingForTimes: boolean };

export function applicantInterviewView(step: ReturnType<typeof stepOf>, info: InterviewInfo | undefined, now = new Date()): ApplicantInterviewView | null {
  if (step !== "SCREENED") return null;
  if (info?.slot) return { chooseUrl: null, booked: { startsAt: info.slot.startsAt.toISOString(), endsAt: info.slot.endsAt.toISOString(), meetingLink: info.slot.meetingLink, changeUrl: info.invite?.path ?? null, ended: info.slot.endsAt.getTime() <= now.getTime() }, manual: null, waitingForTimes: false };
  const manual = !info?.invite && info?.manualDate ? { date: info.manualDate.toISOString(), over: kstDateKey(info.manualDate) < kstDateKey(now) } : null;
  const invite = info?.invite ?? null;
  const open = Boolean(invite && invite.offeredOpen > 0);
  return { chooseUrl: open ? invite!.path : null, booked: null, manual, waitingForTimes: Boolean(invite) && !open };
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
  /** An open time: the applicants whose live link offers it (the first to book takes it). */
  offeredTo: OfferedTo[];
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
  const [apps, programs, offered] = await Promise.all([
    appIds.length ? prisma.application.findMany({ where: { id: { in: appIds } }, select: { id: true, userId: true, status: true, stage: true, content: true, program: { select: { title: true } }, user: { select: { email: true, name: true } } } }) : [],
    programIds.length ? prisma.program.findMany({ where: { id: { in: programIds } }, select: { id: true, title: true } }) : [],
    offeredElsewhere(upcomingRows.filter((row) => !row.applicationId).map((row) => row.id)),
  ]);
  const appById = new Map(apps.map((app) => [app.id, app]));
  const programById = new Map(programs.map((program) => [program.id, program.title]));
  const toBoard = (row: (typeof rows)[number]): BoardSlot => {
    const app = row.applicationId ? appById.get(row.applicationId) : undefined;
    return {
      id: row.id, startsAt: row.startsAt, endsAt: row.endsAt, programId: row.programId, programTitle: row.programId ? programById.get(row.programId) ?? null : null,
      meetingUrl: row.meetingUrl, meetLink: row.meetLink, note: row.note,
      booking: app ? { applicationId: app.id, userId: app.userId, studentName: studentNameOf({ accountName: app.user.name, form: parseApplicationForm(app.content) }), accountEmail: app.user.email, programTitle: app.program.title, step: stepOf(app.status, app.stage) } : null,
      offeredTo: row.applicationId ? [] : offered.get(row.id) ?? [],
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
 * An application at Passed screening with nothing to book and no booking, so admissions has to send it times.
 * "noOpenTime": its link's offered times were all booked by others, passed the 12-hour line or were withdrawn (the
 * applicant's page and dashboard say new times will follow). "noLink": no live link and no interview date set by hand
 * (moved without a link, or screened before the links).
 */
export type WaitingForTimes = { applicationId: string; userId: string; programId: string; name: string; programTitle: string; reason: "noLink" | "noOpenTime"; offered: number };

/** Why an application waits for times, for admin lists: "no link sent yet", "all offered times taken or passed". */
export function waitingReason(item: Pick<WaitingForTimes, "reason" | "offered">): string {
  return item.reason === "noLink" ? "no link sent yet" : item.offered ? "all offered times taken or passed" : "no times offered";
}

/**
 * The applications waiting for interview times (oldest application first): the Interviews page, the admin overview,
 * the "need times" filter on Applications and the admissions notices. `ids` or `where` narrow the check. Throws when
 * the interview tables cannot be read; pages catch it.
 */
export async function applicationsWaitingForTimes(filter: { ids?: string[]; where?: Prisma.ApplicationWhereInput } = {}, now = new Date()): Promise<WaitingForTimes[]> {
  if (filter.ids && !filter.ids.length) return [];
  const apps = await prisma.application.findMany({
    where: { AND: [stepWhere("SCREENED"), ...(filter.ids ? [{ id: { in: filter.ids } }] : []), ...(filter.where ? [filter.where] : [])] },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 500,
    select: { id: true, userId: true, programId: true, content: true, user: { select: { name: true, email: true } }, program: { select: { title: true } } },
  });
  if (!apps.length) return [];
  const info = await loadInterviewInfo(apps.map((app) => app.id), now);
  return apps.flatMap((app): WaitingForTimes[] => {
    const item = info.get(app.id);
    if (!item || item.slot) return [];
    const reason = item.invite ? (item.invite.offeredOpen === 0 ? "noOpenTime" : null) : item.manualDate ? null : "noLink";
    if (!reason) return [];
    // On one line: this name is printed in the notices to admissions, also in a subject.
    const name = oneLine(studentNameOf({ accountName: app.user.name, form: parseApplicationForm(app.content) }), 120) || app.user.email;
    return [{ applicationId: app.id, userId: app.userId, programId: app.programId, name, programTitle: app.program.title, reason, offered: item.invite?.offered ?? 0 }];
  });
}

/**
 * After `slot` was booked by application `bookerId`: the other applicants whose live link offered it and who now have
 * nothing left to book (it was their last open time), for the admissions notice of that booking.
 */
export async function strandedBy(slot: { id: string; programId: string | null }, bookerId: string, now = new Date()): Promise<WaitingForTimes[]> {
  const invites = await prisma.interviewInvite.findMany({ where: { revokedAt: null, slotIds: { has: slot.id }, applicationId: { not: bookerId } }, select: { applicationId: true } });
  if (!invites.length) return [];
  const waiting = await applicationsWaitingForTimes({ ids: Array.from(new Set(invites.map((invite) => invite.applicationId))) }, now);
  // Only where the time could have been booked by them (written past the checks, another program's time never could).
  return waiting.filter((app) => app.reason === "noOpenTime" && (slot.programId === null || slot.programId === app.programId));
}

/** How far back the cron looks for offered times that just passed the 12-hour booking line (it runs every 15 minutes). */
export const RUN_OUT_LOOKBACK_MS = 60 * 60_000;

/**
 * Cron: applicants whose last open offered time has just passed the 12-hour booking line while they had not booked.
 * Their page now says new times will follow, so admissions gets one email per such time, listing them. The email's key
 * is the time, so the overlapping look-back of the next runs sends nothing twice. An applicant is listed only when the
 * time running out was the last of their offered times to stop being bookable: one that another applicant booked
 * later was reported with that booking (afterBooking).
 */
export async function notifyOffersRunOut(now = new Date()): Promise<{ notified: number; failed: number }> {
  const line = now.getTime() + BOOKING_LEAD_MS;
  const crossed = await prisma.interviewSlot.findMany({ where: { applicationId: null, startsAt: { gt: new Date(line - RUN_OUT_LOOKBACK_MS), lte: new Date(line) } }, select: { id: true, startsAt: true, endsAt: true } });
  if (!crossed.length) return { notified: 0, failed: 0 };
  const invites = await prisma.interviewInvite.findMany({ where: { revokedAt: null, slotIds: { hasSome: crossed.map((slot) => slot.id) } }, orderBy: { sentAt: "desc" }, select: { applicationId: true, slotIds: true } });
  if (!invites.length) return { notified: 0, failed: 0 };
  const waiting = (await applicationsWaitingForTimes({ ids: Array.from(new Set(invites.map((invite) => invite.applicationId))) }, now)).filter((app) => app.reason === "noOpenTime");
  if (!waiting.length) return { notified: 0, failed: 0 };
  const offeredIds = Array.from(new Set(invites.flatMap((invite) => invite.slotIds)));
  const offered = new Map((await prisma.interviewSlot.findMany({ where: { id: { in: offeredIds } }, select: { id: true, programId: true, startsAt: true, applicationId: true, bookedAt: true } })).map((slot) => [slot.id, slot]));
  const crossedById = new Map(crossed.map((slot) => [slot.id, slot]));
  const groups = new Map<string, WaitingForTimes[]>();
  for (const app of waiting) {
    const invite = invites.find((item) => item.applicationId === app.applicationId);
    if (!invite) continue;
    // When each offered time stopped being bookable for this applicant: booked by someone else, or 12 hours before it.
    let last: { id: string; at: number } | null = null;
    for (const id of new Set(invite.slotIds)) {
      const slot = offered.get(id);
      if (!slot || (slot.programId !== null && slot.programId !== app.programId)) continue;
      const at = slot.applicationId && slot.bookedAt ? slot.bookedAt.getTime() : slot.startsAt.getTime() - BOOKING_LEAD_MS;
      if (!last || at > last.at) last = { id, at };
    }
    if (!last || !crossedById.has(last.id)) continue;
    groups.set(last.id, [...(groups.get(last.id) ?? []), app]);
  }
  let notified = 0, failed = 0;
  for (const [slotId, applicants] of groups) {
    const sent = await notifyAdmissionsOffersRunOut({ slot: crossedById.get(slotId)!, applicants });
    if (sent.sent) notified += applicants.length; else failed += applicants.length;
  }
  return { notified, failed };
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
