"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarCheck, CalendarPlus, CheckCircle2, Globe2, Video } from "lucide-react";
import { bookInterviewTime, cancelInterviewTime } from "@/app/actions/interviews";
import { getDictionary, type Locale } from "@/i18n/config";
import { APPLICANT_INTERVIEW_ZONE, useTimeZonePreference } from "@/lib/time-zone-preference";
import { isZoomUrl } from "@/lib/interview-meeting";
import { KOREA_TIME_ZONE, choiceFor, clocksChangeOver, dateKeyIn, formatDayIn, formatRangeIn, formatSlotIn, formatTimeIn, sameClockAsKorea, sameTimeZone, zoneChoices, zoneName, zoneShort } from "@/lib/time-zones";

type Slot = { id: string; startsAt: string; endsAt: string };
/** `rebookable`: after cancelling, something could be booked again (another offered time, or this one, 12+ hours ahead). */
type Booking = Slot & { meetingLink: string | null; changeable: boolean; rebookable: boolean };
type Flash = "booked" | "moved" | "cancelled" | null;

/**
 * `inviteRef` names the link (src/lib/interview-link.ts); the token itself stays in the httpOnly cookie, never on the
 * page. `slots` are the times admissions offered with this link that can still be booked (the booked one excluded).
 * Times are shown in the zone the applicant picks above them (the device's zone until they pick one; kept in this
 * browser), grouped by that zone's days, with Korea time under each when the clocks differ. The server renders Korea
 * time and the page switches right after it loads. The zone picked is sent with the booking: the emails then give
 * the time in it too. The zone names (EST or EDT …) are those of the booked time, or of the times listed; when the
 * clocks change between those, each day heading names its own.
 * `zoom`: every time that can be booked here will be held on Zoom (decided on the server; the times' links never
 * reach this page), so the intro may say so. The booked time shows its link, and with a Zoom link the request to
 * join under the student's name, as the confirmation email does.
 */
