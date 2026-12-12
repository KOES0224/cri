"use server";

import { requireAdmin } from "@/lib/admin";
import { changeApplication, changeApplicationStep } from "@/lib/application-workflow";
import { isPipelineStep, stepOf } from "@/lib/application-pipeline";
import { cancelBookingByAdmin, cancelReleasedEvents, checkOfferedTimes, createSlots, ensureInvite, interviewMailName, interviewOfferFor, loadInterviewApplication, releaseInterviewsOf, sendInvite } from "@/lib/interviews";
import { letterFamilyMayHold } from "@/lib/admission-offers";
import { SLOT_GAPS, SLOT_LENGTHS, checkMeetingUrl } from "@/lib/interview-slots";
import { mailSettings } from "@/lib/mail-settings";
import { KOREA_TIME_ZONE, isSupportedTimeZone } from "@/lib/time-zones";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { formatKST } from "@/lib/formatKST";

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

export async function getAdminApplications(limit: number = 5) {
  const session = await getServerSession(authOptions);
  
  if (!session || session.user.role !== "ADMIN") {
    throw new Error("Unauthorized");
  }

  const applications = await prisma.application.findMany({
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: {
      user: {
        select: { id: true, name: true, email: true, image: true, studentCode: true }
      },
      program: {
        select: { id: true, title: true }
      },
      steps: {
        orderBy: { order: 'asc' }
      }
    }
  });

  return applications;
}

export async function updateApplicationStepStatus(stepId: string, status: string) {
  const session = await getServerSession(authOptions);
  
  if (!session || session.user.role !== "ADMIN") {
    return { success: false, error: "Unauthorized" };
  }

  if (!["COMPLETED", "IN_PROGRESS", "UPCOMING", "WAIVED"].includes(status)) return { success: false, error: "Invalid step status." };
  try {
    await prisma.applicationStep.update({
      where: { id: stepId },
      data: { status }
    });
    
    revalidatePath("/dashboard/applications-admin");
    revalidatePath("/dashboard/users/[id]");
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to update step" };
  }
}

/**
 * For an application at Passed interview: the acceptance letter its family holds, or may hold (one whose sending was
 * never confirmed), in words for the question asked before the application leaves that step. Null otherwise.
 */
async function letterBehindAcceptance(applicationId: string): Promise<{ text: string; sentAt: string | null; sentTo: string[] } | null> {
  const current = await prisma.application.findUnique({ where: { id: applicationId }, select: { status: true, stage: true } });
  if (!current || stepOf(current.status, current.stage) !== "OFFERED") return null;
  const letter = await letterFamilyMayHold(applicationId);
  if (!letter) return null;
  const to = letter.sentTo.join(", ");
  return {
    text: letter.sentAt ? `An acceptance letter was emailed on ${formatKST(letter.sentAt, "MMM d, HH:mm")} KST to ${to}.` : `An acceptance letter to ${to} was started and never confirmed: it may have reached the family.`,
    sentAt: letter.sentAt ? letter.sentAt.toISOString() : null,
    sentTo: letter.sentTo,
  };
}

/** The older editors cannot ask the question, so they refuse and point to the Step select, which can. */
const USE_STEP_SELECT = "Change the step with the Step select on Applications: it asks before an accepted applicant is moved.";

/**
 * Moves an application to a pipeline step (src/lib/application-pipeline.ts) through the shared workflow. "Enrolled"
 * needs `enrollmentConfirmed` (tuition arrangements and registration checked). Taking an application out of Passed
 * interview after an acceptance letter was emailed needs `letterWithdrawalConfirmed`: without it the answer carries
 * `letterEmailed` and nothing changes, so the screen can ask first (checked here, not in the browser, so a list that
 * does not know about the letter cannot skip it). Moving to Passed interview here emails nothing: the letter goes out
 * from the "Acceptance letter" dialog (src/app/actions/admissionOffers.ts). Dates come back as ISO strings.
 */
