"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpDown, Award, Check, ChevronDown, ChevronUp, Columns3, Download, ExternalLink, Loader2, Mail, Rows3, Search, Trash2, X } from "lucide-react";
import { deleteApplication, passScreeningAndSendInvite, setApplicationStep, updateApplicationProcessingFields } from "@/app/actions/adminApplications";
import OfferTimesDialog, { type OfferAction, type OfferResult } from "@/app/dashboard/applications-admin/OfferTimesDialog";
import AcceptanceDialog, { type AcceptanceChange } from "@/app/dashboard/applications-admin/AcceptanceDialog";
import { PIPELINE_STEPS, STEP_META, isPipelineStep, stepFields, stepOf, type PipelineStep } from "@/lib/application-pipeline";
import { applicationLabels } from "@/lib/application-validation";
import { letterStateText, scholarshipText } from "@/lib/admission-offer-view";
import type { SheetRow } from "@/lib/admin-sheet";
import { formatKST } from "@/lib/formatKST";
import { csvDocument } from "@/lib/csv";

/*
 * Full-screen applications sheet.
 * - One fixed-layout table: every cell clips its own content (no text runs into the next column).
 * - Column widths are dragged on the header edge; row height is a three-way switch (1 line / 3 lines / full).
 * - Clicking a read-only cell opens the whole record in a side panel with the clicked field in view.
 * - The Applicant column names the account that applied. When the form names a different student (a parent or an
 *   agency applied), a "Student: …" line under it tells siblings apart, and the dialogs, confirms and notes name the
 *   student.
 * - Pipeline fields (final course, step, dates, comments) are edited in place. The step is one select (Applied →
 *   Passed screening → Interview done → Passed interview → Enrolled / Not accepted) saved through the same workflow as
 *   the admin list (src/lib/application-pipeline.ts). Two choices open a dialog instead of saving at once, and the row
 *   stays where it is until the dialog has done its work:
 *   · Applied → Passed screening: the same "Interview times" dialog as "Pass screening & send interview link" on the
 *     list (tick the times to offer, then email or copy the link; or move without a link). The Interview column shows
 *     the link, its open offered times and the booking.
 *   · Passed interview, from any step but Enrolled (that move is refused): the same "Acceptance letter" dialog as on the list (AcceptanceDialog.tsx): the
 *     scholarship, the exact email, then "Accept & email the letter" or "Accept without emailing". The sheet never
 *     moves a row to Passed interview, and never emails an acceptance letter, any other way.
 *   Taking a row out of Passed interview after its letter was emailed asks first (the server finds the letter, so a
 *   row that is out of date here cannot skip the question). Enrolled chosen from another step says that no letter
 *   goes out on that path.
 * - Scholarship and Acceptance letter (after Step) say what was decided and emailed, as one line of text, so they
 *   sort, reach the side panel and are exported. On Interview done, Passed interview and Enrolled rows the two cells
 *   are buttons that open the "Acceptance letter" dialog for the row: to accept, to email the letter (again) or to
 *   correct the scholarship. On the other steps they are text.
 * - Dates are Korea-time days. A booked interview sets the interview date itself, so that cell is read-only then.
 * - Export CSV writes the filtered rows with every column, UTF-8 with BOM so Excel and Google Sheets read Korean.
 * Preferences (widths, hidden columns, row height) persist in localStorage.
 */

type RowMode = "compact" | "cozy" | "full";
type Kind = "text" | "date" | "step" | "acceptance" | "course" | "textarea" | "applicant" | "resume" | "fee" | "interview" | "actions";
type Column = { key: string; label: string; width: number; kind: Kind; sticky?: boolean; get: (r: SheetRow) => string };

