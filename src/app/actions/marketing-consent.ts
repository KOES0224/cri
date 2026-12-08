"use server";

import { getServerSession } from "next-auth";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { Resend } from "resend";
import { authOptions } from "@/lib/auth";
import { requireAdmin } from "@/lib/admin";
import { prisma } from "@/lib/prisma";
import { allowRequest } from "@/lib/request-limit";
import { csvDocument } from "@/lib/csv";
import { clientIp } from "@/lib/googlebot";
import { kstDate } from "@/lib/marketing-mail";
import {
  ASKED_CHANNELS,
  CONSENT_CHANNELS,
  advertisableEmails,
  consentRowsByEmail,
  normalizeEmail,
  recordMarketingConsent,
  verifyUnsubscribeToken,
  type ConsentChannel,
  type ConsentChoices,
  type ConsentSource,
} from "@/lib/marketing-consent";

/**
 * Server actions for advertising consent (rules in src/lib/marketing-consent.ts). Member actions act only on the
 * signed-in account (never an id from the browser); admin actions require an administrator; the unsubscribe link
 * needs no login and is rate-limited per address and IP.
 */

export type MyConsentRow = { channel: string; status: string; grantedAt: string | null; withdrawnAt: string | null };

const locale = (value: unknown) => (value === "ko" ? "ko" : "en");

function askedChoices(input: unknown): ConsentChoices {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const choices: ConsentChoices = {};
  for (const channel of ASKED_CHANNELS) if (typeof raw[channel] === "boolean") choices[channel] = raw[channel] as boolean;
  return choices;
}

async function signedInMember() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return null;
  return prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, email: true, role: true } });
}

async function myRows(email: string): Promise<MyConsentRow[]> {
  const rows = (await consentRowsByEmail([email])).get(email.trim().toLowerCase()) ?? [];
  return rows.map((row) => ({ channel: row.channel, status: row.status, grantedAt: row.grantedAt?.toISOString() ?? null, withdrawnAt: row.withdrawnAt?.toISOString() ?? null }));
}

async function recordForMember(input: unknown, source: Extract<ConsentSource, "PROFILE" | "DASHBOARD_PROMPT">, lang: unknown) {
  const user = await signedInMember();
  if (!user) return { ok: false as const, error: "unauthorized" };
  const choices = askedChoices(input);
  if (!Object.keys(choices).length) return { ok: false as const, error: "form" };
  // Every change sends a confirmation email, so repeated toggling is capped.
  if (!await allowRequest("marketing-consent", user.id, 20, 3600)) return { ok: false as const, error: "rate" };
  const result = await recordMarketingConsent({ email: user.email, userId: user.id, choices, source, locale: locale(lang) });
  if (!result.ok) return { ok: false as const, error: "server" };
  revalidatePath("/dashboard/profile");
  return { ok: true as const, noticeSent: result.noticeSent, rows: await myRows(user.email) };
}

/** Profile switches ("광고성 정보 수신"): on grants, off withdraws. */
export async function setMyMarketingConsent(input: { MARKETING_USE?: boolean; EMAIL?: boolean }, lang?: string) {
  return recordForMember(input, "PROFILE", lang);
}

/** The one-time dashboard question for members never asked: unticked boxes record "declined". */
export async function answerMarketingPrompt(input: { MARKETING_USE?: boolean; EMAIL?: boolean }, lang?: string) {
  return recordForMember(input, "DASHBOARD_PROMPT", lang);
}

export type UnsubscribeResult = { status: "done" | "already" | "invalid" | "rate" | "error"; processedAt?: string; noticeSent?: boolean };

