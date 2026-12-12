"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarPlus, Check, Copy, Loader2, Mail, Users, X } from "lucide-react";
import { addInterviewTimes, getInterviewOffer, type InterviewOfferData } from "@/app/actions/adminApplications";
import { MAX_OFFERED_TIMES, SLOT_GAPS, SLOT_LENGTHS, buildSlots } from "@/lib/interview-slots";
import { emptyLinkOutcome, mediumNotice, type MeetingKind } from "@/lib/interview-meeting";
import { KOREA_TIME_ZONE, clocksChangeOver, dateKeyIn, formatDayIn, isKoreaTimeZone, tomorrowIn, zoneName, zoneShort, zonedParts } from "@/lib/time-zones";
import { useDeviceTimeZone } from "@/lib/time-zone-preference";
import { formatKST } from "@/lib/formatKST";
import { ui, tone } from "../_components/admin-ui";
import { nextDayNote, previewInstants, previewProblem } from "../interviews/SlotForm";
import { ZoneSelect, ZonedRange, adminTimeText, adminZoneLabel, adminZoneName, clockList, koreaTimesLine } from "../interviews/TimeZoneControls";

export type OfferAction = "email" | "copy";
/**
 * What the caller's server call reports back. `ok` with a `url` (Copy link): the dialog copies it and shows it; `ok`
 * without one (Email): the dialog closes. Not ok: the error is shown in the dialog, which stays open.
 */
export type OfferResult = { ok: true; url?: string | null; offered?: number } | { ok: false; error: string };

type Time = InterviewOfferData["times"][number];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** The tag on a listed time that will not be on Zoom, so the amber line's "N of the ticked times" can be found. */
const NOT_ZOOM_TAG: Record<Exclude<MeetingKind, "zoom">, string> = { fixed: "Other link", default: "Default link, not Zoom", kept: "Keeps Google Meet", meet: "Google Meet", none: "No link" };
const others = (time: Time) => time.alsoOfferedTo.map(entry => `${entry.name}${entry.booked ? " (booked another time)" : ""}`).join(", ");

/**
 * "Interview times for <student>": admissions ticks the times this applicant may choose from, then emails the
 * scheduling link with them or copies it (for KakaoTalk). One dialog for every way a link goes out: Pass screening &
 * send interview link, Send / Resend / Copy link and Change offered times on Applications, and the sheet's move to
 * Passed screening. Lists the bookable open times for the application's program (and any program) by day, in the
 * time zone chosen at the top, with Korea time in grey when it differs; a time already offered to other applicants
 * says so (the first to book takes it). The zone is this dialog's own: it opens in Korea time every time, so a zone
 * picked for one applicant never reaches another one's email, and one other than Korea's is called out in amber.
 * "Add times" creates pool times in that zone with the interviews page's rules (and, like it, an optional fixed
 * meeting link; the help under the field says what an empty one uses: the default interview link, a Google Meet room
 * or nothing. Only in the last case, when a booking would get no link at all, is it prefilled with the fixed link
 * used last) and ticks them. With a default link set, the gap starts at 10 minutes: every interview is then in the
 * same room and families are told to join a few minutes early. The zone goes to `onSubmit`: an emailed link lists
 * each time in Korea time and, for another zone, in that zone too. A changed link starts from its offered times that
 * are still open; a new one starts with nothing ticked. Nothing is sent without at least one time (the server checks
 * it too).
 * Above the Email button one line says what the email will tell the family about the medium, computed from the
 * ticked times the way the server decides it (src/lib/interview-meeting.ts): "interview on Zoom" only when every
 * ticked time gets a Zoom link, otherwise, in amber, "online interview" with how many times have no Zoom link and
 * why; while some listed times are on Zoom and others are not, each of the others carries a small tag saying what it
 * gets instead. The footer names the inbox replies go to, and a help line says how to bring a family that answered
 * "no time works" back into the flow: add the agreed time, tick only it, email it.
 */
