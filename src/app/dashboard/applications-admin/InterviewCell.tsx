"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarCheck, CalendarX2, Copy, ExternalLink, Mail, Send } from "lucide-react";
import { cancelInterviewBooking, getInterviewLink, passScreeningAndSendInvite, sendInterviewLink } from "@/app/actions/adminApplications";
import type { PipelineStep } from "@/lib/application-pipeline";
import { formatKST } from "@/lib/formatKST";
import { ui } from "../_components/admin-ui";
import type { AdminApplicationRow } from "./ApplicationsTable";

export type InterviewNote = { text: string; ok: boolean };

// Variants of the shared small button (replacing a class, never stacking two values of one property).
const dangerSmall = ui.btnSmall.replace("border-slate-200", "border-rose-200").replace("text-slate-700", "text-rose-700").replace("hover:bg-slate-50", "hover:bg-rose-50");
const wrappingSmall = ui.btnSmall.replace("whitespace-nowrap", "text-left");

const times = (n: number) => `${n} open interview time${n === 1 ? "" : "s"}`;

/** Asked before a link goes out that the family could not use yet. */
export function noOpenTimesQuestion(programTitle: string): string {
  return `There are no open interview times for ${programTitle}. The family would open the link to "no times open", and nobody is emailed when you add times later.\n\nSend the link anyway? (Choose Cancel to add times under Interviews first.)`;
}

/**
 * Interview column of the admin list: the scheduling link and the booking, with the actions that fit the step.
 * Applied → "Pass screening & send interview link". Passed screening → send / resend / copy the link, or cancel the
 * booked time; without a booking it says how many times the applicant could book. Later steps show the interview that
 * took place. Results go to the list's notice area (`onNotice`), which stays when the row leaves the current tab.
 */
