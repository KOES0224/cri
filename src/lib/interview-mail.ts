import { createHash } from "node:crypto";
import { ADMISSIONS_EMAIL, SITE_ORIGIN, sendEmail } from "@/lib/notify";
import { COMPANY } from "@/lib/company";
import { formatInZone, formatSlotEn, formatSlotKo, formatSlotPlainEn, formatSlotShortKo } from "@/lib/interview-slots";
import { formatSlotIn, isKoreaTimeZone, isSupportedTimeZone, zoneName, zoneTag } from "@/lib/time-zones";
import { isZoomUrl, type InterviewMedium } from "@/lib/interview-meeting";

/**
 * Interview emails (rules in src/lib/interviews.ts). Plain text, Korean first and then English, to everyone the
 * application names: the account email plus the student and parent emails typed in the form. Every mail carries a
 * Resend idempotency key, so a repeated cron run or a double click within 24 hours sends nothing twice.
 * Best effort like every mail on this site: a failed send never undoes a booking.
 * All of them come from the site's one sender (AUTH_EMAIL_FROM, src/lib/notify.ts) and replies go to the admissions
 * inbox; Google Calendar sends the family nothing of its own (src/lib/google-calendar.ts).
 * They say "Zoom" only where that is true: the invitation when every offered time is on Zoom (`medium`), the
 * confirmation and the reminder when the booking's own link is a Zoom link.
 */

/**
 * `studentName`: the name as a family reads it (letterName in src/lib/admission-offer.ts: Korean names family name
 * first, and "" when the form's name is not a plain name, so the mails use their wording without a name).
 * `adminName`: the name as the admin screens show it, on one line, for the notices to admissions (they fall back to
 * `studentName` without it).
 */
/** `course`: how the first invitation names the course, with the CRI program it belongs to (courseLabel in src/lib/admission-offer.ts). */
export type InterviewMailApp = { id: string; programTitle: string; course?: { ko: string; en: string }; studentName: string; adminName?: string; recipients: string[]; accountEmail?: string | null; userId?: string | null };
export type InterviewMailSlot = { id: string; startsAt: Date; endsAt: Date; bookedAt: Date | null; meetingLink: string | null };

const PHONE_KO = COMPANY.phoneDomestic;
const PHONE_EN = COMPANY.phone;
const SIGN_KO = [`문의: ${COMPANY.email} · ${PHONE_KO}`, `CRI 입학팀`];
const SIGN_EN = [`Questions: ${COMPANY.email} · ${PHONE_EN}`, `CRI Admissions`];
const DIVIDER = ["", "──────────", ""];
/** With a Zoom link (one shared room with a waiting room): the interviewer admits the family by the name shown. */
const ZOOM_NAME_KO = `Zoom에는 학생 이름으로 접속해 주세요.`;
const ZOOM_NAME_EN = `Please join Zoom under the student's name.`;
/**
 * A calendar entry the family added from an earlier confirmation (.ics) is not changed or removed by a later email:
 * every file is a new entry. The "time changed" and "cancelled" emails therefore ask them to delete it themselves.
 */
const EARLIER_ENTRY_KO = `이전 시간을 캘린더에 추가해 두셨다면 그 일정은 직접 삭제해 주세요.`;
const EARLIER_ENTRY_EN = `If you added the earlier time to your calendar, please delete that entry.`;
const CANCELLED_ENTRY_KO = `취소된 시간을 캘린더에 추가해 두셨다면 그 일정은 직접 삭제해 주세요.`;
const CANCELLED_ENTRY_EN = `If you added the cancelled time to your calendar, please delete that entry.`;

function key(...parts: Array<string | number | null | undefined>): string {
  return `interview-${createHash("sha256").update(parts.map((part) => String(part ?? "")).join("|")).digest("hex").slice(0, 40)}`;
}

function bookedKey(slot: InterviewMailSlot) {
  return slot.bookedAt ? slot.bookedAt.getTime() : 0;
}

