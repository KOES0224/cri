import Link from "next/link";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import AdminLayout from "../_components/AdminLayout";
import { ui, tone } from "../_components/admin-ui";
import { STEP_META } from "@/lib/application-pipeline";
import { completePastInterviews, getInterviewBoard, waitingToBook, type BoardSlot } from "@/lib/interviews";
import { googleCalendarConfigured } from "@/lib/google-calendar";
import { bookable, formatKstDayEn, kstDateKey, kstTime, kstParts } from "@/lib/interview-slots";
import SlotForm from "./SlotForm";
import { SlotActions } from "./SlotActions";

export const dynamic = "force-dynamic";

function groupByDay(slots: BoardSlot[]): Array<{ key: string; label: string; slots: BoardSlot[] }> {
  const groups = new Map<string, { key: string; label: string; slots: BoardSlot[] }>();
  for (const slot of slots) {
    const key = kstDateKey(slot.startsAt);
    if (!groups.has(key)) groups.set(key, { key, label: `${formatKstDayEn(slot.startsAt)} ${kstParts(slot.startsAt).year}`, slots: [] });
    groups.get(key)!.slots.push(slot);
  }
  return Array.from(groups.values());
}

/** Who an open time is offered to, for its tooltip: "<student>, <student> (booked another time)". */
function offeredNames(slot: BoardSlot): string {
  return slot.offeredTo.map(entry => `${entry.name}${entry.booked ? " (booked another time)" : ""}`).join(", ");
}

