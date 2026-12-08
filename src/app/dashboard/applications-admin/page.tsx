import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import Link from "next/link";
import AdminLayout from "../_components/AdminLayout";
import ListPagination from "../_components/ListPagination";
import ApplicationsTable, { type AdminApplicationRow } from "./ApplicationsTable";
import DraftsTable from "./DraftsTable";
import { ui } from "../_components/admin-ui";
import { PIPELINE_STEPS, STEP_META, countSteps, isPipelineStep, stepWhere, type PipelineStep } from "@/lib/application-pipeline";
import { countStartedDrafts, getStartedDrafts } from "@/lib/admin-overview";
import { applicationsWaitingForTimes, completePastInterviews, interviewInfoFor, parseApplicationForm, studentNameOf } from "@/lib/interviews";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const DRAFT_LIMIT = 200;
type Tab = "" | PipelineStep | "started";

/** Older links used ?status=PENDING|ACCEPTED|REJECTED; they open the nearest step. */
function legacyTab(status: string | undefined): Tab {
  return status === "PENDING" ? "APPLIED" : status === "ACCEPTED" ? "OFFERED" : status === "REJECTED" ? "NOT_ACCEPTED" : "";
}

/**
 * Applications by step, with search and a program filter. On Passed screening, `needs=times` keeps only the applicants
 * who have nothing to book (no link yet, or all offered times taken or passed): admissions sends them new times.
 */
