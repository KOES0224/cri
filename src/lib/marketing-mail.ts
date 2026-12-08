import { createHash } from "node:crypto";
import { sendEmail, SITE_ORIGIN } from "@/lib/notify";
import { COMPANY, companyLegalName } from "@/lib/company";

/**
 * Legally required notices about advertising consent (정보통신망법 제50조⑦·⑧, 시행령 제62조의2·제62조의3). They are
 * not advertisements: no (광고) label and no promotional content. Korean first, then English, in one plain-text email.
 * Best effort like every email here: { sent: false } when email is not configured or the provider fails.
 */

export type NoticeChannel = "MARKETING_USE" | "EMAIL" | "SMS" | "KAKAO";

const CHANNEL_KO: Record<NoticeChannel, string> = {
  MARKETING_USE: "홍보·마케팅 목적의 개인정보 수집·이용",
  EMAIL: "광고성 정보 수신 (이메일)",
  SMS: "광고성 정보 수신 (문자)",
  KAKAO: "광고성 정보 수신 (카카오톡)",
};
const CHANNEL_EN: Record<NoticeChannel, string> = {
  MARKETING_USE: "Use of your personal information for marketing",
  EMAIL: "Advertising email",
  SMS: "Advertising text messages",
  KAKAO: "Advertising KakaoTalk messages",
};
const ORDER: NoticeChannel[] = ["MARKETING_USE", "EMAIL", "SMS", "KAKAO"];

/** "2026년 12월 8일" / "December 8, 2026": the calendar day in Korea, written out (never "today"). */
export function kstDate(date: Date, locale: "ko" | "en"): string {
  return new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Seoul" }).format(date);
}

const keyOf = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 24);
const sorted = <T extends { channel: NoticeChannel }>(items: T[]) => [...items].sort((a, b) => ORDER.indexOf(a.channel) - ORDER.indexOf(b.channel));
const PROFILE_URL = `${SITE_ORIGIN}/dashboard/profile`;

function sender(locale: "ko" | "en") {
  return `CRI (${companyLegalName(locale)})`;
}

function footer(locale: "ko" | "en") {
  return locale === "ko"
    ? `${companyLegalName("ko")} · ${COMPANY.address.ko} · ${COMPANY.phoneDomestic} · ${COMPANY.email}`
    : `${companyLegalName("en")} · ${COMPANY.address.en} ${COMPANY.postalCode} · ${COMPANY.phone} · ${COMPANY.email}`;
}

export type ConsentNoticeChange = { channel: NoticeChannel; status: "GRANTED" | "DECLINED" | "WITHDRAWN"; at: Date };

const RESULT_KO = { GRANTED: "동의", DECLINED: "동의하지 않음 (수신 거부)", WITHDRAWN: "동의 철회 (수신 거부)" } as const;
const RESULT_EN = { GRANTED: "agreed", DECLINED: "not agreed (declined)", WITHDRAWN: "withdrawn (unsubscribed)" } as const;

/**
 * Result of a consent, a refusal or a withdrawal, sent at once (the law allows 14 days). One email lists every item that changed.
 * `unsubscribeUrl` is given while some consent still holds, so the one-click withdrawal is offered only when it does something.
 */