export async function setApplicationStep(applicationId: string, step: string, expectedUpdatedAt?: Date | string, enrollmentConfirmed = false, letterWithdrawalConfirmed = false) {
  try {
    if (!isPipelineStep(step)) throw new Error("Choose one of the listed steps.");
    const actor = await adminActor();
    if (!letterWithdrawalConfirmed && step !== "OFFERED" && step !== "ENROLLED") {
      const letter = await letterBehindAcceptance(applicationId);
      if (letter) return { success: false as const, error: `${letter.text} Moving this application away from Passed interview does not tell the family: confirm to move it anyway.`, letterEmailed: { sentAt: letter.sentAt, sentTo: letter.sentTo } };
    }
    const updated = await changeApplicationStep(applicationId, step, actor, expectedUpdatedAt, enrollmentConfirmed);
    refreshApplicationViews();
    return { success: true as const, status: updated.status, stage: updated.stage, step: updated.step, updatedAt: updated.updatedAt.toISOString() };
  } catch (error) {
    return { success: false as const, error: message(error, "Unable to change the step.") };
  }
}

/** How many distinct times the admin ticked (for "N chosen times were left out"). */
const chosenCount = (slotIds: unknown) => (Array.isArray(slotIds) ? new Set(slotIds.filter(id => typeof id === "string")).size : 0);

/**
 * The "Interview times" dialog: the bookable open times for the application's program (with the other applicants each
 * is offered to and what meeting link a booking on each would get) and the times its link offers now, plus the inbox
 * replies to the invitation go to (`replyTo`). Dates come back as ISO strings.
 */
export async function getInterviewOffer(applicationId: string) {
  try {
    await adminActor();
    const offer = await interviewOfferFor(applicationId);
    if (!offer) return { success: false as const, error: "Application not found." };
    const application = await loadInterviewApplication(applicationId);
    return {
      success: true as const,
      offer: {
        ...offer,
        // The student's name as the emails will print it (the interview emails have no preview): shown in the dialog.
        mailName: application ? interviewMailName(application) : { name: "", leftOut: null },
        link: offer.link ? { ...offer.link, sentAt: offer.link.sentAt.toISOString() } : null,
        booked: offer.booked ? { startsAt: offer.booked.startsAt.toISOString(), endsAt: offer.booked.endsAt.toISOString(), zoom: offer.booked.zoom } : null,
        times: offer.times.map(time => ({ ...time, startsAt: time.startsAt.toISOString(), endsAt: time.endsAt.toISOString() })),
        // Where a family's reply to the invitation lands (the Reply-To of every interview email): shown in the dialog.
        replyTo: mailSettings().inbox,
      },
    };
  } catch (error) {
    return { success: false as const, error: message(error, "The interview times could not be loaded.") };
  }
}

export type InterviewOfferData = Extract<Awaited<ReturnType<typeof getInterviewOffer>>, { success: true }>["offer"];

/** A time zone sent by the dialog: left out means Korea time; anything sent must be a valid IANA zone. */
function requestedZone(value: unknown): { ok: true; zone: string } | { ok: false } {
  if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return { ok: true, zone: KOREA_TIME_ZONE };
  const zone = typeof value === "string" ? value.trim() : value;
  return isSupportedTimeZone(zone) ? { ok: true, zone } : { ok: false };
}

/**
 * "Add times" in the dialog: new pool times for any program, with the same rules as /dashboard/interviews (typed in
 * the dialog's time zone, Korea time by default; overlapping times refused as a whole; an optional fixed meeting link
 * that must be https). Returns their ids so the dialog can tick them.
 */
export async function addInterviewTimes(plan: { date: string; from: string; to: string; length: number; gap: number; meetingUrl?: string | null; timeZone?: string | null }) {
  let actor: { id: string; name: string };
  try { actor = await adminActor(); } catch (error) { return { success: false as const, error: message(error, "Unauthorized") }; }
  const length = Number(plan?.length), gap = Number(plan?.gap);
  if (!(SLOT_LENGTHS as readonly number[]).includes(length)) return { success: false as const, error: "Choose an interview length." };
  if (!(SLOT_GAPS as readonly number[]).includes(gap)) return { success: false as const, error: "Choose a gap between interviews." };
  const zone = requestedZone(plan?.timeZone);
  if (!zone.ok) return { success: false as const, error: "Choose a valid time zone." };
  const meeting = checkMeetingUrl(plan?.meetingUrl);
  if (!meeting.ok) return { success: false as const, error: meeting.error };
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const result = await createSlots({ date: text(plan?.date), from: text(plan?.from), to: text(plan?.to), length, gap, timeZone: zone.zone, programId: null, meetingUrl: meeting.url, note: null, createdBy: actor.id });
  if (!result.ok) return { success: false as const, error: result.error };
  revalidatePath("/dashboard/interviews");
  return { success: true as const, created: result.created, ids: result.ids };
}

