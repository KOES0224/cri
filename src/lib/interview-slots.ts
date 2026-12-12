import { KOREA_TIME_ZONE, formatSlotIn, isSupportedTimeZone, nextDateKey, resolveZonedTime, sameClockAsKorea, zoneName } from "@/lib/time-zones";

/**
 * Interview times: building slots from an admin's "date, from, to, length, gap" (typed in Korea time or another zone,
 * src/lib/time-zones.ts) and formatting them in Korea time. Pure (no database, no server imports) so the admin form,
 * the applicant page and the emails share it. Korea time is UTC+9 all year (Asia/Seoul has no daylight saving), so
 * the KST helpers below use a fixed offset; other zones go through Intl.
 */

export const KST_OFFSET_MS = 9 * 3600_000;
export const SLOT_LENGTHS = [15, 20, 30, 45, 60] as const;
export const SLOT_GAPS = [0, 5, 10, 15] as const;
/** At most this many times are created from one form submission. */
export const MAX_SLOTS_PER_BATCH = 48;
/** At most this many times are offered with one scheduling link. */
export const MAX_OFFERED_TIMES = 50;

/** Applicants book at least this far ahead, so admissions can prepare. */
export const BOOKING_LEAD_MS = 12 * 3600_000;
/** A booking can be changed or cancelled by the applicant until this long before it starts. */
export const CHANGE_CUTOFF_MS = 6 * 3600_000;
/** Reminders go out when an interview starts within this window ... */
export const REMINDER_WINDOW_MS = 24 * 3600_000;
/** ... but not when it is closer than this (a reminder that late is no help). */
export const REMINDER_MIN_LEAD_MS = 2 * 3600_000;

export type SlotTime = { startsAt: Date; endsAt: Date };

/* Booking rules as pure checks (the database queries in src/lib/interviews.ts apply the same limits). */

/** A time an applicant may book: it starts more than 12 hours from now. */
export function bookable(startsAt: Date, now: Date): boolean {
  return startsAt.getTime() > now.getTime() + BOOKING_LEAD_MS;
}

/** The applicant may still change or cancel a booking: it starts 6 hours or more from now. */
export function applicantCanChange(startsAt: Date, now: Date): boolean {
  return startsAt.getTime() - now.getTime() >= CHANGE_CUTOFF_MS;
}

/**
 * Whether an applicant who cancels their booking now can book again from their link: another offered time is open, or
 * the cancelled time itself stays offered and is still more than 12 hours ahead. (Cancelling is allowed until 6 hours
 * before, so between 12 and 6 hours the cancelled time cannot be booked again.)
 */
export function canRebookAfterCancel(input: { otherOpenTimes: number; booked: { id: string; startsAt: Date }; offeredIds: string[]; now: Date }): boolean {
  return input.otherOpenTimes > 0 || (input.offeredIds.includes(input.booked.id) && bookable(input.booked.startsAt, input.now));
}

export const MEETING_URL_ERROR = "The meeting link must be a full https:// address and nothing else (no passcode or other text after it).";

/**
 * A fixed meeting link typed by admissions (optional): empty is none; otherwise an https address of at most 500
 * characters with no space in it (a pasted "https://… (passcode 123)" would be saved as one broken link).
 */
export function checkMeetingUrl(value: unknown): { ok: true; url: string | null } | { ok: false; error: string } {
  if (value === null || value === undefined) return { ok: true, url: null };
  if (typeof value !== "string") return { ok: false, error: MEETING_URL_ERROR };
  const url = value.trim();
  if (!url) return { ok: true, url: null };
  try {
    if (url.length <= 500 && !/\s/.test(url) && new URL(url).protocol === "https:") return { ok: true, url };
  } catch {}
  return { ok: false, error: MEETING_URL_ERROR };
}

/**
 * One reminder per booking: due when the interview starts within the next 24 hours but more than 2 hours from now,
 * only for bookings made more than 24 hours before the start, and only once.
 */
export function reminderDue(slot: { startsAt: Date; bookedAt: Date | null; reminderSentAt: Date | null }, now: Date): boolean {
  if (!slot.bookedAt || slot.reminderSentAt) return false;
  const lead = slot.startsAt.getTime() - now.getTime();
  return lead > REMINDER_MIN_LEAD_MS && lead <= REMINDER_WINDOW_MS && slot.startsAt.getTime() - slot.bookedAt.getTime() > REMINDER_WINDOW_MS;
}
/** `timeZone`: the IANA zone the date and times are typed in (Korea time when left out). */
export type SlotPlan = { date: string; from: string; to: string; length: number; gap: number; timeZone?: string | null };
/**
 * `order`: the end is the start, or a window past midnight would last more than 12 hours; `nonexistent`: the start
 * or end is a time the clocks skip that night (daylight saving); `zone`: not a time zone.
 */
