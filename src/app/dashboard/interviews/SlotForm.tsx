"use client";

import { startTransition, useActionState, useMemo, useState } from "react";
import { CalendarPlus } from "lucide-react";
import { createInterviewSlots, type SlotFormState } from "@/app/actions/interviews";
import { SLOT_GAPS, SLOT_LENGTHS, buildSlots, windowEnd, type SlotPlanError } from "@/lib/interview-slots";
import { emptyLinkOutcome, type DefaultMeetingState } from "@/lib/interview-meeting";
import { dateKeyIn, isKoreaTimeZone, tomorrowIn, zoneName, zonedToUtc, type LabelAt } from "@/lib/time-zones";
import { ui } from "../_components/admin-ui";
import { ZoneSelect, adminZoneName, clockList, dayOfDateKey, koreaTimesLine, useAdminInterviewZone } from "./TimeZoneControls";

/** What the preview says when the entry makes no times (the server answers the same entry with its own words). */
export function previewProblem(error: SlotPlanError, zoneName: string): string {
  switch (error) {
    case "order": return "The end time must be after the start time (past midnight, at most 12 hours later).";
    case "past": return "Those times have already passed.";
    case "none": return "No interview fits in that window.";
    case "tooMany": return "More than 48 times; split the window.";
    case "nonexistent": return `That time does not exist on that date in ${zoneName}: the clocks go forward that night.`;
    case "zone": return "Choose a time zone.";
    default: return "Check the date and times.";
  }
}

/** "Ends the next day: Thu 21 Jan 04:00 (US Eastern)." for a window past midnight ("19:00" to "04:00"), else null. */
export function nextDayNote(plan: { date: string; from: string; to: string }, zone: string): string | null {
  const ends = windowEnd(plan);
  return ends?.nextDay ? `Ends the next day: ${dayOfDateKey(ends.date)} ${plan.to} (${adminZoneName(zone)}).` : null;
}

/** The instants the zone's name (EST or EDT …) is given for: the times being added, else noon on the chosen day. */
export function previewInstants(preview: ReturnType<typeof buildSlots>, date: string, zone: string, fallback: Date): Date[] {
  if ("slots" in preview) return [preview.slots[0].startsAt, preview.slots[preview.slots.length - 1].endsAt];
  return [zonedToUtc(date, "12:00", zone) ?? fallback];
}

/**
 * "Date, from, to, length, gap" in the chosen time zone (Korea time until another one is picked; kept for this browser
 * tab and shared with the lists on the page) → interview times, with a live preview of what will be created and, for
 * another zone, of the same times in Korea time. The date starts as tomorrow in that zone and follows it until the
 * admin picks one. A "to" earlier than "from" ends the next day (at most 12 hours).
 * `google` and `defaultLink` come from the page (the server knows them): the fixed-link field says what a booking gets
 * when it is left empty (the default interview link, a Google Meet room, or no link), and with a default link set the
 * gap starts at 10 minutes, because every interview is then in the same room and families are told to join early.
 */
