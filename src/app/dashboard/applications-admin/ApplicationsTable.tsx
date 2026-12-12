"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MessageSquare, Map, Send, Trash2, XSquare } from "lucide-react";
import StudentAccountControl from "./StudentAccountControl";
import InterviewCell, { type InterviewNote } from "./InterviewCell";
import OfferTimesDialog, { type OfferAction, type OfferResult } from "./OfferTimesDialog";
import AcceptanceDialog from "./AcceptanceDialog";
import OfferCell from "./OfferCell";
import type { OfferCellData } from "@/lib/admission-offer-view";
import { updateApplicationStepStatus, setApplicationStep, addUserComment, deleteApplication, getInterviewLink, passScreeningAndSendInvite, sendInterviewLink } from "@/app/actions/adminApplications";
import { sendMessage } from "@/app/actions/messages";
import { PIPELINE_STEPS, STEP_META, stepFields, stepOf, type PipelineStep } from "@/lib/application-pipeline";
import { formatKST } from "@/lib/formatKST";
import { ui, tone } from "../_components/admin-ui";

export type AdminApplicationRow = {
  id: string;
  status: string;
  stage: string;
  updatedAt: string;
  createdAt: string;
  interviewDate: string | null;
  studentName: string;
  user: { id: string; name: string | null; email: string; image: string | null; studentCode: string | null; role: string };
  studentId: string | null;
  student: { id: string; name: string | null; studentCode: string | null } | null;
  program: { id: string; title: string };
  steps: Array<{ id: string; title: string; status: string; order: number }>;
  resumeUrl: string;
  resumeDriveUrl: string;
  /**
   * inviteUrl: the current link (absolute, for Copy link); inviteSentAt: the last email that went out with it; offered:
   * how many times the link offers; offeredOpen: how many of them the applicant can still book now.
   */
  interview: { inviteUrl: string | null; inviteSentAt: string | null; slot: { startsAt: string; endsAt: string; meetingLink: string | null } | null; offered: number; offeredOpen: number };
  /** Scholarship and acceptance letter (src/lib/admission-offers.ts). */
  offer: OfferCellData;
};

// Variants of the shared classes (replacing a class, never stacking two values of one property).
const deleteIcon = ui.iconButton.replace("hover:bg-slate-100 hover:text-slate-900", "hover:bg-rose-50 hover:text-rose-700");
const actionsCell = ui.td.replace("px-4", "px-2");
const smallSelect = ui.select.replace("text-sm", "text-xs");

const ENROLL_CONFIRM = "Mark as Enrolled? Confirm that admission, tuition arrangements and registration have been verified. The application fee is separate.";
const ENROLL_NO_LETTER = " No acceptance letter is emailed on this step: use “Letter & scholarship” on the row afterwards if the family should get one.";

const timesText = (n: number) => `${n} time${n === 1 ? "" : "s"}`;
const leftOut = (n: number) => (n > 0 ? ` ${n} chosen time${n === 1 ? " was" : "s were"} no longer open and left out.` : "");

