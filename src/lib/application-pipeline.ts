import type { Prisma } from "@prisma/client";

/**
 * Application pipeline: the one place that turns Application.status + Application.stage (free strings in the database)
 * into the step admissions works with, and back. Pure (no database access), so admin pages, the applicant's views and
 * the server share it. Status changes themselves go through src/lib/application-workflow.ts.
 *
 * | step         | status   | stage       | admin label      | owner's name                     |
 * |--------------|----------|-------------|------------------|----------------------------------|
 * | APPLIED      | PENDING  | REVIEW      | Applied          | 지원                              |
 * | SCREENED     | PENDING  | INTERVIEW   | Passed screening | 1차 서류 합격 (인터뷰 일정 전달)    |
 * | INTERVIEWED  | PENDING  | INTERVIEWED | Interview done   | 인터뷰 완료                        |
 * | OFFERED      | ACCEPTED | PAYMENT     | Passed interview | 2차 인터뷰 합격                    |
 * | ENROLLED     | ACCEPTED | ENROLLED    | Enrolled         | 등록 완료                          |
 * | NOT_ACCEPTED | REJECTED | REJECTED    | Not accepted     | 불합격                             |
 *
 * Other pairs exist in older rows: until September 2026 the spreadsheet saved the stage without touching the decision
 * (and the decision without the stage). They are read like this, so every row lands on exactly one step:
 * - status REJECTED, any stage → Not accepted (the decision is what the applicant was told).
 * - status ACCEPTED: stage ENROLLED → Enrolled; any other stage → Passed interview (an acceptance comes after the
 *   interview; Enrollment "ACCEPTED" rows were created from this status).
 * - any other status (PENDING, or a value this code does not know), by stage:
 *   REJECTED → Not accepted; ENROLLED → Enrolled; PAYMENT → Passed interview (the old sheet moved admitted students
 *   to "payment" and left the decision at pending: the stage is the later, more specific fact); INTERVIEWED →
 *   Interview done; INTERVIEW → Passed screening; REVIEW, empty or unknown → Applied.
 * Values are compared exactly; the application code only ever writes the upper-case values above.
 *
 * There is no "withdrawn" step: every reader of Application.status would have to learn it first.
 */

export const PIPELINE_STEPS = ["APPLIED", "SCREENED", "INTERVIEWED", "OFFERED", "ENROLLED", "NOT_ACCEPTED"] as const;
export type PipelineStep = (typeof PIPELINE_STEPS)[number];

/** Same names as the `tone` map in src/app/dashboard/_components/admin-ui.ts. */
export type StepTone = "slate" | "blue" | "violet" | "amber" | "rose" | "emerald" | "sky";

export const STEP_META: Record<PipelineStep, { label: string; ko: string; tone: StepTone; status: string; stage: string }> = {
  APPLIED: { label: "Applied", ko: "지원", tone: "slate", status: "PENDING", stage: "REVIEW" },
  SCREENED: { label: "Passed screening", ko: "1차 서류 합격", tone: "blue", status: "PENDING", stage: "INTERVIEW" },
  INTERVIEWED: { label: "Interview done", ko: "인터뷰 완료", tone: "violet", status: "PENDING", stage: "INTERVIEWED" },
  OFFERED: { label: "Passed interview", ko: "2차 인터뷰 합격", tone: "amber", status: "ACCEPTED", stage: "PAYMENT" },
  ENROLLED: { label: "Enrolled", ko: "등록 완료", tone: "emerald", status: "ACCEPTED", stage: "ENROLLED" },
  NOT_ACCEPTED: { label: "Not accepted", ko: "불합격", tone: "rose", status: "REJECTED", stage: "REJECTED" },
};

/** Every stage value the workflow accepts (Application.stage). */
export const STAGE_VALUES = ["REVIEW", "INTERVIEW", "INTERVIEWED", "PAYMENT", "ENROLLED", "REJECTED"] as const;
export const STATUS_VALUES = ["PENDING", "ACCEPTED", "REJECTED"] as const;

export function isPipelineStep(value: unknown): value is PipelineStep {
  return typeof value === "string" && (PIPELINE_STEPS as readonly string[]).includes(value);
}

export function stepLabel(step: PipelineStep): string {
  return STEP_META[step].label;
}

/** The step an application is at, for any status/stage pair (see the table above). */
export function stepOf(status: string | null | undefined, stage: string | null | undefined): PipelineStep {
  if (status === "REJECTED") return "NOT_ACCEPTED";
  if (status === "ACCEPTED") return stage === "ENROLLED" ? "ENROLLED" : "OFFERED";
  switch (stage) {
    case "REJECTED": return "NOT_ACCEPTED";
    case "ENROLLED": return "ENROLLED";
    case "PAYMENT": return "OFFERED";
    case "INTERVIEWED": return "INTERVIEWED";
    case "INTERVIEW": return "SCREENED";
    default: return "APPLIED";
  }
}

/** The status/stage pair the workflow writes for a step. */
export function stepFields(step: PipelineStep): { status: string; stage: string } {
  return { status: STEP_META[step].status, stage: STEP_META[step].stage };
}

/** True for the six pairs the workflow writes; an editor that sends both fields must send one of these. */
export function isAllowedPair(status: string, stage: string): boolean {
  return PIPELINE_STEPS.some((step) => STEP_META[step].status === status && STEP_META[step].stage === stage);
}