export async function sendConsentResultNotice(input: { to: string; changes: ConsentNoticeChange[]; unsubscribeUrl: string | null }) {
  const changes = sorted(input.changes);
  if (!changes.length) return { sent: false, error: "nothing changed" };
  const at = changes.reduce((latest, c) => (c.at > latest ? c.at : latest), changes[0].at);
  const ko = [
    "안녕하세요, CRI입니다.",
    "광고성 정보 수신 동의 여부를 아래와 같이 처리했습니다.",
    "",
    `전송자: ${sender("ko")}`,
    `처리 일자: ${kstDate(at, "ko")} (한국 시간)`,
    "처리 내용:",
    ...changes.map((c) => `- ${CHANNEL_KO[c.channel]}: ${RESULT_KO[c.status]}`),
    "처리 결과: 정상 처리",
    "",
    "동의 여부는 언제든 바꾸실 수 있습니다.",
    `- 내 정보에서 변경: ${PROFILE_URL}`,
    ...(input.unsubscribeUrl ? [`- 로그인 없이 수신 거부: ${input.unsubscribeUrl}`] : []),
    `- 문의: ${COMPANY.email} / ${COMPANY.phoneDomestic}`,
  ];
  const en = [
    "Hello from CRI.",
    "We have recorded your choice about advertising email from CRI.",
    "",
    `Sender: ${sender("en")}`,
    `Date: ${kstDate(at, "en")} (Korea time)`,
    "Change:",
    ...changes.map((c) => `- ${CHANNEL_EN[c.channel]}: ${RESULT_EN[c.status]}`),
    "Result: processed",
    "",
    "You can change this at any time.",
    `- In your profile: ${PROFILE_URL}`,
    ...(input.unsubscribeUrl ? [`- Unsubscribe without signing in: ${input.unsubscribeUrl}`] : []),
    `- Questions: ${COMPANY.email} / ${COMPANY.phone}`,
  ];
  const text = [...ko, "", "────────", "", ...en, "", footer("ko"), footer("en")].join("\n");
  const signature = changes.map((c) => `${c.channel}:${c.status}`).join(",");
  return sendEmail({
    to: input.to,
    subject: "[CRI] 광고성 정보 수신 동의 처리 결과 안내 / Your email preference was updated",
    text,
    replyTo: COMPANY.email,
    idempotencyKey: `marketing-result-${keyOf(input.to)}-${at.getTime()}-${createHash("sha256").update(signature).digest("hex").slice(0, 8)}`,
  });
}

export type ConsentReminderItem = { channel: NoticeChannel; grantedAt: Date };

/** The 2-year reminder (sent separately from any advertisement): what was agreed and when, how to keep or withdraw it. */
export async function sendConsentReminder(input: { to: string; items: ConsentReminderItem[]; unsubscribeUrl: string | null; cycleKey: string }) {
  const items = sorted(input.items);
  if (!items.length) return { sent: false, error: "nothing to remind" };
  const ko = [
    "안녕하세요, CRI입니다.",
    "정보통신망법에 따라 2년마다 광고성 정보 수신 동의 현황을 알려 드립니다.",
    "",
    `전송자: ${sender("ko")}`,
    "수신 동의 내역:",
    ...items.map((i) => `- ${CHANNEL_KO[i.channel]}: ${kstDate(i.grantedAt, "ko")} 동의`),
    "",
    "계속 받으시려면 아무것도 하지 않으셔도 됩니다. 동의는 그대로 유지됩니다.",
    "더 이상 받지 않으시려면:",
    ...(input.unsubscribeUrl ? [`- 로그인 없이 한 번에 수신 거부: ${input.unsubscribeUrl}`] : []),
    `- 내 정보에서 변경: ${PROFILE_URL}`,
    `- 문의: ${COMPANY.email} / ${COMPANY.phoneDomestic}`,
  ];
  const en = [
    "Hello from CRI.",
    "Korean law asks us to remind you every two years that you agreed to receive advertising from CRI.",
    "",
    `Sender: ${sender("en")}`,
    "What you agreed to:",
    ...items.map((i) => `- ${CHANNEL_EN[i.channel]}: agreed on ${kstDate(i.grantedAt, "en")}`),
    "",
    "To keep receiving it, you do not need to do anything. Your consent stays as it is.",
    "To stop:",
    ...(input.unsubscribeUrl ? [`- Unsubscribe from everything in one click, without signing in: ${input.unsubscribeUrl}`] : []),
    `- In your profile: ${PROFILE_URL}`,
    `- Questions: ${COMPANY.email} / ${COMPANY.phone}`,
  ];
  const text = [...ko, "", "────────", "", ...en, "", footer("ko"), footer("en")].join("\n");
  return sendEmail({
    to: input.to,
    subject: "[CRI] 광고성 정보 수신 동의 현황 안내 / Your CRI email consent status",
    text,
    replyTo: COMPANY.email,
    idempotencyKey: `marketing-reminder-${keyOf(input.to)}-${input.cycleKey}`,
  });
}