export default function InterviewPicker({ inviteRef, locale, firstName, course, booking, slots, zoom = false }: { inviteRef: string; locale: Locale; firstName: string; course: string; booking: Booking | null; slots: Slot[]; zoom?: boolean }) {
  const t = getDictionary(locale).interview;
  const router = useRouter();
  const { zone, device, setZone } = useTimeZonePreference(APPLICANT_INTERVIEW_ZONE, "device");
  const [selected, setSelected] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState<"book" | "cancel" | null>(null);
  const [error, setError] = useState("");
  // A key, not the text: what "cancelled" says depends on whether the page then has times to choose from.
  const [flash, setFlash] = useState<Flash>(null);

  // A slot that disappeared after a refresh (taken by someone else) is no longer selected.
  useEffect(() => { if (selected && !slots.some(slot => slot.id === selected)) setSelected(null); }, [slots, selected]);

  // The times listed, and whether the zone's clocks change between them (then each day heading says EST or EDT …).
  const listed = useMemo(() => slots.map(slot => new Date(slot.startsAt)), [slots]);
  const listChanges = useMemo(() => listed.length > 1 && clocksChangeOver(zone, listed), [listed, zone]);

  // Days of the zone shown (the slots come sorted by time).
  const days = useMemo(() => {
    const groups = new Map<string, { label: string; slots: Slot[] }>();
    for (const slot of slots) {
      const start = new Date(slot.startsAt);
      const key = dateKeyIn(start, zone);
      if (!groups.has(key)) groups.set(key, { label: formatDayIn(start, zone, locale), slots: [] });
      groups.get(key)!.slots.push(slot);
    }
    const list = Array.from(groups.entries());
    return listChanges ? list.map(([key, day]) => [key, { ...day, label: `${day.label} · ${zoneShort(zone, day.slots.map(slot => new Date(slot.startsAt)))}` }] as const) : list;
  }, [slots, locale, zone, listChanges]);

  const differs = (slot: Slot) => !sameClockAsKorea(new Date(slot.startsAt), zone) || !sameClockAsKorea(new Date(slot.endsAt), zone);
  /** "오후 8:00–8:30" in the zone shown. */
  const range = (slot: Slot) => formatRangeIn(new Date(slot.startsAt), new Date(slot.endsAt), zone, locale);
  /** "한국 시간 오전 10:00" under a time shown in another zone (with the Korean day when it is another day). */
  const koreaStart = (slot: Slot) => {
    if (!differs(slot)) return null;
    const start = new Date(slot.startsAt);
    const day = dateKeyIn(start, KOREA_TIME_ZONE) !== dateKeyIn(start, zone) ? `${formatDayIn(start, KOREA_TIME_ZONE, locale)} ` : "";
    return t.koreaTimeAt(`${day}${formatTimeIn(start, KOREA_TIME_ZONE, locale)}`);
  };
  /** "2026년 12월 15일 (화) 오후 8:00–8:30 (미국 동부 시간)" */
  const full = (slot: Slot) => `${formatSlotIn(new Date(slot.startsAt), new Date(slot.endsAt), zone, locale, { year: true })} (${zoneName(zone, locale)})`;
  /** The same time in Korea time, when the zone shown is another clock. */
  const koreaFull = (slot: Slot) => (differs(slot) ? formatSlotIn(new Date(slot.startsAt), new Date(slot.endsAt), KOREA_TIME_ZONE, locale, { year: true }) : null);

  // The chosen time, while it is still on the list (a refresh may have taken it away).
  const selectedSlot = selected ? slots.find(slot => slot.id === selected) ?? null : null;

  // The zone picker: the listed zones plus this device's (named as such) and the current choice when the list lacks
  // them; their abbreviations (EST or EDT …) are those of the booked time on its page, else of the times listed.
  const showsBooking = Boolean(booking && !changing);
  const bookingStart = booking?.startsAt, bookingEnd = booking?.endsAt;
  const labelAt = useMemo(() => (showsBooking && bookingStart && bookingEnd ? [new Date(bookingStart), new Date(bookingEnd)] : listed), [showsBooking, bookingStart, bookingEnd, listed]);
  const choices = useMemo(() => (labelAt.length ? zoneChoices(locale, labelAt, [zone, device]) : []), [labelAt, locale, zone, device]);
  const zonePicker = labelAt.length > 0 && (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label htmlFor="interview-zone" className="flex items-center gap-1.5 text-sm font-semibold text-slate-700"><Globe2 className="h-4 w-4 text-blue-700" aria-hidden="true" />{t.zoneLabel}</label>
        <select id="interview-zone" value={choiceFor(choices, zone)} onChange={event => setZone(event.target.value)} className="min-w-0 max-w-full flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 sm:flex-none">
          {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}{device && sameTimeZone(choice.id, device) ? ` · ${t.thisDevice}` : ""}</option>)}
        </select>
      </div>
      <p className="mt-2 text-xs text-slate-500">{t.zoneHint}</p>
    </div>
  );

  async function confirm() {
    if (!selected) { setError(t.selectFirst); return; }
    setBusy("book"); setError(""); setFlash(null);
    try {
      // The zone the times were shown in: the emails add "your time" lines in it.
      const result = await bookInterviewTime(inviteRef, selected, zone);
      if (!result.ok) {
        setError(t.errors[result.code] ?? t.errors.failed);
        // The list changed under the applicant (someone booked that time, or admissions changed the offer): reload it.
        if (result.code === "slotTaken" || result.code === "notOffered") router.refresh();
        return;
      }
      setFlash(result.changed ? "moved" : "booked");
      setChanging(false);
      setSelected(null);
      router.refresh();
    } catch { setError(t.errors.failed); }
    finally { setBusy(null); }
  }

  async function cancel() {
    // Between 12 and 6 hours before, with no other offered time open, nothing can be booked again after cancelling.
    if (!window.confirm(booking?.rebookable === false ? t.cancelConfirmNoTimes : t.cancelConfirm)) return;
    setBusy("cancel"); setError(""); setFlash(null);
    try {
      const result = await cancelInterviewTime(inviteRef);
      if (!result.ok) { setError(t.errors[result.code] ?? t.errors.failed); return; }
      setFlash("cancelled");
      setChanging(false);
      router.refresh();
    } catch { setError(t.errors.failed); }
    finally { setBusy(null); }
  }

  const flashBox = (noTimes = false) => flash && <p role="status" className="mt-5 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-medium text-emerald-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{flash === "booked" ? t.booked : flash === "moved" ? t.moved : noTimes ? t.cancelledNoTimes : t.cancelled}</p>;
  const errorBox = error && <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{error}</p>;

  if (booking && !changing) {
    const korea = koreaFull(booking);
    return <>
      <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-900">{t.bookedTitle}</h1>
      <p className="mt-2 text-slate-600">{t.bookedIntro(course)}</p>
      {flashBox(!booking.rebookable)}
      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        {zonePicker}
        <dl className="mt-6 space-y-4">
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t.when}</dt>
            <dd className="mt-1 flex items-start gap-2 text-lg font-bold text-slate-900"><CalendarCheck className="mt-1 h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />{full(booking)}</dd>
            {korea && <dd className="mt-1 pl-7 text-sm text-slate-600">{t.koreaTime}: {korea}</dd>}
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t.meetingLink}</dt>
            <dd className="mt-1 text-sm">{booking.meetingLink ? <a href={booking.meetingLink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 break-all font-semibold text-blue-700 underline"><Video className="h-4 w-4 shrink-0" aria-hidden="true" />{booking.meetingLink}</a> : <span className="text-slate-600">{t.meetingLinkLater}</span>}</dd>
          </div>
        </dl>
        <div className="mt-6 flex flex-wrap gap-2">
          <a href={`/interview/calendar?v=${encodeURIComponent(inviteRef)}`} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50"><CalendarPlus className="h-4 w-4" aria-hidden="true" />{t.addToCalendar}</a>
          {booking.changeable && <button type="button" onClick={() => { setChanging(true); setFlash(null); setError(""); }} disabled={busy !== null} className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50">{t.change}</button>}
          {booking.changeable && <button type="button" onClick={() => void cancel()} disabled={busy !== null} className="rounded-xl px-4 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">{busy === "cancel" ? t.cancelling : t.cancelBooking}</button>}
        </div>
        <p className="mt-4 text-sm text-slate-500">{booking.changeable ? t.changeUntil : t.tooLateToChange}</p>
        <p className="mt-1 text-sm text-slate-500">{t.tips}{isZoomUrl(booking.meetingLink) ? ` ${t.zoomName}` : ""}</p>
        {errorBox}
      </section>
    </>;
  }

  // None of the offered times can be booked any more (booked by others, too close, or withdrawn): new ones will follow.
  if (!changing && slots.length === 0) {
    return <>
      <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-900">{t.noTimesTitle}</h1>
      {flashBox(true)}
      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <p className="text-slate-700">{t.noTimesBody}</p>
        {errorBox}
      </section>
    </>;
  }

  return <>
    <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-900">{changing ? t.change : t.title}</h1>
    {!changing && <p className="mt-2 text-slate-600">{t.intro(firstName, course, zoom)}</p>}
    {flashBox()}
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      {slots.length === 0 ? <p className="rounded-xl bg-slate-50 p-4 text-sm text-slate-700">{t.noOtherTimes}</p> : <>
        {zonePicker}
        <fieldset className="mt-6 space-y-6">
          <legend className="sr-only">{t.pick}</legend>
          {days.map(([key, day]) => (
            <div key={key}>
              <h2 className="text-sm font-bold text-slate-900">{day.label}</h2>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {day.slots.map(slot => {
                  const on = selected === slot.id;
                  const korea = koreaStart(slot);
                  return <button key={slot.id} type="button" aria-pressed={on} onClick={() => { setSelected(slot.id); setError(""); }} className={`rounded-xl border px-4 py-3 text-left transition-colors ${on ? "border-blue-600 bg-blue-50 ring-2 ring-blue-200" : "border-slate-200 bg-white hover:border-blue-300"}`}>
                    <span className="block font-semibold tabular-nums text-slate-900">{range(slot)}</span>
                    {korea && <span className="mt-0.5 block text-xs text-slate-500">{korea}</span>}
                  </button>;
                })}
              </div>
            </div>
          ))}
        </fieldset>
      </>}
      {errorBox}
      <div className="mt-6 flex flex-wrap gap-2">
        {slots.length > 0 && <button type="button" onClick={() => void confirm()} disabled={busy !== null || !selected} className="rounded-xl bg-blue-700 px-5 py-3 text-base font-bold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50">{busy === "book" ? t.confirming : t.confirm}</button>}
        {changing && <button type="button" onClick={() => { setChanging(false); setSelected(null); setError(""); }} className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50">{t.keep}</button>}
      </div>
      {selectedSlot && <p className="mt-3 text-sm text-slate-600">{full(selectedSlot)}{koreaFull(selectedSlot) && <span className="block text-slate-500">{t.koreaTime}: {koreaFull(selectedSlot)}</span>}</p>}
    </section>
  </>;
}
