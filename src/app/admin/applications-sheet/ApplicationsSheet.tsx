"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpDown, Check, ChevronDown, ChevronUp, Columns3, Download, ExternalLink, Loader2, Rows3, Search, Trash2, X } from "lucide-react";
import { deleteApplication, passScreeningAndSendInvite, setApplicationStep, updateApplicationProcessingFields } from "@/app/actions/adminApplications";
import OfferTimesDialog, { type OfferAction, type OfferResult } from "@/app/dashboard/applications-admin/OfferTimesDialog";
import { PIPELINE_STEPS, STEP_META, isPipelineStep, stepFields, stepOf, type PipelineStep } from "@/lib/application-pipeline";
import { applicationLabels } from "@/lib/application-validation";
import type { SheetRow } from "@/lib/admin-sheet";
import { formatKST } from "@/lib/formatKST";
import { csvDocument } from "@/lib/csv";

/*
 * Full-screen applications sheet.
 * - One fixed-layout table: every cell clips its own content (no text runs into the next column).
 * - Column widths are dragged on the header edge; row height is a three-way switch (1 line / 3 lines / full).
 * - Clicking a read-only cell opens the whole record in a side panel with the clicked field in view.
 * - Pipeline fields (final course, step, dates, comments) are edited in place. The step is one select (Applied →
 *   Passed screening → Interview done → Passed interview → Enrolled / Not accepted) saved through the same workflow as
 *   the admin list (src/lib/application-pipeline.ts). Applied → Passed screening opens the same "Interview times"
 *   dialog as "Pass screening & send interview link" on the list (tick the times to offer, then email or copy the
 *   link; or move without a link); the Interview column shows the link, its open offered times and the booking.
 * - Dates are Korea-time days. A booked interview sets the interview date itself, so that cell is read-only then.
 * - Export CSV writes the filtered rows with every column, UTF-8 with BOM so Excel and Google Sheets read Korean.
 * Preferences (widths, hidden columns, row height) persist in localStorage.
 */

type RowMode = "compact" | "cozy" | "full";
type Kind = "text" | "date" | "step" | "course" | "textarea" | "applicant" | "resume" | "fee" | "interview" | "actions";
type Column = { key: string; label: string; width: number; kind: Kind; sticky?: boolean; get: (r: SheetRow) => string };

const STEP_TEXT: Record<PipelineStep, string> = { APPLIED: "text-slate-700", SCREENED: "text-blue-700", INTERVIEWED: "text-violet-700", OFFERED: "text-amber-700", ENROLLED: "text-emerald-700", NOT_ACCEPTED: "text-rose-600" };
const rowStep = (r: SheetRow) => stepOf(r.status, r.stage);
const PREFS_KEY = "cri.admin.sheet.v1";
const MIN_WIDTH = 72;
/** Form fields in the order admissions reads them; anything else the form ever stored is appended after. */
const FORM_ORDER = [
  "studentFirstName", "studentLastName", "studentEmail", "studentPhone", "studentLevel", "residenceCountry", "school", "gradYear", "gender", "tShirtSize", "photoConsent",
  "parentFirstName", "parentLastName", "parentEmail", "parentPhone",
  "areaOfInterest", "initialTopicIdeas", "essay", "shortAnswer", "firstChoiceProfessor", "secondChoiceProfessor", "thirdChoiceProfessor", "previousResearch", "howLearned",
];
const FORM_HIDDEN = new Set(["payment", "resumeUrl", "resumeDriveUrl"]);
const WIDE_FIELDS = new Set(["initialTopicIdeas", "essay", "shortAnswer", "previousResearch", "interviewComments", "generalComments"]);

