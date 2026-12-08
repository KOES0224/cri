"use client";

import Link from "next/link";
import { STEP_META, type PipelineStep } from "@/lib/application-pipeline";
import { dateKeyIn, formatDayIn, isKoreaTimeZone, timeIn, zonedParts } from "@/lib/time-zones";
import { ui, tone } from "../_components/admin-ui";
import { SlotActions } from "./SlotActions";
import { ZonedRange, adminTimeText, adminZoneName, differsFromKorea, koreaRange, useAdminInterviewZone } from "./TimeZoneControls";

/**
 * An interview time as the Interviews page lists it. Dates are ISO strings; what depends on the clock (`started`,
 * `offerable`) is decided on the server, so the list renders the same on both sides.
 */
export type BoardRow = {
  id: string;
  startsAt: string;
  endsAt: string;
  started: boolean;
  /** Open and more than 12 hours ahead: it can still be offered (else "Not offered yet" is no use). */
  offerable: boolean;
  programTitle: string | null;
  link: string | null;
  note: string | null;
  booking: { userId: string; name: string; programTitle: string; step: PipelineStep } | null;
  /** An open time: the applicants whose live link offers it. */
  offeredTo: Array<{ name: string; booked: boolean }>;
};

/** Who an open time is offered to, for its tooltip: "<student>, <student> (booked another time)". */
function offeredNames(row: BoardRow): string {
  return row.offeredTo.map(entry => `${entry.name}${entry.booked ? " (booked another time)" : ""}`).join(", ");
}

/** Upcoming times by day of the admin's zone (Korea time until another is chosen), Korea time in grey when it differs. */
export function UpcomingTimes({ rows }: { rows: BoardRow[] }) {
  const { zone } = useAdminInterviewZone();
  const days = new Map<string, { key: string; label: string; rows: BoardRow[] }>();
  for (const row of rows) {
    const start = new Date(row.startsAt);
    const key = dateKeyIn(start, zone);
    if (!days.has(key)) days.set(key, { key, label: `${formatDayIn(start, zone, "en")} ${zonedParts(start, zone).year}`, rows: [] });
    days.get(key)!.rows.push(row);
  }
  // Korea time needs room under the zone's time.
  const timeWidth = isKoreaTimeZone(zone) ? "w-28" : "w-40";
  return <>
    {Array.from(days.values()).map(day => (
      <div key={day.key} className="border-b border-slate-200 last:border-b-0">
        <h3 className="bg-slate-50 px-5 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{day.label}{isKoreaTimeZone(zone) ? "" : ` · ${adminZoneName(zone)}`}</h3>
        <ul className="divide-y divide-slate-100">
          {day.rows.map(row => {
            const start = new Date(row.startsAt), end = new Date(row.endsAt);
            return <li key={row.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-3 text-sm">
              <ZonedRange start={start} end={end} zone={zone} className={`${timeWidth} shrink-0`} />
              <div className="min-w-0 flex-1">
                {row.booking ? (
                  <p><span className={`${ui.badge} ${tone.emerald} mr-2`}>Booked</span><Link href={`/dashboard/users/${row.booking.userId}`} prefetch={false} className="font-semibold text-slate-900 hover:text-blue-700">{row.booking.name}</Link><span className="text-slate-500"> · {row.booking.programTitle}</span>{row.booking.step !== "SCREENED" && <span className={`${ui.badge} ${tone[STEP_META[row.booking.step].tone]} ml-2`}>{STEP_META[row.booking.step].label}</span>}</p>
                ) : (
                  <p><span className={`${ui.badge} ${row.started ? tone.slate : tone.blue} mr-2`}>{row.started ? "Not booked" : "Open"}</span><span className="text-slate-500">{row.programTitle || "Any program"}</span>{!row.started && (row.offeredTo.length > 0
                    ? <span title={offeredNames(row)} className={`${ui.badge} ${tone.amber} ml-2`}>Offered to {row.offeredTo.length}<span className="sr-only">: {offeredNames(row)}</span></span>
                    : row.offerable && <span className="ml-2 text-xs text-slate-400">Not offered yet</span>)}</p>
                )}
                {(row.link || row.note) && <p className="mt-1 truncate text-xs text-slate-500">{row.link && <a href={row.link} target="_blank" rel="noopener noreferrer" className="text-blue-700 hover:underline">{row.link}</a>}{row.link && row.note ? " · " : ""}{row.note}</p>}
              </div>
              {!row.started && <SlotActions slotId={row.id} booked={Boolean(row.booking)} label={adminTimeText(start, end, zone)} offeredTo={row.offeredTo.length} />}
            </li>;
          })}
        </ul>
      </div>
    ))}
  </>;
}

/** Booked interviews of the last two weeks, in the admin's zone with Korea time in grey when it differs. */
export function RecentInterviews({ rows }: { rows: BoardRow[] }) {
  const { zone } = useAdminInterviewZone();
  return <div className={ui.tableWrap}>
    <table className={`${ui.table} min-w-[720px]`}>
      <thead className={ui.thead}><tr><th className={ui.th}>When ({adminZoneName(zone)})</th><th className={ui.th}>Applicant</th><th className={ui.th}>Program</th><th className={ui.th}>Step now</th></tr></thead>
      <tbody className="divide-y divide-slate-100">
        {rows.map(row => {
          const start = new Date(row.startsAt), end = new Date(row.endsAt);
          return <tr key={row.id}>
            <td className={`${ui.td} whitespace-nowrap`}>
              {formatDayIn(start, zone, "en")} · {timeIn(start, zone)}–{timeIn(end, zone)}
              {differsFromKorea(start, end, zone) && <span className="block text-[11px] text-slate-400">{koreaRange(start, end, zone, { day: "always" })}</span>}
            </td>
            <td className={ui.td}>{row.booking ? <Link href={`/dashboard/users/${row.booking.userId}`} prefetch={false} className="font-medium text-slate-900 hover:text-blue-700">{row.booking.name}</Link> : "—"}</td>
            <td className={`${ui.td} max-w-[280px] truncate`}>{row.booking?.programTitle || "—"}</td>
            <td className={`${ui.td} whitespace-nowrap`}>{row.booking ? <span className={`${ui.badge} ${tone[STEP_META[row.booking.step].tone]}`}>{STEP_META[row.booking.step].label}</span> : "—"}</td>
          </tr>;
        })}
      </tbody>
    </table>
  </div>;
}
