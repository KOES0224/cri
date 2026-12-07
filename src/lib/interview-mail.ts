import { createHash } from "node:crypto";
import { ADMISSIONS_EMAIL, SITE_ORIGIN, sendEmail } from "@/lib/notify";
import { COMPANY } from "@/lib/company";
import { formatInZone, formatSlotEn, formatSlotKo, formatSlotPlainEn, formatSlotShortKo } from "@/lib/interview-slots";

/**
 * Interview emails (rules in src/lib/interviews.ts). Plain text, Korean first and then English, to everyone the
 * application names: the account email plus the student and parent emails typed in the form. Every mail carries a
 * Resend idempotency key, so a repeated cron run or a double click within 24 hours sends nothing twice.
 * Best effort like every mail on this site: a failed send never undoes a booking.
 */

export type InterviewMailApp = { id: string; programTitle: string; studentName: string; recipients: string[]; accountEmail?: string | null; userId?: string | null };
export type InterviewMailSlot = { id: string; startsAt: Date; endsAt: Date; bookedAt: Date | null; meetingLink: string | null };

const PHONE_KO = COMPANY.phoneDomestic;
const PHONE_EN = COMPANY.phone;
const SIGN_KO = [`문의: ${COMPANY.email} · ${PHONE_KO}`, `CRI 입학팀`];
const SIGN_EN = [`Questions: ${COMPANY.email} · ${PHONE_EN}`, `CRI Admissions`];
const DIVIDER = ["", "──────────", ""];

function key(...parts: Array<string | number | null | undefined>): string {
  return `interview-${createHash("sha256").update(parts.map((part) => String(part ?? "")).join("|")).digest("hex").slice(0, 40)}`;
}

function bookedKey(slot: InterviewMailSlot) {
  return slot.bookedAt ? slot.bookedAt.getTime() : 0;
}

function lines(...blocks: Array<Array<string | null | false | undefined>>): string {
  return blocks.flat().filter((line): line is string => typeof line === "string").join("\n");
}

/** "{name} 학생의 인터뷰" reads naturally for Korean and English names alike; without a name, "지원자의 인터뷰". */
function studentKo(app: InterviewMailApp) {
  return app.studentName ? `${app.studentName} 학생` : "지원자";
}
/** "{name}'s" or "Your"/"your" when the form gave no name. */
function possessiveEn(app: InterviewMailApp, capital: boolean) {
  return app.studentName ? `${app.studentName}'s` : capital ? "Your" : "your";
}

/** The invitation lists at most this many of the offered times; the rest are on the page ("외 N개" / "and N more"). */
export const INVITE_MAIL_MAX_TIMES = 12;

/** A short fingerprint of a set of offered times (order does not matter). */
export function offeredSetHash(slotIds: string[]): string {
  return createHash("sha256").update(Array.from(new Set(slotIds)).sort().join(",")).digest("hex").slice(0, 16);
}

/**
 * The scheduling link after the first review ("Pass screening & send interview link", or new times on the same link),
 * with the times admissions offered, in Korea time.
 */