/** Interview times admissions keeps (and offers per applicant), the bookings on them and the interviews of the last two weeks. */
export default async function InterviewsPage() {
  await requireAdmin();
  await completePastInterviews().catch(error => console.error("[interviews] completion failed:", error instanceof Error ? error.message : error));
  const now = new Date();
  const [board, programs, waiting] = await Promise.all([
    getInterviewBoard(now),
    prisma.program.findMany({ where: { isPublished: true }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
    waitingToBook(),
  ]);
  const days = groupByDay(board.upcoming);
  const open = board.upcoming.filter(slot => !slot.booking).length;
  const booked = board.upcoming.length - open;
  const google = googleCalendarConfigured();

  return <AdminLayout>
    <header className={ui.pageHeader}>
      <div>
        <h1 className={ui.pageTitle}>Interviews</h1>
        <p className={ui.pageLead}>Keep the pool of interview times, see who booked which one and cancel a booking if needed. Each applicant can book only the times you tick for them when you send their link (“Pass screening &amp; send interview link” or “Change offered times” on Applications). All times are Korea time (KST).</p>
      </div>
      <Link href="/dashboard/applications-admin?step=SCREENED" prefetch={false} className={ui.btnSecondary}>Passed screening list</Link>
    </header>

    <div className="grid items-start gap-6 xl:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
      <section className={`${ui.card} p-5`} aria-labelledby="add-times">
        <h2 id="add-times" className={ui.cardTitle}>Add interview times</h2>
        <p className={ui.cardLead}>Times are split into interviews of the chosen length. Times that overlap existing ones are refused. Adding a time offers it to nobody yet.</p>
        <SlotForm programs={programs} />
        <p className="mt-4 rounded-lg bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
          {google ? "Google Calendar is connected: each booking becomes an event with a Google Meet link (or your fixed meeting link) and Google sends the applicant an invitation." : "Google Calendar is not connected, so bookings get no Meet link automatically. Add a fixed meeting link above, or send one to the applicant yourself."}
          {" "}Applicants book at least 12 hours ahead and can change their time until 6 hours before. Bookings made more than a day ahead get a reminder email about 24 hours before; once the time has passed the application moves to Interview done by itself.
        </p>
        {waiting > 0 && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">{waiting} applicant{waiting === 1 ? " is" : "s are"} at Passed screening without a booked time. New times reach nobody by themselves: offer them with Change offered times (or Send link) on the <Link href="/dashboard/applications-admin?step=SCREENED" prefetch={false} className="font-semibold underline">Passed screening list</Link>.</p>}
      </section>

      <section className={`${ui.card} overflow-hidden`} aria-labelledby="upcoming-times">
        <div className={ui.cardHeader}>
          <div><h2 id="upcoming-times" className={ui.cardTitle}>Upcoming times</h2><p className={ui.cardLead}>{open} open · {booked} booked · {waiting} waiting to book</p></div>
        </div>
        {days.length === 0 ? <p className={ui.empty}>No upcoming interview times. Add some on the left.</p> : days.map(day => (
          <div key={day.key} className="border-b border-slate-200 last:border-b-0">
            <h3 className="bg-slate-50 px-5 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{day.label}</h3>
            <ul className="divide-y divide-slate-100">
              {day.slots.map(slot => {
                const started = slot.startsAt.getTime() <= now.getTime();
                const link = slot.meetingUrl || slot.meetLink;
                return <li key={slot.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-3 text-sm">
                  <span className="w-28 shrink-0 whitespace-nowrap font-mono text-slate-800">{kstTime(slot.startsAt)}–{kstTime(slot.endsAt)}</span>
                  <div className="min-w-0 flex-1">
                    {slot.booking ? (
                      <p><span className={`${ui.badge} ${tone.emerald} mr-2`}>Booked</span><Link href={`/dashboard/users/${slot.booking.userId}`} prefetch={false} className="font-semibold text-slate-900 hover:text-blue-700">{slot.booking.studentName || slot.booking.accountEmail}</Link><span className="text-slate-500"> · {slot.booking.programTitle}</span>{slot.booking.step !== "SCREENED" && <span className={`${ui.badge} ${tone[STEP_META[slot.booking.step].tone]} ml-2`}>{STEP_META[slot.booking.step].label}</span>}</p>
                    ) : (
                      <p><span className={`${ui.badge} ${started ? tone.slate : tone.blue} mr-2`}>{started ? "Not booked" : "Open"}</span><span className="text-slate-500">{slot.programTitle || "Any program"}</span>{!started && (slot.offeredTo.length > 0
                        ? <span title={offeredNames(slot)} className={`${ui.badge} ${tone.amber} ml-2`}>Offered to {slot.offeredTo.length}<span className="sr-only">: {offeredNames(slot)}</span></span>
                        : bookable(slot.startsAt, now) && <span className="ml-2 text-xs text-slate-400">Not offered yet</span>)}</p>
                    )}
                    {(link || slot.note) && <p className="mt-1 truncate text-xs text-slate-500">{link && <a href={link} target="_blank" rel="noopener noreferrer" className="text-blue-700 hover:underline">{link}</a>}{link && slot.note ? " · " : ""}{slot.note}</p>}
                  </div>
                  {!started && <SlotActions slotId={slot.id} booked={Boolean(slot.booking)} label={`${day.label} ${kstTime(slot.startsAt)}`} offeredTo={slot.offeredTo.length} />}
                </li>;
              })}
            </ul>
          </div>
        ))}
      </section>
    </div>

    <section className={`${ui.card} mt-6 overflow-hidden`} aria-labelledby="past-interviews">
      <div className={ui.cardHeader}><div><h2 id="past-interviews" className={ui.cardTitle}>Recent interviews</h2><p className={ui.cardLead}>Booked interviews of the last 14 days.</p></div></div>
      {board.past.length === 0 ? <p className={ui.empty}>No interviews in the last two weeks.</p> : (
        <div className={ui.tableWrap}>
          <table className={`${ui.table} min-w-[720px]`}>
            <thead className={ui.thead}><tr><th className={ui.th}>When (KST)</th><th className={ui.th}>Applicant</th><th className={ui.th}>Program</th><th className={ui.th}>Step now</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {board.past.map(slot => <tr key={slot.id}>
                <td className={`${ui.td} whitespace-nowrap`}>{formatKstDayEn(slot.startsAt)} · {kstTime(slot.startsAt)}–{kstTime(slot.endsAt)}</td>
                <td className={ui.td}>{slot.booking ? <Link href={`/dashboard/users/${slot.booking.userId}`} prefetch={false} className="font-medium text-slate-900 hover:text-blue-700">{slot.booking.studentName || slot.booking.accountEmail}</Link> : "—"}</td>
                <td className={`${ui.td} max-w-[280px] truncate`}>{slot.booking?.programTitle || "—"}</td>
                <td className={`${ui.td} whitespace-nowrap`}>{slot.booking ? <span className={`${ui.badge} ${tone[STEP_META[slot.booking.step].tone]}`}>{STEP_META[slot.booking.step].label}</span> : "—"}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  </AdminLayout>;
}
