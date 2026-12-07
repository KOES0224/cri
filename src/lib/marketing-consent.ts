import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { SITE_ORIGIN } from "@/lib/notify";
import { sendConsentResultNotice } from "@/lib/marketing-mail";

/**
 * Advertising consent (Korean law; docs/marketing-consent.md). Two separate, optional consents per email address:
 * - MARKETING_USE: 홍보·마케팅 목적의 개인정보 수집·이용 (개인정보 보호법 제22조①7호)
 * - EMAIL: 광고성 정보 수신 (정보통신망법 제50조①); SMS and KAKAO are reserved and never asked yet.
 * Advertising email may go only to addresses with both GRANTED. Rules:
 * - An unticked box ("not now") records DECLINED only when nothing was recorded before; it never overrides a consent.
 * - Switching off, unsubscribing or a complaint always withdraws (WITHDRAWN), whatever came before.
 * - Every change to GRANTED or WITHDRAWN is confirmed by email at once (result notice), except spam complaints.
 * - Consents are reminded every two years from the day they were given (src/app/api/cron/marketing).
 * - Advertising to recent customers without consent leaves out every recorded refusal (refusedAdvertisingEmails).
 * - Account deletion forgets the address, after marking the person's customer records opted out of email.
 * - Nothing in sign-up depends on consent: recording never throws into the caller.
 * The current state lives in MarketingConsent; every change and every notice is appended to MarketingConsentLog.
 */

/** Version of the consent wording shown (member.consent in src/i18n). Change it whenever that wording changes. */
export const MARKETING_NOTICE_VERSION = "2026-12";

export const CONSENT_CHANNELS = ["MARKETING_USE", "EMAIL", "SMS", "KAKAO"] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];
/** The consents the site asks for today. */
export const ASKED_CHANNELS = ["MARKETING_USE", "EMAIL"] as const;
/** Channels that carry advertisements (정보통신망법 제50조); their consent is reminded every two years. */
export const AD_CHANNELS = ["EMAIL", "SMS", "KAKAO"] as const;
export type AdChannel = (typeof AD_CHANNELS)[number];

export const CONSENT_STATUSES = ["GRANTED", "DECLINED", "WITHDRAWN"] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

export const CONSENT_SOURCES = ["SIGNUP_FORM", "ONBOARDING", "PROFILE", "DASHBOARD_PROMPT", "UNSUBSCRIBE_LINK", "RESEND_UNSUBSCRIBE", "RESEND_COMPLAINT", "ADMIN"] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

export type ConsentEvent = "GRANT" | "DECLINE" | "WITHDRAW";

/** Places that ask; an unticked box there means "not now". Everywhere else, "no" withdraws. */
const ASKING_SOURCES: ReadonlySet<ConsentSource> = new Set(["SIGNUP_FORM", "ONBOARDING", "DASHBOARD_PROMPT"]);

export function consentEvent(agreed: boolean, source: ConsentSource): ConsentEvent {
  if (agreed) return "GRANT";
  return ASKING_SOURCES.has(source) ? "DECLINE" : "WITHDRAW";
}

/** The status after an event. A decline only fills an empty slot; a grant or a withdrawal always applies. */
export function nextStatus(current: ConsentStatus | null | undefined, event: ConsentEvent): ConsentStatus {
  if (event === "GRANT") return "GRANTED";
  if (event === "WITHDRAW") return "WITHDRAWN";
  return current ?? "DECLINED";
}

type StatusRow = { channel: string; status: string };

/** Advertising on `channel` needs both the marketing-use consent and that channel's consent. */
export function canSendAdvertising(rows: readonly StatusRow[], channel: AdChannel = "EMAIL"): boolean {
  const granted = (c: string) => rows.some((row) => row.channel === c && row.status === "GRANTED");
  return granted("MARKETING_USE") && granted(channel);
}

export type AdConsentState = "AGREED" | "PARTIAL" | "DECLINED" | "WITHDRAWN" | "NOT_ASKED";