/** The dialog's zone for an invitation email: a valid zone other than Korea's adds its times; anything else, none. */
function inviteZone(value: unknown): string | null {
  return typeof value === "string" && isSupportedTimeZone(value.trim()) ? value.trim() : null;
}

/**
 * "Pass screening & send interview link", from the dialog: the times admissions ticked are checked first (nothing
 * changes when none of them can be offered); then an application at Applied moves to Passed screening and the link
 * offering those times is emailed to the applicant (account, student and parent emails), or, with `email: false`, only
 * made, for Copy link. Already at Passed screening: the link gets the times and is sent the same way. `timeZone`: the
 * zone the dialog shows; the email then lists each time in it as well as in Korea time (nothing is emailed on Copy).
 */
export async function passScreeningAndSendInvite(applicationId: string, expectedUpdatedAt: Date | string | undefined, slotIds: string[], options: { email?: boolean; timeZone?: string | null } = {}) {
  let actor: { id: string; name: string };
  try { actor = await adminActor(); } catch (error) { return { success: false as const, error: message(error, "Unauthorized") }; }
  const current = await prisma.application.findUnique({ where: { id: applicationId }, select: { status: true, stage: true, updatedAt: true, programId: true } });
  if (!current) return { success: false as const, error: "Application not found." };
  let updatedAt = current.updatedAt;
  let status = current.status, stage = current.stage;
  const step = stepOf(current.status, current.stage);
  if (step !== "APPLIED" && step !== "SCREENED") return { success: false as const, error: "Only applications at Applied or Passed screening get an interview link." };
  const offer = await checkOfferedTimes(current.programId, slotIds);
  if (!offer.ok) return { success: false as const, error: offer.error };
  if (step === "APPLIED") {
    try {
      const updated = await changeApplicationStep(applicationId, "SCREENED", actor, expectedUpdatedAt);
      ({ updatedAt, status, stage } = updated);
    } catch (error) {
      return { success: false as const, error: message(error, "Unable to change the step.") };
    }
  }
  refreshApplicationViews();
  const moved = step === "APPLIED";
  const base = { success: true as const, status, stage, step: "SCREENED" as const, updatedAt: updatedAt.toISOString() };
  try {
    if (options.email === false) {
      const invite = await ensureInvite(applicationId, offer.ids, actor.id);
      return { ...base, url: invite.url, emailed: false, recipients: [] as string[], offered: invite.offered, dropped: chosenCount(slotIds) - invite.offered, warning: null };
    }
    const invite = await sendInvite(applicationId, offer.ids, { createdBy: actor.id, timeZone: inviteZone(options.timeZone) });
    return { ...base, url: invite.url, emailed: invite.sent, recipients: invite.recipients, offered: invite.offered, dropped: chosenCount(slotIds) - invite.offered, warning: invite.sent ? null : `${moved ? "Moved to Passed screening, but the" : "The"} email was not sent (${invite.error || "unknown reason"}). The link offers ${invite.offered} time${invite.offered === 1 ? "" : "s"}; the Interview column shows "Link made, not emailed" until a send works. Use Copy link or Resend link.` };
  } catch (error) {
    return { ...base, url: null, emailed: false, recipients: [] as string[], offered: 0, dropped: 0, warning: `${moved ? "Moved to Passed screening. " : ""}${message(error, "The link could not be sent.")}` };
  }
}

/**
 * Emails the scheduling link of an application at Passed screening, offering the ticked times (same link when one is
 * live), in Korea time and, when the dialog shows another zone (`timeZone`), in that zone too.
 */
export async function sendInterviewLink(applicationId: string, slotIds: string[], timeZone?: string | null) {
  try {
    const actor = await adminActor();
    const invite = await sendInvite(applicationId, slotIds, { createdBy: actor.id, timeZone: inviteZone(timeZone) });
    refreshApplicationViews();
    if (!invite.sent) return { success: false as const, error: `The email was not sent (${invite.error || "unknown reason"}). The link now offers ${invite.offered} time${invite.offered === 1 ? "" : "s"}; use Copy link instead.`, url: invite.url };
    return { success: true as const, url: invite.url, recipients: invite.recipients, offered: invite.offered, dropped: chosenCount(slotIds) - invite.offered };
  } catch (error) {
    return { success: false as const, error: message(error, "The link could not be sent."), url: null };
  }
}