const str = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const day = (v: string | null | undefined) => (v ? v.slice(0, 10) : "");
/** The Korean calendar day of a stored date (a booked time is an instant; a typed date is UTC midnight, the same day). */
const kstDay = (v: string | null | undefined) => (v ? formatKST(v, "yyyy-MM-dd") : "");
const bookedTime = (r: SheetRow) => (r.interview.slot ? `${formatKST(r.interview.slot.startsAt, "yyyy-MM-dd HH:mm")} KST` : "");
const NO_OFFERED_TIME = "no offered time open";
const interviewText = (r: SheetRow) => {
  const slot = r.interview.slot;
  if (slot) return `${new Date(slot.startsAt).getTime() > Date.now() ? "Booked" : "Interview"} · ${bookedTime(r)}`;
  if (rowStep(r) !== "SCREENED") return "";
  const offered = r.interview.link ? (r.interview.offeredOpen > 0 ? ` · ${r.interview.offeredOpen} of ${r.interview.offered} offered times open` : ` · ${NO_OFFERED_TIME}`) : "";
  if (r.interview.link === "emailed") return `Link emailed ${r.interview.linkSentAt ? formatKST(r.interview.linkSentAt, "yyyy-MM-dd") : ""} · not booked${offered}`;
  return r.interview.link === "made" ? `Link made, not emailed${offered}` : "No link sent";
};
const fee = (r: SheetRow) => {
  const p = (r.form.payment && typeof r.form.payment === "object" ? r.form.payment : {}) as Record<string, unknown>;
  if (!p.feeStatus && !p.amount) return "";
  // Amount, then what staff need to find the payment in the Toss admin: the order number and the day it was approved.
  return `${str(p.feeStatus) || "PAID"}${p.amount ? ` · $${str(p.amount)} ${str(p.currency) || "USD"}` : ""}${p.code ? ` · code ${str(p.code)}` : ""}${p.orderId ? ` · ${str(p.orderId)}` : ""}${p.approvedAt ? ` · ${day(str(p.approvedAt))}` : ""}`;
};

function buildColumns(rows: SheetRow[]): Column[] {
  const formKeys = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r.form)) if (!FORM_HIDDEN.has(k)) formKeys.add(k);
  const ordered = [...FORM_ORDER.filter((k) => formKeys.has(k)), ...Array.from(formKeys).filter((k) => !FORM_ORDER.includes(k)).sort()];
  return [
    { key: "actions", label: "", width: 44, kind: "actions", sticky: true, get: () => "" },
    { key: "applicant", label: "Applicant", width: 220, kind: "applicant", sticky: true, get: (r) => `${r.user.name || ""} <${r.user.email}>` },
    { key: "submittedAt", label: "Submitted", width: 110, kind: "text", get: (r) => formatKST(r.createdAt, "yyyy-MM-dd") },
    { key: "program", label: "Program", width: 240, kind: "text", get: (r) => r.program.title },
    { key: "finalRegisteredCourse", label: "Final course", width: 220, kind: "course", get: (r) => r.finalRegisteredCourse || "" },
    { key: "step", label: "Step", width: 170, kind: "step", get: (r) => STEP_META[rowStep(r)].label },
    { key: "interview", label: "Interview", width: 220, kind: "interview", get: interviewText },
    { key: "interviewDate", label: "Interview date", width: 150, kind: "date", get: (r) => bookedTime(r) || kstDay(r.interviewDate) },
    { key: "paymentDeadline", label: "Payment deadline", width: 150, kind: "date", get: (r) => kstDay(r.paymentDeadline) },
    { key: "interviewComments", label: "Interview comments", width: 260, kind: "textarea", get: (r) => r.interviewComments || "" },
    { key: "generalComments", label: "General comments", width: 260, kind: "textarea", get: (r) => r.generalComments || "" },
    { key: "fee", label: "Fee", width: 150, kind: "fee", get: fee },
    { key: "resume", label: "Resume", width: 120, kind: "resume", get: (r) => str(r.form.resumeDriveUrl) || (typeof r.form.resumeUrl === "string" && r.form.resumeUrl ? `${window.location.origin}${r.form.resumeUrl}` : "") },
    { key: "studentCode", label: "Student code", width: 120, kind: "text", get: (r) => r.user.studentCode || "" },
    ...ordered.map<Column>((k) => ({ key: `form.${k}`, label: applicationLabels[k] || k, width: WIDE_FIELDS.has(k) ? 320 : 160, kind: "text", get: (r) => str(r.form[k]) })),
    { key: "id", label: "Application ID", width: 220, kind: "text", get: (r) => r.id },
  ];
}

