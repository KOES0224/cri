"use server";

import { getServerSession } from "next-auth";
import { revalidatePath } from "next/cache";
import { Resend } from "resend";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { fullName, splitEmails, validEmail } from "@/lib/contacts";
import { contactWhere, filtersToQuery, parseContactFilters, type ContactFilters } from "@/lib/contact-query";
import { advertisableEmails, refusedAdvertisingEmails, withdrawnEmails } from "@/lib/marketing-consent";

async function admin() {
  const session = await getServerSession(authOptions);
  if (session?.user?.role !== "ADMIN" || !session.user.id) throw new Error("Administrator access required.");
  return { id: session.user.id, name: session.user.name || session.user.email || "Admin" };
}

const editSchema = z.object({
  studentLevel: z.enum(["SCHOOL", "UNIVERSITY"]).nullable(),
  gradYear: z.number().int().min(2000).max(2045).nullable(),
  school: z.string().trim().max(200),
  pinnedNote: z.string().trim().max(2000),
  markReviewed: z.boolean(),
});

export async function updateContact(id: string, input: unknown) {
  const actor = await admin();
  const parsed = editSchema.safeParse(input);
  if (!parsed.success) return { error: "Check the level, year and note before saving." };
  const current = await prisma.contact.findUnique({ where: { id }, select: { studentLevel: true, gradYear: true } });
  if (!current) return { error: "This customer no longer exists." };
  const d = parsed.data;
  const levelChanged = d.studentLevel !== current.studentLevel || d.gradYear !== current.gradYear;
  await prisma.contact.update({ where: { id }, data: {
    studentLevel: d.studentLevel, gradYear: d.gradYear, school: d.school || null, pinnedNote: d.pinnedNote || null,
    ...(levelChanged ? { levelSource: "MANUAL" } : {}),
    ...(d.markReviewed || levelChanged ? { reviewNeeded: false, reviewReason: null, reviewedAt: new Date(), reviewedBy: actor.name } : {}),
  } });
  revalidatePath("/dashboard/contacts");
  return { ok: true };
}

export async function setOptOut(id: string, optOut: boolean) {
  await admin();
  await prisma.contact.update({ where: { id }, data: { emailOptOutAt: optOut ? new Date() : null } });
  revalidatePath("/dashboard/contacts");
  return { ok: true };
}