/** One-click withdrawal from the link in our emails: no login; withdraws every advertising consent of the address. */
export async function unsubscribeByToken(token: string, lang?: string): Promise<UnsubscribeResult> {
  const email = verifyUnsubscribeToken(token);
  if (!email) return { status: "invalid" };
  let ip = "unknown";
  try { ip = clientIp(await headers()) ?? "unknown"; } catch {}
  if (!await allowRequest("unsubscribe-ip", ip, 30, 3600) || !await allowRequest("unsubscribe", email, 10, 3600)) return { status: "rate" };
  const existing = await prisma.marketingConsent.findMany({ where: { email }, select: { channel: true } });
  const channels = new Set<ConsentChannel>([...ASKED_CHANNELS, ...existing.map((row) => row.channel as ConsentChannel).filter((c) => (CONSENT_CHANNELS as readonly string[]).includes(c))]);
  const result = await recordMarketingConsent({ email, choices: Object.fromEntries([...channels].map((c) => [c, false])), source: "UNSUBSCRIBE_LINK", locale: locale(lang) });
  if (!result.ok) return { status: "error" };
  if (!result.changes.length) return { status: "already" };
  return { status: "done", processedAt: result.changes[0].at.toISOString(), noticeSent: result.noticeSent };
}

/* ---------- admin ---------- */

async function adminName(id: string) {
  const admin = await prisma.user.findUnique({ where: { id }, select: { name: true, email: true } });
  return admin?.name || admin?.email || "Admin";
}

/** Shortest note accepted for an administrator's withdrawal ("how did they ask?"; the form says minLength 3 too). */
const ADMIN_WITHDRAW_NOTE_MIN = 3;

/**
 * Records a withdrawal someone asked for by phone or email (People → person → "Withdraw on their request", a two-step
 * form). The note on how the request came in is required and kept in the consent log, which otherwise records the
 * withdrawal as the member's own request. Sends them the result notice. Only the member can agree again.
 */
export async function adminWithdrawMarketingConsent(formData: FormData) {
  const admin = await requireAdmin();
  const userId = String(formData.get("userId") || "");
  const how = String(formData.get("note") || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (how.length < ADMIN_WITHDRAW_NOTE_MIN) return;
  const user = userId ? await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true } }) : null;
  if (!user) return;
  const existing = await prisma.marketingConsent.findMany({ where: { email: user.email.trim().toLowerCase() }, select: { channel: true } });
  const channels = new Set<string>([...ASKED_CHANNELS, ...existing.map((row) => row.channel)]);
  await recordMarketingConsent({
    email: user.email,
    userId: user.id,
    choices: Object.fromEntries([...channels].filter((c) => (CONSENT_CHANNELS as readonly string[]).includes(c)).map((c) => [c, false])),
    source: "ADMIN",
    actor: await adminName(admin.id),
    note: `On the member's request: ${how}`,
  });
  revalidatePath(`/dashboard/users/${user.id}`);
  revalidatePath("/dashboard/users");
}