/** One label for admin lists: agreed (with the date both consents held), withdrawn, declined, partial or not asked. */
export function adConsentSummary(rows: ReadonlyArray<StatusRow & { grantedAt?: Date | null; withdrawnAt?: Date | null }>): { state: AdConsentState; at: Date | null } {
  const asked = rows.filter((row) => (ASKED_CHANNELS as readonly string[]).includes(row.channel));
  if (!asked.length) return { state: "NOT_ASKED", at: null };
  const latest = (dates: Array<Date | null | undefined>) => dates.reduce<Date | null>((max, d) => (d && (!max || d > max) ? d : max), null);
  if (canSendAdvertising(asked)) return { state: "AGREED", at: latest(asked.map((row) => row.grantedAt)) };
  if (asked.some((row) => row.status === "WITHDRAWN")) return { state: "WITHDRAWN", at: latest(asked.map((row) => row.withdrawnAt)) };
  if (asked.some((row) => row.status === "GRANTED")) return { state: "PARTIAL", at: latest(asked.map((row) => row.grantedAt)) };
  return { state: "DECLINED", at: null };
}

/* ---------- two-year reminder ---------- */

const DAY_MS = 86_400_000;
/** The reminder goes out once in the 30 days before each 2-year anniversary of the consent. */
export const REMINDER_LEAD_DAYS = 30;

/** The n-th 2-year anniversary of a consent (n = 1 → two years later). */
export function consentAnniversary(grantedAt: Date, cycle: number): Date {
  const date = new Date(grantedAt.getTime());
  date.setUTCFullYear(date.getUTCFullYear() + 2 * cycle);
  return date;
}

function windowOpens(grantedAt: Date, cycle: number): Date {
  return new Date(consentAnniversary(grantedAt, cycle).getTime() - REMINDER_LEAD_DAYS * DAY_MS);
}

/** Which 2-year cycle `now` belongs to, counted from the original consent; 0 before the first reminder window. */
export function reminderCycle(grantedAt: Date, now: Date): number {
  if (Number.isNaN(grantedAt.getTime())) return 0;
  let cycle = 0;
  while (cycle < 100 && now.getTime() >= windowOpens(grantedAt, cycle + 1).getTime()) cycle++;
  return cycle;
}

/** Due when the consent still holds, the current cycle's window has opened and no reminder went out in it yet. */
export function reminderDue(row: { status: string; grantedAt: Date | null; reminderAt: Date | null }, now: Date): boolean {
  if (row.status !== "GRANTED" || !row.grantedAt) return false;
  const cycle = reminderCycle(row.grantedAt, now);
  if (cycle === 0) return false;
  return !row.reminderAt || row.reminderAt.getTime() < windowOpens(row.grantedAt, cycle).getTime();
}

/** The start of the reminder window `now` is in; a reminder sent before it belongs to an earlier cycle. */
export function reminderWindowStart(grantedAt: Date, now: Date): Date | null {
  const cycle = reminderCycle(grantedAt, now);
  return cycle ? windowOpens(grantedAt, cycle) : null;
}

/* ---------- one-click unsubscribe link ---------- */

export function normalizeEmail(value: string | null | undefined): string | null {
  const email = (value ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : null;
}

function subkey(purpose: "seal" | "mac", secret: string): Buffer {
  return createHmac("sha256", secret).update(`cri-unsubscribe-v1:${purpose}`).digest();
}

/**
 * Token for /unsubscribe/<token>: the address sealed with AES-256-GCM (so the link never shows the address to analytics
 * or logs) and an HMAC-SHA256 of the lower-case address, both keyed from NEXTAUTH_SECRET. Null without a secret.
 */
export function signUnsubscribeToken(email: string): string | null {
  const secret = process.env.NEXTAUTH_SECRET;
  const address = normalizeEmail(email);
  if (!secret || !address) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", subkey("seal", secret), iv);
  const sealed = Buffer.concat([iv, cipher.update(address, "utf8"), cipher.final(), cipher.getAuthTag()]);
  const mac = createHmac("sha256", subkey("mac", secret)).update(address).digest();
  return `${sealed.toString("base64url")}.${mac.toString("base64url")}`;
}

/** The address a token was made for, or null when it is malformed, altered or signed with another secret. */
export function verifyUnsubscribeToken(token: string | null | undefined): string | null {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret || typeof token !== "string" || token.length > 700) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
  try {
    const sealed = Buffer.from(parts[0], "base64url");
    if (sealed.length < 12 + 16 + 3) return null;
    const decipher = createDecipheriv("aes-256-gcm", subkey("seal", secret), sealed.subarray(0, 12));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    const address = Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()]).toString("utf8");
    const expected = createHmac("sha256", subkey("mac", secret)).update(address).digest();
    const given = Buffer.from(parts[1], "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return normalizeEmail(address);
  } catch {
    return null;
  }
}

