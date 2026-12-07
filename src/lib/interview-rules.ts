import type { Prisma } from "@prisma/client";
import type { PipelineStep } from "@/lib/application-pipeline";
import { formatSlotEn } from "@/lib/interview-slots";

/**
 * What a step change does to the application's interview booking and scheduling links. Runs inside the workflow's
 * transaction (src/lib/application-workflow.ts), after the application row is locked by its update, so it always
 * takes locks in the same order as a booking (application first, then slots).
 *
 * - Leaving "Passed screening" for "Applied" or "Not accepted": a booked time that has not started is released (the
 *   Google event is deleted after commit without notifying anyone; the applicant gets no email from us) and the
 *   scheduling links stop working.
 * - Leaving it forward (Interview done, Passed interview, Enrolled): the booked time stays as history; links stop.
 * - Entering "Passed screening" again: an interview that already ended is detached, so the applicant can book a new
 *   time and the automatic "Interview done" does not fire at once on the old one.
 */

/** Slot fields cleared when a booking ends without the interview taking place. */
export const RELEASED_SLOT = { applicationId: null, bookedAt: null, calendarEventId: null, meetLink: null, reminderSentAt: null };

export type InterviewRuleResult = { releasedEventIds: string[]; clearInterviewDate: boolean; notes: string[] };

export async function applyInterviewStepRules(tx: Prisma.TransactionClient, applicationId: string, from: PipelineStep, to: PipelineStep, now: Date): Promise<InterviewRuleResult> {
  const result: InterviewRuleResult = { releasedEventIds: [], clearInterviewDate: false, notes: [] };
  if (from === to) return result;
  if (from === "SCREENED") {
    const revoked = await tx.interviewInvite.updateMany({ where: { applicationId, revokedAt: null }, data: { revokedAt: now } });
    if (revoked.count) result.notes.push(`Interview scheduling link${revoked.count > 1 ? "s" : ""} switched off.`);
    if (to === "APPLIED" || to === "NOT_ACCEPTED") {
      const slot = await tx.interviewSlot.findFirst({ where: { applicationId, startsAt: { gt: now } } });
      if (slot) {
        await tx.interviewSlot.update({ where: { id: slot.id }, data: RELEASED_SLOT });
        if (slot.calendarEventId) result.releasedEventIds.push(slot.calendarEventId);
        result.clearInterviewDate = true;
        result.notes.push(`Booked interview released: ${formatSlotEn(slot.startsAt, slot.endsAt)}.`);
      }
    }
  }
  if (to === "SCREENED") {
    const ended = await tx.interviewSlot.findFirst({ where: { applicationId, endsAt: { lte: now } } });
    if (ended) {
      await tx.interviewSlot.update({ where: { id: ended.id }, data: { applicationId: null, reminderSentAt: null } });
      result.clearInterviewDate = true;
      result.notes.push(`Earlier interview (${formatSlotEn(ended.startsAt, ended.endsAt)}) detached so a new time can be booked.`);
    }
  }
  return result;
}