function csvFor(rows: SheetRow[], columns: Column[]) {
  const cols = columns.filter((c) => c.kind !== "actions");
  return csvDocument([cols.map((c) => c.label), ...rows.map((r) => cols.map((c) => c.get(r)))]);
}

export default function ApplicationsSheet({ rows: initialRows, programs }: { rows: SheetRow[]; programs: string[] }) {
  const [rows, setRows] = useState(initialRows);
  useEffect(() => setRows(initialRows), [initialRows]);
  const base = useMemo(() => buildColumns(rows), [rows]);

  // Preferences
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [hidden, setHidden] = useState<string[]>([]);
  const [rowMode, setRowMode] = useState<RowMode>("cozy");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      if (saved.widths) setWidths(saved.widths);
      if (Array.isArray(saved.hidden)) setHidden(saved.hidden);
      if (saved.rowMode) setRowMode(saved.rowMode);
    } catch {}
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(PREFS_KEY, JSON.stringify({ widths, hidden, rowMode })); } catch {}
  }, [loaded, widths, hidden, rowMode]);

  const columns = useMemo(() => base.map((c) => ({ ...c, width: widths[c.key] || c.width })).filter((c) => !hidden.includes(c.key)), [base, widths, hidden]);
  const stickyLeft = useMemo(() => { let left = 0; const map: Record<string, number> = {}; for (const c of columns) { if (!c.sticky) break; map[c.key] = left; left += c.width; } return map; }, [columns]);
  const tableWidth = columns.reduce((sum, c) => sum + c.width, 0);

  // Filters and sort
  const [search, setSearch] = useState("");
  const [stepFilter, setStepFilter] = useState<"ALL" | PipelineStep>("ALL");
  const [programFilter, setProgramFilter] = useState("ALL");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const programTitles = useMemo(() => Array.from(new Set(initialRows.map((r) => r.program.title))).sort(), [initialRows]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = rows.filter((r) => {
      if (stepFilter !== "ALL" && rowStep(r) !== stepFilter) return false;
      if (programFilter !== "ALL" && r.program.title !== programFilter) return false;
      if (!q) return true;
      const hay = `${r.user.name || ""} ${r.user.email} ${r.program.title} ${str(r.form.studentFirstName)} ${str(r.form.studentLastName)} ${str(r.form.studentEmail)} ${str(r.form.school)} ${r.user.studentCode || ""}`.toLowerCase();
      return hay.includes(q);
    });
    if (sort) {
      const col = base.find((c) => c.key === sort.key);
      if (col) list = [...list].sort((a, b) => col.get(a).localeCompare(col.get(b), undefined, { numeric: true }) * sort.dir);
    }
    return list;
  }, [rows, search, stepFilter, programFilter, sort, base]);

  // Column resize by dragging the header edge
  const drag = useRef<{ key: string; startX: number; startWidth: number } | null>(null);
  const onResizeStart = (key: string, width: number) => (event: React.PointerEvent) => {
    event.preventDefault();
    drag.current = { key, startX: event.clientX, startWidth: width };
    // The state updater runs later, possibly after pointerup cleared the drag, so the key is captured here.
    const move = (e: PointerEvent) => { if (!drag.current) return; const { key: k, startWidth, startX } = drag.current; const next = Math.max(MIN_WIDTH, startWidth + e.clientX - startX); setWidths((w) => ({ ...w, [k]: next })); };
    const up = () => { drag.current = null; window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  // Inline edits of the pipeline fields
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [saveNote, setSaveNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [offerRow, setOfferRow] = useState<SheetRow | null>(null);
  const save = useCallback(async (row: SheetRow, field: "finalRegisteredCourse" | "interviewDate" | "paymentDeadline" | "interviewComments" | "generalComments", value: string) => {
    if (saving[row.id]) return;
    const payload = field === "interviewDate" || field === "paymentDeadline" ? { [field]: value ? new Date(value) : null } : { [field]: value };
    const previous = row;
    setSaving((s) => ({ ...s, [row.id]: true }));
    setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, [field]: field.endsWith("Date") || field.endsWith("Deadline") ? (value ? new Date(value).toISOString() : null) : value } : r)));
    try {
      const result = await updateApplicationProcessingFields(row.id, payload, row.updatedAt);
      if (!result.success) throw new Error(result.error || "Could not save.");
      // ISO keeps the milliseconds the next save's concurrency check compares.
      setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, updatedAt: result.updatedAt ? new Date(result.updatedAt).toISOString() : r.updatedAt, status: result.status ?? r.status, stage: result.stage ?? r.stage } : r)));
      setSaveNote({ text: "Saved", ok: true });
    } catch (error) {
      setRows((rs) => rs.map((r) => (r.id === row.id ? previous : r)));
      setSaveNote({ text: error instanceof Error ? error.message : "Could not save.", ok: false });
    } finally {
      setSaving((s) => { const n = { ...s }; delete n[row.id]; return n; });
    }
  }, [saving]);

  /**
   * The step select: one status/stage pair through the shared workflow. Enrolled asks for the registration check; a
   * move that frees a booked interview names it first; Applied → Passed screening opens the "Interview times" dialog.
   */
  const saveStep = useCallback(async (row: SheetRow, value: string) => {
    if (saving[row.id] || !isPipelineStep(value) || value === rowStep(row)) return;
    const from = rowStep(row);
    const name = row.user.name || row.user.email;
    // The dialog moves the row (with a link offering the ticked times, or without one); until then it stays at Applied.
    if (from === "APPLIED" && value === "SCREENED") { setOfferRow(row); return; }
    const enrollment = value === "ENROLLED";
    if (enrollment && !window.confirm("Mark as Enrolled? Confirm that admission, tuition arrangements and registration have been verified. The application fee is separate.")) return;
    const slot = row.interview.slot;
    const upcoming = Boolean(slot && new Date(slot.startsAt).getTime() > Date.now());
    if (upcoming && value !== "SCREENED" && !window.confirm(`${name} has an interview booked for ${bookedTime(row)}. Moving to ${STEP_META[value].label} frees that time, deletes its calendar event and switches the scheduling link off. We do not email the applicant about it. Continue?`)) return;
    const previous = row;
    setSaving((s) => ({ ...s, [row.id]: true }));
    setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, ...stepFields(value) } : r)));
    try {
      const result = await setApplicationStep(row.id, value, row.updatedAt, enrollment);
      if (!result.success) throw new Error(result.error || "Could not save.");
      // What the interview rules did on the server (src/lib/interview-rules.ts): links stop when leaving Passed
      // screening, a booked time that has not started is freed, an ended one is detached when coming back.
      const freed = (upcoming && value !== "SCREENED") || (value === "SCREENED" && Boolean(slot) && new Date(slot!.endsAt).getTime() <= Date.now());
      setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, updatedAt: result.updatedAt, status: result.status, stage: result.stage, ...(freed ? { interviewDate: null } : {}), interview: from === "SCREENED" ? { slot: freed ? null : r.interview.slot, link: null, linkSentAt: null, offered: 0, offeredOpen: 0 } : { ...r.interview, slot: freed ? null : r.interview.slot } } : r)));
      setSaveNote({ text: "Saved", ok: true });
    } catch (error) {
      setRows((rs) => rs.map((r) => (r.id === row.id ? previous : r)));
      setSaveNote({ text: error instanceof Error ? error.message : "Could not save.", ok: false });
    } finally {
      setSaving((s) => { const n = { ...s }; delete n[row.id]; return n; });
    }
  }, [saving]);

  // Applied → Passed screening: the "Interview times" dialog (shared with Applications) for `offerRow`.
  const markSaving = (id: string, on: boolean) => setSaving((s) => { const n = { ...s }; if (on) n[id] = true; else delete n[id]; return n; });
  const submitOffer = async (action: OfferAction, slotIds: string[], timeZone: string): Promise<OfferResult> => {
    const row = offerRow;
    if (!row) return { ok: false, error: "Close this window and try again." };
    const name = row.user.name || row.user.email;
    markSaving(row.id, true);
    try {
      const result = await passScreeningAndSendInvite(row.id, row.updatedAt, slotIds, { email: action === "email", timeZone });
      if (!result.success) return { ok: false, error: result.error };
      const madeLink = Boolean(result.url);
      setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, updatedAt: result.updatedAt, status: result.status, stage: result.stage, interview: { ...r.interview, link: result.emailed ? "emailed" : madeLink ? "made" : r.interview.link, linkSentAt: result.emailed ? new Date().toISOString() : r.interview.linkSentAt, offered: madeLink ? result.offered : r.interview.offered, offeredOpen: madeLink ? result.offered : r.interview.offeredOpen } } : r)));
      // Moved, but the email (or the link) did not go through: the dialog stays open so the link can still be copied.
      if (result.warning) {
        setSaveNote({ text: `${name}: ${result.warning}`, ok: false });
        return { ok: false, error: result.warning };
      }
      setSaveNote({ text: action === "email" ? `Saved; link emailed to ${result.recipients.join(", ")} (${result.offered} time${result.offered === 1 ? "" : "s"})` : `Saved; the link offers ${result.offered} time${result.offered === 1 ? "" : "s"} (nothing emailed)`, ok: true });
      return { ok: true, url: action === "copy" ? result.url : null, offered: result.offered };
    } finally {
      markSaving(row.id, false);
    }
  };
  const moveWithoutLink = async (): Promise<OfferResult> => {
    const row = offerRow;
    if (!row) return { ok: false, error: "Close this window and try again." };
    markSaving(row.id, true);
    try {
      const result = await setApplicationStep(row.id, "SCREENED", row.updatedAt);
      if (!result.success) return { ok: false, error: result.error || "Could not save." };
      setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, updatedAt: result.updatedAt, status: result.status, stage: result.stage } : r)));
      setSaveNote({ text: "Saved; no link sent (send one later from the Interview column on Applications)", ok: true });
      return { ok: true };
    } finally {
      markSaving(row.id, false);
    }
  };

  const remove = async (row: SheetRow) => {
    if (!window.confirm(`Delete the application of ${row.user.name || row.user.email}? This cannot be undone.`)) return;
    const kept = rows;
    setRows((rs) => rs.filter((r) => r.id !== row.id));
    const result = await deleteApplication(row.id);
    if (!result.success) { setRows(kept); setSaveNote({ text: result.error || "Delete failed.", ok: false }); }
  };

  // Side panel with the whole record
  const [detail, setDetail] = useState<{ id: string; key: string } | null>(null);
  const detailRow = detail ? rows.find((r) => r.id === detail.id) : null;
  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDetail(null); };
    window.addEventListener("keydown", onKey);
    document.getElementById(`detail-${detail.key}`)?.scrollIntoView({ block: "center" });
    return () => window.removeEventListener("keydown", onKey);
  }, [detail]);

  const [showColumns, setShowColumns] = useState(false);

  const exportCsv = () => {
    const blob = new Blob([csvFor(visible, base)], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `CRI-applications-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  };

  // line-clamp sets its own display (-webkit-box), so the block class is only added where clamping is off.
  const textClass = rowMode === "compact" ? "block truncate" : rowMode === "cozy" ? "line-clamp-3 whitespace-pre-wrap break-words" : "block whitespace-pre-wrap break-words";
  const textareaRows = rowMode === "compact" ? 1 : rowMode === "cozy" ? 3 : 8;
  const inputClass = "w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-[13px] text-slate-800 hover:border-slate-200 focus:border-blue-500 focus:bg-white focus:outline-none";

  return (
    <div data-admin-fullscreen className="flex h-screen flex-col bg-slate-100 text-slate-900 [overflow-wrap:break-word]">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
        <div className="mr-2">
          <div className="text-sm font-black tracking-tight">CRI Admin · Applications</div>
          <div className="text-[11px] text-slate-500">{visible.length} of {rows.length} applications</div>
        </div>
        <label className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email, school…" className="w-64 rounded-lg border border-slate-200 py-1.5 pl-8 pr-3 text-sm focus:border-blue-500 focus:outline-none" />
        </label>
        <select value={stepFilter} onChange={(e) => setStepFilter(isPipelineStep(e.target.value) ? e.target.value : "ALL")} aria-label="Filter by step" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm">
          <option value="ALL">All steps</option>
          {PIPELINE_STEPS.map((s) => <option key={s} value={s}>{STEP_META[s].label}</option>)}
        </select>
        <select value={programFilter} onChange={(e) => setProgramFilter(e.target.value)} className="max-w-[240px] rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm">
          <option value="ALL">All programs</option>
          {programTitles.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>

        <div className="ml-auto flex items-center gap-2">
          {saveNote && <span role="status" className={`text-xs font-semibold ${saveNote.ok ? "text-emerald-700" : "text-red-700"}`}>{saveNote.ok ? <Check className="mr-1 inline h-3.5 w-3.5" /> : null}{saveNote.text}</span>}
          <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Row height">
            <Rows3 className="mx-1.5 h-4 w-4 text-slate-400" />
            {(["compact", "cozy", "full"] as RowMode[]).map((m) => (
              <button key={m} type="button" onClick={() => setRowMode(m)} aria-pressed={rowMode === m} className={`rounded-md px-2 py-1 text-xs font-semibold ${rowMode === m ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
                {m === "compact" ? "1 line" : m === "cozy" ? "3 lines" : "Full"}
              </button>
            ))}
          </div>
          <div className="relative">
            <button type="button" onClick={() => setShowColumns((v) => !v)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold hover:bg-slate-50">
              <Columns3 className="h-4 w-4" /> Columns{hidden.length > 0 && <span className="rounded-full bg-slate-900 px-1.5 text-[10px] text-white">{hidden.length} hidden</span>}
            </button>
            {showColumns && (
              <div className="absolute right-0 z-50 mt-1 max-h-[70vh] w-72 overflow-auto rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                <div className="flex items-center justify-between px-2 py-1 text-xs text-slate-500">
                  <span>Show columns</span>
                  <button type="button" onClick={() => { setHidden([]); setWidths({}); }} className="font-semibold text-blue-700 hover:underline">Reset all</button>
                </div>
                {base.filter((c) => c.kind !== "actions").map((c) => (
                  <label key={c.key} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-slate-50">
                    <input type="checkbox" checked={!hidden.includes(c.key)} onChange={(e) => setHidden((h) => (e.target.checked ? h.filter((k) => k !== c.key) : [...h, c.key]))} className="h-4 w-4 accent-slate-900" />
                    <span className="truncate">{c.label}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <button type="button" onClick={exportCsv} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-black">
            <Download className="h-4 w-4" /> Export CSV
          </button>
          <a href="/dashboard/applications-admin" className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold hover:bg-slate-50">Admin</a>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto">
          <table className="border-separate border-spacing-0 text-[13px]" style={{ tableLayout: "fixed", width: tableWidth }}>
            <colgroup>{columns.map((c) => <col key={c.key} style={{ width: c.width }} />)}</colgroup>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.key} scope="col" style={c.sticky ? { left: stickyLeft[c.key] } : undefined} className={`sticky top-0 border-b border-r border-slate-200 bg-slate-50 px-2 py-2 text-left text-xs font-semibold text-slate-600 ${c.sticky ? "z-30" : "z-20"}`}>
                    <div className="flex items-center gap-1 overflow-hidden">
                      {c.kind === "actions" ? <span className="sr-only">Actions</span> : (
                        <button type="button" onClick={() => setSort((s) => (s?.key === c.key ? (s.dir === 1 ? { key: c.key, dir: -1 } : null) : { key: c.key, dir: 1 }))} className="flex min-w-0 items-center gap-1 truncate hover:text-slate-900" title={`Sort by ${c.label}`}>
                          <span className="truncate">{c.label}</span>
                          {sort?.key === c.key ? (sort.dir === 1 ? <ChevronUp className="h-3 w-3 shrink-0" /> : <ChevronDown className="h-3 w-3 shrink-0" />) : <ArrowUpDown className="h-3 w-3 shrink-0 text-slate-300" />}
                        </button>
                      )}
                    </div>
                    {c.kind !== "actions" && <span role="separator" aria-orientation="vertical" onPointerDown={onResizeStart(c.key, c.width)} onDoubleClick={() => setWidths((w) => { const n = { ...w }; delete n[c.key]; return n; })} className="absolute right-0 top-0 h-full w-2 cursor-col-resize touch-none select-none hover:bg-blue-400/40" title="Drag to resize · double-click to reset" />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="bg-white">
              {visible.map((r) => (
                <tr key={r.id} className={`group ${saving[r.id] ? "opacity-60" : ""}`}>
                  {columns.map((c) => {
                    const stickyStyle = c.sticky ? { left: stickyLeft[c.key] } : undefined;
                    const cellClass = `border-b border-r border-slate-200 p-0 align-top ${c.sticky ? "sticky z-10 bg-white group-hover:bg-blue-50" : "group-hover:bg-blue-50/20"}`;
                    if (c.kind === "actions") return <td key={c.key} style={stickyStyle} className={cellClass}><button type="button" onClick={() => void remove(r)} title="Delete application" className="flex h-full w-full items-start justify-center px-2 py-2 text-slate-300 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></td>;
                    if (c.kind === "applicant") return <td key={c.key} style={stickyStyle} className={cellClass}><button type="button" onClick={() => setDetail({ id: r.id, key: "applicant" })} className="block w-full overflow-hidden px-2 py-1.5 text-left hover:bg-blue-50"><div className="truncate font-semibold text-slate-900">{r.user.name || "—"}</div><div className="truncate text-[11px] text-slate-500">{r.user.email}</div></button></td>;
                    if (c.kind === "step") { const step = rowStep(r); return <td key={c.key} className={cellClass}><select disabled={!!saving[r.id]} value={step} onChange={(e) => void saveStep(r, e.target.value)} aria-label={`Step for ${r.user.name || r.user.email}`} className={`${inputClass} font-bold ${STEP_TEXT[step]}`}>{PIPELINE_STEPS.map((s) => <option key={s} value={s}>{STEP_META[s].label}</option>)}</select></td>; }
                    if (c.kind === "course") return <td key={c.key} className={cellClass}><select disabled={!!saving[r.id]} value={r.finalRegisteredCourse || ""} onChange={(e) => void save(r, "finalRegisteredCourse", e.target.value)} className={inputClass}><option value="">—</option>{programs.map((p) => <option key={p} value={p}>{p}</option>)}</select></td>;
                    if (c.kind === "date") {
                      const field = c.key as "interviewDate" | "paymentDeadline";
                      if (field === "interviewDate" && r.interview.slot) return <td key={c.key} className={cellClass}><span className="block px-2 py-1.5 font-mono text-[13px] text-slate-700" title="Set by the booking. Change or cancel it on Applications or Interviews.">{bookedTime(r)}</span></td>;
                      return <td key={c.key} className={cellClass}><input disabled={!!saving[r.id]} type="date" value={kstDay(r[field])} onChange={(e) => void save(r, field, e.target.value)} className={`${inputClass} font-mono`} /></td>;
                    }
                    if (c.kind === "interview") { const text = interviewText(r); return <td key={c.key} className={cellClass}><span className={`block px-2 py-1.5 text-[13px] ${text.endsWith(NO_OFFERED_TIME) ? "text-rose-700" : text.startsWith("No link") || text.startsWith("Link made") ? "text-amber-700" : "text-slate-700"}`}>{text || <span className="text-slate-300">—</span>}</span></td>; }
                    if (c.kind === "textarea") { const field = c.key as "interviewComments" | "generalComments"; return <td key={c.key} className={cellClass}><textarea key={`${r.id}-${field}-${rowMode}`} disabled={!!saving[r.id]} rows={textareaRows} defaultValue={r[field] || ""} onBlur={(e) => { if (e.target.value !== (r[field] || "")) void save(r, field, e.target.value); }} placeholder="…" className={`${inputClass} resize-none leading-snug`} /></td>; }
                    if (c.kind === "resume") { const site = typeof r.form.resumeUrl === "string" ? r.form.resumeUrl : ""; const drive = typeof r.form.resumeDriveUrl === "string" ? r.form.resumeDriveUrl : ""; return <td key={c.key} className={cellClass}><div className="flex flex-wrap gap-2 px-2 py-1.5 text-xs font-semibold">{site && <a href={site} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">PDF <ExternalLink className="h-3 w-3" /></a>}{drive && <a href={drive} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-emerald-700 hover:underline">Drive <ExternalLink className="h-3 w-3" /></a>}{!site && !drive && <span className="text-slate-300">—</span>}</div></td>; }
                    const value = c.get(r);
                    return <td key={c.key} className={cellClass}><button type="button" onClick={() => setDetail({ id: r.id, key: c.key })} title={rowMode === "full" ? undefined : "Click to read in full"} className="block w-full overflow-hidden px-2 py-1.5 text-left text-slate-700 hover:bg-blue-50"><span className={textClass}>{value || <span className="text-slate-300">—</span>}</span></button></td>;
                  })}
                </tr>
              ))}
              {visible.length === 0 && <tr><td colSpan={columns.length} className="px-4 py-16 text-center text-sm text-slate-400">No applications match.</td></tr>}
            </tbody>
          </table>
        </div>

        {detailRow && (
          <aside className="flex w-[460px] shrink-0 flex-col border-l border-slate-200 bg-white" aria-label="Application details">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div className="min-w-0">
                <div className="truncate text-base font-black text-slate-900">{detailRow.user.name || detailRow.user.email}</div>
                <div className="truncate text-xs text-slate-500">{detailRow.program.title} · {formatKST(detailRow.createdAt, "yyyy-MM-dd")}</div>
              </div>
              <button type="button" onClick={() => setDetail(null)} aria-label="Close" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-5 w-5" /></button>
            </div>
            <dl className="min-h-0 flex-1 overflow-auto px-5 py-4">
              {base.filter((c) => c.kind !== "actions").map((c) => {
                const value = c.kind === "resume" ? "" : c.get(detailRow);
                const highlight = detail?.key === c.key;
                return (
                  <div key={c.key} id={`detail-${c.key}`} className={`mb-4 rounded-lg ${highlight ? "bg-amber-50 ring-1 ring-amber-200" : ""} px-2 py-1.5`}>
                    <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{c.label}</dt>
                    <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                      {c.kind === "resume" ? (
                        <span className="flex gap-3 text-sm font-semibold">
                          {typeof detailRow.form.resumeUrl === "string" && detailRow.form.resumeUrl && <a href={detailRow.form.resumeUrl} target="_blank" rel="noopener noreferrer" className="text-blue-700 hover:underline">Open PDF</a>}
                          {typeof detailRow.form.resumeDriveUrl === "string" && detailRow.form.resumeDriveUrl && <a href={detailRow.form.resumeDriveUrl} target="_blank" rel="noopener noreferrer" className="text-emerald-700 hover:underline">Drive</a>}
                        </span>
                      ) : value || <span className="text-slate-300">—</span>}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </aside>
        )}
      </div>
      {offerRow && (
        <OfferTimesDialog
          key={offerRow.id}
          applicationId={offerRow.id}
          studentName={offerRow.user.name || offerRow.user.email}
          movesStep
          onSubmit={submitOffer}
          onSkip={moveWithoutLink}
          onClose={() => setOfferRow(null)}
        />
      )}
      {saving && Object.keys(saving).length > 0 && <div className="pointer-events-none fixed bottom-4 right-4 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</div>}
    </div>
  );
}
