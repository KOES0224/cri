"use client";

import { ADMIN_INTERVIEW_ZONE_KEY, useTimeZonePreference } from "@/lib/time-zone-preference";
import { KOREA_TIME_ZONE, choiceFor, dateKeyIn, formatDayIn, isKoreaTimeZone, sameClockAsKorea, timeIn, zoneChoices, zoneLabel, zoneTag } from "@/lib/time-zones";
import { ui } from "../_components/admin-ui";

/*
 * Admissions' time zone on the Interviews page and in the "Interview times" dialog: one choice per browser
 * (localStorage "cri-admin-interview-tz", Korea time until chosen). Times are typed and listed in it; Korea time is
 * added in grey wherever the clocks differ. Stored times are instants, so the choice changes nothing on the server.
 */

/** The admin's chosen zone, shared by every component on the page (Korea time on the server and during hydration). */
export function useAdminInterviewZone() {
  return useTimeZonePreference(ADMIN_INTERVIEW_ZONE_KEY, "korea");
}

/** For labels like "Date (…)": "KST" for Korea time, else the zone's English name ("US Eastern"). */
export function adminZoneName(zone: string): string {
  return isKoreaTimeZone(zone) ? "KST" : zoneTag(zone, "en");
}

/**
 * "Wed 16 Dec 10:00–10:30 KST": Korea time of a range, with the Korean day when it is not the zone's day (or always,
 * for lists that give the day on each line).
 */
export function koreaRange(start: Date, end: Date, zone: string, options: { day?: "always" | "whenDifferent" } = {}): string {
  const showDay = options.day === "always" || dateKeyIn(start, KOREA_TIME_ZONE) !== dateKeyIn(start, zone);
  return `${showDay ? `${formatDayIn(start, KOREA_TIME_ZONE, "en")} ` : ""}${timeIn(start, KOREA_TIME_ZONE)}–${timeIn(end, KOREA_TIME_ZONE)} KST`;
}

/** True when the zone's clock differs from Korea's at the start or end of a range (then Korea time is added). */
export function differsFromKorea(start: Date, end: Date, zone: string): boolean {
  return !sameClockAsKorea(start, zone) || !sameClockAsKorea(end, zone);
}

/** A time for confirm messages and status lines: "Tue 15 Dec 20:00–20:30 US Eastern (Wed 16 Dec 10:00–10:30 KST)". */
export function adminTimeText(start: Date, end: Date, zone: string): string {
  const own = `${formatDayIn(start, zone, "en")} ${timeIn(start, zone)}–${timeIn(end, zone)}`;
  if (!differsFromKorea(start, end, zone)) return `${own} ${isKoreaTimeZone(zone) ? "KST" : zoneTag(zone, "en")}`;
  return `${own} ${zoneTag(zone, "en")} (${koreaRange(start, end, zone)})`;
}

/**
 * Korea time of new times for the "Creates N times" preview, the Korean day before the first and wherever it
 * changes: "Wed 16 Dec 10:00, 10:30, Thu 17 Dec 00:00". Null when the zone's clock is Korea's.
 */
export function koreaTimesLine(starts: Date[], zone: string, max = 8): string | null {
  if (starts.every((start) => sameClockAsKorea(start, zone))) return null;
  let day = "";
  const parts = starts.slice(0, max).map((start) => {
    const key = dateKeyIn(start, KOREA_TIME_ZONE);
    const label = key !== day ? `${formatDayIn(start, KOREA_TIME_ZONE, "en")} ` : "";
    day = key;
    return `${label}${timeIn(start, KOREA_TIME_ZONE)}`;
  });
  return `${parts.join(", ")}${starts.length > max ? ", …" : ""}`;
}

/**
 * The zone picker: the listed zones, plus this computer's and the current choice when the list lacks them. Its form
 * field is "timeZone". `className` sets the width (full width by default).
 */
export function ZoneSelect({ id, zone, device, at, onChange, className = "w-full" }: { id: string; zone: string; device: string | null; at: Date; onChange: (zone: string) => void; className?: string }) {
  const choices = zoneChoices("en", at, [zone, device]);
  return <select id={id} name="timeZone" value={choiceFor(choices, zone)} onChange={event => onChange(event.target.value)} className={`${ui.select} ${className}`}>
    {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}{device && choice.id === device && !isKoreaTimeZone(device) ? " · this computer" : ""}</option>)}
  </select>;
}

/** "US Eastern (EST, UTC−5)": the chosen zone as a heading or lead text gives it. */
export function adminZoneLabel(zone: string, at: Date = new Date()): string {
  return zoneLabel(zone, "en", at);
}

/**
 * A time range in the admin's zone ("20:00–20:30"), with Korea time under it in grey when the clocks differ (and
 * the Korean day when it is not the zone's day).
 */
export function ZonedRange({ start, end, zone, className = "" }: { start: Date; end: Date; zone: string; className?: string }) {
  return <span className={`flex flex-col ${className}`}>
    <span className="whitespace-nowrap font-mono text-slate-800">{timeIn(start, zone)}–{timeIn(end, zone)}</span>
    {differsFromKorea(start, end, zone) && <span className="whitespace-nowrap text-[11px] leading-tight text-slate-400">{koreaRange(start, end, zone)}</span>}
  </span>;
}
