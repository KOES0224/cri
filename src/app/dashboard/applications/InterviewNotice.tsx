import Link from "next/link";
import { CalendarCheck, CalendarClock, CheckCircle2, Video } from "lucide-react";
import type { PipelineStep } from "@/lib/application-pipeline";
import { formatSlotEn } from "@/lib/interview-slots";

/** Serializable interview state for an applicant view (built by applicantInterviewView in src/lib/interviews.ts). */
export type InterviewNoticeData = { chooseUrl: string | null; booked: { startsAt: string; endsAt: string; meetingLink: string | null; changeUrl: string | null; ended: boolean } | null } | null;

/**
 * The interview part of an application as the applicant (or the guardian who applied) sees it. No internal labels:
 * at the interview step a "Choose your interview time" button or the booked time with its meeting link; afterwards,
 * "Interview completed — we will let you know the result." Other steps render nothing here.
 * Usable from server and client components (no hooks).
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
      {booked.changeUrl && <p className="mt-1 pl-6"><Link href={booked.changeUrl} className="font-medium underline">Change or cancel the time</Link> <span className="text-emerald-800/80">(until 6 hours before)</span></p>}
    </div>;
  }
  return <div className={`${box} bg-blue-50 text-blue-950`}>
    <p className="flex items-start gap-2"><CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" aria-hidden="true" />Your application passed the first review. The next step is a short online interview.</p>
    {interview?.chooseUrl
      ? <Link href={interview.chooseUrl} className={`ml-6 mt-2 inline-flex items-center rounded-lg bg-blue-700 font-semibold text-white hover:bg-blue-800 ${compact ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"}`}>Choose your interview time</Link>
      : <p className="mt-1 pl-6 text-blue-900/80">Admissions will email you a link to choose your interview time.</p>}
  </div>;
}