export default function SlotForm({ programs, google, defaultLink }: { programs: Array<{ id: string; title: string }>; google: boolean; defaultLink: DefaultMeetingState }) {
  const [state, action, pending] = useActionState<SlotFormState, FormData>(createInterviewSlots, {});
  const { zone, device, setZone } = useAdminInterviewZone();
  const [now] = useState(() => new Date());
  const [typedDate, setTypedDate] = useState<string | null>(null);
  const date = typedDate ?? tomorrowIn(zone, now);
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("12:00");
  const [length, setLength] = useState(30);
  const [gap, setGap] = useState(defaultLink.set ? 10 : 0);
  const emptyLink = emptyLinkOutcome(defaultLink, google);
  const noLinkAtAll = !defaultLink.set && !google;
  const preview = useMemo(() => buildSlots({ date, from, to, length, gap, timeZone: zone }), [date, from, to, length, gap, zone]);
  const labelAt = useMemo<LabelAt>(() => previewInstants(preview, date, zone, now), [preview, date, zone, now]);
  const name = adminZoneName(zone);
  const korea = isKoreaTimeZone(zone);
  const koreaLine = "slots" in preview ? koreaTimesLine(preview.slots.map(slot => slot.startsAt), zone) : null;
  const nextDay = "slots" in preview ? nextDayNote({ date, from, to }, zone) : null;

  // Submitted through onSubmit rather than <form action>: React resets a form after an action, which put the length
  // and gap selects back to their first option on screen while the preview kept the old values.
  return <form onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); startTransition(() => action(data)); }} className="mt-4 space-y-4">
    <div className="grid grid-cols-2 gap-3">
      <div className="col-span-2">
        <label htmlFor="slot-zone" className={ui.label}>Time zone</label>
        <ZoneSelect id="slot-zone" zone={zone} device={device} at={labelAt} onChange={setZone} />
        {!korea && <p className="mt-1 text-xs font-medium text-amber-700">Not Korea time: the date and times below are read as {zoneName(zone, "en")}. This browser tab keeps the choice until it is closed.</p>}
      </div>
      <div className="col-span-2"><label htmlFor="slot-date" className={ui.label}>Date ({name})</label><input id="slot-date" name="date" type="date" required value={date} min={dateKeyIn(new Date(), zone)} onChange={e => setTypedDate(e.target.value)} className={ui.input} /></div>
      <div><label htmlFor="slot-from" className={ui.label}>From</label><input id="slot-from" name="from" type="time" step={300} required value={from} onChange={e => setFrom(e.target.value)} className={ui.input} /></div>
      <div><label htmlFor="slot-to" className={ui.label}>To</label><input id="slot-to" name="to" type="time" step={300} required value={to} onChange={e => setTo(e.target.value)} className={ui.input} /></div>
      <div><label htmlFor="slot-length" className={ui.label}>Interview length</label><select id="slot-length" name="length" value={length} onChange={e => setLength(Number(e.target.value))} className={`${ui.select} w-full`}>{SLOT_LENGTHS.map(n => <option key={n} value={n}>{n} minutes</option>)}</select></div>
      <div><label htmlFor="slot-gap" className={ui.label}>Gap between</label><select id="slot-gap" name="gap" value={gap} onChange={e => setGap(Number(e.target.value))} className={`${ui.select} w-full`}>{SLOT_GAPS.map(n => <option key={n} value={n}>{n === 0 ? "No gap" : `${n} minutes`}</option>)}</select></div>
      <div className="col-span-2"><label htmlFor="slot-program" className={ui.label}>Program (optional)</label><select id="slot-program" name="programId" defaultValue="" className={`${ui.select} w-full`}><option value="">Any program</option>{programs.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></div>
      <div className="col-span-2">
        <label htmlFor="slot-link" className={ui.label}>Fixed meeting link (optional)</label>
        <input id="slot-link" name="meetingUrl" type="url" inputMode="url" placeholder={noLinkAtAll ? "https://… (Zoom or another meeting link)" : `https://… (leave empty for ${emptyLink})`} aria-describedby="slot-link-help" className={ui.input} />
        <p id="slot-link-help" className={`mt-1 text-[11px] ${noLinkAtAll ? "text-amber-700" : "text-slate-400"}`}>{noLinkAtAll ? "Left empty, a booking on these times gets no link. Give a fixed meeting link here, or send one to the applicant yourself." : `Left empty, a booking on these times gets ${emptyLink}.`}</p>
      </div>
      <div className="col-span-2"><label htmlFor="slot-note" className={ui.label}>Note for admissions (optional)</label><input id="slot-note" name="note" maxLength={500} placeholder="e.g. interviewer, room" className={ui.input} /></div>
    </div>
    <div className="text-xs text-slate-500" aria-live="polite">
      <p>{"slots" in preview ? `Creates ${preview.slots.length} time${preview.slots.length === 1 ? "" : "s"}${korea ? "" : ` (${name})`}: ${clockList(preview.slots.map(s => s.startsAt), zone)}` : previewProblem(preview.error, name)}</p>
      {nextDay && <p className="mt-0.5 font-medium text-amber-700">{nextDay}</p>}
      {koreaLine && <p className="mt-0.5 text-slate-600">Korea time: {koreaLine}</p>}
    </div>
    <button type="submit" disabled={pending || !("slots" in preview)} className={`${ui.btnPrimary} w-full`}><CalendarPlus className="h-4 w-4" />{pending ? "Adding…" : "Add times"}</button>
    {state.error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{state.error}</p>}
    {state.ok && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{state.created} time{state.created === 1 ? "" : "s"} added.</p>}
  </form>;
}