/** The scheduling link offering the ticked times, to paste into KakaoTalk or a message (nothing is emailed). */
export async function getInterviewLink(applicationId: string, slotIds: string[]) {
  try {
    const actor = await adminActor();
    const invite = await ensureInvite(applicationId, slotIds, actor.id);
    refreshApplicationViews();
    return { success: true as const, url: invite.url, offered: invite.offered, dropped: chosenCount(slotIds) - invite.offered };
  } catch (error) {
    return { success: false as const, error: message(error, "No link could be made.") };
  }
}

/**
 * Cancels the applicant's booked interview. That time is taken off the times offered to them; while at Passed
 * screening they are emailed the link to choose another offered time (or told new times will follow when none is open).
 * `email` says which (src/lib/interviews.ts CancelEmail); `offered` / `offeredOpen` are the link's counts afterwards.
 */
export async function cancelInterviewBooking(applicationId: string) {
  try {
    const actor = await adminActor();
    const result = await cancelBookingByAdmin(applicationId, actor.name);
    if (!result.ok) return { success: false as const, error: result.code === "noBooking" ? "There is no booked interview." : result.code === "started" ? "This interview has already started." : "The booking could not be cancelled." };
    refreshApplicationViews();
    revalidatePath("/dashboard/interviews");
    return { success: true as const, email: result.email, offered: result.offered, offeredOpen: result.offeredOpen };
  } catch (error) {
    return { success: false as const, error: message(error, "The booking could not be cancelled.") };
  }
}

export async function updateApplicationStatus(applicationId: string, status: string, expectedUpdatedAt?: Date | string) {
  try {
    const admin = await requireAdmin();
    if (status !== "ACCEPTED") {
      const letter = await letterBehindAcceptance(applicationId);
      if (letter) throw new Error(`${letter.text} ${USE_STEP_SELECT}`);
    }
    const session = await getServerSession(authOptions);
    const updated = await changeApplication(applicationId, { status }, { id: admin.id, name: session?.user.name || "Administrator" }, expectedUpdatedAt);
    revalidatePath("/dashboard", "layout");
    return { success: true as const, ...updated };
  } catch (error) {
    return { success: false as const, error: error instanceof Error ? error.message : "Unable to save the decision." };
  }
}

export async function addUserComment(userId: string, content: string) {
  const session = await getServerSession(authOptions);
  
  if (!session || session.user.role !== "ADMIN") {
    return { success: false, error: "Unauthorized" };
  }

  try {
    await prisma.userActivity.create({
      data: {
        userId,
        adminName: session.user.name || "Admin",
        action: "NOTE_ADDED",
        content
      }
    });

    revalidatePath("/dashboard/users/[id]");
    revalidatePath("/dashboard/applications-admin");
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to add comment" };
  }
}