export type SlotPlanError = "date" | "time" | "order" | "length" | "gap" | "none" | "tooMany" | "past" | "nonexistent" | "zone";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "2026-12-16" + "10:00" (Korea time) → the UTC instant, or null for an invalid date or time. */
export function kstToUtc(date: string, time: string): Date | null {
  const d = DATE_RE.exec(date), t = TIME_RE.exec(time);
  if (!d || !t) return null;
  const [y, m, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
  const ms = Date.UTC(y, m - 1, day, Number(t[1]), Number(t[2])) - KST_OFFSET_MS;
  // Reject 2026-02-30 and the like: the calendar day must survive the round trip.
  const check = new Date(ms + KST_OFFSET_MS);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== day) return null;
  return new Date(ms);
}

/** Calendar fields of an instant in Korea time. */
export function kstParts(at: Date): { year: number; month: number; day: number; weekday: number; hour: number; minute: number } {
  const k = new Date(at.getTime() + KST_OFFSET_MS);
  return { year: k.getUTCFullYear(), month: k.getUTCMonth() + 1, day: k.getUTCDate(), weekday: k.getUTCDay(), hour: k.getUTCHours(), minute: k.getUTCMinutes() };
}

/** "2026-12-16": the Korean calendar day, used to group times by day. */
export function kstDateKey(at: Date): string {
  return new Date(at.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** "10:00" in Korea time (24-hour). */
export function kstTime(at: Date): string {
  const p = kstParts(at);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/**
 * A window can run past midnight ("19:00" to "04:00": Korean office hours typed in US Eastern time) for at most this
 * long on the clock. A longer one, like "12:00" to "10:00", is far more likely a slip than 22 hours of interviews.
 */
export const MAX_OVERNIGHT_WINDOW_MINUTES = 12 * 60;

const clockMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * The calendar day a window ends on (in the plan's zone): the plan's date, or the next day when `to` is earlier on
 * the clock than `from` ("19:00" to "04:00"), as long as the window then lasts at most 12 hours on the clock. Null
 * for a longer window past midnight, which buildSlots refuses ("order"), and for a date or times that are not valid.
 */
export function windowEnd(plan: Pick<SlotPlan, "date" | "from" | "to">): { date: string; nextDay: boolean } | null {
  if (!DATE_RE.test(plan.date) || !TIME_RE.test(plan.from) || !TIME_RE.test(plan.to)) return null;
  const from = clockMinutes(plan.from), to = clockMinutes(plan.to);
  if (to >= from) return { date: plan.date, nextDay: false };
  const next = nextDateKey(plan.date);
  return next && to + 1440 - from <= MAX_OVERNIGHT_WINDOW_MINUTES ? { date: next, nextDay: true } : null;
}

/**
 * Slots from `from` on the plan's date to `to` in the plan's zone (Korea time by default): each `length` minutes long,
 * `gap` minutes apart; the last one ends at or before `to`. A `to` earlier on the clock than `from` is on the next day
 * (windowEnd: at most 12 hours). Start and end are turned into instants in that zone, and the slots follow each other
 * in real time, so a window across a daylight-saving change still gets its true length. Errors name what is wrong so
 * the form can say it.
 */
export function buildSlots(plan: SlotPlan, now = new Date()): { slots: SlotTime[] } | { error: SlotPlanError } {
  if (!DATE_RE.test(plan.date)) return { error: "date" };
  if (!TIME_RE.test(plan.from) || !TIME_RE.test(plan.to)) return { error: "time" };
  if (!(SLOT_LENGTHS as readonly number[]).includes(plan.length)) return { error: "length" };
  if (!(SLOT_GAPS as readonly number[]).includes(plan.gap)) return { error: "gap" };
  const zone = plan.timeZone || KOREA_TIME_ZONE;
  if (!isSupportedTimeZone(zone)) return { error: "zone" };
  const ends = windowEnd(plan);
  if (!ends) return { error: "order" };
  const from = resolveZonedTime(plan.date, plan.from, zone), to = resolveZonedTime(ends.date, plan.to, zone);
  if (!from.ok || !to.ok) return { error: (!from.ok && from.error === "nonexistent") || (!to.ok && to.error === "nonexistent") ? "nonexistent" : "date" };
  const start = from.at, end = to.at;
  if (end.getTime() <= start.getTime()) return { error: "order" };
  if (start.getTime() <= now.getTime()) return { error: "past" };
  const slots: SlotTime[] = [];
  const step = (plan.length + plan.gap) * 60_000, length = plan.length * 60_000;
  for (let t = start.getTime(); t + length <= end.getTime(); t += step) {
    if (slots.length === MAX_SLOTS_PER_BATCH) return { error: "tooMany" };
    slots.push({ startsAt: new Date(t), endsAt: new Date(t + length) });
  }
  return slots.length ? { slots } : { error: "none" };
}

/** True when two time ranges share any moment (touching ends do not overlap). */
export function overlaps(a: SlotTime, b: SlotTime): boolean {
  return a.startsAt.getTime() < b.endsAt.getTime() && b.startsAt.getTime() < a.endsAt.getTime();
}

/** The first existing slot that a new one overlaps, if any. */
export function findOverlap<T extends SlotTime>(candidates: SlotTime[], existing: T[]): { candidate: SlotTime; existing: T } | null {
  for (const candidate of candidates) for (const slot of existing) if (overlaps(candidate, slot)) return { candidate, existing: slot };
  return null;
}

const KO_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const EN_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function koClock(at: Date): { half: string; clock: string } {
  const p = kstParts(at);
  const hour12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return { half: p.hour < 12 ? "오전" : "오후", clock: `${hour12}:${String(p.minute).padStart(2, "0")}` };
}

/** "12월 16일 (수)" */
export function formatKstDayKo(at: Date): string {
  const p = kstParts(at);
  return `${p.month}월 ${p.day}일 (${KO_WEEKDAYS[p.weekday]})`;
}

/** "Wed 16 Dec" */
export function formatKstDayEn(at: Date): string {
  const p = kstParts(at);
  return `${EN_WEEKDAYS[p.weekday]} ${p.day} ${EN_MONTHS[p.month - 1]}`;
}

/** "오전 10:00–10:30", or "오전 11:45–오후 12:15" across noon. */
export function formatKstRangeKo(start: Date, end: Date): string {
  const a = koClock(start), b = koClock(end);
  return a.half === b.half ? `${a.half} ${a.clock}–${b.clock}` : `${a.half} ${a.clock}–${b.half} ${b.clock}`;
}

/** "2026년 12월 16일 (수) 오전 10:00–10:30" */
export function formatSlotKo(start: Date, end: Date): string {
  return `${kstParts(start).year}년 ${formatKstDayKo(start)} ${formatKstRangeKo(start, end)}`;
}

/** "Wed 16 Dec 2026, 10:00–10:30" (Korea time, for lists under a "Korea time" heading) */
export function formatSlotPlainEn(start: Date, end: Date): string {
  return `${formatKstDayEn(start)} ${kstParts(start).year}, ${kstTime(start)}–${kstTime(end)}`;
}

/** "Wed 16 Dec 2026, 10:00–10:30 (Korea time)" */
export function formatSlotEn(start: Date, end: Date): string {
  return `${formatSlotPlainEn(start, end)} (Korea time)`;
}

/** "12월 16일 (수) 오전 10:00" — short, for email subjects. */
export function formatSlotShortKo(start: Date): string {
  const c = koClock(start);
  return `${formatKstDayKo(start)} ${c.half} ${c.clock}`;
}

/** True for an IANA time zone this runtime knows (the applicant's page sends one): isSupportedTimeZone. */
export function validTimeZone(zone: unknown): zone is string {
  return isSupportedTimeZone(zone);
}

/**
 * The same range in another time zone, as a line of the booking emails, named after that zone (the one the applicant
 * chose on the page, which need not be where they are): "미국 동부 시간: 12월 15일 (화) 오후 8:00–8:30" /
 * "US Eastern time: Tue 15 Dec, 8:00–8:30 PM". Null when the zone is unknown or invalid, or its clock reads as
 * Korea's (Korea itself, Japan).
 */
export function formatInZone(start: Date, end: Date, zone: string | null | undefined, locale: "ko" | "en"): string | null {
  if (!validTimeZone(zone) || (sameClockAsKorea(start, zone) && sameClockAsKorea(end, zone))) return null;
  return `${zoneName(zone, locale)}: ${formatSlotIn(start, end, zone, locale)}`;
}