function lines(...blocks: Array<Array<string | null | false | undefined>>): string {
  return blocks.flat().filter((line): line is string => typeof line === "string").join("\n");
}

/** The start of a subject after "[CRI] ": "{name} 학생 ", or nothing when the form gave no usable name. */
function whoKo(app: InterviewMailApp) {
  return app.studentName ? `${app.studentName} 학생 ` : "";
}
/** "{name} 학생의 인터뷰" reads naturally for Korean and English names alike; without a name, "지원자의 인터뷰". */
function studentKo(app: InterviewMailApp) {
  return app.studentName ? `${app.studentName} 학생` : "지원자";
}
/**
 * The "프로그램:" / "Program:" line of the confirmation and the reminder: the course with the CRI program it belongs to
 * ("CRI Winter Online Research Program의 Oxford Psychology 과정" / "Oxford Psychology course of the CRI Winter Online
 * Research Program"), never the bare title, which reads as the university's own interview.
 */
function courseKo(app: InterviewMailApp) {
  return app.course?.ko ?? app.programTitle;
}
function courseEn(app: InterviewMailApp) {
  return (app.course?.en ?? app.programTitle).replace(/^the /, "");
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

/** The zone an invitation lists next to Korea time: a valid zone other than Korea's, else none (Korea time only). */
export function inviteMailZone(zone: unknown): string | null {
  return isSupportedTimeZone(zone) && !isKoreaTimeZone(zone) ? zone : null;
}

/**
 * The scheduling link with the times admissions offered, in Korea time. The first email with a link is the invitation
 * after the first review ("Pass screening & send interview link"). `followUp`: an email with this link already went
 * out, so this one only gives the times again, without a second congratulation: as new times that replace the earlier
 * ones (`newTimes`, the set changed: "Change offered times"), or the same times again ("Resend link").
 * `timeZone`: the zone admissions chose in the dialog; when it is not Korea's, each time is also given in it
 * ("… (한국 시간) · 12월 15일 (화) 오후 8:00–8:30 (미국 동부)"). Anything else lists Korea time only.
 * `medium`: "zoom" only when every offered time will be held on Zoom (offerMedium in src/lib/interview-meeting.ts);
 * the email then says so in all three kinds and promises the Zoom link on the booking page and in the confirmation.
 * Anything else keeps the neutral "online interview" and promises no particular link.
 * A family for whom none of the times works is asked to reply with two or three days and times that do: the reply
 * reaches the admissions inbox and a person arranges the time (docs/interviews.md, "No time works").
 */
export async function sendInterviewInviteMail(input: { app: InterviewMailApp; url: string; token: string; slots: Array<{ id: string; startsAt: Date; endsAt: Date }>; followUp?: { newTimes: boolean } | null; timeZone?: string | null; medium?: InterviewMedium }) {
  const { app, url, followUp } = input;
  const zoom = input.medium === "zoom";
  const zone = inviteMailZone(input.timeZone);
  const slots = [...input.slots].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const shown = slots.slice(0, INVITE_MAIL_MAX_TIMES), rest = slots.length - shown.length;
  const whoseKo = app.studentName ? `${app.studentName} 학생의 ` : "";
  // "(한국 시간 기준)", or with a second zone "(한국 시간 기준이며, 미국 동부 시간도 함께 적었습니다)".
  const basisKo = zone ? `(한국 시간 기준이며, ${zoneName(zone, "ko")}도 함께 적었습니다)` : `(한국 시간 기준)`;
  const basisEn = zone ? `(Korea time, with ${zoneName(zone, "en")} alongside)` : `(Korea time)`;
  const openingKo = !followUp
    ? [
        app.studentName ? `${app.studentName} 학생이 지원한 ${app.course?.ko ?? app.programTitle}의 1차 서류 심사에 합격하셨습니다. 축하드립니다.` : `지원하신 ${app.course?.ko ?? app.programTitle}의 1차 서류 심사에 합격하셨습니다. 축하드립니다.`,
        ``,
        zoom
          ? `다음 단계는 Zoom으로 진행하는 짧은 온라인 인터뷰입니다. 아래 시간 가운데 편하신 시간을 골라 주세요 ${basisKo}.`
          : `다음 단계는 짧은 온라인 인터뷰입니다. 아래 시간 가운데 편하신 시간을 골라 주세요 ${basisKo}.`,
      ]
    : followUp.newTimes
      ? [`${whoseKo}CRI 입학 인터뷰(${app.programTitle} 과정) 시간을 새로 안내해 드립니다. 이전에 안내해 드린 시간 대신 아래 시간 가운데 편하신 시간을 골라 주세요 ${basisKo}.`]
      : [`${whoseKo}CRI 입학 인터뷰(${app.programTitle} 과정) 시간을 다시 안내해 드립니다. 아래 시간 가운데 편하신 시간을 골라 주세요 ${basisKo}.`];
  const openingEn = !followUp
    ? [
        `${possessiveEn(app, true)} application to ${app.course?.en ?? app.programTitle} has passed our first review. Congratulations.`,
        ``,
        zoom
          ? `The next step is a short online interview on Zoom. These are the times you can choose from ${basisEn}:`
          : `The next step is a short online interview. These are the times you can choose from ${basisEn}:`,
      ]
    : followUp.newTimes
      ? [`Here are new times for ${possessiveEn(app, false)} CRI admissions interview (${app.programTitle} course). They replace the times we sent before; please choose one of these ${basisEn}:`]
      : [`Here again are the times you can choose from for ${possessiveEn(app, false)} CRI admissions interview (${app.programTitle} course) ${basisEn}:`];
  const timeKo = (slot: { startsAt: Date; endsAt: Date }) => zone
    ? `- ${formatSlotKo(slot.startsAt, slot.endsAt)} (한국 시간) · ${formatSlotIn(slot.startsAt, slot.endsAt, zone, "ko")} (${zoneTag(zone, "ko")})`
    : `- ${formatSlotKo(slot.startsAt, slot.endsAt)}`;
  const timeEn = (slot: { startsAt: Date; endsAt: Date }) => zone
    ? `- ${formatSlotPlainEn(slot.startsAt, slot.endsAt)} (Korea time) · ${formatSlotIn(slot.startsAt, slot.endsAt, zone, "en")} (${zoneTag(zone, "en")})`
    : `- ${formatSlotPlainEn(slot.startsAt, slot.endsAt)}`;
  const text = lines(
    [
      `안녕하세요, CRI 입학팀입니다.`,
      ``,
      ...openingKo,
      ``,
      ...shown.map(timeKo),
      rest > 0 ? `- 외 ${rest}개 (링크에서 모두 보실 수 있습니다)` : null,
      ``,
      `예약은 이 링크에서 하실 수 있습니다:`,
      url,
      ``,
      zoom ? `- 인터뷰는 Zoom으로 진행합니다. 예약을 마치시면 Zoom 참여 링크가 예약 페이지에 바로 표시되며, 확인 메일로도 보내 드립니다.` : null,
      zone
        ? `- 각 시간은 한국 시간, ${zoneName(zone, "ko")} 순서로 적었습니다. 예약 페이지에서는 미국·유럽·아시아 등 여러 지역의 시간대로도 바꿔 보실 수 있습니다.`
        : `- 위 시간은 한국 시간 기준입니다. 예약 페이지에서는 미국·유럽·아시아 등 여러 지역의 시간대로 바꿔 보실 수 있습니다 (처음에는 접속하신 기기의 시간대로 보여 드립니다).`,
      `- 페이지에는 지금 예약하실 수 있는 시간만 보입니다.`,
      `- 예약하신 시간은 인터뷰 6시간 전까지 같은 링크에서 바꾸실 수 있습니다.`,
      `- 맞는 시간이 없으시면 가능하신 요일과 시간대를 두세 가지 적어 이 메일에 회신해 주세요. 입학팀 담당자가 직접 시간을 조율해 드립니다.`,
      ``,
      ...SIGN_KO,
    ],
    DIVIDER,
    [
      `Hello from CRI Admissions.`,
      ``,
      ...openingEn,
      ``,
      ...shown.map(timeEn),
      rest > 0 ? `- and ${rest} more (all on the page)` : null,
      ``,
      `Please book one here:`,
      url,
      ``,
      zoom ? `- The interview is on Zoom. As soon as you book, the Zoom link appears on the booking page; we also send it in the confirmation email.` : null,
      zone
        ? `- Each time is given in Korea time, then in ${zoneName(zone, "en")}; on the page you can also show the times in other time zones (the US, Europe, Asia and more).`
        : `- Times are listed in Korea time; on the page you can show them in other time zones (the US, Europe, Asia and more; it starts with your device's).`,
      `- The page shows only the times that are still free.`,
      `- You can change the booked time on the same page until 6 hours before the interview.`,
      `- If none of the times work, reply to this email with two or three days and times that do. A member of the admissions team will arrange a time with you directly.`,
      ``,
      ...SIGN_EN,
    ],
  );
  return sendEmail({
    to: app.recipients,
    subject: !followUp ? `[CRI] ${whoKo(app)}서류 심사 결과 및 인터뷰 일정 선택 안내 / Interview invitation` : followUp.newTimes ? `[CRI] ${whoKo(app)}인터뷰 시간 새로 안내 / New interview times` : `[CRI] ${whoKo(app)}인터뷰 시간 다시 안내 / Interview times`,
    text,
    replyTo: ADMISSIONS_EMAIL,
    // One per link, kind of email, set of times, second zone and medium per minute: a double click sends once; new
    // times, another zone, or a deliberate "Resend link" a minute later, go out again. (The kind, zone and medium are
    // in the key because a key reused with other content is refused rather than deduplicated; Korea time alone and
    // the neutral "online interview" add nothing, so their key is what it was before zones and before Zoom.)
    idempotencyKey: key("invite", input.token, !followUp ? "first" : followUp.newTimes ? "new" : "again", offeredSetHash(slots.map((slot) => slot.id)), ...(zone ? [`zone:${zone}`] : []), ...(zoom ? ["medium:zoom"] : []), Math.floor(Date.now() / 60_000)),
  });
}

/**
 * Booking (or change of time) confirmed, with the meeting link and the calendar file (.ics). `calendarInvite` is true
 * only while Google itself emails the guests (GOOGLE_EMAILS_GUESTS in src/lib/google-calendar.ts, off): the mail then
 * says so and the caller sends no .ics. With a Zoom link it asks the family to join under the student's name (one
 * shared room with a waiting room: that is how the interviewer knows whom to admit).
 * `timeZone`: the zone the applicant chose on the page; the time is also given in it ("미국 동부 시간: …").
 */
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
  const zoom = isZoomUrl(slot.meetingLink);
  // The time in the zone the applicant chose on the page, named after it (not "your time": it may be a child's zone).
  const zoneKo = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "ko");
  const zoneEn = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "en");
  const text = lines(
    [
      `안녕하세요, CRI 입학팀입니다.`,
      ``,
      changed ? `${studentKo(app)}의 인터뷰 시간이 아래와 같이 변경되었습니다.` : `${studentKo(app)}의 인터뷰가 예약되었습니다.`,
      ``,
      `일시: ${formatSlotKo(slot.startsAt, slot.endsAt)} (한국 시간)`,
      zoneKo,
      previous ? `변경 전: ${formatSlotKo(previous.startsAt, previous.endsAt)}` : null,
      `프로그램: ${courseKo(app)}`,
      slot.meetingLink ? `참여 링크: ${slot.meetingLink}` : `참여 링크는 인터뷰 전에 이메일로 따로 보내 드립니다.`,
      ``,
      input.calendarInvite ? `Google 캘린더 초대장도 함께 보내 드렸습니다.` : input.ics ? `첨부한 일정 파일(.ics)을 열면 캘린더에 추가할 수 있습니다.` : null,
      changed ? EARLIER_ENTRY_KO : null,
      `시간 변경·취소: ${url} (인터뷰 6시간 전까지)`,
      ``,
      `조용한 곳에서 몇 분 일찍 접속해 주세요.`,
      zoom ? ZOOM_NAME_KO : null,
      ...SIGN_KO,
    ],
    DIVIDER,
    [
      `Hello from CRI Admissions.`,
      ``,
      changed ? `${possessiveEn(app, true)} interview has moved to the time below.` : `${possessiveEn(app, true)} interview is booked.`,
      ``,
      `When: ${formatSlotEn(slot.startsAt, slot.endsAt)}`,
      zoneEn,
      previous ? `Previously: ${formatSlotEn(previous.startsAt, previous.endsAt)}` : null,
      `Program: ${courseEn(app)}`,
      slot.meetingLink ? `Join: ${slot.meetingLink}` : `We will email you the meeting link before the interview.`,
      ``,
      input.calendarInvite ? `Google Calendar has sent you an invitation as well.` : input.ics ? `Open the attached .ics file to add the interview to your calendar.` : null,
      changed ? EARLIER_ENTRY_EN : null,
      `Change or cancel: ${url} (until 6 hours before the interview)`,
      ``,
      `Please join a few minutes early from a quiet place.`,
      zoom ? ZOOM_NAME_EN : null,
      ...SIGN_EN,
    ],
  );
  const when = formatSlotShortKo(slot.startsAt);
  return sendEmail({
    to: app.recipients,
    subject: changed ? `[CRI] ${whoKo(app)}인터뷰 시간 변경 확인 · ${when} / Interview time changed` : `[CRI] ${whoKo(app)}인터뷰 예약 확인 · ${when} / Interview confirmed`,
    text,
    replyTo: ADMISSIONS_EMAIL,
    attachments: input.ics ? [{ filename: "cri-interview.ics", content: Buffer.from(input.ics, "utf8").toString("base64"), contentType: "text/calendar; charset=utf-8; method=PUBLISH" }] : undefined,
    idempotencyKey: key(changed ? "changed" : "booked", app.id, slot.id, bookedKey(slot)),
  });
}