export async function scheduleUserNotification(userId: string, message: string, dueDate: Date) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== "ADMIN") return { success: false, error: "Unauthorized" };
  
  try {
    await prisma.notification.create({
      data: {
        userId,
        adminName: session.user.name || "Admin",
        message,
        dueDate,
      }
    });

    await prisma.userActivity.create({
      data: {
        userId,
        action: "NOTE_ADDED",
        adminName: session.user.name || "Admin",
        content: `Scheduled an alarm: "${message}" for ${formatKST(dueDate, 'yyyy년 M월 d일')}`
      }
    });

    revalidatePath(`/dashboard/users/${userId}`);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

export async function scheduleUserGoogleMeeting(userId: string, title: string, startDateTime: Date, durationMinutes: number) {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== "ADMIN") return { success: false, error: "Unauthorized" };

  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET;
  const refreshToken = process.env.GOOGLE_CALENDAR_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    return { success: false, error: "Google Calendar not fully configured." };
  }

  try {
    const { google } = require('googleapis');
    const auth = new google.auth.OAuth2(clientId, clientSecret);
    auth.setCredentials({ refresh_token: refreshToken });

    const calendar = google.calendar({ version: 'v3', auth });
    const endDateTime = new Date(startDateTime.getTime() + durationMinutes * 60000);

    const eventBody: any = {
      summary: title,
      start: { dateTime: startDateTime.toISOString() },
      end: { dateTime: endDateTime.toISOString() },
      conferenceData: {
        createRequest: {
          requestId: `req-${Date.now()}`,
          conferenceSolutionKey: { type: "hangoutsMeet" }
        }
      }
    };

    const response = await calendar.events.insert({
      calendarId: 'primary',
      requestBody: eventBody,
      conferenceDataVersion: 1,
    });

    const eventLink = response.data.htmlLink;
    let conferenceLink = response.data.hangoutLink;
    
    if (response.data.location?.includes('zoom.us')) conferenceLink = response.data.location;
    else if (response.data.conferenceData?.entryPoints) {
      const videoEntry = response.data.conferenceData.entryPoints.find((e: any) => e.entryPointType === 'video');
      if (videoEntry) conferenceLink = videoEntry.uri;
    }

    await prisma.userActivity.create({
      data: {
        userId,
        action: "NOTE_ADDED",
        adminName: session.user.name || "Admin",
        content: `Scheduled a Calendar Meeting: "${title}" for ${formatKST(startDateTime, 'yyyy년 M월 d일 (EEE) a h:mm')}.\nLink: ${conferenceLink || 'Check Calendar'}`
      }
    });

    await prisma.notification.create({
      data: {
        userId,
        adminName: session.user.name || "Admin",
        message: `📅 Meeting Scheduled: ${title}`,
        dueDate: startDateTime,
      }
    });

    revalidatePath(`/dashboard/users/${userId}`);
    return { success: true, eventLink, conferenceLink };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

/**
 * Updates application tracking metadata from the spreadsheet view
 */
/** What the sheet's processing columns may change through `updateApplicationProcessingFields`. */
const PROCESSING_FIELDS = new Set(["stage", "finalRegisteredCourse", "interviewDate", "paymentDeadline", "interviewComments", "generalComments"]);

export async function updateApplicationProcessingFields(
  id: string,
  data: Partial<{ stage: string; finalRegisteredCourse: string; interviewDate: Date | null; paymentDeadline: Date | null; interviewComments: string; generalComments: string }>,
  expectedUpdatedAt?: Date | string,
  enrollmentConfirmed = false,
) {
  try {
    const admin = await requireAdmin();
    // Only the fields this action is for: a request made by hand could otherwise carry `status`, which the shared
    // workflow accepts and which would move the step past the question below.
    const fields = Object.fromEntries(Object.entries(data ?? {}).filter(([key]) => PROCESSING_FIELDS.has(key))) as typeof data;
    if (typeof fields.stage === "string" && fields.stage !== "PAYMENT" && fields.stage !== "ENROLLED") {
      const letter = await letterBehindAcceptance(id);
      if (letter) throw new Error(`${letter.text} ${USE_STEP_SELECT}`);
    }
    const session = await getServerSession(authOptions);
    const updated = await changeApplication(id, fields, { id: admin.id, name: session?.user.name || "Administrator" }, expectedUpdatedAt, enrollmentConfirmed);
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/applications-admin");
    // Avoid replacing the spreadsheet while a field is being edited.
    return { success: true as const, ...updated };
  } catch (error) {
    return { success: false as const, error: error instanceof Error ? error.message : "Unable to save changes." };
  }
}

/**
 * Permanently delete an application from the database.
 */
export async function deleteApplication(applicationId: string) {
  const session = await getServerSession(authOptions);
  
  if (!session || session.user.role !== "ADMIN") {
    return { success: false, error: "Unauthorized" };
  }

  try {
    // Interview rows carry the application id without a foreign key: free its time and switch its links off.
    const released = await prisma.$transaction(async tx => {
      const events = await releaseInterviewsOf(tx, [applicationId]);
      await tx.application.delete({ where: { id: applicationId } });
      return events;
    });
    await cancelReleasedEvents(released);

    revalidatePath("/dashboard/applications-admin");
    revalidatePath("/admin/applications-sheet");
    revalidatePath("/dashboard/interviews");
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to delete application" };
  }
}


