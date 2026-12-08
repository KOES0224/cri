/**
 * Time zones for interview times: a wall-clock time typed in a zone becomes the instant it names (daylight saving
 * included), and instants are shown in any zone. Times are stored as instants; a zone only changes how they are typed
 * and read. Korea time stays the reference (admin lists, emails). Pure (Intl only, no server imports), so the admin
 * forms, the applicant page, the server actions and the emails share it.
 *
 * Functions that take a zone expect a valid one (isSupportedTimeZone): check it where it comes in (a form, a request,
 * the browser) and pass Korea time otherwise.
 */

export const KOREA_TIME_ZONE = "Asia/Seoul";

export type ZoneLocale = "ko" | "en";

/**
 * A zone offered in the pickers: its Korean and English names and its abbreviations (standard, daylight); a zone
 * without a well-known one of its own (Taiwan shares "CST" with China and US Central) is labelled by its offset.
 */
export type ZoneOption = { id: string; ko: string; en: string; abbreviations?: readonly [string] | readonly [string, string] };

/**
 * The zones the pickers offer: Korea first, then the places families and admissions most often are (the US, Europe,
 * and the Asian and Pacific countries where Korean students often live). A browser zone outside the list still works
 * everywhere: the pickers add it (zoneChoices) and the server accepts any IANA zone. Toronto and Vancouver are left
 * out (the same clocks as US Eastern and US Pacific), as is Berlin (Central Europe).
 */
export const ZONE_OPTIONS: readonly ZoneOption[] = [
  { id: "Asia/Seoul", ko: "한국 시간", en: "Korea", abbreviations: ["KST"] },
  { id: "America/New_York", ko: "미국 동부", en: "US Eastern", abbreviations: ["EST", "EDT"] },
  { id: "America/Chicago", ko: "미국 중부", en: "US Central", abbreviations: ["CST", "CDT"] },
  { id: "America/Denver", ko: "미국 산악", en: "US Mountain", abbreviations: ["MST", "MDT"] },
  { id: "America/Los_Angeles", ko: "미국 서부", en: "US Pacific", abbreviations: ["PST", "PDT"] },
  { id: "Pacific/Honolulu", ko: "하와이", en: "Hawaii", abbreviations: ["HST"] },
  { id: "Europe/London", ko: "영국", en: "UK", abbreviations: ["GMT", "BST"] },
  { id: "Europe/Paris", ko: "중부 유럽", en: "Central Europe", abbreviations: ["CET", "CEST"] },
  { id: "Asia/Dubai", ko: "아랍에미리트", en: "UAE", abbreviations: ["GST"] },
  { id: "Asia/Kolkata", ko: "인도", en: "India", abbreviations: ["IST"] },
  { id: "Asia/Bangkok", ko: "태국", en: "Thailand", abbreviations: ["ICT"] },
  { id: "Asia/Ho_Chi_Minh", ko: "베트남", en: "Vietnam", abbreviations: ["ICT"] },
  { id: "Asia/Jakarta", ko: "인도네시아 (자카르타)", en: "Indonesia (Jakarta)", abbreviations: ["WIB"] },
  { id: "Asia/Shanghai", ko: "중국", en: "China", abbreviations: ["CST"] },
  { id: "Asia/Hong_Kong", ko: "홍콩", en: "Hong Kong", abbreviations: ["HKT"] },
  { id: "Asia/Taipei", ko: "대만", en: "Taiwan" },
  { id: "Asia/Singapore", ko: "싱가포르", en: "Singapore", abbreviations: ["SGT"] },
  { id: "Asia/Kuala_Lumpur", ko: "말레이시아", en: "Malaysia", abbreviations: ["MYT"] },
  { id: "Asia/Manila", ko: "필리핀", en: "Philippines", abbreviations: ["PHT"] },
  { id: "Asia/Tokyo", ko: "일본", en: "Japan", abbreviations: ["JST"] },
  { id: "Australia/Perth", ko: "호주 서부", en: "Australia Western", abbreviations: ["AWST"] },
  { id: "Australia/Sydney", ko: "호주 동부", en: "Australia Eastern", abbreviations: ["AEST", "AEDT"] },
  { id: "Pacific/Auckland", ko: "뉴질랜드", en: "New Zealand", abbreviations: ["NZST", "NZDT"] },
];