export default function ApplicationsTable({ initialApplications }: { initialApplications: AdminApplicationRow[] }) {
  const router = useRouter();
  const [applications, setApplications] = useState<AdminApplicationRow[]>(initialApplications);
  const [loading, setLoading] = useState(false);
  useEffect(() => { setApplications(initialApplications); }, [initialApplications]);

  // Modals
  const [activeCommentApp, setActiveCommentApp] = useState<AdminApplicationRow | null>(null);
  const [commentText, setCommentText] = useState("");
  const [activeStepsApp, setActiveStepsApp] = useState<AdminApplicationRow | null>(null);
  const [activeNotifyApp, setActiveNotifyApp] = useState<AdminApplicationRow | null>(null);
  const [notifyText, setNotifyText] = useState("");

  const savingIds = useRef(new Set<string>());
  const [saving, setSaving] = useState<string[]>([]);
  const markSaving = (id: string, on: boolean) => { if (on) savingIds.current.add(id); else savingIds.current.delete(id); setSaving([...savingIds.current]); };

  const patchRow = (id: string, patch: Partial<AdminApplicationRow>) => setApplications(prev => prev.map(app => app.id === id ? { ...app, ...patch } : app));

  // Results of the interview buttons. Kept here, above the table, so they stay after the refresh even when the row
  // has left the current tab (Applied → Passed screening); newest first, until dismissed.
  const noteSeq = useRef(0);
  const [notices, setNotices] = useState<Array<InterviewNote & { id: number }>>([]);
  const addNotice = (note: InterviewNote) => setNotices(prev => [{ ...note, id: ++noteSeq.current }, ...prev].slice(0, 5));

  // The "Interview times" dialog (src/app/dashboard/applications-admin/OfferTimesDialog.tsx), held here rather than in
  // the row: moving an Applied row to Passed screening refreshes the list, and the row may leave the current tab.
  const [offer, setOffer] = useState<{ app: AdminApplicationRow; step: PipelineStep } | null>(null);
  // The "Acceptance letter" dialog (AcceptanceDialog.tsx), held here for the same reason: choosing Passed interview
  // in the Step select opens it instead of saving, and so do the row's letter buttons. Nothing is emailed without it.
  const [accept, setAccept] = useState<AdminApplicationRow | null>(null);
  // `timeZone`: the zone the dialog shows; an emailed link lists the times in it as well as in Korea time.
  const submitOffer = async (action: OfferAction, slotIds: string[], timeZone: string): Promise<OfferResult> => {
    if (!offer) return { ok: false, error: "Close this window and try again." };
    const { app, step } = offer;
    const who = app.studentName || app.user.name || app.user.email;
    if (step === "APPLIED") {
      const result = await passScreeningAndSendInvite(app.id, app.updatedAt, slotIds, { email: action === "email", timeZone });
      if (!result.success) return { ok: false, error: result.error };
      patchRow(app.id, { status: result.status, stage: result.stage, updatedAt: result.updatedAt });
      router.refresh();
      // Moved, but the email (or the link) did not go through: said in the list and in the dialog, which stays open
      // so the link can still be copied.
      if (result.warning) {
        addNotice({ text: `${who}: ${result.warning}`, ok: false });
        return { ok: false, error: result.warning };
      }
      addNotice({ text: action === "email" ? `${who}: moved to Passed screening; link emailed to ${result.recipients.join(", ")} (offers ${timesText(result.offered)}).${leftOut(result.dropped)}` : `${who}: moved to Passed screening; the link offers ${timesText(result.offered)} (nothing emailed).${leftOut(result.dropped)}`, ok: true });
      return { ok: true, url: action === "copy" ? result.url : null, offered: result.offered };
    }
    if (action === "email") {
      const result = await sendInterviewLink(app.id, slotIds, timeZone);
      router.refresh();
      if (!result.success) return { ok: false, error: result.error };
      addNotice({ text: `${who}: link emailed to ${result.recipients.join(", ")} (offers ${timesText(result.offered)}).${leftOut(result.dropped)}`, ok: true });
      return { ok: true };
    }
    const result = await getInterviewLink(app.id, slotIds);
    if (!result.success) return { ok: false, error: result.error };
    router.refresh();
    addNotice({ text: `${who}: the link now offers ${timesText(result.offered)} (nothing emailed).${leftOut(result.dropped)}`, ok: true });
    return { ok: true, url: result.url, offered: result.offered };
  };

  const handleDelete = async (appId: string) => {
    if (!confirm("Are you sure you want to permanently delete this application and all associated steps? This action cannot be undone.")) return;
    const previous = applications;
    setApplications(prev => prev.filter(a => a.id !== appId));
    const res = await deleteApplication(appId);
    if (!res.success) {
      alert("Failed to delete application: " + res.error);
      setApplications(previous);
    } else router.refresh();
  };

  const handleStepChange = async (app: AdminApplicationRow, next: PipelineStep) => {
    if (savingIds.current.has(app.id)) return;
    const current = stepOf(app.status, app.stage);
    if (next === current) return;
    // Passing the first review always goes through the "Interview times" dialog, so the invitation is not forgotten
    // (it can still be skipped there: "Move without a link").
    if (current === "APPLIED" && next === "SCREENED") { setOffer({ app, step: "APPLIED" }); return; }
    let confirmed = false;
    if (next === "ENROLLED") {
      if (!window.confirm(ENROLL_CONFIRM + (current === "OFFERED" || app.offer.letterSentAt ? "" : ENROLL_NO_LETTER))) return;
      confirmed = true;
    }
    // Any move away from Passed screening releases a booked time that has not started (src/lib/interview-rules.ts).
    const booked = app.interview.slot && new Date(app.interview.slot.startsAt).getTime() > Date.now();
    if (booked && next !== "SCREENED") {
      if (!window.confirm(`${app.studentName || app.user.name || "This applicant"} has an interview booked for ${formatKST(app.interview.slot!.startsAt, "MMM d, HH:mm")} KST. Moving to ${STEP_META[next].label} frees that time, deletes its calendar event and switches the scheduling link off. We do not email the applicant about the freed time. Continue?`)) return;
    }
    // Accepting is done in the "Acceptance letter" dialog: scholarship, preview, then the letter (or no email).
    // (An enrolled student cannot go back to Passed interview: that choice goes to the server, which says why.)
    if (next === "OFFERED" && current !== "ENROLLED") { setAccept(app); return; }
    markSaving(app.id, true);
    patchRow(app.id, stepFields(next));
    try {
      let result = await setApplicationStep(app.id, next, app.updatedAt, confirmed);
      // The server found an emailed acceptance letter (also when this list did not know of one): ask, then repeat.
      if (!result.success && "letterEmailed" in result && result.letterEmailed) {
        if (!window.confirm(`${result.error}\n\nThe letter stays on record; the family is not told by this change. Move to ${STEP_META[next].label}?`)) throw new Error("");
        result = await setApplicationStep(app.id, next, app.updatedAt, confirmed, true);
      }
      if (!result.success) throw new Error(result.error);
      patchRow(app.id, { status: result.status, stage: result.stage, updatedAt: result.updatedAt });
      router.refresh();
    } catch (error) {
      patchRow(app.id, { status: app.status, stage: app.stage, updatedAt: app.updatedAt });
      const text = error instanceof Error ? error.message : "Could not save. Please retry.";
      if (text) alert(text);
    } finally { markSaving(app.id, false); }
  };

  /** The times dialog's "Move without a link", for an Applied row whose Step select chose Passed screening. */
  const skipOffer = async (): Promise<OfferResult> => {
    if (!offer) return { ok: false, error: "Close this window and try again." };
    const { app } = offer;
    const result = await setApplicationStep(app.id, "SCREENED", app.updatedAt);
    if (!result.success) return { ok: false, error: result.error };
    patchRow(app.id, { status: result.status, stage: result.stage, updatedAt: result.updatedAt });
    router.refresh();
    addNotice({ text: `${app.studentName || app.user.name || app.user.email}: moved to Passed screening without an interview link (nothing emailed).`, ok: true });
    return { ok: true };
  };

  const handleTimelineChange = async (stepId: string, newStatus: string) => {
    setApplications(prev => prev.map(app => ({ ...app, steps: app.steps.map(s => s.id === stepId ? { ...s, status: newStatus } : s) })));
    setActiveStepsApp(prev => prev ? { ...prev, steps: prev.steps.map(s => s.id === stepId ? { ...s, status: newStatus } : s) } : prev);
    const res = await updateApplicationStepStatus(stepId, newStatus);
    if (res && !res.success) alert("Failed to update step: " + (res.error || "Unknown error"));
  };

  const submitComment = async () => {
    if (!commentText.trim() || !activeCommentApp) return;
    setLoading(true);
    const result = await addUserComment(activeCommentApp.user.id, commentText);
    setLoading(false);
    if (result.success) { setActiveCommentApp(null); setCommentText(""); alert("Comment successfully added to User Profile."); }
    else alert(result.error);
  };

  const submitNotification = async () => {
    if (!notifyText.trim() || !activeNotifyApp) return;
    setLoading(true);
    const result = await sendMessage(activeNotifyApp.user.id, notifyText);
    setLoading(false);
    if (result.success) { setActiveNotifyApp(null); setNotifyText(""); alert("Message sent to student's inbox."); }
    else alert("Failed to send message.");
  };

  return (
    <div className="relative">
      {notices.length > 0 && (
        <ul aria-live="polite" className="space-y-1.5 border-b border-slate-200 bg-slate-50 px-5 py-3">
          {notices.map(note => (
            <li key={note.id} role="status" className={`flex items-start justify-between gap-3 rounded-lg px-3 py-2 text-sm ${note.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
              <span>{note.text}</span>
              <button type="button" onClick={() => setNotices(prev => prev.filter(item => item.id !== note.id))} className="shrink-0 text-xs font-semibold opacity-70 hover:opacity-100" aria-label="Dismiss">Dismiss</button>
            </li>
          ))}
        </ul>
      )}
      <div className={ui.tableWrap}>
        {/*
          Fits the 976px content area of a 1280px window (240px sidebar): each column's width is set on a block inside
          the cell, since table cells ignore max-width. Applicant ≥200, program ≤204, step 176, interview 240,
          actions 82 (icons two by two): about 935px with a guardian row and a long program title. Narrower windows
          scroll sideways instead of squeezing.
        */}
        <table className={`${ui.table} min-w-[880px]`}>
          <thead className={ui.thead}>
            <tr>
              <th className={ui.th}>Applicant</th>
              <th className={ui.th}>Program</th>
              <th className={ui.th}>Step</th>
              <th className={ui.th}>Interview &amp; letter</th>
              <th className={`${ui.th} text-right`}>Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {applications.length === 0 ? (
              <tr><td colSpan={5} className={ui.empty}><p className="font-semibold text-slate-600">No applications found</p><p className="mt-1 text-xs">Try another step, program or search.</p></td></tr>
            ) : applications.map(app => {
              const step = stepOf(app.status, app.stage);
              const busy = loading || saving.includes(app.id);
              const currentTimeline = app.steps.find(s => s.status === "IN_PROGRESS" || s.status === "UPCOMING");
              const showStudent = app.studentName && app.studentName.toLowerCase() !== (app.user.name || "").trim().toLowerCase();
              return (
                <tr key={app.id} className="hover:bg-slate-50/60">
                  <td className={`${ui.td} min-w-[200px]`}>
                    <div className="flex items-start gap-3">
                      {app.user.image ? <img src={app.user.image} className="mt-0.5 h-8 w-8 shrink-0 rounded-full" alt="" /> : <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-100 text-xs font-bold text-blue-700">{app.user.name?.charAt(0).toUpperCase() || "U"}</div>}
                      <div className="min-w-0">
                        <Link href={`/dashboard/users/${app.user.id}`} className="block font-semibold text-slate-900 wrap-anywhere hover:text-blue-700">{app.user.name || app.user.email}</Link>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-400">{app.user.role === "PARENT" ? "Parent / agency" : app.user.studentCode || "No code"}</div>
                        {showStudent && <div className="mt-0.5 text-xs text-slate-500">Student: {app.studentName}</div>}
                        <StudentAccountControl application={app} />
                      </div>
                    </div>
                  </td>
                  <td className={ui.td}>
                    <div className="max-w-[172px]">
                      <div className="line-clamp-2 break-words text-slate-700" title={app.program.title}>{app.program.title}</div>
                      <div className="mt-0.5 whitespace-nowrap text-xs text-slate-400">Submitted {formatKST(app.createdAt, "MMM d, yyyy")}</div>
                      {(app.resumeUrl || app.resumeDriveUrl) && (
                        <div className="mt-1 flex gap-3 text-xs font-semibold">
                          {app.resumeUrl && <a href={app.resumeUrl} target="_blank" rel="noopener noreferrer" className="text-blue-700 hover:underline">Resume PDF</a>}
                          {app.resumeDriveUrl && <a href={app.resumeDriveUrl} target="_blank" rel="noopener noreferrer" className="text-emerald-700 hover:underline">Drive</a>}
                        </div>
                      )}
                    </div>
                  </td>
                  <td className={ui.td}>
                    <label htmlFor={`step-${app.id}`} className="sr-only">Step for {app.studentName || app.user.name || app.user.email}</label>
                    <select id={`step-${app.id}`} disabled={busy} value={step} onChange={e => void handleStepChange(app, e.target.value as PipelineStep)} className={`w-36 rounded-lg border border-transparent px-2.5 py-1.5 text-xs font-semibold hover:border-slate-300 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:opacity-60 ${tone[STEP_META[step].tone]}`}>
                      {PIPELINE_STEPS.map(s => <option key={s} value={s}>{STEP_META[s].label}</option>)}
                    </select>
                    <div className="mt-1 w-36 text-[11px] text-slate-400">{currentTimeline ? `Timeline: ${currentTimeline.title}` : app.steps.length ? "Timeline complete" : "No timeline"}</div>
                  </td>
                  <td className={ui.td}>
                    <InterviewCell app={app} step={step} disabled={busy} onChanged={patch => { patchRow(app.id, patch); router.refresh(); }} onNotice={addNotice} onOfferTimes={() => setOffer({ app, step })} />
                    <OfferCell offer={app.offer} step={step} disabled={busy} onOpen={() => setAccept(app)} />
                  </td>
                  <td className={actionsCell}>
                    <div className="ml-auto grid w-fit grid-cols-2 gap-0.5">
                      <button type="button" onClick={() => setActiveCommentApp(app)} className={ui.iconButton} title="Add comment to user profile" aria-label="Add comment to user profile"><MessageSquare className="h-4 w-4" /></button>
                      <button type="button" onClick={() => setActiveStepsApp(app)} className={ui.iconButton} title="Manage timeline steps" aria-label="Manage timeline steps"><Map className="h-4 w-4" /></button>
                      <button type="button" onClick={() => setActiveNotifyApp(app)} className={ui.iconButton} title="Message the applicant" aria-label="Message the applicant"><Send className="h-4 w-4" /></button>
                      <button type="button" onClick={() => void handleDelete(app.id)} className={deleteIcon} title="Delete application" aria-label="Delete application"><Trash2 className="h-4 w-4" /></button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {offer && (
        <OfferTimesDialog
          key={offer.app.id}
          applicationId={offer.app.id}
          studentName={offer.app.studentName || offer.app.user.name || offer.app.user.email}
          movesStep={offer.step === "APPLIED"}
          onSubmit={submitOffer}
          onSkip={offer.step === "APPLIED" ? skipOffer : undefined}
          onClose={() => setOffer(null)}
        />
      )}

      {accept && (
        <AcceptanceDialog
          key={accept.id}
          applicationId={accept.id}
          studentName={accept.studentName || accept.user.name || accept.user.email}
          rowUpdatedAt={accept.updatedAt}
          rowAccepted={["OFFERED", "ENROLLED"].includes(stepOf(accept.status, accept.stage))}
          onChanged={change => { patchRow(accept.id, { ...(change.status ? { status: change.status } : {}), ...(change.stage ? { stage: change.stage } : {}), ...(change.updatedAt ? { updatedAt: change.updatedAt } : {}), ...(change.offer ? { offer: change.offer } : {}) }); router.refresh(); }}
          onNotice={addNotice}
          onClose={() => setAccept(null)}
        />
      )}

      {activeCommentApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="comment-title">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 id="comment-title" className="flex items-center text-lg font-bold text-slate-900"><MessageSquare className="mr-2 h-5 w-5 text-blue-600" />Add profile note</h3>
            <p className="mb-5 mt-1 text-sm text-slate-500">Saved to <span className="font-semibold text-slate-800">{activeCommentApp.user.name || activeCommentApp.user.email}</span>’s profile.</p>
            <textarea value={commentText} onChange={e => setCommentText(e.target.value)} placeholder="e.g. Excellent interview, high potential for research..." rows={4} className={`${ui.input} mb-5`} />
            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => { setActiveCommentApp(null); setCommentText(""); }} className={ui.btnSecondary}>Cancel</button>
              <button type="button" onClick={() => void submitComment()} disabled={!commentText.trim() || loading} className={ui.btnPrimary}>{loading ? "Saving…" : "Save note"}</button>
            </div>
          </div>
        </div>
      )}

      {activeStepsApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="timeline-title">
          <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 p-5">
              <div>
                <h3 id="timeline-title" className="flex items-center text-lg font-bold text-slate-900"><Map className="mr-2 h-5 w-5 text-violet-600" />Timeline steps</h3>
                <p className="mt-1 text-xs text-slate-500">What {activeStepsApp.user.name || "the applicant"} sees in their tracker. The four standard steps follow the pipeline step automatically; a step marked Waived is left alone.</p>
              </div>
              <button type="button" onClick={() => setActiveStepsApp(null)} className={ui.iconButton} aria-label="Close"><XSquare className="h-5 w-5" /></button>
            </div>
            <div className="space-y-3 overflow-y-auto p-5">
              {activeStepsApp.steps.map((item, idx) => (
                <div key={item.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
                  <div className="min-w-0"><h5 className="text-sm font-semibold text-slate-900">{item.title}</h5><div className="mt-0.5 text-xs text-slate-400">Step {idx + 1}</div></div>
                  <select value={item.status} onChange={e => void handleTimelineChange(item.id, e.target.value)} className={smallSelect} aria-label={`Status of ${item.title}`}>
                    <option value="UPCOMING">Upcoming</option>
                    <option value="IN_PROGRESS">In progress</option>
                    <option value="COMPLETED">Completed</option>
                    <option value="WAIVED">Waived</option>
                  </select>
                </div>
              ))}
              {activeStepsApp.steps.length === 0 && <div className="rounded-xl border-2 border-dashed border-slate-200 py-6 text-center text-sm text-slate-500">No steps for this application.</div>}
            </div>
          </div>
        </div>
      )}

      {activeNotifyApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="notify-title">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <h3 id="notify-title" className="flex items-center text-lg font-bold text-slate-900"><Send className="mr-2 h-5 w-5 text-emerald-600" />Message the applicant</h3>
            <p className="mb-5 mt-1 text-sm text-slate-500">Goes to <span className="font-semibold text-slate-800">{activeNotifyApp.user.name || activeNotifyApp.user.email}</span>’s dashboard inbox.</p>
            <textarea value={notifyText} onChange={e => setNotifyText(e.target.value)} placeholder="e.g. Please submit your academic transcript via email..." rows={4} className={`${ui.input} mb-5`} />
            <div className="flex justify-end gap-3">
              <button type="button" onClick={() => { setActiveNotifyApp(null); setNotifyText(""); }} className={ui.btnSecondary}>Cancel</button>
              <button type="button" onClick={() => void submitNotification()} disabled={!notifyText.trim() || loading} className={ui.btnPrimary}>{loading ? "Sending…" : "Send message"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