/**
 * A booking was cancelled: by the applicant, or by admissions (then with an apology). `url` is the link to choose
 * again, given only while it still offers an open time; without it the email says new times will follow.
 * `timeZone` is the zone the applicant chose on the page when booking (InterviewSlot.bookedTimeZone): the time is
 * also given in it, on a line named after it.
 */
export async function sendInterviewCancelledMail(input: { app: InterviewMailApp; slot: InterviewMailSlot; url: string | null; by: "applicant" | "admin"; timeZone?: string | null }) {
  const { app, slot, url } = input;
  const ko = `${formatSlotKo(slot.startsAt, slot.endsAt)}, 한국 시간`, en = formatSlotEn(slot.startsAt, slot.endsAt);
  const zoneKo = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "ko");
  const zoneEn = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "en");
  const text = lines(
    [
      `안녕하세요, CRI 입학팀입니다.`,
      ``,
      input.by === "admin"
        ? `죄송합니다. 입학팀 사정으로 ${app.studentName ? `${app.studentName} 학생이 ` : ""}예약하신 인터뷰 시간(${ko})을 취소하게 되었습니다. ${url ? "번거로우시겠지만 아래 링크에서 다른 시간을 다시 골라 주세요." : "새로 고르실 수 있는 시간을 곧 이메일로 보내 드리겠습니다."}`
        : `${studentKo(app)}의 인터뷰 예약(${ko})이 취소되었습니다. ${url ? "다른 시간을 고르시려면 아래 링크를 이용해 주세요." : "새로 고르실 수 있는 시간은 입학팀이 곧 이메일로 보내 드리겠습니다."}`,
      zoneKo,
      url,
      ``,
      CANCELLED_ENTRY_KO,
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
      zoneEn,
      url,
      ``,
      CANCELLED_ENTRY_EN,
      ``,
      ...SIGN_EN,
    ],
  );
  return sendEmail({
    to: app.recipients,
    subject: `[CRI] ${whoKo(app)}인터뷰 예약 취소 안내 / Interview booking cancelled`,
    text,
    replyTo: ADMISSIONS_EMAIL,
    idempotencyKey: key("cancelled", app.id, slot.id, bookedKey(slot)),
  });
}