const DAY_MS = 86400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Small caches keyed by zone (bounded: zones come from requests too). */
function cached<T>(map: Map<string, T>, key: string, make: () => T): T {
  let value = map.get(key);
  if (value === undefined) {
    if (map.size >= 256) map.clear();
    value = make();
    map.set(key, value);
  }
  return value;
}

const validZones = new Map<string, boolean>();
const canonicalZones = new Map<string, string>();
const partFormatters = new Map<string, Intl.DateTimeFormat>();

/** True for an IANA time zone this runtime knows ("America/New_York"), whether or not ZONE_OPTIONS lists it. */
export function isSupportedTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(zone)) return false;
  return cached(validZones, zone, () => {
    try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; }
  });
}

/** The runtime's own name for a zone ("ROK" and "asia/seoul" → "Asia/Seoul"), or null when it is not a zone. */
export function canonicalTimeZone(zone: unknown): string | null {
  if (!isSupportedTimeZone(zone)) return null;
  return cached(canonicalZones, zone, () => new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone);
}

/** True when two names are the same zone. */
export function sameTimeZone(a: unknown, b: unknown): boolean {
  const left = canonicalTimeZone(a);
  return left !== null && left === canonicalTimeZone(b);
}

/** True for Korea's own zone (under any of its names). */
export function isKoreaTimeZone(zone: unknown): boolean {
  return sameTimeZone(zone, KOREA_TIME_ZONE);
}

/** The listed option for a zone, under any of its names. */
export function zoneOption(zone: string): ZoneOption | undefined {
  return ZONE_OPTIONS.find((option) => option.id === zone) ?? ZONE_OPTIONS.find((option) => sameTimeZone(option.id, zone));
}

// ── instants and wall clocks ────────────────────────────────────────────────────────────────────────────────────

type WallClock = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function wallClock(ms: number, zone: string): WallClock {
  const formatter = cached(partFormatters, zone, () => new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }));
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(ms)) if (part.type !== "literal") parts[part.type] = Number(part.value);
  // hourCycle h23 gives 0–23; "% 24" guards engines that once printed midnight as 24.
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour % 24, minute: parts.minute, second: parts.second };
}

/** How far the zone's clock is ahead of UTC at an instant, in milliseconds (Korea: +9 h; New York in winter: −5 h). */
export function zoneOffsetMs(at: Date | number, zone: string): number {
  const ms = typeof at === "number" ? at : at.getTime();
  const whole = Math.floor(ms / 1000) * 1000;
  const clock = wallClock(whole, zone);
  return Date.UTC(clock.year, clock.month - 1, clock.day, clock.hour, clock.minute, clock.second) - whole;
}

export type ZonedTimeError = "date" | "time" | "zone" | "nonexistent";

/**
 * "2027-01-20" + "09:00" in a zone → the instant. Daylight saving: a time the clocks skip (spring forward, e.g.
 * 02:30 in New York on 2027-03-14) does not exist ("nonexistent"); a time that happens twice (fall back, e.g. 01:30 in
 * New York on 2026-11-01) is the first of the two. Impossible dates (2026-02-30) and times (24:00, 9:00) are refused.
 */
export function resolveZonedTime(date: string, time: string, zone: string): { ok: true; at: Date } | { ok: false; error: ZonedTimeError } {
  const d = DATE_RE.exec(date);
  if (!d) return { ok: false, error: "date" };
  const t = TIME_RE.exec(time);
  if (!t) return { ok: false, error: "time" };
  if (!isSupportedTimeZone(zone)) return { ok: false, error: "zone" };
  const year = Number(d[1]), month = Number(d[2]), day = Number(d[3]);
  // The wall-clock time read as if it were UTC; the instant is this minus the zone's offset at that instant.
  const wall = Date.UTC(year, month - 1, day, Number(t[1]), Number(t[2]));
  const check = new Date(wall);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return { ok: false, error: "date" };
  // The offsets in force a day before and a day after (and one step from the wall time itself) cover any one change
  // of the clocks; an offset counts when the instant it gives shows this wall time in the zone.
  const near = zoneOffsetMs(wall, zone);
  const offsets = new Set([zoneOffsetMs(wall - DAY_MS, zone), zoneOffsetMs(wall + DAY_MS, zone), near, zoneOffsetMs(wall - near, zone)]);
  const instants = Array.from(offsets)
    .map((offset) => wall - offset)
    .filter((ms) => ms + zoneOffsetMs(ms, zone) === wall)
    .sort((a, b) => a - b);
  return instants.length ? { ok: true, at: new Date(instants[0]) } : { ok: false, error: "nonexistent" };
}

