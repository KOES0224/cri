import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { syncContactFromApplicationBestEffort } from "@/lib/contact-sync";
import { STAGE_VALUES, STATUS_VALUES, STEP_META, isAllowedPair, stepFields, stepOf, timelineKey, timelineStatus, type PipelineStep } from "@/lib/application-pipeline";
import { applyInterviewStepRules } from "@/lib/interview-rules";
import { cancelInterviewEvent } from "@/lib/google-calendar";

const patchSchema = z.object({
  status: z.enum(STATUS_VALUES).optional(),
  stage: z.enum(STAGE_VALUES).optional(),
  finalRegisteredCourse: z.string().max(500).optional(),
  interviewDate: z.coerce.date().nullable().optional(),
  paymentDeadline: z.coerce.date().nullable().optional(),
  interviewComments: z.string().max(20000).optional(),
  generalComments: z.string().max(20000).optional(),
}).strict();

export type ApplicationActor = { id: string; name: string };
/** Who changes an application when the site does it by itself (an interview time passed: src/lib/interviews.ts). */
export const AUTOMATIC_ACTOR: ApplicationActor = { id: "system", name: "Automatic" };

export type ApplicationChange = { updatedAt: Date; status: string; stage: string; step: PipelineStep };

/**
 * All application editors share this atomic transition path: the admin list, the full-screen sheet, the interview
 * buttons and the automatic "Interview done". Editors that work in steps send the step's status/stage pair
 * (changeApplicationStep); older callers may still send a status or a stage alone and get the stage/status derived.
 * Guards: optimistic concurrency on updatedAt, no leaving an active or completed enrollment, registration only after
 * acceptance and only with the explicit tuition/registration confirmation, no typed interview date over a booking's
 * (the booking sets it). Side effects in the same transaction:
 * the Enrollment row (accepted → upcoming, enrolled → ongoing, leaving acceptance deletes the upcoming row), the
 * applicant's standard timeline steps, interview bookings and links (src/lib/interview-rules.ts) and the audit entry.
 */