/**
 * About a day before the interview (sent once per booking by the cron). `timeZone` is the zone the applicant chose on
 * the page when booking (InterviewSlot.bookedTimeZone), so the family reads the time in that zone too, as in the
 * confirmation. With a Zoom link it repeats the request to join under the student's name.
 */
export async function sendInterviewReminderMail(input: { app: InterviewMailApp; slot: InterviewMailSlot; url: string; timeZone?: string | null }) {
  const { app, slot, url } = input;
  const zoom = isZoomUrl(slot.meetingLink);
  const zoneKo = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "ko");
  const zoneEn = formatInZone(slot.startsAt, slot.endsAt, input.timeZone, "en");
  const text = lines(
    [
      `안녕하세요, CRI 입학팀입니다.`,
      ``,
      `${studentKo(app)}의 인터뷰 일정을 다시 한 번 알려 드립니다.`,
      ``,
      `일시: ${formatSlotKo(slot.startsAt, slot.endsAt)} (한국 시간)`,
      zoneKo,
      `프로그램: ${courseKo(app)}`,
      slot.meetingLink ? `참여 링크: ${slot.meetingLink}` : `참여 링크는 인터뷰 전에 이메일로 보내 드립니다.`,
      `시간 변경: ${url} (인터뷰 6시간 전까지)`,
      ``,
      `조용한 곳에서 몇 분 일찍 접속해 주세요.`,
      zoom ? ZOOM_NAME_KO : null,
      ...SIGN_KO,
    ],
    DIVIDER,
    [
      `Hello from CRI Admissions.`,
      ``,
      `A reminder of ${possessiveEn(app, false)} interview:`,
      ``,
      `When: ${formatSlotEn(slot.startsAt, slot.endsAt)}`,
      zoneEn,
      `Program: ${courseEn(app)}`,
      slot.meetingLink ? `Join: ${slot.meetingLink}` : `We will email you the meeting link before the interview.`,
      `Change the time: ${url} (until 6 hours before the interview)`,
      ``,
      `Please join a few minutes early from a quiet place.`,
      zoom ? ZOOM_NAME_EN : null,
      ...SIGN_EN,
    ],
  );
  return sendEmail({
    to: app.recipients,
    subject: `[CRI] ${whoKo(app)}인터뷰 일정 안내 · ${formatSlotShortKo(slot.startsAt)} / Interview reminder`,
    text,
    replyTo: ADMISSIONS_EMAIL,
    idempotencyKey: key("reminder", app.id, slot.id, bookedKey(slot)),
  });
}