export default async function AdminApplicationsPage({ searchParams }: { searchParams: Promise<{ q?: string; step?: string; status?: string; program?: string; page?: string; needs?: string }> }) {
  await requireAdmin();
  // Interviews whose time has passed move to "Interview done" before the list is read (the cron does it too).
  await completePastInterviews().catch(error => console.error("[applications] interview completion failed:", error instanceof Error ? error.message : error));
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const tab: Tab = params.step === "started" ? "started" : isPipelineStep(params.step) ? params.step : legacyTab(params.status);
  const programId = typeof params.program === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(params.program) ? params.program : "";
  const page = Math.max(1, Math.min(10000, Number.parseInt(params.page || "1", 10) || 1));
  const needsTimes = tab === "SCREENED" && params.needs === "times";
  const base: Prisma.ApplicationWhereInput = {
    ...(programId ? { programId } : {}),
    ...(q ? { OR: [{ user: { name: { contains: q, mode: "insensitive" } } }, { user: { email: { contains: q, mode: "insensitive" } } }, { user: { studentCode: { contains: q, mode: "insensitive" } } }, { program: { title: { contains: q, mode: "insensitive" } } }, { content: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const where: Prisma.ApplicationWhereInput = tab && tab !== "started" ? { AND: [base, stepWhere(tab)] } : base;
  const [stepRows, startedCount, programs] = await Promise.all([
    prisma.application.groupBy({ by: ["status", "stage"], where: base, _count: { _all: true } }),
    countStartedDrafts({ q, programId }),
    prisma.program.findMany({ select: { id: true, title: true }, orderBy: { title: "asc" } }),
  ]);
  const counts = countSteps(stepRows.map(row => ({ status: row.status, stage: row.stage, count: row._count._all })));
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);

  const query = (next: Record<string, string>) => {
    const merged = { q, program: programId, ...next };
    const search = new URLSearchParams(Object.entries(merged).filter(([, value]) => value));
    const text = search.toString();
    return `/dashboard/applications-admin${text ? `?${text}` : ""}`;
  };
  const tabs: Array<{ key: Tab; label: string; ko?: string; count: number }> = [
    { key: "", label: "All", count: total },
    ...PIPELINE_STEPS.map(step => ({ key: step as Tab, label: STEP_META[step].label, ko: STEP_META[step].ko, count: counts[step] })),
    { key: "started", label: "Started, not submitted", ko: "작성 중·미제출", count: startedCount },
  ];

  let content: React.ReactNode;
  if (tab === "started") {
    const drafts = await getStartedDrafts({ q, programId }, DRAFT_LIMIT);
    content = <DraftsTable drafts={drafts} total={startedCount} limit={DRAFT_LIMIT} />;
  } else {
    // Passed screening: who has nothing to book (null when the interview tables cannot be read).
    const waiting = tab === "SCREENED" ? await applicationsWaitingForTimes({ where: base }).catch(error => { console.error("[applications] waiting-for-times check failed:", error instanceof Error ? error.message : error); return null; }) : null;
    const listWhere: Prisma.ApplicationWhereInput = needsTimes && waiting ? { AND: [where, { id: { in: waiting.map(item => item.applicationId) } }] } : where;
    const [applications, filtered] = await Promise.all([
      prisma.application.findMany({ where: listWhere, take: PAGE_SIZE, skip: (page - 1) * PAGE_SIZE, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, status: true, stage: true, updatedAt: true, createdAt: true, content: true, interviewDate: true, user: { select: { id: true, name: true, email: true, image: true, studentCode: true, role: true } }, studentId: true, student: { select: { id: true, name: true, studentCode: true } }, program: { select: { id: true, title: true } }, steps: { orderBy: { order: "asc" }, select: { id: true, title: true, status: true, order: true } } } }),
      prisma.application.count({ where: listWhere }),
    ]);
    const interviews = await interviewInfoFor(applications.map(app => app.id));
    const rows: AdminApplicationRow[] = applications.map(({ content: raw, ...app }) => {
      const form = parseApplicationForm(raw);
      const info = interviews.get(app.id);
      return {
        ...app,
        updatedAt: app.updatedAt.toISOString(),
        createdAt: app.createdAt.toISOString(),
        interviewDate: app.interviewDate ? app.interviewDate.toISOString() : null,
        studentName: studentNameOf({ accountName: null, form }),
        resumeUrl: typeof form.resumeUrl === "string" ? form.resumeUrl : "",
        resumeDriveUrl: typeof form.resumeDriveUrl === "string" ? form.resumeDriveUrl : "",
        interview: {
          inviteUrl: info?.invite?.url ?? null,
          inviteSentAt: info?.invite?.emailed ? info.invite.sentAt.toISOString() : null,
          slot: info?.slot ? { startsAt: info.slot.startsAt.toISOString(), endsAt: info.slot.endsAt.toISOString(), meetingLink: info.slot.meetingLink } : null,
          offered: info?.invite?.offered ?? 0,
          offeredOpen: info?.invite?.offeredOpen ?? 0,
        },
      };
    });
    const needBar = waiting && (needsTimes || waiting.length > 0) && (
      <div role="status" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-sm text-amber-900">
        <span>{!needsTimes
          ? `${waiting.length === 1 ? "1 applicant here has" : `${waiting.length} applicants here have`} nothing to book: no link yet, or all offered times taken or passed.`
          : waiting.length
            ? `Showing the ${waiting.length === 1 ? "applicant" : `${waiting.length} applicants`} with nothing to book: no link yet, or all offered times taken or passed. Their page says new times will follow; send them with Change offered times (or Send link).`
            : "Nobody at Passed screening is waiting for interview times."}</span>
        <Link href={query({ step: "SCREENED", ...(needsTimes ? {} : { needs: "times" }) })} prefetch={false} className="font-semibold underline">{needsTimes ? "Show all at Passed screening" : "Show only these"}</Link>
      </div>
    );
    content = <>
      {needBar}
      <ApplicationsTable initialApplications={rows} />
      <ListPagination page={page} pageSize={PAGE_SIZE} total={filtered} pathname="/dashboard/applications-admin" query={Object.fromEntries(Object.entries({ q, step: tab, program: programId, needs: needsTimes ? "times" : "" }).filter(([, value]) => value))} />
    </>;
  }

  return <AdminLayout>
    <header className={ui.pageHeader}>
      <div><h1 className={ui.pageTitle}>Applications</h1><p className={ui.pageLead}>Move each applicant through the steps, send interview links and see who started an application without submitting it.</p></div>
      <div className="flex flex-wrap gap-2"><Link href="/dashboard/interviews" prefetch={false} className={ui.btnSecondary}>Interview times</Link><a href="/admin/applications-sheet" target="_blank" rel="noopener" className={ui.btnSecondary}>Spreadsheet view ↗</a></div>
    </header>
    <nav aria-label="Application steps" className={`${ui.tabs} mb-4 flex-wrap`}>
      {tabs.map(item => {
        const active = tab === item.key;
        return <Link key={item.key || "all"} href={query({ step: item.key })} prefetch={false} aria-current={active ? "page" : undefined} className={`${ui.tab} ${active ? ui.tabOn : ui.tabOff} flex flex-col items-start leading-tight`}>
          <span>{item.label} <span className="ml-1 tabular-nums text-xs font-medium text-slate-400">{item.count}</span></span>
          {item.ko && <span className="mt-0.5 text-[10px] font-medium text-slate-400">{item.ko}</span>}
        </Link>;
      })}
    </nav>
    <section className={`${ui.card} overflow-hidden`}>
      <form action="/dashboard/applications-admin" className={ui.toolbar}>
        {tab && <input type="hidden" name="step" value={tab} />}
        {needsTimes && <input type="hidden" name="needs" value="times" />}
        <div className={ui.searchField}><label htmlFor="application-search" className={ui.label}>Search</label><input id="application-search" name="q" defaultValue={q} placeholder="Name, email, student code or program" className={ui.input} /></div>
        <div className={ui.field}><label htmlFor="application-program" className={ui.label}>Program</label><select id="application-program" name="program" defaultValue={programId} className={`${ui.select} w-72`}><option value="">All programs</option>{programs.map(program => <option key={program.id} value={program.id}>{program.title}</option>)}</select></div>
        <button className={ui.btnPrimary}>Search</button>
        {(q || programId) && <Link href={query({ q: "", program: "", step: tab })} prefetch={false} className="px-2 py-2 text-sm text-slate-500 hover:text-slate-800">Clear</Link>}
      </form>
      {content}
    </section>
  </AdminLayout>;
}
