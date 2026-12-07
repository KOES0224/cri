"use client";

import { useState } from "react";
import { CalendarCheck, CalendarClock, CalendarX2, Copy, ExternalLink, Mail, Send } from "lucide-react";
import { cancelInterviewBooking } from "@/app/actions/adminApplications";
import type { PipelineStep } from "@/lib/application-pipeline";
import type { CancelEmail } from "@/lib/interviews";
import { formatKST } from "@/lib/formatKST";
import { ui } from "../_components/admin-ui";
import type { AdminApplicationRow } from "./ApplicationsTable";

export type InterviewNote = { text: string; ok: boolean };

// Variants of the shared small button (replacing a class, never stacking two values of one property).
const dangerSmall = ui.btnSmall.replace("border-slate-200", "border-rose-200").replace("text-slate-700", "text-rose-700").replace("hover:bg-slate-50", "hover:bg-rose-50");
const wrappingSmall = ui.btnSmall.replace("whitespace-nowrap", "text-left");

const times = (n: number) => `${n} time${n === 1 ? "" : "s"}`;

/** After admissions cancels a booking: what the applicant was told (src/lib/interviews.ts CancelEmail). */
export const CANCELLED: Record<CancelEmail, string> = {
  chooseAgain: "Booking cancelled; the applicant was emailed to choose another of their offered times.",
  newTimesFollow: "Booking cancelled. None of the applicant's offered times is open any more, so they were told new times will follow: send them with Change offered times.",
  failed: "Booking cancelled, but the email to the applicant did not go out: let them know yourself.",
  none: "Booking cancelled. The application is not at Passed screening, so the applicant was not emailed.",
};

/**
 * Interview column of the admin list: the scheduling link with the times it offers, and the booking, with the actions
 * that fit the step. Every way a link goes out (Pass screening & send interview link on Applied; Send / Resend / Copy
 * link and Change offered times on Passed screening) opens the "Interview times" dialog (`onOfferTimes`), held by the
 * list so it stays open when the row leaves the current tab. A booked row copies its link directly (nothing new is
 * offered) and can cancel the booking. Later steps show the interview that took place. Results go to the list's notice
 * area (`onNotice`).
 */
export default function InterviewCell({ app, step, disabled, onChanged, onNotice, onOfferTimes }: { app: AdminApplicationRow; step: PipelineStep; disabled: boolean; onChanged: (patch: Partial<AdminApplicationRow>) => void; onNotice: (note: InterviewNote) => void; onOfferTimes: () => void }) {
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

  /** A booked applicant's link (where they change or cancel): copied as it is. */
  const copyBookedLink = () => run(async () => {
    const url = app.interview.inviteUrl;
    if (!url) return;
    try { await navigator.clipboard.writeText(url); setCopied(true); }
    catch { window.prompt("Copy the interview link:", url); }
  });

  const cancelBooking = () => run(async () => {
    if (!slot || !window.confirm(`Cancel the interview booked for ${when}? The time becomes free again for anyone else it is offered to, and it is taken off this applicant's offered times. The applicant is emailed to choose another offered time (or told new times will follow when none is open).`)) return;
    const result = await cancelInterviewBooking(app.id);
    if (!result.success) { notify(result.error, false); return; }
    notify(CANCELLED[result.email], result.email !== "failed");
    onChanged({ interview: { ...app.interview, slot: null, offered: result.offered, offeredOpen: result.offeredOpen } });
  });

  const meeting = slot?.meetingLink && <a href={slot.meetingLink} target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline">Meeting link<ExternalLink className="h-3 w-3" aria-hidden="true" /></a>;
  // Set by hand before the scheduling links (or in the sheet): no booking behind it.
  const manual = !slot && app.interviewDate ? <p className="text-xs text-slate-600">Interview date (set by hand) · <span className="whitespace-nowrap">{formatKST(app.interviewDate, "MMM d, yyyy")}</span></p> : null;

  let body: React.ReactNode;
  if (step === "APPLIED") {
    body = <button type="button" disabled={off} onClick={onOfferTimes} className={wrappingSmall}><Send className="h-3.5 w-3.5 shrink-0" />Pass screening &amp; send interview link</button>;
  } else if (step === "SCREENED") {
    const link = app.interview.inviteUrl;
    const { offered, offeredOpen } = app.interview;
    // Nothing the applicant could book is left on the link: new times are needed.
    const exhausted = Boolean(link) && !slot && offeredOpen === 0;
    body = <>
      {slot ? (
        <p className="flex items-start gap-1.5 text-xs font-semibold text-slate-800"><CalendarCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /><span>Booked · <span className="whitespace-nowrap">{when}</span></span></p>
      ) : <>
        {manual}
        {app.interview.inviteSentAt ? (
          <p className="flex items-start gap-1.5 text-xs text-slate-600"><Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" /><span>Link emailed {formatKST(app.interview.inviteSentAt, "MMM d, HH:mm")} · not booked yet</span></p>
        ) : (
          <p className="text-xs text-amber-700">{link ? "Link made, not emailed" : "No link sent yet"}</p>
        )}
        {link && (exhausted
          ? <p className="mt-0.5 text-[11px] font-medium text-rose-700">{offered === 0 ? "No times offered with this link — send times" : "All offered times are taken or passed — send new times"}</p>
          : <p className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500"><CalendarClock className="h-3 w-3 shrink-0" aria-hidden="true" />Offered {times(offered)} · {offeredOpen} still open</p>)}
      </>}
      {meeting}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {!slot && !exhausted && <button type="button" disabled={off} onClick={onOfferTimes} className={ui.btnSmall}><Send className="h-3.5 w-3.5" />{app.interview.inviteSentAt ? "Resend link" : "Send link"}</button>}
        {slot
          ? link && <button type="button" disabled={off} onClick={() => void copyBookedLink()} className={ui.btnSmall}><Copy className="h-3.5 w-3.5" />{copied ? "Copied" : "Copy link"}</button>
          : <button type="button" disabled={off} onClick={onOfferTimes} className={ui.btnSmall}><Copy className="h-3.5 w-3.5" />Copy link</button>}
        {!slot && link && <button type="button" disabled={off} onClick={onOfferTimes} className={exhausted ? ui.btnSmall.replace("border-slate-200", "border-rose-200") : ui.btnSmall}><CalendarClock className="h-3.5 w-3.5" />Change offered times</button>}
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