/** resolveZonedTime as an instant, or null for a date, time or zone that is not valid or a time the clocks skip. */
export function zonedToUtc(date: string, time: string, zone: string): Date | null {
  const result = resolveZonedTime(date, time, zone);
  return result.ok ? result.at : null;
}

export type ZonedParts = { year: number; month: number; day: number; weekday: number; hour: number; minute: number };

/** Calendar fields of an instant in a zone (weekday 0 = Sunday). */
export function zonedParts(at: Date, zone: string): ZonedParts {
  const clock = wallClock(at.getTime(), zone);
  return { year: clock.year, month: clock.month, day: clock.day, weekday: new Date(Date.UTC(clock.year, clock.month - 1, clock.day)).getUTCDay(), hour: clock.hour, minute: clock.minute };
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** "2026-12-16": the zone's calendar day, used to group times by day. */
export function dateKeyIn(at: Date, zone: string): string {
  const p = zonedParts(at, zone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** The calendar day after "2026-12-31" ("2027-01-01"); null for a string that is not a YYYY-MM-DD date. */
export function nextDateKey(date: string): string | null {
  const d = DATE_RE.exec(date);
  if (!d) return null;
  const next = new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]) + 1));
  return `${pad(next.getUTCFullYear(), 4)}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
}

/** Tomorrow on the zone's calendar (the forms' first date): the day after the zone's today, whatever the hour. */
export function tomorrowIn(zone: string, now: Date = new Date()): string {
  return nextDateKey(dateKeyIn(now, zone)) ?? dateKeyIn(new Date(now.getTime() + DAY_MS), zone);
}

/** "20:00": the zone's clock (24-hour). */
export function timeIn(at: Date, zone: string): string {
  const p = zonedParts(at, zone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** True when the zone's clock reads the same as Korea's at this instant (Korea itself, Japan, …). */
export function sameClockAsKorea(at: Date, zone: string): boolean {
  return zoneOffsetMs(at, zone) === zoneOffsetMs(at, KOREA_TIME_ZONE);
}

// ── formatting ──────────────────────────────────────────────────────────────────────────────────────────────────

const KO_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "12월 16일 (수)" / "Wed 16 Dec" */
export function formatDayIn(at: Date, zone: string, locale: ZoneLocale): string {
  const p = zonedParts(at, zone);
  return locale === "ko" ? `${p.month}월 ${p.day}일 (${KO_WEEKDAYS[p.weekday]})` : `${EN_WEEKDAYS[p.weekday]} ${p.day} ${EN_MONTHS[p.month - 1]}`;
}

function clock12(at: Date, zone: string): { pm: boolean; text: string } {
  const p = zonedParts(at, zone);
  return { pm: p.hour >= 12, text: `${p.hour % 12 === 0 ? 12 : p.hour % 12}:${pad(p.minute)}` };
}

/** "오후 3:00" / "3:00 PM" */
export function formatTimeIn(at: Date, zone: string, locale: ZoneLocale): string {
  const c = clock12(at, zone);
  return locale === "ko" ? `${c.pm ? "오후" : "오전"} ${c.text}` : `${c.text} ${c.pm ? "PM" : "AM"}`;
}

/** "오전 10:00–10:30" or "오전 11:45–오후 12:15" / "10:00–10:30 AM" or "11:45 AM–12:15 PM" */
export function formatRangeIn(start: Date, end: Date, zone: string, locale: ZoneLocale): string {
  const a = clock12(start, zone), b = clock12(end, zone);
  if (locale === "ko") {
    const half = (pm: boolean) => (pm ? "오후" : "오전");
    return a.pm === b.pm ? `${half(a.pm)} ${a.text}–${b.text}` : `${half(a.pm)} ${a.text}–${half(b.pm)} ${b.text}`;
  }
  const half = (pm: boolean) => (pm ? "PM" : "AM");
  return a.pm === b.pm ? `${a.text}–${b.text} ${half(b.pm)}` : `${a.text} ${half(a.pm)}–${b.text} ${half(b.pm)}`;
}

/** "[2026년 ]12월 16일 (수) 오전 10:00–10:30" / "Wed 16 Dec[ 2026], 10:00–10:30 AM" */
export function formatSlotIn(start: Date, end: Date, zone: string, locale: ZoneLocale, options: { year?: boolean } = {}): string {
  const year = zonedParts(start, zone).year;
  if (locale === "ko") return `${options.year ? `${year}년 ` : ""}${formatDayIn(start, zone, "ko")} ${formatRangeIn(start, end, zone, "ko")}`;
  return `${formatDayIn(start, zone, "en")}${options.year ? ` ${year}` : ""}, ${formatRangeIn(start, end, zone, "en")}`;
}

/** "Tue 15 Dec 2026, 20:00–20:30": the admin's 24-hour style, in any zone. */
export function formatSlotPlainIn(start: Date, end: Date, zone: string): string {
  return `${formatDayIn(start, zone, "en")} ${zonedParts(start, zone).year}, ${timeIn(start, zone)}–${timeIn(end, zone)}`;
}

// ── zone names ──────────────────────────────────────────────────────────────────────────────────────────────────

/** "UTC+9", "UTC−5", "UTC+5:30", "UTC+0" at that instant. */
export function utcOffsetLabel(zone: string, at: Date): string {
  const minutes = Math.round(zoneOffsetMs(at, zone) / 60_000);
  const sign = minutes < 0 ? "−" : "+";
  const abs = Math.abs(minutes);
  return `UTC${sign}${Math.floor(abs / 60)}${abs % 60 ? `:${pad(abs % 60)}` : ""}`;
}

/** Whether the zone is on its daylight-saving (summer) time at that instant. */
function onDaylightTime(zone: string, at: Date): boolean {
  const year = new Date(at.getTime() + zoneOffsetMs(at, zone)).getUTCFullYear();
  const standard = Math.min(zoneOffsetMs(Date.UTC(year, 0, 1), zone), zoneOffsetMs(Date.UTC(year, 6, 1), zone));
  return zoneOffsetMs(at, zone) > standard;
}

/**
 * "EST" / "EDT", "KST", "BST" … at that instant: the listed zones' own (none for a listed zone without one);
 * otherwise what Intl gives, if it is a word.
 */
export function zoneAbbreviation(zone: string, at: Date): string | null {
  const option = zoneOption(zone);
  if (option) {
    const names = option.abbreviations;
    if (!names) return null;
    return names.length === 2 && onDaylightTime(zone, at) ? names[1] : names[0];
  }
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find((part) => part.type === "timeZoneName")?.value ?? "";
    return /^[A-Z]{2,5}$/.test(name) ? name : null;
  } catch { return null; }
}

/** The zone's name as the pickers and emails use it: "미국 동부" / "US Eastern"; a zone not listed gets Intl's name. */
export function zoneTag(zone: string, locale: ZoneLocale): string {
  const option = zoneOption(zone);
  if (option) return option[locale];
  // "Etc/GMT+5" is UTC−5: its offset says it better than its name.
  if (/^Etc\//i.test(zone)) return utcOffsetLabel(zone, new Date(0));
  try {
    const name = new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", { timeZone: zone, timeZoneName: "longGeneric" }).formatToParts(Date.UTC(2026, 0, 1)).find((part) => part.type === "timeZoneName")?.value ?? "";
    if (name && !/^(GMT|UTC)([+\-−]|$)/.test(name)) return name;
  } catch {}
  return zone.replaceAll("_", " ");
}

/** For sentences: "미국 동부 시간", "한국 시간" / "US Eastern time", "Korea time". */
export function zoneName(zone: string, locale: ZoneLocale): string {
  const tag = zoneTag(zone, locale);
  if (locale === "ko") return /(시간|표준시)$/.test(tag) ? tag : `${tag} 시간`;
  return /time$/i.test(tag) ? tag : `${tag} time`;
}

/**
 * The instants a zone's name describes: one (the day being added, a booked time) or all the times on a list. The
 * abbreviation and offset can differ between them when the clocks change in that period (EST in early March, EDT
 * after the second Sunday).
 */
export type LabelAt = Date | readonly Date[];

/** The zone's abbreviations and offsets over the instants, in the order they first occur: ["EST", "EDT"], ["UTC−5", "UTC−4"]. */
function zoneDetailsOver(zone: string, at: LabelAt): { abbreviations: string[]; offsets: string[] } {
  const instants = at instanceof Date ? [at] : at.length ? at : [new Date()];
  // One instant per offset is enough: the abbreviation follows the offset.
  const byOffset = new Map<number, Date>();
  for (const instant of instants) {
    const offset = zoneOffsetMs(instant, zone);
    if (!byOffset.has(offset)) byOffset.set(offset, instant);
  }
  const abbreviations: string[] = [], offsets: string[] = [];
  for (const instant of Array.from(byOffset.values())) {
    const abbreviation = zoneAbbreviation(zone, instant);
    if (abbreviation && !abbreviations.includes(abbreviation)) abbreviations.push(abbreviation);
    offsets.push(utcOffsetLabel(zone, instant));
  }
  return { abbreviations, offsets };
}

/** True when the zone's clock is not on one offset over all these instants (the clocks change between them). */
export function clocksChangeOver(zone: string, at: readonly Date[]): boolean {
  return zoneDetailsOver(zone, at).offsets.length > 1;
}

/** "EST", or "EST/EDT" when the clocks change over the instants; the offset ("UTC+5:45") for a zone without an abbreviation. */
export function zoneShort(zone: string, at: LabelAt): string {
  const { abbreviations, offsets } = zoneDetailsOver(zone, at);
  return abbreviations.length ? abbreviations.join("/") : joinOffsets(offsets);
}

/** "UTC−5" or, when the clocks change, "UTC−5/−4". */
function joinOffsets(offsets: string[]): string {
  return offsets.map((offset, index) => (index ? offset.replace(/^UTC/, "") : offset)).join("/");
}

/**
 * "US Eastern (EST, UTC−5)" / "미국 동부 (EST, UTC−5)" at that instant (the abbreviation and offset follow daylight
 * saving). Over several instants that the clocks change between: "US Eastern (EST/EDT, UTC−5/−4)".
 */
export function zoneLabel(zone: string, locale: ZoneLocale, at: LabelAt = new Date()): string {
  const tag = zoneTag(zone, locale);
  const { abbreviations, offsets } = zoneDetailsOver(zone, at);
  const details = [abbreviations.join("/"), joinOffsets(offsets)].filter((part) => Boolean(part) && part !== tag);
  return details.length ? `${tag} (${details.join(", ")})` : tag;
}

/**
 * What a zone picker offers: ZONE_OPTIONS, then `extra` zones (the current choice, the device's zone) that the list
 * does not already have under another name. Labels are for `at`: the times on the screen (or the day being added).
 */
export function zoneChoices(locale: ZoneLocale, at: LabelAt, extra: Array<string | null | undefined> = []): Array<{ id: string; label: string }> {
  const ids: string[] = ZONE_OPTIONS.map((option) => option.id);
  for (const zone of extra) if (isSupportedTimeZone(zone) && !ids.some((id) => sameTimeZone(id, zone))) ids.push(zone);
  return ids.map((id) => ({ id, label: zoneLabel(id, locale, at) }));
}

/** The picker entry a zone selects (its listed name when it has one under another name). */
export function choiceFor(choices: Array<{ id: string }>, zone: string): string {
  return choices.find((choice) => choice.id === zone)?.id ?? choices.find((choice) => sameTimeZone(choice.id, zone))?.id ?? zone;
}