export function unsubscribeUrl(email: string): string | null {
  const token = signUnsubscribeToken(email);
  return token ? `${SITE_ORIGIN}/unsubscribe/${token}` : null;
}

/** "a***@example.com" for pages that confirm which address a link belongs to. */
export function maskEmail(email: string): string {
  const [name, domain] = email.split("@");
  if (!domain) return "***";
  return `${name.slice(0, Math.min(2, Math.max(1, name.length - 1)))}${"*".repeat(Math.max(3, name.length - 2))}@${domain}`;
}

/* ---------- recording ---------- */

export type ConsentChoices = Partial<Record<ConsentChannel, boolean>>;
export type ConsentChange = { channel: ConsentChannel; from: ConsentStatus | null; to: ConsentStatus; at: Date };
/** `error`: "invalid" for an unusable address or source (retrying cannot help), "failed" when storing it failed. */
export type RecordResult = { ok: boolean; changes: ConsentChange[]; noticeSent: boolean; error?: "invalid" | "failed" };

/**
 * Records what a person chose, in one transaction: upserts the state per channel (linking the account), and appends a
 * log row for every change. Afterwards, best effort, the result notice for every change (GRANTED, DECLINED or WITHDRAWN:
 * the law asks for one after a consent, a refusal and a withdrawal alike). Never
 * throws: sign-up, onboarding and webhooks carry on whatever happens here. A caller that must not lose a withdrawal
 * (the Resend webhook) checks `ok` and asks to be called again.
 */
export async function recordMarketingConsent(input: {
  email: string;
  userId?: string | null;
  choices: ConsentChoices;
  source: ConsentSource;
  locale?: string | null;
  actor?: string | null;
  note?: string | null;
}): Promise<RecordResult> {
  try {
    const email = normalizeEmail(input.email);
    if (!email || !(CONSENT_SOURCES as readonly string[]).includes(input.source)) return { ok: false, changes: [], noticeSent: false, error: "invalid" };
    const entries = (Object.entries(input.choices) as Array<[ConsentChannel, unknown]>)
      .filter((entry): entry is [ConsentChannel, boolean] => (CONSENT_CHANNELS as readonly string[]).includes(entry[0]) && typeof entry[1] === "boolean");
    if (!entries.length) return { ok: true, changes: [], noticeSent: false };
    const locale = input.locale === "ko" || input.locale === "en" ? input.locale : null;
    const actor = input.actor?.slice(0, 120) || null;
    const note = input.note?.slice(0, 500) || null;
    // Link the account by address when the caller did not know it (unsubscribe link, Resend webhook).
    const userId = input.userId || (await prisma.user.findUnique({ where: { email }, select: { id: true } }))?.id || null;
    const now = new Date();

    const changes = await prisma.$transaction(async (tx) => {
      const existing = await tx.marketingConsent.findMany({ where: { email, channel: { in: entries.map(([channel]) => channel) } } });
      const changed: ConsentChange[] = [];
      for (const [channel, agreed] of entries) {
        const row = existing.find((r) => r.channel === channel) ?? null;
        const current = (row?.status ?? null) as ConsentStatus | null;
        const event = consentEvent(agreed, input.source);
        const next = nextStatus(current, event);
        if (row && next === current) {
          if (userId && !row.userId) await tx.marketingConsent.update({ where: { id: row.id }, data: { userId } });
          continue;
        }
        // A withdrawal shows no consent wording, so it keeps the version of the wording that was agreed to.
        const version = event === "WITHDRAW" ? null : MARKETING_NOTICE_VERSION;
        const data = {
          status: next,
          source: input.source,
          ...(version ? { noticeVersion: version } : {}),
          ...(locale ? { locale } : {}),
          ...(next === "GRANTED" ? { grantedAt: now, withdrawnAt: null, reminderAt: null } : {}),
          ...(next === "WITHDRAWN" ? { withdrawnAt: now } : {}),
          ...(userId ? { userId } : {}),
        };
        if (row) await tx.marketingConsent.update({ where: { id: row.id }, data });
        else await tx.marketingConsent.create({ data: { email, channel, ...data } });
        await tx.marketingConsentLog.create({ data: { email, channel, action: event, source: input.source, noticeVersion: version, locale, userId, actor, note } });
        changed.push({ channel, from: current, to: next, at: now });
      }
      return changed;
    });

    const notice = changes;
    // Resend already suppresses an address that complained; a notice would go to someone who marked us as spam.
    const noticeSent = notice.length && input.source !== "RESEND_COMPLAINT" ? await sendResultNotice(email, notice, input.source) : false;
    return { ok: true, changes, noticeSent };
  } catch (error) {
    console.error("[marketing-consent] could not record:", error instanceof Error ? error.message : error);
    return { ok: false, changes: [], noticeSent: false, error: "failed" };
  }
}