export default function InterviewCell({ app, step, disabled, onChanged, onNotice }: { app: AdminApplicationRow; step: PipelineStep; disabled: boolean; onChanged: (patch: Partial<AdminApplicationRow>) => void; onNotice: (note: InterviewNote) => void }) {
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const slot = app.interview.slot;
  const when = slot ? `${formatKST(slot.startsAt, "EEE MMM d, HH:mm")}–${formatKST(slot.endsAt, "HH:mm")} KST` : null;
  const upcoming = slot ? new Date(slot.startsAt).getTime() > Date.now() : false;
  const off = disabled || busy;
  const who = app.studentName || app.user.name || app.user.email;
  const notify = (text: string, ok: boolean) => onNotice({ text: `${who}: ${text}`, ok });

  async function run<T>(task: () => Promise<T>) {
    setBusy(true); setCopied(false);
    try { return await task(); } finally { setBusy(false); }
  }

  async function copy(url: string) {
    try { await navigator.clipboard.writeText(url); setCopied(true); }
    catch { window.prompt("Copy the interview link:", url); }
  }

  const passScreening = () => run(async () => {
    const open = app.interview.openTimes;
    const question = open > 0
      ? `Move ${who} to Passed screening and email the interview scheduling link?\n\n${times(open)} for ${app.program.title}.`
      : `Move ${who} to Passed screening and email the interview scheduling link?\n\n${noOpenTimesQuestion(app.program.title)}`;
    if (!window.confirm(question)) return;
    let result = await passScreeningAndSendInvite(app.id, app.updatedAt, { allowWithoutTimes: open === 0 });
    // The last open time was taken since the list loaded: ask again.
    if (!result.success && "code" in result && result.code === "noOpenTimes") {
      if (!window.confirm(noOpenTimesQuestion(app.program.title))) return;
      result = await passScreeningAndSendInvite(app.id, app.updatedAt, { allowWithoutTimes: true });
    }
    if (!result.success) { notify(result.error, false); return; }
    notify(result.warning ?? `Moved to Passed screening; link emailed to ${result.recipients.join(", ")}.`, !result.warning);
    onChanged({ status: result.status, stage: result.stage, updatedAt: result.updatedAt, interview: { ...app.interview, inviteUrl: result.url, inviteSentAt: result.emailed ? new Date().toISOString() : app.interview.inviteSentAt } });
  });

  const sendLink = () => run(async () => {
    const open = app.interview.openTimes;
    if (open === 0 && !window.confirm(noOpenTimesQuestion(app.program.title))) return;
    let result = await sendInterviewLink(app.id, { allowWithoutTimes: open === 0 });
    if (!result.success && "code" in result && result.code === "noOpenTimes") {
      if (!window.confirm(noOpenTimesQuestion(app.program.title))) return;
      result = await sendInterviewLink(app.id, { allowWithoutTimes: true });
    }
    if (!result.success) {
      notify(result.error, false);
      if (result.url) onChanged({ interview: { ...app.interview, inviteUrl: result.url } });
      return;
    }
    notify(`Link emailed to ${result.recipients.join(", ")}.`, true);
    onChanged({ interview: { ...app.interview, inviteUrl: result.url, inviteSentAt: new Date().toISOString() } });
  });

  const copyLink = () => run(async () => {
    if (app.interview.inviteUrl) { await copy(app.interview.inviteUrl); return; }
    const result = await getInterviewLink(app.id);
    if (!result.success) { notify(result.error, false); return; }
    await copy(result.url);
    onChanged({ interview: { ...app.interview, inviteUrl: result.url } });
  });

  const cancelBooking = () => run(async () => {
    if (!slot || !window.confirm(`Cancel the interview booked for ${when}? The time becomes free again and the applicant is emailed the link to choose another time.`)) return;
    const result = await cancelInterviewBooking(app.id);
    if (!result.success) { notify(result.error, false); return; }
    notify("Booking cancelled; the applicant was emailed the link to choose another time.", true);
    onChanged({ interview: { ...app.interview, slot: null } });
  });

  const meeting = slot?.meetingLink && <a href={slot.meetingLink} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline">Meeting link<ExternalLink className="h-3 w-3" aria-hidden="true" /></a>;
  // Set by hand before the scheduling links (or in the sheet): no booking behind it.
  const manual = !slot && app.interviewDate ? <p className="text-xs text-slate-600">Interview date (set by hand) · <span className="whitespace-nowrap">{formatKST(app.interviewDate, "MMM d, yyyy")}</span></p> : null;

  let body: React.ReactNode;
  if (step === "APPLIED") {
    body = <button type="button" disabled={off} onClick={() => void passScreening()} className={wrappingSmall}><Send className="h-3.5 w-3.5 shrink-0" />Pass screening &amp; send interview link</button>;
  } else if (step === "SCREENED") {
    body = <>
      {slot ? (
        <p className="flex items-start gap-1.5 text-xs font-semibold text-slate-800"><CalendarCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /><span>Booked · <span className="whitespace-nowrap">{when}</span></span></p>
      ) : <>
        {manual}
        {app.interview.inviteSentAt ? (
          <p className="flex items-start gap-1.5 text-xs text-slate-600"><Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" /><span>Link emailed {formatKST(app.interview.inviteSentAt, "MMM d, HH:mm")} · not booked yet</span></p>
        ) : (
          <p className="text-xs text-amber-700">{app.interview.inviteUrl ? "Link made, not emailed" : "No link sent yet"}</p>
        )}
        {app.interview.openTimes > 0
          ? <p className="mt-0.5 text-[11px] text-slate-400">{times(app.interview.openTimes)} for this program</p>
          : <p className="mt-0.5 text-[11px] font-medium text-rose-700">No open times for this program · <Link href="/dashboard/interviews" prefetch={false} className="underline">Add times</Link></p>}
      </>}
      {meeting}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {!slot && <button type="button" disabled={off} onClick={() => void sendLink()} className={ui.btnSmall}><Send className="h-3.5 w-3.5" />{app.interview.inviteSentAt ? "Resend link" : "Send link"}</button>}
        <button type="button" disabled={off} onClick={() => void copyLink()} className={ui.btnSmall}><Copy className="h-3.5 w-3.5" />{copied ? "Copied" : "Copy link"}</button>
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

  // The width is set here (table cells ignore max-width): long text wraps inside it instead of widening the table.
  return <div className="w-[208px]">{body}</div>;
}