const DECIDED = ["ACCEPTED", "REJECTED"];
const LATER_STAGES = ["INTERVIEW", "INTERVIEWED", "PAYMENT", "ENROLLED", "REJECTED"];

/**
 * Prisma filter that matches exactly the applications `stepOf` puts on this step (the same rules, written as a query),
 * so tab counts and lists agree with the labels.
 */
export function stepWhere(step: PipelineStep): Prisma.ApplicationWhereInput {
  const undecided = { status: { notIn: DECIDED } };
  switch (step) {
    case "NOT_ACCEPTED": return { OR: [{ status: "REJECTED" }, { ...undecided, stage: "REJECTED" }] };
    case "ENROLLED": return { OR: [{ status: "ACCEPTED", stage: "ENROLLED" }, { ...undecided, stage: "ENROLLED" }] };
    case "OFFERED": return { OR: [{ status: "ACCEPTED", stage: { not: "ENROLLED" } }, { ...undecided, stage: "PAYMENT" }] };
    case "INTERVIEWED": return { OR: [{ ...undecided, stage: "INTERVIEWED" }] };
    case "SCREENED": return { OR: [{ ...undecided, stage: "INTERVIEW" }] };
    case "APPLIED": return { OR: [{ ...undecided, stage: { notIn: LATER_STAGES } }] };
  }
}

/** Sums `groupBy(["status", "stage"])` rows into a count per step. */
export function countSteps(rows: Array<{ status: string; stage: string | null; count: number }>): Record<PipelineStep, number> {
  const counts = Object.fromEntries(PIPELINE_STEPS.map((step) => [step, 0])) as Record<PipelineStep, number>;
  for (const row of rows) counts[stepOf(row.status, row.stage)] += row.count;
  return counts;
}

/**
 * What the applicant (or the guardian who applied) reads for each step. Never the internal labels.
 * The interview step adds its own action (choose a time, or the booked time) where it is shown.
 */
export const APPLICANT_STEP_TEXT: Record<PipelineStep, { badge: string; tone: "orange" | "blue" | "violet" | "green" | "red"; detail: string }> = {
  APPLIED: { badge: "Under review", tone: "orange", detail: "Admissions is reviewing your application." },
  SCREENED: { badge: "Interview stage", tone: "blue", detail: "Your application passed the first review. The next step is a short online interview." },
  INTERVIEWED: { badge: "Interview completed", tone: "violet", detail: "Interview completed — we will let you know the result." },
  OFFERED: { badge: "Accepted · registration pending", tone: "green", detail: "You have been accepted. Admissions will send the registration details; your place is confirmed once registration is complete." },
  ENROLLED: { badge: "Registered", tone: "green", detail: "Your place is confirmed." },
  NOT_ACCEPTED: { badge: "Declined", tone: "red", detail: "Thank you for applying. We are unable to offer a place this time." },
};

/* ------------------------------------------------------------------------------------------------------------------
 * Applicant timeline (ApplicationStep rows). Applications are created with four standard steps; the workflow keeps
 * them in line with the pipeline step so the applicant's tracker never contradicts the status. Only these titles are
 * touched, and a step marked WAIVED is left alone, with one exception: a decline marks an interview that never took
 * place WAIVED itself, so when the application leaves "Not accepted" (reopened, for example after a mistaken decline)
 * that mark is lifted and the interview step follows the pipeline again. "Admissions Review" is never started by the
 * sync (staff mark it in progress when they open the file: the refund policy turns on then); going back to Applied
 * after the review was completed sets it to in progress again, matching "Under review".
 * ------------------------------------------------------------------------------------------------------------------ */

export type TimelineKey = "review" | "interview" | "decision";
export type TimelineStatus = "UPCOMING" | "IN_PROGRESS" | "COMPLETED" | "WAIVED";

const TIMELINE_TITLES: Record<TimelineKey, string> = { review: "Admissions Review", interview: "Admissions Interview", decision: "Final Decision" };

export function timelineKey(title: string): TimelineKey | null {
  const clean = title.trim().toLowerCase();
  for (const key of Object.keys(TIMELINE_TITLES) as TimelineKey[]) if (TIMELINE_TITLES[key].toLowerCase() === clean) return key;
  return null;
}

/**
 * The status a standard timeline step should have when the application moves to `step`, or null to leave it as it is.
 * `from` is the step the application leaves (it tells a decline's own WAIVED mark from one set by an administrator).
 */
export function timelineStatus(step: PipelineStep, key: TimelineKey, current: string, from?: PipelineStep): TimelineStatus | null {
  const lifted = current === "WAIVED" && key === "interview" && from === "NOT_ACCEPTED" && step !== "NOT_ACCEPTED";
  if (current === "WAIVED" && !lifted) return null;
  const target = ((): TimelineStatus | null => {
    switch (step) {
      case "APPLIED": return key === "review" ? (current === "COMPLETED" ? "IN_PROGRESS" : null) : "UPCOMING";
      case "SCREENED": return key === "review" ? "COMPLETED" : key === "interview" ? "IN_PROGRESS" : "UPCOMING";
      case "INTERVIEWED": return key === "decision" ? "IN_PROGRESS" : "COMPLETED";
      case "OFFERED":
      case "ENROLLED": return "COMPLETED";
      // Declined before an interview took place: the interview step is marked waived rather than left "upcoming".
      case "NOT_ACCEPTED": return key === "interview" ? (current === "COMPLETED" ? null : "WAIVED") : "COMPLETED";
    }
  })();
  return target && target !== current ? target : null;
}