async function sendResultNotice(email: string, changes: ConsentChange[], source: ConsentSource): Promise<boolean> {
  try {
    // The one-click link is offered while any consent of the address still holds.
    const stillGranted = await prisma.marketingConsent.count({ where: { email, status: "GRANTED" } });
    const result = await sendConsentResultNotice({ to: email, changes: changes.map((c) => ({ channel: c.channel, status: c.to, at: c.at })), unsubscribeUrl: stillGranted ? unsubscribeUrl(email) : null });
    if (!result.sent) {
      console.warn(`[marketing-consent] result notice not sent: ${result.error ?? "unknown"}`);
      return false;
    }
    const at = new Date();
    await prisma.marketingConsent.updateMany({ where: { email, channel: { in: changes.map((c) => c.channel) } }, data: { resultNoticeAt: at } });
    await prisma.marketingConsentLog.createMany({ data: changes.map((c) => ({ email, channel: c.channel, action: "RESULT_NOTICE", source, note: `${c.to} ${c.at.toISOString()}` })) });
    return true;
  } catch (error) {
    console.error("[marketing-consent] result notice failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

/** The law allows 14 days for the result notice; a notice that failed at once is retried by the daily cron within them. */
export const RESULT_NOTICE_DAYS = 14;
const SETTLE_MS = 10 * 60_000;

/**
 * Result notices that could not be sent at the moment of the change (email down): every GRANTED, DECLINED or WITHDRAWN state
 * changed in the last 14 days (at least 10 minutes ago, so the immediate send has had its chance) with no notice since.
 * Claimed before sending, so overlapping runs never send twice; a failed send releases the claim. Run by the daily cron.
 */
export async function sendPendingResultNotices(now: Date = new Date()): Promise<{ due: number; sent: number; failed: number }> {
  const since = new Date(now.getTime() - RESULT_NOTICE_DAYS * DAY_MS);
  const settled = new Date(now.getTime() - SETTLE_MS);
  const rows = await prisma.marketingConsent.findMany({
    where: { status: { in: ["GRANTED", "DECLINED", "WITHDRAWN"] }, source: { not: "RESEND_COMPLAINT" }, updatedAt: { gte: since } },
    select: { id: true, email: true, channel: true, status: true, source: true, grantedAt: true, withdrawnAt: true, resultNoticeAt: true, createdAt: true },
  });
  // DECLINED is only ever set when the row is created (a refusal never overrides a consent), so its time is createdAt.
  const changedAt = (row: (typeof rows)[number]) => (row.status === "GRANTED" ? row.grantedAt : row.status === "WITHDRAWN" ? row.withdrawnAt : row.createdAt);
  const pending = rows.filter((row) => {
    const at = changedAt(row);
    return at && at >= since && at <= settled && (!row.resultNoticeAt || row.resultNoticeAt < at);
  });
  const byEmail = new Map<string, typeof pending>();
  for (const row of pending) byEmail.set(row.email, [...(byEmail.get(row.email) ?? []), row]);
  let sent = 0, failed = 0;
  for (const [email, list] of byEmail) {
    const claimed: typeof list = [];
    for (const row of list) {
      const { count } = await prisma.marketingConsent.updateMany({
        where: { id: row.id, status: row.status, OR: [{ resultNoticeAt: null }, { resultNoticeAt: { lt: changedAt(row)! } }] },
        data: { resultNoticeAt: now },
      });
      if (count === 1) claimed.push(row);
    }
    if (!claimed.length) continue;
    const stillGranted = await prisma.marketingConsent.count({ where: { email, status: "GRANTED" } });
    const result = await sendConsentResultNotice({
      to: email,
      changes: claimed.map((row) => ({ channel: row.channel as ConsentChannel, status: row.status as ConsentStatus, at: changedAt(row)! })),
      unsubscribeUrl: stillGranted ? unsubscribeUrl(email) : null,
    });
    if (result.sent) {
      sent++;
      await prisma.marketingConsentLog.createMany({ data: claimed.map((row) => ({ email, channel: row.channel, action: "RESULT_NOTICE", source: "CRON", note: `${row.status} ${changedAt(row)!.toISOString()} (retry)` })) });
    } else {
      failed++;
      for (const row of claimed) await prisma.marketingConsent.updateMany({ where: { id: row.id, resultNoticeAt: now }, data: { resultNoticeAt: row.resultNoticeAt } });
    }
    await new Promise((resolve) => setTimeout(resolve, 550)); // Resend allows ~2 requests per second
  }
  return { due: byEmail.size, sent, failed };
}

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Account deletion: the address's consent state and its log go with the account. Leaving counts as withdrawing
 * advertising consent (KISA guide Q&A 07-10; no advertising after a member leaves, p.19), and once these rows are gone
 * nothing else would remember a refusal. So first the person's customer records (same address as the student or the
 * parent, or linked to the account) are marked as opted out of email, as the Resend webhook does for an unsubscribe;
 * otherwise the next customer audience would treat them as never asked. An administrator can re-enable email in
 * Customers. Throws on failure: run it in the same transaction as the account deletion, before the account goes (its
 * linked consent rows cascade with it), so an account is never deleted while its refusal is lost.
 */
export async function forgetMarketingConsent(input: { email: string | null | undefined; userId?: string | null }, db: Db = prisma): Promise<{ optedOut: number }> {
  const address = normalizeEmail(input.email);
  const match: Prisma.ContactWhereInput[] = [
    ...(address ? [{ email: { equals: address, mode: "insensitive" as const } }, { parentEmail: { equals: address, mode: "insensitive" as const } }] : []),
    ...(input.userId ? [{ userId: input.userId }, { parentUserId: input.userId }] : []),
  ];
  const optedOut = match.length
    ? (await db.contact.updateMany({ where: { OR: match, emailOptOutAt: null }, data: { emailOptOutAt: new Date() } })).count
    : 0;
  if (address) {
    await db.marketingConsent.deleteMany({ where: { email: address } });
    await db.marketingConsentLog.deleteMany({ where: { email: address } });
  }
  return { optedOut };
}

/* ---------- reading ---------- */

export type ConsentRow = { channel: string; status: string; grantedAt: Date | null; withdrawnAt: Date | null; source: string; updatedAt: Date };

/** Consent rows per lower-case address for the given addresses. */
export async function consentRowsByEmail(emails: string[]): Promise<Map<string, ConsentRow[]>> {
  const addresses = [...new Set(emails.map((e) => normalizeEmail(e)).filter((e): e is string => Boolean(e)))];
  const map = new Map<string, ConsentRow[]>();
  if (!addresses.length) return map;
  const rows = await prisma.marketingConsent.findMany({ where: { email: { in: addresses } }, select: { email: true, channel: true, status: true, grantedAt: true, withdrawnAt: true, source: true, updatedAt: true } });
  for (const { email, ...row } of rows) map.set(email, [...(map.get(email) ?? []), row]);
  return map;
}

/** Addresses that may receive advertising email (both consents GRANTED); all of them, or among `emails`. */
export async function advertisableEmails(emails?: string[]): Promise<Set<string>> {
  const scope = emails ? [...new Set(emails.map((e) => normalizeEmail(e)).filter((e): e is string => Boolean(e)))] : null;
  if (scope && !scope.length) return new Set();
  const rows = await prisma.marketingConsent.findMany({
    where: { status: "GRANTED", channel: { in: ["MARKETING_USE", "EMAIL"] }, ...(scope ? { email: { in: scope } } : {}) },
    select: { email: true, channel: true, status: true },
  });
  const byEmail = new Map<string, StatusRow[]>();
  for (const { email, ...row } of rows) byEmail.set(email, [...(byEmail.get(email) ?? []), row]);
  return new Set([...byEmail].filter(([, list]) => canSendAdvertising(list)).map(([email]) => email));
}

/** Addresses that withdrew advertising email (unsubscribe link, profile, Resend, admin): left out of every audience. */
export async function withdrawnEmails(emails: string[]): Promise<Set<string>> {
  const scope = [...new Set(emails.map((e) => normalizeEmail(e)).filter((e): e is string => Boolean(e)))];
  if (!scope.length) return new Set();
  const rows = await prisma.marketingConsent.findMany({ where: { email: { in: scope }, channel: "EMAIL", status: "WITHDRAWN" }, select: { email: true } });
  return new Set(rows.map((row) => row.email));
}

/**
 * Addresses that were asked and did not agree, or took an agreement back: DECLINED or WITHDRAWN on marketing use or on
 * advertising email. That covers "받지 않기" on the dashboard question, a box left unticked at sign-up, a profile switch
 * turned off (either one), the one-click link and Resend. Advertising to recent customers without consent (정보통신망법
 * 제50조①1호) must leave them all out: 제50조② forbids advertising after a refusal or a withdrawal, the customer
 * exception included, and a "no" to the marketing-use consent (개인정보 보호법 제22조①7호) says their data may not be
 * used for marketing at all.
 */
export async function refusedAdvertisingEmails(emails: string[]): Promise<Set<string>> {
  const scope = [...new Set(emails.map((e) => normalizeEmail(e)).filter((e): e is string => Boolean(e)))];
  if (!scope.length) return new Set();
  const rows = await prisma.marketingConsent.findMany({
    where: { email: { in: scope }, channel: { in: [...ASKED_CHANNELS] }, status: { in: ["DECLINED", "WITHDRAWN"] } },
    select: { email: true },
  });
  return new Set(rows.map((row) => row.email));
}

/**
 * Whether the dashboard should ask this member once (MarketingConsentPrompt): students and parents with no recorded
 * answer, never the payment-review account. Null means do not show it.
 */
export async function marketingPromptFor(userId: string | null | undefined): Promise<{ role: "STUDENT" | "PARENT" } | null> {
  if (!userId) return null;
  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, role: true, paymentReviewer: true } });
    if (!user || user.paymentReviewer || (user.role !== "STUDENT" && user.role !== "PARENT")) return null;
    const answered = await prisma.marketingConsent.findFirst({ where: { email: user.email.trim().toLowerCase(), channel: { in: [...ASKED_CHANNELS] } }, select: { id: true } });
    return answered ? null : { role: user.role };
  } catch {
    return null;
  }
}