export async function sendInterviewInviteMail(input: { app: InterviewMailApp; url: string; token: string; slots: Array<{ id: string; startsAt: Date; endsAt: Date }> }) {
  const { app, url } = input;
  const slots = [...input.slots].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const shown = slots.slice(0, INVITE_MAIL_MAX_TIMES), rest = slots.length - shown.length;
  const text = lines(
    [
      `안녕하세요, CRI 입학팀입니다.`,
      ``,
      app.studentName ? `${app.studentName} 학생이 지원한 ${app.programTitle}의 1차 서류 심사에 합격하셨습니다. 축하드립니다.` : `지원하신 ${app.programTitle}의 1차 서류 심사에 합격하셨습니다. 축하드립니다.`,
      ``,
      `다음 단계는 온라인 인터뷰입니다. 아래 시간 가운데 편하신 시간을 골라 주세요 (한국 시간 기준).`,
      ``,
      ...shown.map((slot) => `- ${formatSlotKo(slot.startsAt, slot.endsAt)}`),
      rest > 0 ? `- 외 ${rest}개 (링크에서 모두 보실 수 있습니다)` : null,
      ``,
      `예약은 이 링크에서 하실 수 있습니다:`,
      url,
      ``,
      `- 시간은 한국 시간 기준이며, 페이지에서는 접속하신 기기의 현지 시간도 함께 보여 드립니다.`,
      `- 페이지에는 지금 예약하실 수 있는 시간만 보입니다.`,
      `- 예약하신 시간은 인터뷰 6시간 전까지 같은 링크에서 바꾸실 수 있습니다.`,
      `- 맞는 시간이 없으시면 이 메일로 회신해 주세요.`,
      ``,
      ...SIGN_KO,
    ],
    DIVIDER,
    [
      `Hello from CRI Admissions.`,
      ``,
      `${possessiveEn(app, true)} application to ${app.programTitle} has passed our first review. Congratulations.`,
      ``,
      `The next step is a short online interview. These are the times you can choose from (Korea time):`,
      ``,
      ...shown.map((slot) => `- ${formatSlotPlainEn(slot.startsAt, slot.endsAt)}`),
      rest > 0 ? `- and ${rest} more (all on the page)` : null,
      ``,
      `Please book one here:`,
      url,
      ``,
      `- Times are listed in Korea time; the page also shows them in your device's time zone.`,
      `- The page shows only the times that are still free.`,
      `- You can change the booked time on the same page until 6 hours before the interview.`,
      `- If none of the times work for you, just reply to this email.`,
      ``,
      ...SIGN_EN,
    ],
  );
  return sendEmail({
    to: app.recipients,
    subject: `[CRI] 서류 심사 결과 및 인터뷰 일정 선택 안내 / Interview invitation`,
    text,
    replyTo: ADMISSIONS_EMAIL,
    // One per link and set of times per minute: a double click sends once; new times, or a deliberate "Resend link"
    // a minute later, go out again.
    idempotencyKey: key("invite", input.token, offeredSetHash(slots.map((slot) => slot.id)), Math.floor(Date.now() / 60_000)),
  });
}

/** Booking (or change of time) confirmed. The .ics goes along only when Google did not send a calendar invitation. */
export async function sendInterviewBookedMail(input: {
  app: InterviewMailApp;
  slot: InterviewMailSlot;
  url: string;
  previous?: { startsAt: Date; endsAt: Date } | null;
  calendarInvite: boolean;
  ics?: string | null;
  timeZone?: string | null;
}) {
  const { app, slot, url, previous } = input;
  const changed = Boolean(previous);
  const localKo = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "ko");
  const localEn = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "en");
  const text = lines(
    [
      `안녕하세요, CRI 입학팀입니다.`,
      ``,
      changed ? `${studentKo(app)}의 인터뷰 시간이 아래와 같이 변경되었습니다.` : `${studentKo(app)}의 인터뷰가 예약되었습니다.`,
      ``,
      `일시: ${formatSlotKo(slot.startsAt, slot.endsAt)} (한국 시간)`,
      localKo ? `현지 시간: ${localKo}` : null,
      previous ? `변경 전: ${formatSlotKo(previous.startsAt, previous.endsAt)}` : null,
      `프로그램: ${app.programTitle}`,
      slot.meetingLink ? `참여 링크: ${slot.meetingLink}` : `참여 링크는 인터뷰 전에 이메일로 따로 보내 드립니다.`,
      ``,
      input.calendarInvite ? `Google 캘린더 초대장도 함께 보내 드렸습니다.` : input.ics ? `첨부한 일정 파일(.ics)을 열면 캘린더에 추가할 수 있습니다.` : null,
      `시간 변경·취소: ${url} (인터뷰 6시간 전까지)`,
      ``,
      `조용한 곳에서 몇 분 일찍 접속해 주세요.`,
      ...SIGN_KO,
    ],
    DIVIDER,
    [
      `Hello from CRI Admissions.`,
      ``,
      changed ? `${possessiveEn(app, true)} interview has moved to the time below.` : `${possessiveEn(app, true)} interview is booked.`,
      ``,
      `When: ${formatSlotEn(slot.startsAt, slot.endsAt)}`,
      localEn ? `Your time: ${localEn}` : null,
      previous ? `Previously: ${formatSlotEn(previous.startsAt, previous.endsAt)}` : null,
      `Program: ${app.programTitle}`,
      slot.meetingLink ? `Join: ${slot.meetingLink}` : `We will email you the meeting link before the interview.`,
      ``,
      input.calendarInvite ? `Google Calendar has sent you an invitation as well.` : input.ics ? `Open the attached .ics file to add the interview to your calendar.` : null,
      `Change or cancel: ${url} (until 6 hours before the interview)`,
      ``,
      `Please join a few minutes early from a quiet place.`,
      ...SIGN_EN,
    ],
  );
  const when = formatSlotShortKo(slot.startsAt);
  return sendEmail({
    to: app.recipients,
    subject: changed ? `[CRI] 인터뷰 시간 변경 확인 · ${when} / Interview time changed` : `[CRI] 인터뷰 예약 확인 · ${when} / Interview confirmed`,
    text,
    replyTo: ADMISSIONS_EMAIL,
    attachments: input.ics ? [{ filename: "cri-interview.ics", content: Buffer.from(input.ics, "utf8").toString("base64"), contentType: "text/calendar; charset=utf-8; method=PUBLISH" }] : undefined,
    idempotencyKey: key(changed ? "changed" : "booked", app.id, slot.id, bookedKey(slot)),
  });
}

