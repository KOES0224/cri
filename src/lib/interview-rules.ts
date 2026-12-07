import type { Prisma } from "@prisma/client";
import type { PipelineStep } from "@/lib/application-pipeline";
import { formatSlotEn } from "@/lib/interview-slots";

/**
 * What a step change does to the application's interview booking and scheduling links. Runs inside the workflow's
 * transaction (src/lib/application-workflow.ts), after the application row is locked by its update, so it always
 * takes locks in the same order as a booking (application first, then slots).
 *
 * - Leaving "Passed screening": the scheduling links stop working.
 * - Moving to any step other than "Passed screening" (back to Applied, Not accepted, or forward: interviewed some other
 *   way, decided without the interview): a booked time that has not started is released, so it is offered again,
 *   and its Google event is deleted after commit without notifying anyone (the applicant hears from admissions, not
 *   from a calendar; the admin list asks before such a move). An interview that has started or ended stays attached
 *   as history.
 * - Entering "Passed screening" again: an interview that already ended is detached, so the applicant can book a new
 *   time and the automatic "Interview done" does not fire at once on the old one.
 */

/** Slot fields cleared when a booking ends without the interview taking place. */
export const RELEASED_SLOT = { applicationId: null, bookedAt: null, bookedTimeZone: null, calendarEventId: null, meetLink: null, reminderSentAt: null };

export type InterviewRuleResult = { releasedEventIds: string[]; clearInterviewDate: boolean; notes: string[] };

export async function applyInterviewStepRules(tx: Prisma.TransactionClient, applicationId: string, from: PipelineStep, to: PipelineStep, now: Date): Promise<InterviewRuleResult> {
  const result: InterviewRuleResult = { releasedEventIds: [], clearInterviewDate: false, notes: [] };
  if (from === to) return result;
  if (from === "SCREENED") {
    const revoked = await tx.interviewInvite.updateMany({ where: { applicationId, revokedAt: null }, data: { revokedAt: now } });
    if (revoked.count) result.notes.push(`Interview scheduling link${revoked.count > 1 ? "s" : ""} switched off.`);
  }
  if (to !== "SCREENED") {
    const slot = await tx.interviewSlot.findFirst({ where: { applicationId, startsAt: { gt: now } } });
    if (slot) {
      await tx.interviewSlot.update({ where: { id: slot.id }, data: RELEASED_SLOT });
      if (slot.calendarEventId) result.releasedEventIds.push(slot.calendarEventId);
      result.clearInterviewDate = true;
      result.notes.push(`Booked interview released: ${formatSlotEn(slot.startsAt, slot.endsAt)}.`);
    }
  } else {
    const ended = await tx.interviewSlot.findFirst({ where: { applicationId, endsAt: { lte: now } } });
    if (ended) {
      await tx.interviewSlot.update({ where: { id: ended.id }, data: { applicationId: null, reminderSentAt: null } });
      result.clearInterviewDate = true;
      result.notes.push(`Earlier interview (${formatSlotEn(ended.startsAt, ended.endsAt)}) detached so a new time can be booked.`);
    }
  }
  return result;
}
