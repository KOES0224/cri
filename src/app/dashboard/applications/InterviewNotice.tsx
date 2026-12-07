import { CalendarCheck, CalendarClock, CheckCircle2, Video } from "lucide-react";
import type { PipelineStep } from "@/lib/application-pipeline";
import { formatKstDayEn, formatSlotEn, kstParts } from "@/lib/interview-slots";

/** Serializable interview state for an applicant view (built by applicantInterviewView in src/lib/interviews.ts). */
export type InterviewNoticeData = { chooseUrl: string | null; booked: { startsAt: string; endsAt: string; meetingLink: string | null; changeUrl: string | null; ended: boolean } | null; manual: { date: string; over: boolean } | null; waitingForTimes: boolean } | null;

/**
 * The interview part of an application as the applicant (or the guardian who applied) sees it. No internal labels:
 * at the interview step a "Choose your interview time" button (only while one of the times admissions offered can still
 * be booked; otherwise a calm line that new times will follow) or the booked time with its meeting link; afterwards,
 * "Interview completed — we will let you know the result." Other steps render nothing here.
 * Without a link (screened before the scheduling links, or moved by hand) it promises nothing it cannot keep: the date
 * admissions set, if any, and that admissions will be in touch.
 * The links go to /interview/open/<application id>, a route that redirects (plain anchors, not client navigation),
 * so the scheduling token is never in this page. Usable from server and client components (no hooks).
 */
export default function InterviewNotice({ step, interview, compact = false }: { step: PipelineStep; interview: InterviewNoticeData; compact?: boolean }) {
  const box = compact ? "mt-2 rounded-lg p-3 text-xs" : "mt-4 rounded-xl p-4 text-sm";
  const booked = interview?.booked;
  // "ended" is decided on the server when the page is read: the step moves to Interview done a few minutes later.
  if (step === "INTERVIEWED" || (step === "SCREENED" && booked?.ended)) {
    return <p className={`${box} flex items-start gap-2 bg-violet-50 text-violet-900`}><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />Interview completed — we will let you know the result.</p>;
  }
  if (step !== "SCREENED") return null;
  if (booked) {
    return <div className={`${box} bg-emerald-50 text-emerald-950`}>
      <p className="flex items-start gap-2 font-semibold"><CalendarCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />Interview booked: {formatSlotEn(new Date(booked.startsAt), new Date(booked.endsAt))}</p>
      <p className="mt-1 pl-6">{booked.meetingLink ? <a href={booked.meetingLink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-all font-medium text-emerald-800 underline"><Video className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{booked.meetingLink}</a> : "We will email you the meeting link before the interview."}</p>
      {booked.changeUrl && <p className="mt-1 pl-6"><a href={booked.changeUrl} className="font-medium underline">Change or cancel the time</a> <span className="text-emerald-800/80">(until 6 hours before)</span></p>}
    </div>;
  }
  const manual = interview?.manual;
  if (!interview?.chooseUrl && manual) {
    const date = new Date(manual.date);
    const day = `${formatKstDayEn(date)} ${kstParts(date).year}`;
    // Arranged by hand before the scheduling links: the date admissions set, and no promise of a link.
    return <p className={`${box} flex items-start gap-2 bg-blue-50 text-blue-950`}><CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" aria-hidden="true" />{manual.over ? `Interview date: ${day}. We will let you know the next step.` : `Interview date: ${day}. Admissions will send you the details.`}</p>;
  }
  return <div className={`${box} bg-blue-50 text-blue-950`}>
    <p className="flex items-start gap-2"><CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" aria-hidden="true" />Your application passed the first review. The next step is a short online interview.</p>
    {interview?.chooseUrl
      ? <a href={interview.chooseUrl} className={`ml-6 mt-2 inline-flex items-center rounded-lg bg-blue-700 font-semibold text-white hover:bg-blue-800 ${compact ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"}`}>Choose your interview time</a>
      : <p className="mt-1 pl-6 text-blue-900/80">{interview?.waitingForTimes ? "The interview times we offered can no longer be booked. Admissions will email you new times soon." : "Admissions will contact you about the interview."}</p>}
  </div>;
}
