import Link from "next/link";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import AdminLayout from "../_components/AdminLayout";
import { ui } from "../_components/admin-ui";
import { applicationsWaitingForTimes, completePastInterviews, getInterviewBoard, waitingReason, waitingToBook, type BoardSlot, type WaitingForTimes } from "@/lib/interviews";
import { NEED_TIMES_PATH } from "@/lib/interview-mail";
import { googleCalendarConfigured } from "@/lib/google-calendar";
import { bookable } from "@/lib/interview-slots";
import { defaultMeeting, defaultMeetingState, effectiveMeetingLink, meetingStatusLine } from "@/lib/interview-meeting";
import SlotForm from "./SlotForm";
import { RecentInterviews, UpcomingTimes, type BoardRow } from "./BoardTimes";

export const dynamic = "force-dynamic";

/**
 * A board time for the client lists, which show it in the admin's time zone. `link`: the time's own fixed link, else
 * the one stored for its booking, else the default interview link (what a booking on an open time would get).
 */
function boardRow(slot: BoardSlot, now: Date, fallback: string | null): BoardRow {
  return {
    id: slot.id,
    startsAt: slot.startsAt.toISOString(),
    endsAt: slot.endsAt.toISOString(),
    started: slot.startsAt.getTime() <= now.getTime(),
    offerable: !slot.booking && bookable(slot.startsAt, now),
    programTitle: slot.programTitle,
    link: effectiveMeetingLink(slot, fallback),
    note: slot.note,
    booking: slot.booking ? { userId: slot.booking.userId, name: slot.booking.studentName || slot.booking.accountEmail, programTitle: slot.booking.programTitle, step: slot.booking.step } : null,
    offeredTo: slot.offeredTo.map(entry => ({ name: entry.name, booked: entry.booked })),
  };
}

const NEED_LIST_MAX = 12;

/**
 * Interview times admissions keeps (and offers per applicant), the bookings on them and the interviews of the last two
 * weeks. Applicants at Passed screening with nothing to book are named, so new times go to them.
 * One status line says where interviews take place: whether the default interview link (INTERVIEW_MEETING_URL) is
 * set and is a Zoom link, what a booking gets without it, or why its value is ignored. The link itself is shown only
 * on the times (to admins), never in that line.
 */