/** Applications on Passed screening with nothing to book: where admissions sends them new times. */
export const NEED_TIMES_PATH = "/dashboard/applications-admin?step=SCREENED&needs=times";

/** An applicant left with nothing to book, as the admissions notices list them. */
export type WaitingApplicant = { name: string; programTitle: string; userId: string };

function waitingLines(applicants: WaitingApplicant[]): string[] {
  return [
    ...applicants.map((applicant) => `- ${applicant.name || "-"} · ${applicant.programTitle} · ${SITE_ORIGIN}/dashboard/users/${applicant.userId}`),
    `Send them new times with "Change offered times" on Applications: ${SITE_ORIGIN}${NEED_TIMES_PATH}`,
  ];
}

/**
 * Admissions inbox: a booking was made, moved or cancelled. English, like the site's other admin notices.
 * `noTimesLeft`: after a cancellation, none of the times offered to the applicant is open any more.
 * `othersWithoutTimes`: after a booking, the other applicants that time was the last open offered time for.
 */
export async function notifyAdmissionsInterview(input: {
  kind: "booked" | "changed" | "cancelled";
  by: "applicant" | "admin";
  app: InterviewMailApp;
  slot: InterviewMailSlot;
  previous?: { startsAt: Date; endsAt: Date } | null;
  noTimesLeft?: boolean;
  othersWithoutTimes?: WaitingApplicant[];
}) {
  const { app, slot, kind } = input;
  // As the admin screens name the student (the family-facing name may have been left out or reordered).
  const student = app.adminName ?? app.studentName;
  const others = kind === "cancelled" ? [] : input.othersWithoutTimes ?? [];
  const heading = kind === "booked" ? "An applicant booked an interview." : kind === "changed" ? "An applicant moved their interview." : input.by === "admin" ? "An interview booking was cancelled by admissions; the applicant was asked to choose another time." : "An applicant cancelled their interview booking.";
  const text = lines(
    [
      heading,
      ``,
      `Student: ${student || "-"}`,
      `Program: ${app.programTitle}`,
      `${kind === "cancelled" ? "Cancelled time" : "Time"}: ${formatSlotEn(slot.startsAt, slot.endsAt)}`,
      input.previous ? `Previously: ${formatSlotEn(input.previous.startsAt, input.previous.endsAt)}` : null,
      kind !== "cancelled" ? (slot.meetingLink ? `Meeting link: ${slot.meetingLink}` : `Meeting link: none yet. No default interview link is set and Google Calendar is not set up or did not answer, so send the applicant a link yourself.`) : null,
      kind === "cancelled" && input.noTimesLeft ? `None of the times offered to this applicant is open now: send new times with "Change offered times" on Applications.` : null,
      `Applicant emails: ${app.recipients.join(", ") || "-"}`,
    ],
    others.length
      ? [``, `This time was also the last open one offered to ${others.length === 1 ? "another applicant, who now has" : `${others.length} other applicants, who now have`} nothing to book (their interview page says new times will follow):`, ...waitingLines(others)]
      : [],
    [
      ``,
      `Interviews: ${SITE_ORIGIN}/dashboard/interviews`,
      app.userId ? `Applicant: ${SITE_ORIGIN}/dashboard/users/${app.userId}` : `Applications: ${SITE_ORIGIN}/dashboard/applications-admin?step=SCREENED`,
    ],
  );
  return sendEmail({
    to: ADMISSIONS_EMAIL,
    subject: `[CRI interview] ${kind}${input.by === "admin" && kind === "cancelled" ? " by admissions" : ""} · ${student || "applicant"} · ${formatSlotEn(slot.startsAt, slot.endsAt)}${others.length ? ` · new times needed for ${others.length}` : ""}`,
    text,
    replyTo: app.recipients[0],
    idempotencyKey: key("admissions", kind, app.id, slot.id, bookedKey(slot)),
  });
}