/** Confirms the given contacts as one family; reuses an existing household id when one of them already has one. */
export async function linkHousehold(ids: string[]) {
  await admin();
  const clean = [...new Set(ids.filter(v => typeof v === "string" && v.length < 64))];
  if (clean.length < 2) return { error: "Pick at least two people to link." };
  const rows = await prisma.contact.findMany({ where: { id: { in: clean } }, select: { id: true, householdId: true } });
  const householdId = rows.find(r => r.householdId)?.householdId ?? `hh_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  await prisma.contact.updateMany({ where: { id: { in: rows.map(r => r.id) } }, data: { householdId } });
  revalidatePath("/dashboard/contacts");
  return { ok: true };
}

export async function unlinkHousehold(id: string) {
  await admin();
  await prisma.contact.update({ where: { id }, data: { householdId: null } });
  revalidatePath("/dashboard/contacts");
  return { ok: true };
}

/* ---------- Resend audiences ---------- */

export type Recipient = { contactId: string; email: string; firstName: string; lastName: string };
const RECIPIENTS = ["STUDENT", "PARENT", "BOTH"] as const;
type RecipientKind = (typeof RECIPIENTS)[number];
/**
 * ADS: advertising (광고) only to addresses that agreed to advertising email (src/lib/marketing-consent.ts).
 * CUSTOMER_ADS: advertising to customers within 6 months after their program ended, about the same kind of program
 * (정보통신망법 제50조①1호). Leaves out every address that was asked and did not agree, or withdrew (제50조②).
 * SERVICE: service information only, never advertising.
 * Addresses that withdrew advertising email are left out of all three, as are opted-out and bounced customers.
 */
const PURPOSES = ["ADS", "CUSTOMER_ADS", "SERVICE"] as const;
type Purpose = (typeof PURPOSES)[number];
const purposeOf = (value: unknown): Purpose => ((PURPOSES as readonly unknown[]).includes(value) ? value as Purpose : "ADS");

function resendClient() {
  const key = process.env.RESEND_API_KEY;
  return key ? new Resend(key) : null;
}

/** The de-duplicated people an audience may contain, always computed here from the stored filters, never taken from the browser. */
async function audienceRecipients(filters: ContactFilters, recipient: RecipientKind, purpose: Purpose): Promise<Recipient[]> {
  const where = await contactWhere(filters);
  const contacts = await prisma.contact.findMany({ where: { AND: [where, { emailOptOutAt: null, emailBouncedAt: null }] }, select: { id: true, email: true, firstName: true, lastName: true, parentEmail: true, parentName: true }, orderBy: [{ lastName: "asc" }, { firstName: "asc" }] });
  const seen = new Set<string>();
  const candidates: Recipient[] = [];
  for (const c of contacts) {
    const own = c.email.trim().toLowerCase();
    if (recipient !== "PARENT" && validEmail(own) && !seen.has(own)) { seen.add(own); candidates.push({ contactId: c.id, email: own, firstName: c.firstName, lastName: c.lastName }); }
    if (recipient !== "STUDENT") {
      const parent = splitEmails(c.parentEmail).primary?.trim().toLowerCase();
      if (parent && !seen.has(parent)) { seen.add(parent); candidates.push({ contactId: c.id, email: parent, firstName: c.parentName || `Parent of ${fullName(c.firstName, c.lastName)}`, lastName: "" }); }
    }
  }
  const emails = candidates.map((r) => r.email);
  const withdrawn = await withdrawnEmails(emails);
  const allowed = purpose === "ADS" ? await advertisableEmails(emails) : null;
  const refused = purpose === "CUSTOMER_ADS" ? await refusedAdvertisingEmails(emails) : null;
  return candidates.filter((r) => !withdrawn.has(r.email) && (!allowed || allowed.has(r.email)) && (!refused || !refused.has(r.email)));
}

function storedAudience(sync: { filters: unknown; recipient: string }) {
  const stored = (sync.filters && typeof sync.filters === "object" ? sync.filters : {}) as Record<string, string>;
  const { purpose, ...filters } = stored;
  return {
    filters: parseContactFilters(filters),
    recipient: ((RECIPIENTS as readonly string[]).includes(sync.recipient) ? sync.recipient : "STUDENT") as RecipientKind,
    purpose: purposeOf(purpose),
  };
}

/** Creates an empty Resend audience for the filtered contacts and returns the de-duplicated recipients to push. */
export async function startAudienceSync(input: { filters: Record<string, string>; recipient: string; name: string; purpose?: string }) {
  const actor = await admin();
  const resend = resendClient();
  if (!resend) return { error: "RESEND_API_KEY is not set on the server, so audiences cannot be created." };
  const recipient = (RECIPIENTS as readonly string[]).includes(input.recipient) ? input.recipient as RecipientKind : "STUDENT";
  const purpose = purposeOf(input.purpose);
  const name = String(input.name || "").trim().slice(0, 120) || `CRI customers ${new Date().toISOString().slice(0, 10)}`;
  const filters: ContactFilters = parseContactFilters(input.filters || {});
  const recipients = await audienceRecipients(filters, recipient, purpose);
  if (!recipients.length) return { error: {
    ADS: "Nobody matching these filters has agreed to advertising email. Opted-out, bounced and withdrawn addresses are excluded too.",
    CUSTOMER_ADS: "Nobody matching these filters may receive customer advertising: people who did not agree when asked or withdrew are left out, as are opted-out and bounced addresses.",
    SERVICE: "No mailable people match these filters (opted-out, bounced and withdrawn addresses are excluded).",
  }[purpose] };
  const created = await resend.audiences.create({ name });
  if (created.error || !created.data?.id) return { error: `Resend refused to create the audience: ${created.error?.message ?? "unknown error"}` };
  const log = await prisma.contactAudienceSync.create({ data: { name, recipient, filters: { ...filtersToQuery(filters), purpose }, audienceId: created.data.id, total: recipients.length, createdBy: actor.name } });
  return { syncId: log.id, audienceId: created.data.id, recipients };
}

/**
 * Adds a small batch of recipients to the audience; the browser loops over batches so no request runs long. Each address
 * must still belong to the audience as computed on the server. Contacts are created without touching Resend's own
 * unsubscribe flag, so someone who unsubscribed there stays unsubscribed.
 */
export async function pushAudienceBatch(syncId: string, batch: Recipient[]) {
  await admin();
  const resend = resendClient();
  if (!resend) return { error: "RESEND_API_KEY is not set." };
  const sync = await prisma.contactAudienceSync.findUnique({ where: { id: String(syncId) } });
  if (!sync?.audienceId || !(RECIPIENTS as readonly string[]).includes(sync.recipient)) return { error: "Unknown audience." };
  const stored = storedAudience(sync);
  const allowed = new Map((await audienceRecipients(stored.filters, stored.recipient, stored.purpose)).map((r) => [r.email, r]));
  let added = 0, existing = 0; const failed: string[] = [];
  for (const item of (Array.isArray(batch) ? batch : []).slice(0, 10)) {
    const email = String(item?.email ?? "").trim().toLowerCase();
    const r = allowed.get(email);
    if (!r) { failed.push(`${email.slice(0, 80)}: not in this audience any more`); continue; }
    const res = await resend.contacts.create({ audienceId: sync.audienceId, email: r.email, firstName: r.firstName?.slice(0, 50) || undefined, lastName: r.lastName?.slice(0, 50) || undefined });
    if (!res.error) added++;
    else if (/already exists/i.test(res.error.message)) existing++;
    else failed.push(`${r.email}: ${res.error.message}`);
    await new Promise(resolve => setTimeout(resolve, 550)); // Resend allows ~2 requests per second
  }
  await prisma.contactAudienceSync.update({ where: { id: sync.id }, data: { added: { increment: added + existing }, failed: { increment: failed.length } } });
  return { added, existing, failed };
}

export async function finishAudienceSync(syncId: string, status: "DONE" | "FAILED") {
  await admin();
  await prisma.contactAudienceSync.update({ where: { id: syncId }, data: { status } });
  revalidatePath("/dashboard/contacts");
  return { ok: true };
}