export default async function InterviewsPage() {
  await requireAdmin();
  await completePastInterviews().catch(error => console.error("[interviews] completion failed:", error instanceof Error ? error.message : error));
  const now = new Date();
  const [board, programs, waiting, needTimes] = await Promise.all([
    getInterviewBoard(now),
    prisma.program.findMany({ where: { isPublished: true }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
    waitingToBook(),
    applicationsWaitingForTimes({}, now).catch(error => { console.error("[interviews] waiting-for-times check failed:", error instanceof Error ? error.message : error); return [] as WaitingForTimes[]; }),
  ]);
  const open = board.upcoming.filter(slot => !slot.booking).length;
  const booked = board.upcoming.length - open;
  const google = googleCalendarConfigured();
  const meeting = defaultMeeting();
  const defaultLink = defaultMeetingState(meeting);
  const linkTrouble = Boolean(defaultLink.problem) || (!defaultLink.set && !google);

  return <AdminLayout>
    <header className={ui.pageHeader}>
      <div>
        <h1 className={ui.pageTitle}>Interviews</h1>
        <p className={ui.pageLead}>Keep the pool of interview times, see who booked which one and cancel a booking if needed. Each applicant can book only the times you tick for them when you send their link (“Pass screening &amp; send interview link” or “Change offered times” on Applications). Times are entered and listed in the time zone chosen under Add interview times (Korea time until you pick another; kept only until this browser tab is closed), with Korea time in grey when it differs.</p>
      </div>
      <Link href="/dashboard/applications-admin?step=SCREENED" prefetch={false} className={ui.btnSecondary}>Passed screening list</Link>
    </header>

    <div className="grid items-start gap-6 xl:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
      <section className={`${ui.card} p-5`} aria-labelledby="add-times">
        <h2 id="add-times" className={ui.cardTitle}>Add interview times</h2>
        <p className={ui.cardLead}>Times are split into interviews of the chosen length. Times that overlap existing ones are refused. Adding a time offers it to nobody yet.</p>
        <SlotForm programs={programs} google={google} defaultLink={defaultLink} />
        <p role="status" className={`mt-4 rounded-lg p-3 text-xs font-semibold leading-relaxed ${linkTrouble ? "bg-amber-50 text-amber-900" : "bg-slate-50 text-slate-700"}`}>{meetingStatusLine(defaultLink, google)}</p>
        {defaultLink.set && <p className="mt-2 rounded-lg bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">{defaultLink.zoom ? "One shared room: turn on Zoom’s Waiting Room and use a room that does not expire." : "One shared room: turn on its waiting room (lobby) and use a link that does not expire."} Every applicant gets this same link, so the gap between interviews starts at 10 minutes.</p>}
        <p className="mt-2 rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
          {google
            ? "Google Calendar is connected: each booking becomes an event on the admissions calendar with its meeting link. Google emails the family nothing; the site’s confirmation email carries the link and a calendar file."
            : defaultLink.set
              ? "Google Calendar is not connected: bookings are not added to a calendar. The site’s confirmation email carries the link and a calendar file."
              : "Google Calendar is not connected, so bookings get no link automatically. Add a fixed meeting link above, or send one to the applicant yourself."}
          {" "}Applicants book at least 12 hours ahead and can change their time until 6 hours before. Bookings made more than a day ahead get a reminder email about 24 hours before; once the time has passed the application moves to Interview done by itself.
        </p>
        {needTimes.length > 0 && <div role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
          <p className="font-semibold">{needTimes.length === 1 ? "1 applicant has" : `${needTimes.length} applicants have`} nothing to book</p>
          <ul className="mt-1.5 space-y-1">
            {needTimes.slice(0, NEED_LIST_MAX).map(item => <li key={item.applicationId}><Link href={`/dashboard/users/${item.userId}`} prefetch={false} className="font-semibold underline">{item.name}</Link> · {item.programTitle} · {waitingReason(item)}</li>)}
          </ul>
          {needTimes.length > NEED_LIST_MAX && <p className="mt-1">and {needTimes.length - NEED_LIST_MAX} more</p>}
          <p className="mt-1.5">Their page says new times will follow, and times added here reach nobody by themselves: send them with Change offered times (or Send link) on <Link href={NEED_TIMES_PATH} prefetch={false} className="font-semibold underline">Applications, showing only these</Link>.</p>
        </div>}
      </section>

      <section className={`${ui.card} overflow-hidden`} aria-labelledby="upcoming-times">
        <div className={ui.cardHeader}>
          <div><h2 id="upcoming-times" className={ui.cardTitle}>Upcoming times</h2><p className={ui.cardLead}>{open} open · {booked} booked · {waiting} waiting to book{needTimes.length > 0 && <span className="font-semibold text-amber-800"> · {needTimes.length} with nothing to book</span>}</p></div>
        </div>
        {board.upcoming.length === 0 ? <p className={ui.empty}>No upcoming interview times. Add some on the left.</p> : <UpcomingTimes rows={board.upcoming.map(slot => boardRow(slot, now, meeting.url))} />}
      </section>
    </div>

    <section className={`${ui.card} mt-6 overflow-hidden`} aria-labelledby="past-interviews">
      <div className={ui.cardHeader}><div><h2 id="past-interviews" className={ui.cardTitle}>Recent interviews</h2><p className={ui.cardLead}>Booked interviews of the last 14 days.</p></div></div>
      {board.past.length === 0 ? <p className={ui.empty}>No interviews in the last two weeks.</p> : <RecentInterviews rows={board.past.map(slot => boardRow(slot, now, meeting.url))} />}
    </section>
  </AdminLayout>;
}