export async function changeApplication(id: string, input: unknown, actor: ApplicationActor, expectedUpdatedAt?: Date | string, enrollmentConfirmed = false): Promise<ApplicationChange> {
  const parsed = patchSchema.safeParse(input);
  if (!parsed.success) throw new Error("Invalid application update. Check the entered values.");
  if (!expectedUpdatedAt || !Number.isFinite(new Date(expectedUpdatedAt).getTime())) throw new Error("Refresh this record before saving changes.");
  const patch = parsed.data;
  // A decision and a stage sent together name one step (src/lib/application-pipeline.ts); odd pairs are refused.
  const pair = Boolean(patch.status && patch.stage);
  if (pair && !isAllowedPair(patch.status!, patch.stage!)) throw new Error("That decision and stage do not belong together. Choose one step instead.");
  let becameEnrolled = false;
  let becameRejected = false;
  let reopened = false;
  let releasedEventIds: string[] = [];
  const now = new Date();
  const result = await prisma.$transaction(async tx => {
    const current = await tx.application.findUnique({ where: { id } });
    if (!current) throw new Error("Application not found.");
    if (current.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()) throw new Error("This record changed since you opened it. Refresh before saving again.");
    // Enrollment belongs to the student account when a guardian applied on the student's behalf.
    const learnerId = current.studentId ?? current.userId;
    const enrollment = await tx.enrollment.findUnique({ where: { userId_programId: { userId: learnerId, programId: current.programId } } });
    let status = patch.status ?? current.status;
    let stage = patch.stage ?? current.stage;
    if (!pair) {
      if (patch.status && patch.status !== current.status) stage = status === "ACCEPTED" ? "PAYMENT" : status === "REJECTED" ? "REJECTED" : "REVIEW";
      if (patch.stage === "REJECTED") status = "REJECTED";
    }
    if ((current.stage === "ENROLLED" || enrollment?.status === "ONGOING" || enrollment?.status === "PAST") && (status !== "ACCEPTED" || (stage !== current.stage && stage !== "ENROLLED"))) {
      throw new Error("An active or completed enrollment exists. Review the student's enrollment before changing this decision or stage.");
    }
    if ((stage === "PAYMENT" || stage === "ENROLLED") && status !== "ACCEPTED") throw new Error("Accept the application before moving it to payment or enrollment.");
    if (patch.stage && ["REVIEW", "INTERVIEW", "INTERVIEWED"].includes(stage) && status !== "PENDING") throw new Error("Return the decision to pending review before reopening review or interview.");
    if (stage === "ENROLLED" && current.stage !== "ENROLLED" && !enrollmentConfirmed) throw new Error("Confirm tuition arrangements and registration before enrolling this student. The application fee is separate.");
    // A booked interview sets the date itself (Korea time, with the hour); a date typed over it would hide the booking.
    if (patch.interviewDate !== undefined && (await tx.interviewSlot.count({ where: { applicationId: id } }))) throw new Error("This application has a booked interview, which sets the interview date. Change or cancel the booking instead (Applications or Interviews).");
    becameEnrolled = stage === "ENROLLED" && current.stage !== "ENROLLED";
    becameRejected = stage === "REJECTED" && current.stage !== "REJECTED";
    const fromStep = stepOf(current.status, current.stage);
    const toStep = stepOf(status, stage);
    reopened = fromStep === "NOT_ACCEPTED" && toStep !== "NOT_ACCEPTED" && toStep !== "ENROLLED";
    const updatedAt = new Date(Math.max(now.getTime(), current.updatedAt.getTime() + 1));
    const after = { ...patch, status, stage };
    const next = { ...after, updatedAt };
    const changed = await tx.application.updateMany({ where: { id, updatedAt: current.updatedAt }, data: next });
    if (changed.count !== 1) throw new Error("Another administrator updated this record. Refresh before saving again.");
    if (status === "ACCEPTED" && (!enrollment || enrollment.status === "ACCEPTED")) {
      await tx.enrollment.upsert({ where: { userId_programId: { userId: learnerId, programId: current.programId } }, create: { userId: learnerId, programId: current.programId, status: stage === "ENROLLED" ? "ONGOING" : "ACCEPTED" }, update: { status: stage === "ENROLLED" ? "ONGOING" : "ACCEPTED" } });
    } else if (status !== "ACCEPTED") {
      await tx.enrollment.deleteMany({ where: { userId: learnerId, programId: current.programId, status: "ACCEPTED" } });
    }
    // Interview booking and scheduling links follow the step.
    const interview = await applyInterviewStepRules(tx, id, fromStep, toStep, now);
    releasedEventIds = interview.releasedEventIds;
    if (interview.clearInterviewDate && patch.interviewDate === undefined) await tx.application.update({ where: { id }, data: { interviewDate: null, updatedAt } });
    // The applicant's tracker (the four standard timeline steps) follows the step too.
    if (fromStep !== toStep) {
      const steps = await tx.applicationStep.findMany({ where: { applicationId: id }, select: { id: true, title: true, status: true, date: true } });
      for (const item of steps) {
        const key = timelineKey(item.title);
        const target = key ? timelineStatus(toStep, key, item.status, fromStep) : null;
        if (target) await tx.applicationStep.update({ where: { id: item.id }, data: { status: target, ...(target === "COMPLETED" && !item.date ? { date: now } : {}) } });
      }
    }
    const before = Object.fromEntries(Object.keys(after).map(key => [key, current[key as keyof typeof current]]));
    const stepLine = fromStep !== toStep ? `Step: ${STEP_META[fromStep].label} → ${STEP_META[toStep].label}.\n` : "";
    const notes = interview.notes.length ? `\n${interview.notes.join("\n")}` : "";
    await tx.userActivity.create({ data: { userId: current.userId, adminName: actor.name, action: "STATUS_CHANGE", content: `${stepLine}Application ${id} updated by ${actor.name} (${actor.id}).\nBefore: ${JSON.stringify(before)}\nAfter: ${JSON.stringify(after)}${notes}` } });
    return { updatedAt, status, stage, step: toStep };
  });
  // A released booking leaves the admissions calendar quietly: no Google email, and none from us.
  for (const eventId of releasedEventIds) await cancelInterviewEvent(eventId, { notify: false });
  // The customer directory mirrors enrollments; never fail the enrollment over it.
  if (becameEnrolled) await syncContactFromApplicationBestEffort(id, "ENROLLED");
  else if (becameRejected) await syncContactFromApplicationBestEffort(id, "CANCELLED");
  else if (reopened) await syncContactFromApplicationBestEffort(id, "APPLIED");
  return result;
}

/** Moves an application to a pipeline step (the step's status/stage pair through changeApplication). */
export async function changeApplicationStep(id: string, step: PipelineStep, actor: ApplicationActor, expectedUpdatedAt?: Date | string, enrollmentConfirmed = false): Promise<ApplicationChange> {
  return changeApplication(id, stepFields(step), actor, expectedUpdatedAt, enrollmentConfirmed);
}