/**
 * A booking was cancelled: by the applicant, or by admissions (then with an apology). `url` is the link to choose
 * again, given only while it still offers an open time; without it the email says new times will follow.
 * `timeZone` is the zone the applicant booked from (InterviewSlot.bookedTimeZone), for a "your time" line.
 */
export async function sendInterviewCancelledMail(input: { app: InterviewMailApp; slot: InterviewMailSlot; url: string | null; by: "applicant" | "admin"; timeZone?: string | null }) {
  const { app, slot, url } = input;
  const ko = `${formatSlotKo(slot.startsAt, slot.endsAt)}, 한국 시간`, en = formatSlotEn(slot.startsAt, slot.endsAt);
  const localKo = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "ko");
  const localEn = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "en");
  const text = lines(
    [
      `안녕하세요, CRI 입학팀입니다.`,
      ``,
      input.by === "admin"
        ? `죄송합니다. 입학팀 사정으로 ${app.studentName ? `${app.studentName} 학생이 ` : ""}예약하신 인터뷰 시간(${ko})을 취소하게 되었습니다. ${url ? "번거로우시겠지만 아래 링크에서 다른 시간을 다시 골라 주세요." : "새로 고르실 수 있는 시간을 곧 이메일로 보내 드리겠습니다."}`
        : `${studentKo(app)}의 인터뷰 예약(${ko})이 취소되었습니다. ${url ? "다른 시간을 고르시려면 아래 링크를 이용해 주세요." : "새로 고르실 수 있는 시간은 입학팀이 곧 이메일로 보내 드리겠습니다."}`,
      localKo ? `현지 시간: ${localKo}` : null,
      url,
      ``,
      ...SIGN_KO,
    ],
    DIVIDER,
    [
      `Hello from CRI Admissions.`,
      ``,
      input.by === "admin"
        ? `We are sorry: admissions had to cancel the interview time you booked (${en}). ${url ? "Please choose another time here:" : "We will email you new times to choose from shortly."}`
        : `The interview booking for ${en} has been cancelled. ${url ? "To choose another time, use this link:" : "Admissions will email you new times to choose from shortly."}`,
      localEn ? `Your time: ${localEn}` : null,
      url,
      ``,
      ...SIGN_EN,
    ],
  );
  return sendEmail({
    to: app.recipients,
    subject: `[CRI] 인터뷰 예약 취소 안내 / Interview booking cancelled`,
    text,
    replyTo: ADMISSIONS_EMAIL,
    idempotencyKey: key("cancelled", app.id, slot.id, bookedKey(slot)),
  });
}

/**
 * About a day before the interview (sent once per booking by the cron). `timeZone` is the zone the applicant booked
 * from (InterviewSlot.bookedTimeZone), so a family abroad reads the time on its own clock as in the confirmation.
 */