const STEP_TEXT: Record<PipelineStep, string> = { APPLIED: "text-slate-700", SCREENED: "text-blue-700", INTERVIEWED: "text-violet-700", OFFERED: "text-amber-700", ENROLLED: "text-emerald-700", NOT_ACCEPTED: "text-rose-600" };
const rowStep = (r: SheetRow) => stepOf(r.status, r.stage);
/** How confirms, notes and dialog titles name a row: the student in the form, else the account that applied. */
const who = (r: SheetRow) => r.studentName || r.user.name || r.user.email;
/** The student's name when it is not the account's own (a parent or an agency applied); "" otherwise. */
const otherStudent = (r: SheetRow) => (r.studentName && r.studentName.toLowerCase() !== (r.user.name || "").trim().toLowerCase() ? r.studentName : "");
/** The steps on which the Scholarship and Acceptance letter cells open the "Acceptance letter" dialog. */
const opensAcceptance = (step: PipelineStep) => step === "INTERVIEWED" || step === "OFFERED" || step === "ENROLLED";
/** Rose: the last letter did not reach the family (refused or bounced). Amber: something to settle. Grey: unreadable. */
const acceptanceTone = (key: string, r: SheetRow) => (!r.offer.available ? "text-slate-500" : key !== "acceptanceLetter" ? "text-slate-700" : r.offer.failure || r.offer.bouncedTo ? "text-rose-700" : r.offer.unconfirmed || r.offer.letterSaid !== null ? "text-amber-700" : "text-slate-700");
// The Enrolled confirm: the sentences of the Applications list, with the second one pointing at this sheet's cell.
const ENROLL_CONFIRM = "Mark as Enrolled? Confirm that admission, tuition arrangements and registration have been verified. The application fee is separate.";
const ENROLL_NO_LETTER = " No acceptance letter is emailed on this step: click the row’s “Acceptance letter” cell afterwards if the family should get one.";
const PREFS_KEY = "cri.admin.sheet.v1";
const MIN_WIDTH = 72;
/** Form fields in the order admissions reads them; anything else the form ever stored is appended after. */
const FORM_ORDER = [
  "studentFirstName", "studentLastName", "studentEmail", "studentPhone", "studentLevel", "residenceCountry", "school", "gradYear", "gender", "tShirtSize", "photoConsent",
  "parentFirstName", "parentLastName", "parentEmail", "parentPhone",
  "areaOfInterest", "initialTopicIdeas", "essay", "shortAnswer", "firstChoiceProfessor", "secondChoiceProfessor", "thirdChoiceProfessor", "previousResearch", "howLearned",
];
const FORM_HIDDEN = new Set(["payment", "resumeUrl", "resumeDriveUrl", "lateLink"]);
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
/**
 * The interview part of a row whose step moved away from `from`, as the interview rules leave it on the server
 * (src/lib/interview-rules.ts): the scheduling links stop when it leaves Passed screening; `freed`: its booked time
 * was released (not started yet) or detached (ended, on coming back to Passed screening), which also clears the date.
 */