/**
 * Admissions inbox (from the cron): the last open time offered to these applicants now starts within 12 hours, so it
 * can no longer be booked, and they had not booked. Their interview page says new times will follow. One email per
 * such time (its key), so the cron's overlapping runs send it once.
 */
export async function notifyAdmissionsOffersRunOut(input: { slot: { id: string; startsAt: Date; endsAt: Date }; applicants: WaitingApplicant[] }) {
  const { slot, applicants } = input;
  const one = applicants.length === 1;
  const names = applicants.slice(0, 3).map((applicant) => applicant.name || "applicant").join(", ") + (applicants.length > 3 ? ` +${applicants.length - 3}` : "");
  const text = lines([
    `${one ? "An applicant has" : `${applicants.length} applicants have`} no interview time left to book. The last time offered to ${one ? "them" : "each of them"} now starts within 12 hours, so it can no longer be booked, and they had not booked one. Their interview page says new times will follow.`,
    ``,
    `Time that ran out: ${formatSlotEn(slot.startsAt, slot.endsAt)}`,
    ``,
    ...waitingLines(applicants),
    ``,
    `Interviews: ${SITE_ORIGIN}/dashboard/interviews`,
  ]);
  return sendEmail({
    to: ADMISSIONS_EMAIL,
    subject: `[CRI interview] offered times ran out · ${names}`,
    text,
    idempotencyKey: key("run-out", slot.id),
  });
}
