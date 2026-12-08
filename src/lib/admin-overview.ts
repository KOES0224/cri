import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin";
import { countSteps } from "@/lib/application-pipeline";
import { applicationsWaitingForTimes, upcomingInterviews, type WaitingForTimes } from "@/lib/interviews";

export async function getAdminOverview() {
  await requireAdmin();
  const now = new Date();
  const [stepRows, started, inquiries, published, reminders, applications, activity, followups, overduePayments, interviews, waitingForTimes] = await Promise.all([
    prisma.application.groupBy({ by: ["status", "stage"], _count: { _all: true } }),
    countStartedDrafts(),
    prisma.lead.count({ where: { status: "NEW" } }),
    prisma.program.count({ where: { isPublished: true } }),
    prisma.notification.count({ where: { isRead: false } }),
    prisma.application.findMany({ take: 5, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, status: true, stage: true, createdAt: true, user: { select: { id: true, name: true, email: true } }, program: { select: { title: true } } } }),
    prisma.leadActivity.findMany({ take: 6, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, action: true, content: true, adminName: true, createdAt: true, leadId: true, lead: { select: { name: true } } } }),
    prisma.notification.findMany({ take: 20, where: { isRead: false }, orderBy: [{ dueDate: "asc" }, { id: "asc" }], select: { id: true, dueDate: true, message: true, leadId: true, userId: true, lead: { select: { name: true } }, user: { select: { name: true, email: true } } } }),
    prisma.application.findMany({ take: 6, where: { stage: "PAYMENT", status: "ACCEPTED", paymentDeadline: { lt: now } }, orderBy: { paymentDeadline: "asc" }, select: { id: true, paymentDeadline: true, user: { select: { id: true, name: true, email: true } }, program: { select: { title: true } } } }),
    upcomingInterviews(7, now),
    // Applicants at Passed screening with nothing to book: admissions has to send them times.
    applicationsWaitingForTimes({}, now).catch((error): WaitingForTimes[] => {
      console.error("[overview] waiting-for-times check failed:", error instanceof Error ? error.message : error);
      return [];
    }),
  ]);
  const steps = countSteps(stepRows.map((row) => ({ status: row.status, stage: row.stage, count: row._count._all })));
  return { steps, started, inquiries, published, reminders, applications, activity, followups, overduePayments, interviews, waitingForTimes };
}

/* ------------------------------------------------------------------------------------------------------------------
 * "Started, not submitted": saved application drafts whose account has no application for the same program yet.
 * Payment-review accounts are left out (they are not applicants). ApplicationDraft has no Program relation, so the
 * programs are read by id.
 * ------------------------------------------------------------------------------------------------------------------ */

export type StartedDraft = {
  id: string;
  userId: string;
  programId: string;
  programTitle: string | null;
  step: number;
  updatedAt: Date;
  account: { name: string | null; email: string; role: string };
  student: { name: string; email: string; phone: string; parentEmail: string; parentPhone: string };
};

function draftFilter(filter: { q?: string; programId?: string }): Prisma.Sql {
  const parts: Prisma.Sql[] = [
    Prisma.sql`u."paymentReviewer" = false`,
    Prisma.sql`NOT EXISTS (SELECT 1 FROM "Application" a WHERE a."userId" = d."userId" AND a."programId" = d."programId")`,
  ];
  if (filter.programId) parts.push(Prisma.sql`d."programId" = ${filter.programId}`);
  if (filter.q) {
    const like = `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    parts.push(Prisma.sql`(u."name" ILIKE ${like} OR u."email" ILIKE ${like} OR d."formData"::text ILIKE ${like})`);
  }
  return Prisma.join(parts, " AND ");
}

export async function countStartedDrafts(filter: { q?: string; programId?: string } = {}): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ count: bigint }>>`SELECT COUNT(*)::bigint AS "count" FROM "ApplicationDraft" d JOIN "User" u ON u."id" = d."userId" WHERE ${draftFilter(filter)}`;
  return Number(rows[0]?.count ?? 0);
}

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Newest first, at most `limit` rows. */
export async function getStartedDrafts(filter: { q?: string; programId?: string } = {}, limit = 200): Promise<StartedDraft[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string; userId: string; programId: string; formData: unknown; step: number; updatedAt: Date; name: string | null; email: string; role: string }>>`
    SELECT d."id", d."userId", d."programId", d."formData", d."step", d."updatedAt", u."name", u."email", u."role"
    FROM "ApplicationDraft" d JOIN "User" u ON u."id" = d."userId"
    WHERE ${draftFilter(filter)}
    ORDER BY d."updatedAt" DESC, d."id" DESC
    LIMIT ${limit}`;
  const programIds = Array.from(new Set(rows.map((row) => row.programId)));
  const programs = programIds.length ? await prisma.program.findMany({ where: { id: { in: programIds } }, select: { id: true, title: true } }) : [];
  const titles = new Map(programs.map((program) => [program.id, program.title]));
  return rows.map((row) => {
    const form = row.formData && typeof row.formData === "object" && !Array.isArray(row.formData) ? (row.formData as Record<string, unknown>) : {};
    return {
      id: row.id,
      userId: row.userId,
      programId: row.programId,
      programTitle: titles.get(row.programId) ?? null,
      step: row.step,
      updatedAt: row.updatedAt,
      account: { name: row.name, email: row.email, role: row.role },
      student: {
        name: `${str(form.studentFirstName)} ${str(form.studentLastName)}`.trim(),
        email: str(form.studentEmail),
        phone: str(form.studentPhone),
        parentEmail: str(form.parentEmail),
        parentPhone: str(form.parentPhone),
      },
    };
  });
}
