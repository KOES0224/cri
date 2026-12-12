import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifySvixSignature } from "@/lib/svix";
import { recordMarketingConsent, type RecordResult } from "@/lib/marketing-consent";
import { markLetterBounced } from "@/lib/admission-offers";

/**
 * Resend webhook (dashboard → Webhooks → https://criglobal.org/api/webhooks/resend) with RESEND_WEBHOOK_SECRET set in Vercel.
 * Subscribe to contact.updated, email.bounced and email.complained. Unsubscribes and bounces are written back to the
 * customer directory so the next audience sync skips those people. An unsubscribe also withdraws the address's
 * advertising-email consent (src/lib/marketing-consent.ts) and sends the result notice the law asks for; a spam complaint
 * withdraws it without a notice (Resend suppresses complainers). A withdrawal that could not be stored is answered with
 * 500, so Resend delivers the event again; every write here is idempotent, so a repeat is safe.
 * A bounce of an acceptance letter (matched by the email id Resend gave when it was sent) is marked on that letter, so
 * the Applications list shows it instead of "emailed" (src/lib/admission-offers.ts).
 */
export const dynamic = "force-dynamic";

/** A bounce the provider will try again (a full mailbox, a busy server): its pages call it "Transient" in one place and "Temporary" in another. */
const SOFT_BOUNCE = /^(transient|temporary)$/i;

type Event = { type?: string; data?: { email_id?: string; email?: string; unsubscribed?: boolean; to?: string[] | string; bounce?: { type?: string } } };

export async function POST(request: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Webhook secret not configured" }, { status: 503 });
  const raw = await request.text();
  const ok = verifySvixSignature(secret, { id: request.headers.get("svix-id"), timestamp: request.headers.get("svix-timestamp"), signature: request.headers.get("svix-signature") }, raw);
  if (!ok) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  let event: Event;
  try { event = JSON.parse(raw); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const emails = (event.data?.to ? (Array.isArray(event.data.to) ? event.data.to : [event.data.to]) : [event.data?.email]).filter((e): e is string => typeof e === "string" && e.includes("@")).map(e => e.toLowerCase());
  if (!emails.length) return NextResponse.json({ ok: true, ignored: true });
  const now = new Date();
  const withdrawals: RecordResult[] = [];
  if ((event.type === "contact.updated" || event.type === "contact.created") && event.data?.unsubscribed === true) {
    await prisma.contact.updateMany({ where: { OR: [{ email: { in: emails } }, { parentEmail: { in: emails } }], emailOptOutAt: null }, data: { emailOptOutAt: now } });
    for (const email of emails) withdrawals.push(await recordMarketingConsent({ email, choices: { EMAIL: false }, source: "RESEND_UNSUBSCRIBE" }));
  } else if (event.type === "email.complained") {
    await prisma.contact.updateMany({ where: { OR: [{ email: { in: emails } }, { parentEmail: { in: emails } }], emailOptOutAt: null }, data: { emailOptOutAt: now } });
    for (const email of emails) withdrawals.push(await recordMarketingConsent({ email, choices: { EMAIL: false }, source: "RESEND_COMPLAINT" }));
  } else if (event.type === "email.bounced" && !SOFT_BOUNCE.test(String(event.data?.bounce?.type ?? ""))) {
    if (typeof event.data?.email_id === "string") await markLetterBounced(event.data.email_id, emails, now);
    await prisma.contact.updateMany({ where: { email: { in: emails }, emailBouncedAt: null }, data: { emailBouncedAt: now } });
    const parents = await prisma.contact.findMany({ where: { parentEmail: { in: emails } }, select: { id: true, pinnedNote: true } });
    for (const p of parents) if (!p.pinnedNote?.includes("Parent email bounced")) await prisma.contact.update({ where: { id: p.id }, data: { pinnedNote: [p.pinnedNote, `Parent email bounced (${now.toISOString().slice(0, 10)})`].filter(Boolean).join("\n") } });
  }
  // Never acknowledge a withdrawal that was not stored: the address would stay in advertising lists and get no notice.
  if (withdrawals.some((result) => result.error === "failed")) return NextResponse.json({ error: "Could not record the withdrawal" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
