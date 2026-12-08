"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarCheck, CalendarPlus, CheckCircle2, Video } from "lucide-react";
import { bookInterviewTime, cancelInterviewTime } from "@/app/actions/interviews";
import { getDictionary, type Locale } from "@/i18n/config";
import { formatKstDayEn, formatKstDayKo, formatKstRangeKo, formatSlotEn, formatSlotKo, kstDateKey, kstTime } from "@/lib/interview-slots";

type Slot = { id: string; startsAt: string; endsAt: string };
/** `rebookable`: after cancelling, something could be booked again (another offered time, or this one, 12+ hours ahead). */
type Booking = Slot & { meetingLink: string | null; changeable: boolean; rebookable: boolean };
type Flash = "booked" | "moved" | "cancelled" | null;

/** The visitor's own clock for a time, when it differs from Korea time ("Tue, Dec 15, 8:00 PM–8:30 PM"). */
function localRange(start: Date, end: Date, zone: string | null, locale: Locale): string | null {
  if (!zone) return null;
  try {
    const tag = locale === "ko" ? "ko-KR" : "en-US";
    const parts = (timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(start);
    if (parts(zone) === parts("Asia/Seoul")) return null;
    const day = new Intl.DateTimeFormat(tag, { timeZone: zone, weekday: "short", month: "short", day: "numeric" }).format(start);
    const time = (at: Date) => new Intl.DateTimeFormat(tag, { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(at);
    return `${day} ${time(start)}–${time(end)}`;
  } catch { return null; }
}

/**
 * `inviteRef` names the link (src/lib/interview-link.ts); the token itself stays in the httpOnly cookie, never on the
 * page. `slots` are the times admissions offered with this link that can still be booked (the booked one excluded).
 */
export default function InterviewPicker({ inviteRef, locale, firstName, programTitle, booking, slots }: { inviteRef: string; locale: Locale; firstName: string; programTitle: string; booking: Booking | null; slots: Slot[] }) {
  const t = getDictionary(locale).interview;
  const router = useRouter();
  const [zone, setZone] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState<"book" | "cancel" | null>(null);
  const [error, setError] = useState("");
  // A key, not the text: what "cancelled" says depends on whether the page then has times to choose from.
  const [flash, setFlash] = useState<Flash>(null);

  useEffect(() => {
    try {
      const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (own && own !== "Asia/Seoul") setZone(own);
    } catch {}
  }, []);
  // A slot that disappeared after a refresh (taken by someone else) is no longer selected.
  useEffect(() => { if (selected && !slots.some(slot => slot.id === selected)) setSelected(null); }, [slots, selected]);

  const days = useMemo(() => {
    const groups = new Map<string, { label: string; slots: Slot[] }>();
    for (const slot of slots) {
      const start = new Date(slot.startsAt);
      const key = kstDateKey(start);
      if (!groups.has(key)) groups.set(key, { label: locale === "ko" ? formatKstDayKo(start) : formatKstDayEn(start), slots: [] });
      groups.get(key)!.slots.push(slot);
    }
    return Array.from(groups.entries());
  }, [slots, locale]);

  const range = (slot: Slot) => {
    const start = new Date(slot.startsAt), end = new Date(slot.endsAt);
    return locale === "ko" ? formatKstRangeKo(start, end) : `${kstTime(start)}–${kstTime(end)}`;
  };
  const full = (slot: Slot) => {
    const start = new Date(slot.startsAt), end = new Date(slot.endsAt);
    return locale === "ko" ? `${formatSlotKo(start, end)} (한국 시간)` : formatSlotEn(start, end);
  };

  async function confirm() {
    if (!selected) { setError(t.selectFirst); return; }
    setBusy("book"); setError(""); setFlash(null);
    try {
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
    const start = new Date(booking.startsAt), end = new Date(booking.endsAt);
    const local = localRange(start, end, zone, locale);
    return <>
      <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-900">{t.bookedTitle}</h1>
      <p className="mt-2 text-slate-600">{t.bookedIntro(programTitle)}</p>
      {flashBox(!booking.rebookable)}
      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <dl className="space-y-4">
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t.when}</dt>
            <dd className="mt-1 flex items-start gap-2 text-lg font-bold text-slate-900"><CalendarCheck className="mt-1 h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />{full(booking)}</dd>
            {local && <dd className="mt-1 pl-7 text-sm text-slate-600">{t.yourTime(zone!)}: {local}</dd>}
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
        <p className="mt-1 text-sm text-slate-500">{t.tips}</p>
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
    {!changing && <p className="mt-2 text-slate-600">{t.intro(firstName, programTitle)}</p>}
    {flashBox()}
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <p className="text-sm text-slate-600">{t.timesInKorea}{zone && <span className="block text-slate-500">{t.localNote(zone)}</span>}</p>
      {slots.length === 0 ? <p className="mt-6 rounded-xl bg-slate-50 p-4 text-sm text-slate-700">{t.noOtherTimes}</p> : (
        <fieldset className="mt-6 space-y-6">
          <legend className="sr-only">{t.pick}</legend>
          {days.map(([key, day]) => (
            <div key={key}>
              <h2 className="text-sm font-bold text-slate-900">{day.label}</h2>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {day.slots.map(slot => {
                  const on = selected === slot.id;
                  const local = localRange(new Date(slot.startsAt), new Date(slot.endsAt), zone, locale);
                  return <button key={slot.id} type="button" aria-pressed={on} onClick={() => { setSelected(slot.id); setError(""); }} className={`rounded-xl border px-4 py-3 text-left transition-colors ${on ? "border-blue-600 bg-blue-50 ring-2 ring-blue-200" : "border-slate-200 bg-white hover:border-blue-300"}`}>
                    <span className="block font-semibold tabular-nums text-slate-900">{range(slot)}</span>
                    {local && <span className="mt-0.5 block text-xs text-slate-500">{local}</span>}
                  </button>;
                })}
              </div>
            </div>
          ))}
        </fieldset>
      )}
      {errorBox}
      <div className="mt-6 flex flex-wrap gap-2">
        {slots.length > 0 && <button type="button" onClick={() => void confirm()} disabled={busy !== null || !selected} className="rounded-xl bg-blue-700 px-5 py-3 text-base font-bold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50">{busy === "book" ? t.confirming : t.confirm}</button>}
        {changing && <button type="button" onClick={() => { setChanging(false); setSelected(null); setError(""); }} className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-base font-semibold text-slate-800 hover:bg-slate-50">{t.keep}</button>}
      </div>
      {selected && <p className="mt-3 text-sm text-slate-600">{full(slots.find(slot => slot.id === selected) ?? slots[0])}</p>}
    </section>
  </>;
}