export async function sendInterviewReminderMail(input: { app: InterviewMailApp; slot: InterviewMailSlot; url: string; timeZone?: string | null }) {
  const { app, slot, url } = input;
  const localKo = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "ko");
  const localEn = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "en");
  const text = lines(
    [
      `안녕하세요, CRI 입학팀입니다.`,
      ``,
      `${studentKo(app)}의 인터뷰 일정을 다시 한 번 알려 드립니다.`,
      ``,
      `일시: ${formatSlotKo(slot.startsAt, slot.endsAt)} (한국 시간)`,
      localKo ? `현지 시간: ${localKo}` : null,
      `프로그램: ${app.programTitle}`,
      slot.meetingLink ? `참여 링크: ${slot.meetingLink}` : `참여 링크는 인터뷰 전에 이메일로 보내 드립니다.`,
      `시간 변경: ${url} (인터뷰 6시간 전까지)`,
      ``,
      `조용한 곳에서 몇 분 일찍 접속해 주세요.`,
      ...SIGN_KO,
    ],
    DIVIDER,
    [
      `Hello from CRI Admissions.`,
      ``,
      `A reminder of ${possessiveEn(app, false)} interview:`,
      ``,
      `When: ${formatSlotEn(slot.startsAt, slot.endsAt)}`,
      localEn ? `Your time: ${localEn}` : null,
      `Program: ${app.programTitle}`,
      slot.meetingLink ? `Join: ${slot.meetingLink}` : `We will email you the meeting link before the interview.`,
      `Change the time: ${url} (until 6 hours before the interview)`,
      ``,
      `Please join a few minutes early from a quiet place.`,
      ...SIGN_EN,
    ],
  );
  return sendEmail({
    to: app.recipients,
    subject: `[CRI] 인터뷰 일정 안내 · ${formatSlotShortKo(slot.startsAt)} / Interview reminder`,
    text,
    replyTo: ADMISSIONS_EMAIL,
    idempotencyKey: key("reminder", app.id, slot.id, bookedKey(slot)),
  });
}

/**
 * Admissions inbox: a booking was made, moved or cancelled. English, like the site's other admin notices.
 * `noTimesLeft`: after a cancellation, none of the times offered to the applicant is open any more.
 */
export async function notifyAdmissionsInterview(input: {
  kind: "booked" | "changed" | "cancelled";
  by: "applicant" | "admin";
  app: InterviewMailApp;
  slot: InterviewMailSlot;
  previous?: { startsAt: Date; endsAt: Date } | null;
  noTimesLeft?: boolean;
}) {
  const { app, slot, kind } = input;
  const heading = kind === "booked" ? "An applicant booked an interview." : kind === "changed" ? "An applicant moved their interview." : input.by === "admin" ? "An interview booking was cancelled by admissions; the applicant was asked to choose another time." : "An applicant cancelled their interview booking.";
  const text = lines([
    heading,
    ``,
    `Student: ${app.studentName || "-"}`,
    `Program: ${app.programTitle}`,
    `${kind === "cancelled" ? "Cancelled time" : "Time"}: ${formatSlotEn(slot.startsAt, slot.endsAt)}`,
    input.previous ? `Previously: ${formatSlotEn(input.previous.startsAt, input.previous.endsAt)}` : null,
    kind !== "cancelled" ? (slot.meetingLink ? `Meeting link: ${slot.meetingLink}` : `Meeting link: none yet. Google Calendar is not set up or did not answer, so send the applicant a link yourself.`) : null,
    kind === "cancelled" && input.noTimesLeft ? `None of the times offered to this applicant is open now: send new times with "Change offered times" on Applications.` : null,
    `Applicant emails: ${app.recipients.join(", ") || "-"}`,
    ``,
    `Interviews: ${SITE_ORIGIN}/dashboard/interviews`,
    app.userId ? `Applicant: ${SITE_ORIGIN}/dashboard/users/${app.userId}` : `Applications: ${SITE_ORIGIN}/dashboard/applications-admin?step=SCREENED`,
  ]);
  return sendEmail({
    to: ADMISSIONS_EMAIL,
    subject: `[CRI interview] ${kind}${input.by === "admin" && kind === "cancelled" ? " by admissions" : ""} · ${app.studentName || "applicant"} · ${formatSlotEn(slot.startsAt, slot.endsAt)}`,
    text,
    replyTo: app.recipients[0],
    idempotencyKey: key("admissions", kind, app.id, slot.id, bookedKey(slot)),
  });
}