/** Members who may receive advertising email (both consents), newest first. Payment-review accounts are left out. */
async function agreedMembers() {
  const emails = [...await advertisableEmails()];
  if (!emails.length) return [];
  const users = await prisma.user.findMany({
    where: { email: { in: emails, mode: "insensitive" }, paymentReviewer: false },
    select: { id: true, name: true, email: true, role: true, isAgency: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const consent = await consentRowsByEmail(users.map((u) => u.email));
  return users.map((user) => {
    const rows = consent.get(user.email.trim().toLowerCase()) ?? [];
    const granted = (channel: string) => rows.find((row) => row.channel === channel && row.status === "GRANTED");
    return { ...user, marketingUse: granted("MARKETING_USE"), emailAds: granted("EMAIL") };
  });
}

/** CSV of members who agreed to advertising email (name, email, role, consent dates in Korea time). */
export async function exportAgreedMembersCsv() {
  await requireAdmin();
  const members = await agreedMembers();
  const date = (d: Date | null | undefined) => (d ? kstDate(d, "en") : "");
  const role = (m: { role: string; isAgency: boolean }) => (m.role === "PARENT" ? (m.isAgency ? "Agency" : "Parent") : m.role === "STUDENT" ? "Student" : "Admin");
  const csv = csvDocument([
    ["Name", "Email", "Role", "Marketing use agreed (KST)", "Advertising email agreed (KST)", "Where", "Joined (KST)"],
    ...members.map((m) => [m.name ?? "", m.email, role(m), date(m.marketingUse?.grantedAt), date(m.emailAds?.grantedAt), m.emailAds?.source ?? "", date(m.createdAt)]),
  ]);
  return { filename: `cri-members-email-ads-${new Date().toISOString().slice(0, 10)}.csv`, csv, count: members.length };
}

function resendClient() {
  const key = process.env.RESEND_API_KEY;
  return key ? new Resend(key) : null;
}

export type MemberRecipient = { email: string; firstName: string; lastName: string };

/** Creates a Resend audience for the members who agreed to advertising email; the list is computed here, on the server. */
export async function startMemberAudienceSync(input: { name: string }) {
  const admin = await requireAdmin();
  const resend = resendClient();
  if (!resend) return { error: "RESEND_API_KEY is not set on the server, so audiences cannot be created." };
  const members = await agreedMembers();
  if (!members.length) return { error: "No member has agreed to advertising email yet." };
  const name = String(input?.name || "").trim().slice(0, 120) || `CRI members · email ads · ${new Date().toISOString().slice(0, 10)}`;
  const created = await resend.audiences.create({ name });
  if (created.error || !created.data?.id) return { error: `Resend refused to create the audience: ${created.error?.message ?? "unknown error"}` };
  const log = await prisma.contactAudienceSync.create({ data: { name, recipient: "MEMBERS", filters: { purpose: "ADS", source: "people" }, audienceId: created.data.id, total: members.length, createdBy: await adminName(admin.id) } });
  const recipients: MemberRecipient[] = members.map((m) => ({ email: m.email.trim().toLowerCase(), firstName: (m.name ?? "").slice(0, 50), lastName: "" }));
  return { syncId: log.id, audienceId: created.data.id, recipients };
}

/**
 * Adds up to 10 members to the audience. Each address is checked again here (still a member who agreed to advertising
 * email), so the browser cannot add anyone else. Contacts are created without touching Resend's unsubscribe flag.
 */
export async function pushMemberAudienceBatch(syncId: string, batch: MemberRecipient[]) {
  await requireAdmin();
  const resend = resendClient();
  if (!resend) return { error: "RESEND_API_KEY is not set." };
  const sync = await prisma.contactAudienceSync.findUnique({ where: { id: String(syncId) } });
  if (!sync?.audienceId || sync.recipient !== "MEMBERS") return { error: "Unknown audience." };
  const wanted = (Array.isArray(batch) ? batch : []).slice(0, 10);
  const allowed = new Map((await agreedMembers()).map((m) => [m.email.trim().toLowerCase(), m]));
  let added = 0, existing = 0;
  const failed: string[] = [];
  for (const item of wanted) {
    const email = normalizeEmail(item?.email);
    const member = email ? allowed.get(email) : undefined;
    if (!email || !member) { failed.push(`${String(item?.email ?? "").slice(0, 80)}: not an agreed member`); continue; }
    const res = await resend.contacts.create({ audienceId: sync.audienceId, email, firstName: (member.name ?? "").slice(0, 50) || undefined });
    if (!res.error) added++;
    else if (/already exists/i.test(res.error.message)) existing++;
    else failed.push(`${email}: ${res.error.message}`);
    await new Promise((resolve) => setTimeout(resolve, 550)); // Resend allows ~2 requests per second
  }
  await prisma.contactAudienceSync.update({ where: { id: sync.id }, data: { added: { increment: added + existing }, failed: { increment: failed.length } } });
  return { added, existing, failed };
}

export async function finishMemberAudienceSync(syncId: string, status: "DONE" | "FAILED") {
  await requireAdmin();
  await prisma.contactAudienceSync.updateMany({ where: { id: String(syncId), recipient: "MEMBERS" }, data: { status: status === "FAILED" ? "FAILED" : "DONE" } });
  revalidatePath("/dashboard/users");
  return { ok: true };
}