const interviewAfterMove = (r: SheetRow, from: PipelineStep, freed: boolean): Pick<SheetRow, "interview"> & Partial<Pick<SheetRow, "interviewDate">> => ({
  ...(freed ? { interviewDate: null } : {}),
  interview: from === "SCREENED" ? { slot: freed ? null : r.interview.slot, link: null, linkSentAt: null, offered: 0, offeredOpen: 0 } : { ...r.interview, slot: freed ? null : r.interview.slot },
});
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
    // Sent through a program's late-application link after it closed (src/lib/late-application.ts).
    { key: "submittedAt", label: "Submitted", width: 150, kind: "text", get: (r) => `${formatKST(r.createdAt, "yyyy-MM-dd")}${r.form.lateLink === true ? " · late link" : ""}` },
    { key: "program", label: "Program", width: 240, kind: "text", get: (r) => r.program.title },
    { key: "finalRegisteredCourse", label: "Final course", width: 220, kind: "course", get: (r) => r.finalRegisteredCourse || "" },
    { key: "step", label: "Step", width: 170, kind: "step", get: (r) => STEP_META[rowStep(r)].label },
    { key: "scholarship", label: "Scholarship", width: 180, kind: "acceptance", get: (r) => scholarshipText(r.offer) },
    { key: "acceptanceLetter", label: "Acceptance letter", width: 260, kind: "acceptance", get: (r) => letterStateText(r.offer, rowStep(r)) },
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
  // The "Acceptance letter" dialog (AcceptanceDialog.tsx), held here with the row as it was when the dialog opened:
  // choosing Passed interview in the Step select opens it instead of saving, and so do the row's Scholarship and
  // Acceptance letter cells. No row becomes Passed interview, and no acceptance letter is emailed, without it.
  const [acceptRow, setAcceptRow] = useState<SheetRow | null>(null);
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
   * move that frees a booked interview names it first; Applied → Passed screening opens the "Interview times" dialog
   * and Passed interview the "Acceptance letter" dialog (neither saves here); taking a row out of Passed interview
   * after its acceptance letter was emailed asks before it is done.
   */
  const saveStep = useCallback(async (row: SheetRow, value: string) => {
    if (saving[row.id] || !isPipelineStep(value) || value === rowStep(row)) return;
    const from = rowStep(row);
    // The dialog moves the row (with a link offering the ticked times, or without one); until then it stays at Applied.
    if (from === "APPLIED" && value === "SCREENED") { setOfferRow(row); return; }
    const enrollment = value === "ENROLLED";
    if (enrollment && !window.confirm(ENROLL_CONFIRM + (from === "OFFERED" || row.offer.letterSentAt ? "" : ENROLL_NO_LETTER))) return;
    const slot = row.interview.slot;
    const upcoming = Boolean(slot && new Date(slot.startsAt).getTime() > Date.now());
    if (upcoming && value !== "SCREENED" && !window.confirm(`${who(row)} has an interview booked for ${bookedTime(row)}. Moving to ${STEP_META[value].label} frees that time, deletes its calendar event and switches the scheduling link off. We do not email the applicant about the freed time. Continue?`)) return;
    // Accepting is done in the "Acceptance letter" dialog (scholarship, preview, then the letter or no email), which
    // moves the row itself; until then it stays where it is.
    // (An enrolled student cannot go back to Passed interview: that choice goes to the server, which says why.)
    if (value === "OFFERED" && from !== "ENROLLED") { setAcceptRow(row); return; }
    const previous = row;
    setSaving((s) => ({ ...s, [row.id]: true }));
    setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, ...stepFields(value) } : r)));
    try {
      let result = await setApplicationStep(row.id, value, row.updatedAt, enrollment);
      // The server found an emailed acceptance letter (also when this sheet did not know of one): ask, then repeat.
      if (!result.success && "letterEmailed" in result && result.letterEmailed) {
        if (!window.confirm(`${result.error}\n\nThe letter stays on record; the family is not told by this change. Move to ${STEP_META[value].label}?`)) {
          // Declined: the row goes back to Passed interview and nothing is said.
          setRows((rs) => rs.map((r) => (r.id === row.id ? previous : r)));
          return;
        }
        result = await setApplicationStep(row.id, value, row.updatedAt, enrollment, true);
      }
      if (!result.success) throw new Error(result.error || "Could not save.");
      const { updatedAt, status, stage } = result;
      // What the interview rules did on the server (src/lib/interview-rules.ts): links stop when leaving Passed
      // screening, a booked time that has not started is freed, an ended one is detached when coming back.
      const freed = (upcoming && value !== "SCREENED") || (value === "SCREENED" && Boolean(slot) && new Date(slot!.endsAt).getTime() <= Date.now());
      setRows((rs) => rs.map((r) => (r.id === row.id ? { ...r, updatedAt, status, stage, ...interviewAfterMove(r, from, freed) } : r)));
      setSaveNote({ text: "Saved", ok: true });
    } catch (error) {
      setRows((rs) => rs.map((r) => (r.id === row.id ? previous : r)));
      setSaveNote({ text: error instanceof Error ? error.message : "Could not save.", ok: false });
    } finally {
      setSaving((s) => { const n = { ...s }; delete n[row.id]; return n; });
    }
  }, [saving]);

  /**
   * What the "Acceptance letter" dialog reports (its onChanged), put into the row as it is in state now, field by
   * field: the step and the concurrency token when it accepted, and the scholarship and letter state it read again.
   * Nothing else on the row is touched, and a row whose step moved gets what the interview rules did, as in saveStep.
   * (The dialog's actions also refresh this page from the server, which brings the same values.)
   */
  const applyAcceptance = (id: string, change: AcceptanceChange) => {
    const now = Date.now();
    setRows((rs) => rs.map((r) => {
      if (r.id !== id) return r;
      const next: SheetRow = { ...r, status: change.status || r.status, stage: change.stage || r.stage, updatedAt: change.updatedAt || r.updatedAt, offer: change.offer || r.offer };
      const from = rowStep(r), to = rowStep(next);
      if (to === from) return next;
      const slot = r.interview.slot;
      const freed = Boolean(slot) && (to === "SCREENED" ? new Date(slot!.endsAt).getTime() <= now : new Date(slot!.startsAt).getTime() > now);
      return { ...next, ...interviewAfterMove(r, from, freed) };
    }));
  };

  // Applied → Passed screening: the "Interview times" dialog (shared with Applications) for `offerRow`.
  const markSaving = (id: string, on: boolean) => setSaving((s) => { const n = { ...s }; if (on) n[id] = true; else delete n[id]; return n; });
  const submitOffer = async (action: OfferAction, slotIds: string[], timeZone: string): Promise<OfferResult> => {
    const row = offerRow;
    if (!row) return { ok: false, error: "Close this window and try again." };
    const name = who(row);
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
    if (!window.confirm(`Delete the application of ${who(row)}? This cannot be undone.`)) return;
    const kept = rows;
    setRows((rs) => rs.filter((r) => r.id !== row.id));
    const result = await deleteApplication(row.id);
    if (!result.success) { setRows(kept); setSaveNote({ text: result.error || "Delete failed.", ok: false }); }
  };

  // Side panel with the whole record
  const [detail, setDetail] = useState<{ id: string; key: string } | null>(null);
  const detailRow = detail ? rows.find((r) => r.id === detail.id) : null;
  useEffect(() => {
    if (detail) document.getElementById(`detail-${detail.key}`)?.scrollIntoView({ block: "center" });
  }, [detail]);
  // Escape closes the panel, but not while a dialog is open over it: both listen on the window, and that Escape
  // belongs to the dialog alone (the panel stays as it was behind it).
  const panelOpen = Boolean(detail);
  const dialogOpen = Boolean(offerRow || acceptRow);
  useEffect(() => {
    if (!panelOpen || dialogOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDetail(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelOpen, dialogOpen]);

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
                    if (c.kind === "applicant") { const student = otherStudent(r); return <td key={c.key} style={stickyStyle} className={cellClass}><button type="button" onClick={() => setDetail({ id: r.id, key: "applicant" })} className="block w-full overflow-hidden px-2 py-1.5 text-left hover:bg-blue-50"><div className="truncate font-semibold text-slate-900">{r.user.name || "—"}</div>{student && <div className="truncate text-[11px] font-medium text-slate-700">Student: {student}</div>}<div className="truncate text-[11px] text-slate-500">{r.user.email}</div></button></td>; }
                    if (c.kind === "step") { const step = rowStep(r); return <td key={c.key} className={cellClass}><select disabled={!!saving[r.id]} value={step} onChange={(e) => void saveStep(r, e.target.value)} aria-label={`Step for ${r.user.name || r.user.email}`} className={`${inputClass} font-bold ${STEP_TEXT[step]}`}>{PIPELINE_STEPS.map((s) => <option key={s} value={s}>{STEP_META[s].label}</option>)}</select></td>; }
                    if (c.kind === "acceptance") {
                      // Scholarship / Acceptance letter: one line, the same text as the side panel and the CSV; a button
                      // on the steps where the "Acceptance letter" dialog has work to do, plain text on the others.
                      const step = rowStep(r), text = c.get(r), tone = acceptanceTone(c.key, r);
                      const shown = text || <span className="text-slate-300">—</span>;
                      if (!opensAcceptance(step)) return <td key={c.key} className={cellClass}><span title={text || undefined} className={`block truncate px-2 py-1.5 text-[13px] ${tone}`}>{shown}</span></td>;
                      const action = step === "INTERVIEWED" ? "Accept & send letter" : "Letter & scholarship";
                      const Icon = c.key === "scholarship" ? Award : Mail;
                      return <td key={c.key} className={cellClass}><button type="button" disabled={!!saving[r.id]} onClick={() => setAcceptRow(r)} title={`${text ? `${text}\n` : ""}${action}: opens the “Acceptance letter” window`} aria-label={`${c.label} for ${who(r)}: ${text || "none"}. ${action}`} className={`flex w-full items-center gap-1.5 overflow-hidden px-2 py-1.5 text-left enabled:hover:bg-blue-50 ${tone}`}><span className="min-w-0 flex-1 truncate">{shown}</span><Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" /></button></td>;
                    }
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
          studentName={who(offerRow)}
          movesStep
          onSubmit={submitOffer}
          onSkip={moveWithoutLink}
          onClose={() => setOfferRow(null)}
        />
      )}
      {acceptRow && (
        <AcceptanceDialog
          key={acceptRow.id}
          applicationId={acceptRow.id}
          studentName={who(acceptRow)}
          rowUpdatedAt={acceptRow.updatedAt}
          rowAccepted={["OFFERED", "ENROLLED"].includes(rowStep(acceptRow))}
          onChanged={(change) => applyAcceptance(acceptRow.id, change)}
          onNotice={setSaveNote}
          onClose={() => setAcceptRow(null)}
        />
      )}
      {saving && Object.keys(saving).length > 0 && <div className="pointer-events-none fixed bottom-4 right-4 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</div>}
    </div>
  );
}
