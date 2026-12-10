"use server";

import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { allowRequest } from "@/lib/request-limit";
import { SLOT_GAPS, SLOT_LENGTHS, checkMeetingUrl, validTimeZone } from "@/lib/interview-slots";
import { KOREA_TIME_ZONE, isSupportedTimeZone } from "@/lib/time-zones";
import { bookSlot, cancelBookingByAdmin, cancelBookingByToken, createSlots, deleteOpenSlot, validSlotId, type BookingCode, type CancelCode, type CancelEmail } from "@/lib/interviews";
import { INTERVIEW_COOKIE, pickInviteToken, readInviteTokens, validInviteRef } from "@/lib/interview-link";

/* Admin: interview times (/dashboard/interviews). */

export type SlotFormState = { ok?: boolean; error?: string; created?: number };

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function refreshInterviewViews() {
  revalidatePath("/dashboard/interviews");
  revalidatePath("/dashboard/applications-admin");
}

/**
 * Adds interview times from "date, from, to, length, gap", typed in the form's time zone (`timeZone`, any IANA zone;
 * Korea time when the field is missing). Stored as instants. Overlapping times are refused as a whole.
 */
export async function createInterviewSlots(_previous: SlotFormState, form: FormData): Promise<SlotFormState> {
  let adminId: string;
  try { adminId = (await requireAdmin()).id; } catch { return { error: "Administrator access required." }; }
  const length = Number(field(form, "length")), gap = Number(field(form, "gap"));
  if (!(SLOT_LENGTHS as readonly number[]).includes(length)) return { error: "Choose an interview length." };
  if (!(SLOT_GAPS as readonly number[]).includes(gap)) return { error: "Choose a gap between interviews." };
  const timeZone = field(form, "timeZone") || KOREA_TIME_ZONE;
  if (!isSupportedTimeZone(timeZone)) return { error: "Choose a valid time zone." };
  const programId = field(form, "programId") || null;
  if (programId && !(await prisma.program.findUnique({ where: { id: programId }, select: { id: true } }))) return { error: "That program no longer exists." };
  const meeting = checkMeetingUrl(field(form, "meetingUrl"));
  if (!meeting.ok) return { error: meeting.error };
  const note = field(form, "note").slice(0, 500) || null;
  const result = await createSlots({ date: field(form, "date"), from: field(form, "from"), to: field(form, "to"), length, gap, timeZone, programId, meetingUrl: meeting.url, note, createdBy: adminId });
  if (!result.ok) return { error: result.error };
  refreshInterviewViews();
  return { ok: true, created: result.created };
}

/** Removes a time nobody has booked (also from the links that offered it). */
export async function deleteInterviewSlot(slotId: string): Promise<{ success: boolean; error?: string }> {
  try { await requireAdmin(); } catch { return { success: false, error: "Administrator access required." }; }
  const removed = await deleteOpenSlot(slotId);
  if (!removed) return { success: false, error: "This time is booked or already gone. Refresh the page." };
  refreshInterviewViews();
  revalidatePath("/admin/applications-sheet");
  return { success: true };
}

/**
 * Cancels the booking on a time (taken off that applicant's offered times); they are emailed to choose another one, or
 * told new times will follow when none is open (`email`, src/lib/interviews.ts CancelEmail).
 */
export async function cancelSlotBooking(slotId: string): Promise<{ success: boolean; error?: string; email?: CancelEmail }> {
  let name: string;
  try { await requireAdmin(); name = (await getServerSession(authOptions))?.user.name || "Administrator"; } catch { return { success: false, error: "Administrator access required." }; }
  if (!validSlotId(slotId)) return { success: false, error: "Unknown time." };
  const slot = await prisma.interviewSlot.findUnique({ where: { id: slotId }, select: { applicationId: true } });
  if (!slot?.applicationId) return { success: false, error: "Nobody has booked this time. Refresh the page." };
  const result = await cancelBookingByAdmin(slot.applicationId, name);
  if (!result.ok) return { success: false, error: result.code === "started" ? "This interview has already started." : result.code === "noBooking" ? "Nobody has booked this time. Refresh the page." : "The booking could not be cancelled." };
  refreshInterviewViews();
  revalidatePath("/dashboard", "layout");
  return { success: true, email: result.email };
}

/*
 * Public (no sign-in): the applicant's page /interview?v=<ref>. The token is the only key; it comes from the httpOnly
 * cookie the emailed link set (src/lib/interview-link.ts), the page only names which link with `ref`. Requests are
 * rate-limited per link and per address.
 */

async function clientKey(): Promise<string> {
  try {
    const h = await headers();
    return (h.get("x-forwarded-for")?.split(",")[0] || h.get("x-real-ip") || "unknown").trim();
  } catch { return "unknown"; }
}

async function allowed(token: string): Promise<boolean> {
  return (await allowRequest("interview-token", token, 20, 600)) && (await allowRequest("interview-ip", await clientKey(), 60, 600));
}

/** The token behind the page's `ref`, from this browser's cookie. */
async function tokenFor(ref: unknown): Promise<string | null> {
  if (!validInviteRef(ref)) return null;
  try {
    return pickInviteToken(readInviteTokens((await cookies()).get(INTERVIEW_COOKIE)?.value), ref);
  } catch { return null; }
}

export type BookTimeResult = { ok: true; changed: boolean; slot: { id: string; startsAt: string; endsAt: string; meetingLink: string | null } } | { ok: false; code: BookingCode | "rate" };

/**
 * Books or moves the interview. `timeZone` is the zone the applicant chose to see the times in (their device's by
 * default), kept as InterviewSlot.bookedTimeZone for the "your time" lines of the emails; anything else is ignored.
 */
export async function bookInterviewTime(ref: string, slotId: string, timeZone?: string | null): Promise<BookTimeResult> {
  const token = await tokenFor(ref);
  if (!token) return { ok: false, code: "invalidLink" };
  if (!validSlotId(slotId)) return { ok: false, code: "slotTaken" };
  if (!(await allowed(token))) return { ok: false, code: "rate" };
  const result = await bookSlot(token, slotId, { timeZone: validTimeZone(timeZone) ? timeZone : null });
  if (!result.ok) return result;
  refreshInterviewViews();
  return { ok: true, changed: result.changed, slot: { id: result.slot.id, startsAt: result.slot.startsAt.toISOString(), endsAt: result.slot.endsAt.toISOString(), meetingLink: result.slot.meetingLink } };
}

/** Cancels the applicant's own booking (until 6 hours before it starts). */
export async function cancelInterviewTime(ref: string): Promise<{ ok: true } | { ok: false; code: CancelCode | "rate" }> {
  const token = await tokenFor(ref);
  if (!token) return { ok: false, code: "invalidLink" };
  if (!(await allowed(token))) return { ok: false, code: "rate" };
  const result = await cancelBookingByToken(token);
  if (!result.ok) return result;
  refreshInterviewViews();
  return { ok: true };
}