export default function OfferTimesDialog({ applicationId, studentName, movesStep, onSubmit, onSkip, onClose }: {
  applicationId: string;
  /** Shown until the times load (then the server's name). */
  studentName: string;
  /** From an Applied row: sending also moves the application to Passed screening. */
  movesStep: boolean;
  /** Runs "Email N times to the applicant" or "Copy link with N times" with the ticked times and the zone shown. */
  onSubmit: (action: OfferAction, slotIds: string[], timeZone: string) => Promise<OfferResult>;
  /** The sheet only: move to Passed screening without a link. */
  onSkip?: () => Promise<OfferResult>;
  onClose: () => void;
}) {
  const [data, setData] = useState<InterviewOfferData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<OfferAction | "add" | "skip" | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ url: string; offered: number; copied: boolean } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const linkField = useRef<HTMLInputElement>(null);

  // The zone the times are listed, added and emailed in: Korea time each time the dialog opens (nothing remembered).
  const [zone, setZone] = useState(KOREA_TIME_ZONE);
  const device = useDeviceTimeZone();
  const korea = isKoreaTimeZone(zone);

  // "Add times": the same fields and rules as the interviews page, in the chosen zone. The date starts as tomorrow in
  // that zone and follows it until the admin picks one.
  const [addOpen, setAddOpen] = useState(false);
  const [now] = useState(() => new Date());
  const [typedDate, setTypedDate] = useState<string | null>(null);
  const date = typedDate ?? tomorrowIn(zone, now);
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("12:00");
  const [length, setLength] = useState(30);
  const [gap, setGap] = useState(0);
  const [meetingUrl, setMeetingUrl] = useState("");
  const [addNote, setAddNote] = useState<{ text: string; ok: boolean } | null>(null);
  const preview = useMemo(() => buildSlots({ date, from, to, length, gap, timeZone: zone }), [date, from, to, length, gap, zone]);
  const previewKorea = "slots" in preview ? koreaTimesLine(preview.slots.map(slot => slot.startsAt), zone) : null;
  const previewNextDay = "slots" in preview ? nextDayNote({ date, from, to }, zone) : null;
  // The zone names (EST or EDT …) are given for what is on screen: the listed times and, while "Add times" is open,
  // the times being added ("EST/EDT" when the clocks change between them).
  const listed = useMemo(() => (data?.times ?? []).map(time => new Date(time.startsAt)), [data]);
  const adding = useMemo(() => previewInstants(preview, date, zone, now), [preview, date, zone, now]);
  const labelAt = useMemo(() => (addOpen || !listed.length ? [...listed, ...adding] : listed), [addOpen, listed, adding]);
  // When the clocks change between the listed times, each day heading names its own (EST or EDT).
  const listChanges = useMemo(() => listed.length > 1 && clocksChangeOver(zone, listed), [listed, zone]);

  useEffect(() => {
    let live = true;
    void getInterviewOffer(applicationId).then(result => {
      if (!live) return;
      if (!result.success) { setLoadError(result.error); return; }
      setData(result.offer);
      setSelected(new Set(result.offer.offeredIds));
      if (!result.offer.times.length) setAddOpen(true);
      // Without a default link and without Google, a booking only gets a meeting link from its time: start from the
      // fixed link used last.
      if (!result.offer.defaultLink.set && !result.offer.google && result.offer.lastMeetingUrl) setMeetingUrl(result.offer.lastMeetingUrl);
      // One shared room for every interview: leave room between them (the form's own start is no gap).
      if (result.offer.defaultLink.set) setGap(10);
    }).catch(() => { if (live) setLoadError("The interview times could not be loaded."); });
    return () => { live = false; };
  }, [applicationId]);

  // Focus moves into the dialog and back to the button that opened it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    return () => opener?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  useEffect(() => { if (done && !done.copied) linkField.current?.select(); }, [done]);

  const days = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; times: Time[] }>();
    for (const time of data?.times ?? []) {
      const start = new Date(time.startsAt);
      const key = dateKeyIn(start, zone);
      if (!groups.has(key)) groups.set(key, { key, label: `${formatDayIn(start, zone, "en")} ${zonedParts(start, zone).year}`, times: [] });
      groups.get(key)!.times.push(time);
    }
    const list = Array.from(groups.values());
    return listChanges ? list.map(day => ({ ...day, label: `${day.label} · ${zoneShort(zone, day.times.map(time => new Date(time.startsAt)))}` })) : list;
  }, [data, zone, listChanges]);

  // Only times still on the list count (one that was booked meanwhile drops out after a reload).
  const chosen = useMemo(() => (data?.times ?? []).filter(time => selected.has(time.id)).map(time => time.id), [data, selected]);
  const tooMany = chosen.length > MAX_OFFERED_TIMES;
  const name = data?.studentName || studentName;
  // What the email will say about the medium (the server decides the same way when it sends: offerMedium).
  const medium = useMemo(() => (data ? mediumNotice(data.times.filter(time => selected.has(time.id)).map(time => time.meeting), { bookingNotZoom: Boolean(data.booked && !data.booked.zoom), defaultLink: data.defaultLink }) : null), [data, selected]);
  // What a booking on a time added without a fixed link gets: the default interview link, a Google Meet room or nothing.
  // Tags only where they tell times apart: when Zoom is in use for some of the listed times and not for others.
  const someZoom = useMemo(() => (data?.times ?? []).some(time => time.meeting === "zoom"), [data]);
  const emptyLink = data ? emptyLinkOutcome(data.defaultLink, data.google) : "";
  const noLinkAtAll = Boolean(data && !data.defaultLink.set && !data.google);

  const setMany = (ids: string[], on: boolean) => setSelected(previous => {
    const next = new Set(previous);
    for (const id of ids) if (on) next.add(id); else next.delete(id);
    return next;
  });

  async function submit(action: OfferAction) {
    if (!chosen.length || tooMany || busy) return;
    setBusy(action); setError("");
    try {
      const result = await onSubmit(action, chosen, zone);
      if (!result.ok) {
        setError(result.error);
        // The step may have moved and a link been made even though the email failed: show the link as it now is.
        void getInterviewOffer(applicationId).then(fresh => { if (fresh.success) setData(fresh.offer); }).catch(() => {});
        return;
      }
      if (action === "copy" && result.url) {
        let copied = false;
        try { await navigator.clipboard.writeText(result.url); copied = true; } catch {}
        setDone({ url: result.url, offered: result.offered ?? chosen.length, copied });
        return;
      }
      onClose();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function skip() {
    if (!onSkip || busy) return;
    setBusy("skip"); setError("");
    try {
      const result = await onSkip();
      if (!result.ok) { setError(result.error); return; }
      onClose();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function addTimes() {
    if (busy || !("slots" in preview)) return;
    setBusy("add"); setAddNote(null);
    try {
      const added = await addInterviewTimes({ date, from, to, length, gap, meetingUrl, timeZone: zone });
      if (!added.success) { setAddNote({ text: added.error, ok: false }); return; }
      const fresh = await getInterviewOffer(applicationId);
      if (!fresh.success) { setAddNote({ text: fresh.error, ok: false }); return; }
      const listed = new Set(fresh.offer.times.map(time => time.id));
      const ticked = added.ids.filter(id => listed.has(id));
      setData(fresh.offer);
      setSelected(previous => new Set([...Array.from(previous).filter(id => listed.has(id)), ...ticked]));
      const unbookable = added.created - ticked.length;
      setAddNote({ text: `${plural(added.created, "time")} added${ticked.length ? ` and ticked` : ""}.${unbookable ? ` ${unbookable === 1 ? "One starts" : `${unbookable} start`} within 12 hours, so ${unbookable === 1 ? "it" : "they"} cannot be offered.` : ""}`, ok: true });
    } catch {
      setAddNote({ text: "The times could not be added. Please try again.", ok: false });
    } finally {
      setBusy(null);
    }
  }

  async function copyAgain() {
    if (!done) return;
    try { await navigator.clipboard.writeText(done.url); setDone({ ...done, copied: true }); }
    catch { linkField.current?.select(); }
  }

  const link = data?.link;
  const status = !data ? null : data.booked
    ? `Booked: ${adminTimeText(new Date(data.booked.startsAt), new Date(data.booked.endsAt), zone)}. The applicant can still change to another offered time until 6 hours before.`
    : link
      ? `Current link: ${link.emailed ? `emailed ${formatKST(link.sentAt, "MMM d, HH:mm")} KST` : "made, not emailed"} · offers ${plural(link.offered, "time")}, ${data.offeredIds.length} still open. The same link keeps working and will offer only the times you tick now.`
      : "No link yet. Tick the times this applicant may choose from.";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm" role="presentation">
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="offer-times-title" className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl focus:outline-none">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="min-w-0">
            <h3 id="offer-times-title" className="text-lg font-bold text-slate-900">Interview times for {name}</h3>
            <p className="mt-0.5 text-xs text-slate-500">{data ? `${data.programTitle} · ` : ""}{korea ? "Korea time (KST)." : `${adminZoneLabel(zone, labelAt)}, Korea time in grey.`} The applicant can book only the times you tick.</p>
          </div>
          <button type="button" onClick={onClose} disabled={Boolean(busy)} className={ui.iconButton} aria-label="Close"><X className="h-5 w-5" /></button>
        </div>

        {done ? (
          <div className="space-y-4 px-5 py-5">
            <p role="status" className="flex items-start gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900"><Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>{done.copied ? "Link copied." : "Copy the link below."} It offers {plural(done.offered, "time")}; paste it into KakaoTalk or a message. Nothing was emailed.</span></p>
            <div><label htmlFor="offer-link" className={ui.label}>Scheduling link</label><input id="offer-link" ref={linkField} readOnly value={done.url} onFocus={event => event.currentTarget.select()} className={`${ui.input} font-mono text-xs`} /></div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => void copyAgain()} className={ui.btnSecondary}><Copy className="h-4 w-4" />Copy again</button>
              <button type="button" onClick={onClose} className={ui.btnPrimary}>Done</button>
            </div>
          </div>
        ) : <>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {loadError ? <p role="alert" className="m-5 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{loadError}</p> : !data ? (
              <p className="flex items-center justify-center gap-2 p-10 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading interview times…</p>
            ) : <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 pt-4">
                <label htmlFor="offer-zone" className="text-xs font-semibold text-slate-600">Time zone</label>
                <ZoneSelect id="offer-zone" zone={zone} device={device} at={labelAt} onChange={setZone} className="min-w-0 flex-1 sm:max-w-xs" />
              </div>
              {!korea && <p className="mx-5 mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">Not Korea time: the times below are shown and added in {zoneName(zone, "en")}. An emailed link lists each time in Korea time and {zoneName(zone, "en")}. This dialog opens in Korea time again next time.</p>}
              <div className="space-y-1.5 px-5 pt-3 text-xs leading-relaxed text-slate-600">
                <p>{status}</p>
                <p className="text-slate-500">A time can be offered to several applicants: whoever books it first gets it, and it disappears from the others’ choices.</p>
                <p className="text-slate-500">Family replied that no time works? Add the agreed time here (it must start more than 12 hours from now), tick only that time and email it: they confirm with one click and get the link, and a reminder when the interview is more than a day away.</p>
              </div>

              <section className="mx-5 mt-4 rounded-xl border border-slate-200" aria-labelledby="offer-add-title">
                <button type="button" onClick={() => setAddOpen(open => !open)} aria-expanded={addOpen} className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left">
                  <span id="offer-add-title" className="flex items-center gap-2 text-sm font-semibold text-slate-800"><CalendarPlus className="h-4 w-4 text-blue-600" aria-hidden="true" />Add times</span>
                  <span className="text-xs text-slate-500">{addOpen ? "Hide" : "New times for any program"}</span>
                </button>
                {addOpen && (
                  <div className="space-y-3 border-t border-slate-200 px-4 py-3">
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                      <div className="col-span-2 sm:col-span-1"><label htmlFor="offer-date" className={ui.label}>Date ({korea ? "KST" : `${adminZoneName(zone)}, ${zoneShort(zone, adding)}`})</label><input id="offer-date" type="date" value={date} min={dateKeyIn(new Date(), zone)} onChange={event => setTypedDate(event.target.value)} className={ui.input} /></div>
                      <div><label htmlFor="offer-from" className={ui.label}>From</label><input id="offer-from" type="time" step={300} value={from} onChange={event => setFrom(event.target.value)} className={ui.input} /></div>
                      <div><label htmlFor="offer-to" className={ui.label}>To</label><input id="offer-to" type="time" step={300} value={to} onChange={event => setTo(event.target.value)} className={ui.input} /></div>
                      <div><label htmlFor="offer-length" className={ui.label}>Length</label><select id="offer-length" value={length} onChange={event => setLength(Number(event.target.value))} className={`${ui.select} w-full`}>{SLOT_LENGTHS.map(n => <option key={n} value={n}>{n} min</option>)}</select></div>
                      <div><label htmlFor="offer-gap" className={ui.label}>Gap</label><select id="offer-gap" value={gap} onChange={event => setGap(Number(event.target.value))} className={`${ui.select} w-full`}>{SLOT_GAPS.map(n => <option key={n} value={n}>{n === 0 ? "None" : `${n} min`}</option>)}</select></div>
                    </div>
                    <div>
                      <label htmlFor="offer-link-fixed" className={ui.label}>Fixed meeting link (optional)</label>
                      <input id="offer-link-fixed" type="url" inputMode="url" value={meetingUrl} onChange={event => setMeetingUrl(event.target.value)} placeholder={noLinkAtAll ? "https://… (Zoom or another meeting link)" : `https://… (leave empty for ${emptyLink})`} className={ui.input} />
                      <p className={`mt-1 text-[11px] ${noLinkAtAll || data.defaultLink.problem ? "text-amber-700" : "text-slate-400"}`}>
                        {data.defaultLink.problem ? `${data.defaultLink.problem} ` : ""}
                        {noLinkAtAll
                          ? "Left empty, a booking on these times gets no link: no default interview link is set and Google Calendar is not connected. Give a fixed meeting link here, or send one to the applicant yourself."
                          : `Left empty, a booking on these times gets ${emptyLink}${data.defaultLink.set && !data.defaultLink.zoom ? " (not a zoom.us link, so emails say “online interview”)" : ""}. A link typed here is used for these times instead.`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs text-slate-500" aria-live="polite">
                        <p>{"slots" in preview ? `Creates ${plural(preview.slots.length, "time")}${korea ? "" : ` (${adminZoneName(zone)})`}: ${clockList(preview.slots.map(slot => slot.startsAt), zone)}` : previewProblem(preview.error, adminZoneName(zone))}</p>
                        {previewNextDay && <p className="mt-0.5 font-medium text-amber-700">{previewNextDay}</p>}
                        {previewKorea && <p className="mt-0.5 text-slate-600">Korea time: {previewKorea}</p>}
                      </div>
                      <button type="button" onClick={() => void addTimes()} disabled={Boolean(busy) || !("slots" in preview)} className={ui.btnSecondary}>{busy === "add" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <CalendarPlus className="h-4 w-4" aria-hidden="true" />}Add times</button>
                    </div>
                    {addNote && <p role={addNote.ok ? "status" : "alert"} className={`rounded-lg p-2.5 text-xs ${addNote.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{addNote.text}</p>}
                    <p className="text-[11px] text-slate-400">Overlapping times are refused, as on the Interviews page. Times starting within 12 hours cannot be offered.</p>
                  </div>
                )}
              </section>

              {data.times.length === 0 ? (
                <p className="mx-5 my-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">No open interview times for this program yet. Add some above, then tick the ones to offer.</p>
              ) : (
                <div className="mt-4 border-t border-slate-200">
                  <div className="flex items-center justify-between gap-3 px-5 py-2 text-xs">
                    <span className="font-semibold text-slate-700">{chosen.length} of {plural(data.times.length, "open time")} ticked</span>
                    <span className="flex gap-3 font-semibold">
                      <button type="button" onClick={() => setMany(data.times.map(time => time.id), true)} className="text-blue-700 hover:underline">Select all</button>
                      <button type="button" onClick={() => setSelected(new Set())} className="text-slate-500 hover:underline">Clear</button>
                    </span>
                  </div>
                  {days.map(day => {
                    const ids = day.times.map(time => time.id);
                    return <div key={day.key} className="border-t border-slate-100">
                      <div className="flex items-center justify-between gap-3 bg-slate-50 px-5 py-1.5">
                        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{day.label}</h4>
                        <span className="flex gap-3 text-xs font-semibold">
                          <button type="button" onClick={() => setMany(ids, true)} className="text-blue-700 hover:underline" aria-label={`Select all on ${day.label}`}>Select all</button>
                          <button type="button" onClick={() => setMany(ids, false)} className="text-slate-500 hover:underline" aria-label={`Clear ${day.label}`}>Clear</button>
                        </span>
                      </div>
                      <ul className="divide-y divide-slate-100">
                        {day.times.map(time => {
                          const start = new Date(time.startsAt), end = new Date(time.endsAt);
                          const shared = time.alsoOfferedTo.length;
                          return <li key={time.id}>
                            <label className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 hover:bg-slate-50">
                              <input type="checkbox" checked={selected.has(time.id)} onChange={event => setMany([time.id], event.target.checked)} className="h-4 w-4 shrink-0 accent-blue-600" />
                              <ZonedRange start={start} end={end} zone={zone} className={`${korea ? "w-24" : "w-40"} shrink-0 text-sm`} />
                              <span className="min-w-0 flex-1 truncate text-xs text-slate-500">{time.note}</span>
                              {someZoom && time.meeting !== "zoom" && <span className={`${ui.badge} ${tone.slate}`}>{NOT_ZOOM_TAG[time.meeting]}</span>}
                              {shared > 0 && <span title={others(time)} className={`${ui.badge} ${tone.amber} gap-1`}><Users className="h-3 w-3" aria-hidden="true" />Also offered to {shared}<span className="sr-only">: {others(time)}</span></span>}
                            </label>
                          </li>;
                        })}
                      </ul>
                    </div>;
                  })}
                </div>
              )}
            </>}
          </div>

          <div className="border-t border-slate-200 px-5 py-4">
            {error && <p role="alert" className="mb-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
            {tooMany && <p role="alert" className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Offer at most {MAX_OFFERED_TIMES} times with one link ({chosen.length} ticked).</p>}
            {medium && <p role="status" className={`mb-3 rounded-lg px-3 py-2 text-xs font-medium ${medium.zoom ? "bg-slate-50 text-slate-700" : "bg-amber-50 text-amber-900"}`}>{medium.text}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {onSkip && <button type="button" onClick={() => void skip()} disabled={Boolean(busy)} className="mr-auto text-sm font-semibold text-slate-500 hover:text-slate-800 hover:underline disabled:opacity-50">{busy === "skip" ? "Moving…" : "Move without a link"}</button>}
              <button type="button" onClick={onClose} disabled={Boolean(busy)} className={ui.btnSecondary}>Cancel</button>
              <button type="button" onClick={() => void submit("copy")} disabled={Boolean(busy) || !data || !chosen.length || tooMany} className={ui.btnSecondary}>{busy === "copy" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}{chosen.length ? `Copy link with ${plural(chosen.length, "time")}` : "Copy link"}</button>
              <button type="button" onClick={() => void submit("email")} disabled={Boolean(busy) || !data || !chosen.length || tooMany} className={ui.btnPrimary}>{busy === "email" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Mail className="h-4 w-4" aria-hidden="true" />}{chosen.length ? `Email ${plural(chosen.length, "time")} to the applicant` : "Email times to the applicant"}</button>
            </div>
            <p className="mt-2 text-right text-xs text-slate-500">{chosen.length === 0 ? "Tick at least one time. " : ""}{movesStep ? "Emailing or copying also moves the application to Passed screening." : "Nothing changes until you email or copy the link."}</p>
            {!korea && <p className="mt-1 text-right text-xs font-medium text-amber-700">The email gives each time in Korea time and in {zoneName(zone, "en")}.</p>}
            {data && <p className="mt-1 text-right text-xs text-slate-500">Replies to this email go to {data.replyTo}.</p>}
            {data?.mailName.name && <p className="mt-1 text-right text-xs text-slate-500">The interview emails call the student <span className="font-semibold text-slate-800">{data.mailName.name}</span>.</p>}
            {data && !data.mailName.name && <p className="mt-1 text-right text-xs font-medium text-amber-700">{data.mailName.leftOut ? `The name typed in the application (“${data.mailName.leftOut}”) does not have the shape of a name, so the interview emails are worded without a name.` : "The application has no student name, so the interview emails are worded without a name."}</p>}
          </div>
        </>}
      </div>
    </div>
  );
}
