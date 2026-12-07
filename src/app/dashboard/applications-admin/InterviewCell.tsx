"use client";

import { useState } from "react";
import { CalendarCheck, CalendarX2, Copy, Mail, Send } from "lucide-react";
import { cancelInterviewBooking, getInterviewLink, passScreeningAndSendInvite, sendInterviewLink } from "@/app/actions/adminApplications";
import type { PipelineStep } from "@/lib/application-pipeline";
import { formatKST } from "@/lib/formatKST";
import { ui } from "../_components/admin-ui";
import type { AdminApplicationRow } from "./ApplicationsTable";

type Note = { text: string; ok: boolean } | null;

// Variants of the shared small button (replacing a class, never stacking two values of one property).
const dangerSmall = ui.btnSmall.replace("border-slate-200", "border-rose-200").replace("text-slate-700", "text-rose-700").replace("hover:bg-slate-50", "hover:bg-rose-50");
const wrappingSmall = ui.btnSmall.replace("whitespace-nowrap", "text-left");

/**
 * Interview column of the admin list: the scheduling link and the booking, with the actions that fit the step.
 * Applied → "Pass screening & send interview link". Passed screening → send / resend / copy the link, or cancel the
 * booked time. Later steps show the interview that took place.
 */
export default function InterviewCell({ app, step, disabled, onChanged }: { app: AdminApplicationRow; step: PipelineStep; disabled: boolean; onChanged: (patch: Partial<AdminApplicationRow>) => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const slot = app.interview.slot;
  const when = slot ? `${formatKST(slot.startsAt, "EEE MMM d, HH:mm")}–${formatKST(slot.endsAt, "HH:mm")} KST` : null;
  const upcoming = slot ? new Date(slot.startsAt).getTime() > Date.now() : false;
  const off = disabled || busy;

  async function run<T>(task: () => Promise<T>) {
    setBusy(true); setNote(null);
    try { return await task(); } finally { setBusy(false); }
  }

  async function copy(url: string) {
    try { await navigator.clipboard.writeText(url); setNote({ text: "Link copied. Paste it into KakaoTalk or a message.", ok: true }); }
    catch { window.prompt("Copy the interview link:", url); }
  }

  const passScreening = () => run(async () => {
    if (!window.confirm(`Move ${app.studentName || app.user.name || "this applicant"} to Passed screening and email the interview scheduling link?`)) return;
    const result = await passScreeningAndSendInvite(app.id, app.updatedAt);
    if (!result.success) { setNote({ text: result.error, ok: false }); return; }
    setNote(result.warning ? { text: result.warning, ok: false } : { text: `Link emailed to ${result.recipients.join(", ")}.`, ok: true });
    onChanged({ status: result.status, stage: result.stage, updatedAt: result.updatedAt, interview: { ...app.interview, inviteUrl: result.url, inviteSentAt: result.emailed ? new Date().toISOString() : app.interview.inviteSentAt } });
  });

  const sendLink = () => run(async () => {
    const result = await sendInterviewLink(app.id);
    if (!result.success) { setNote({ text: result.error, ok: false }); return; }
    setNote({ text: `Link emailed to ${result.recipients.join(", ")}.`, ok: true });
    onChanged({ interview: { ...app.interview, inviteUrl: result.url, inviteSentAt: new Date().toISOString() } });
  });

  const copyLink = () => run(async () => {
    if (app.interview.inviteUrl) { await copy(app.interview.inviteUrl); return; }
    const result = await getInterviewLink(app.id);
    if (!result.success) { setNote({ text: result.error, ok: false }); return; }
    await copy(result.url);
    onChanged({ interview: { ...app.interview, inviteUrl: result.url } });
  });

  const cancelBooking = () => run(async () => {
    if (!slot || !window.confirm(`Cancel the interview booked for ${when}? The time becomes free again and the applicant is emailed the link to choose another time.`)) return;
    const result = await cancelInterviewBooking(app.id);
    if (!result.success) { setNote({ text: result.error, ok: false }); return; }
    setNote({ text: "Booking cancelled; the applicant was emailed.", ok: true });
    onChanged({ interview: { ...app.interview, slot: null } });
  });

  let body: React.ReactNode;
  if (step === "APPLIED") {
    body = <button type="button" disabled={off} onClick={() => void passScreening()} className={wrappingSmall}><Send className="h-3.5 w-3.5 shrink-0" />Pass screening &amp; send interview link</button>;
  } else if (step === "SCREENED") {
    body = <>
      {slot ? (
        <p className="flex items-start gap-1.5 text-xs font-semibold text-slate-800"><CalendarCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /><span>Booked · <span className="whitespace-nowrap">{when}</span></span></p>
      ) : app.interview.inviteSentAt ? (
        <p className="flex items-center gap-1.5 text-xs text-slate-600"><Mail className="h-3.5 w-3.5 shrink-0 text-blue-600" />Link sent {formatKST(app.interview.inviteSentAt, "MMM d, HH:mm")} · not booked yet</p>
      ) : (
        <p className="text-xs text-amber-700">{app.interview.inviteUrl ? "Link made (copied, not emailed)" : "No link sent yet"}</p>
      )}
      {slot?.meetingLink && <a href={slot.meetingLink} target="_blank" rel="noopener noreferrer" className="mt-0.5 block truncate text-xs text-blue-700 hover:underline">{slot.meetingLink}</a>}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {!slot && <button type="button" disabled={off} onClick={() => void sendLink()} className={ui.btnSmall}><Send className="h-3.5 w-3.5" />{app.interview.inviteSentAt ? "Resend link" : "Send link"}</button>}
        <button type="button" disabled={off} onClick={() => void copyLink()} className={ui.btnSmall}><Copy className="h-3.5 w-3.5" />Copy link</button>
        {slot && upcoming && <button type="button" disabled={off} onClick={() => void cancelBooking()} className={dangerSmall}><CalendarX2 className="h-3.5 w-3.5" />Cancel booking</button>}
      </div>
    </>;
  } else {
    body = slot
      ? <p className="text-xs text-slate-600">{step === "NOT_ACCEPTED" || upcoming ? "Booked" : "Interviewed"} · <span className="whitespace-nowrap">{when}</span></p>
      : app.interviewDate && step !== "NOT_ACCEPTED"
        ? <p className="text-xs text-slate-600">Interview date · {formatKST(app.interviewDate, "MMM d, yyyy")}</p>
        : <span className="text-xs text-slate-300">—</span>;
  }

  return <div>
    {body}
    {note && <p role="status" className={`mt-1.5 max-w-[260px] whitespace-normal text-xs ${note.ok ? "text-emerald-700" : "text-rose-700"}`}>{note.text}</p>}
  </div>;
}
