"use client";

import { startTransition, useActionState, useMemo, useState } from "react";
import { CalendarPlus } from "lucide-react";
import { createInterviewSlots, type SlotFormState } from "@/app/actions/interviews";
import { SLOT_GAPS, SLOT_LENGTHS, buildSlots, kstDateKey, kstTime } from "@/lib/interview-slots";
import { ui } from "../_components/admin-ui";

/** "Date, from, to (Korea time), length, gap" → interview times, with a live preview of what will be created. */
export default function SlotForm({ programs }: { programs: Array<{ id: string; title: string }> }) {
  const [state, action, pending] = useActionState<SlotFormState, FormData>(createInterviewSlots, {});
  const [date, setDate] = useState(() => kstDateKey(new Date(Date.now() + 86400_000)));
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("12:00");
  const [length, setLength] = useState(30);
  const [gap, setGap] = useState(0);
  const preview = useMemo(() => buildSlots({ date, from, to, length, gap }), [date, from, to, length, gap]);

  // Submitted through onSubmit rather than <form action>: React resets a form after an action, which put the length
  // and gap selects back to their first option on screen while the preview kept the old values.
  return <form onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); startTransition(() => action(data)); }} className="mt-4 space-y-4">
    <div className="grid grid-cols-2 gap-3">
      <div className="col-span-2"><label htmlFor="slot-date" className={ui.label}>Date (KST)</label><input id="slot-date" name="date" type="date" required value={date} min={kstDateKey(new Date())} onChange={e => setDate(e.target.value)} className={ui.input} /></div>
      <div><label htmlFor="slot-from" className={ui.label}>From</label><input id="slot-from" name="from" type="time" step={300} required value={from} onChange={e => setFrom(e.target.value)} className={ui.input} /></div>
      <div><label htmlFor="slot-to" className={ui.label}>To</label><input id="slot-to" name="to" type="time" step={300} required value={to} onChange={e => setTo(e.target.value)} className={ui.input} /></div>
      <div><label htmlFor="slot-length" className={ui.label}>Interview length</label><select id="slot-length" name="length" value={length} onChange={e => setLength(Number(e.target.value))} className={`${ui.select} w-full`}>{SLOT_LENGTHS.map(n => <option key={n} value={n}>{n} minutes</option>)}</select></div>
      <div><label htmlFor="slot-gap" className={ui.label}>Gap between</label><select id="slot-gap" name="gap" value={gap} onChange={e => setGap(Number(e.target.value))} className={`${ui.select} w-full`}>{SLOT_GAPS.map(n => <option key={n} value={n}>{n === 0 ? "No gap" : `${n} minutes`}</option>)}</select></div>
      <div className="col-span-2"><label htmlFor="slot-program" className={ui.label}>Program (optional)</label><select id="slot-program" name="programId" defaultValue="" className={`${ui.select} w-full`}><option value="">Any program</option>{programs.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></div>
      <div className="col-span-2"><label htmlFor="slot-link" className={ui.label}>Fixed meeting link (optional)</label><input id="slot-link" name="meetingUrl" type="url" inputMode="url" placeholder="https://… (leave empty for Google Meet)" className={ui.input} /></div>
      <div className="col-span-2"><label htmlFor="slot-note" className={ui.label}>Note for admissions (optional)</label><input id="slot-note" name="note" maxLength={500} placeholder="e.g. interviewer, room" className={ui.input} /></div>
    </div>
    <p className="text-xs text-slate-500" aria-live="polite">
      {"slots" in preview ? `Creates ${preview.slots.length} time${preview.slots.length === 1 ? "" : "s"}: ${preview.slots.slice(0, 8).map(s => kstTime(s.startsAt)).join(", ")}${preview.slots.length > 8 ? ", …" : ""}` : preview.error === "order" ? "The end time must be after the start time." : preview.error === "past" ? "Those times have already passed." : preview.error === "none" ? "No interview fits in that window." : preview.error === "tooMany" ? "More than 48 times; split the window." : "Check the date and times."}
    </p>
    <button type="submit" disabled={pending || !("slots" in preview)} className={`${ui.btnPrimary} w-full`}><CalendarPlus className="h-4 w-4" />{pending ? "Adding…" : "Add times"}</button>
    {state.error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{state.error}</p>}
    {state.ok && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{state.created} time{state.created === 1 ? "" : "s"} added.</p>}
  </form>;
}
