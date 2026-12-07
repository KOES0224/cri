import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendConsentReminder, type NoticeChannel } from "@/lib/marketing-mail";
import { AD_CHANNELS, REMINDER_LEAD_DAYS, reminderDue, reminderWindowStart, sendPendingResultNotices, unsubscribeUrl } from "@/lib/marketing-consent";

/**
 * Vercel Cron (vercel.json, daily 01:00 UTC = 10:00 KST), production only; Vercel sends `Authorization: Bearer
 * $CRON_SECRET`. Sends the 2-year reminder of advertising consent (정보통신망법 제50조⑧): once per cycle, in the 30 days
 * before each 2-year anniversary of the original consent, one email per address listing every consent and its date.
 * Each due row is claimed before sending (reminderAt set in a conditional update), so overlapping or repeated runs never
 * send twice; a failed send releases the claim and the next run tries again. Resend idempotency keys back this up.
 * The same run retries consent result notices that could not be sent at the moment of the change (14-day limit).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const DAY_MS = 86_400_000;
/** Resend allows about two requests a second. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 550));

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const now = new Date();
  const reminders = await sendDueReminders(now);
  const notices = await sendPendingResultNotices(now);
  console.log(`[cron marketing] result notices retried: ${notices.sent} sent, ${notices.failed} failed, ${notices.due} due`);
  return NextResponse.json({ job: "marketing", reminders, notices });
}

async function sendDueReminders(now: Date) {
  // Only consents at least 2 years minus the lead time old can be due.
  const oldest = new Date(now.getTime() - (2 * 365 - REMINDER_LEAD_DAYS - 2) * DAY_MS);
  const candidates = await prisma.marketingConsent.findMany({
    where: { status: "GRANTED", channel: { in: [...AD_CHANNELS] }, grantedAt: { not: null, lte: oldest } },
    select: { id: true, email: true, channel: true, grantedAt: true, reminderAt: true, status: true },
  });
  const due = candidates.filter((row) => reminderDue(row, now));
  const byEmail = new Map<string, typeof due>();
  for (const row of due) byEmail.set(row.email, [...(byEmail.get(row.email) ?? []), row]);

  let sent = 0, failed = 0, skipped = 0;
  for (const [email, rows] of byEmail) {
    // Claim: only rows still unreminded in this cycle move; a concurrent run finds nothing left to claim.
    const claimed: typeof rows = [];
    for (const row of rows) {
      const opens = reminderWindowStart(row.grantedAt!, now)!;
      const { count } = await prisma.marketingConsent.updateMany({
        where: { id: row.id, status: "GRANTED", OR: [{ reminderAt: null }, { reminderAt: { lt: opens } }] },
        data: { reminderAt: now },
      });
      if (count === 1) claimed.push(row);
    }
    if (!claimed.length) { skipped++; continue; }
    const granted = await prisma.marketingConsent.findMany({ where: { email, status: "GRANTED", grantedAt: { not: null } }, select: { channel: true, grantedAt: true }, orderBy: { channel: "asc" } });
    const cycleKey = claimed.map((row) => reminderWindowStart(row.grantedAt!, now)!.toISOString().slice(0, 10)).sort()[0];
    const result = await sendConsentReminder({
      to: email,
      items: granted.map((row) => ({ channel: row.channel as NoticeChannel, grantedAt: row.grantedAt! })),
      unsubscribeUrl: unsubscribeUrl(email),
      cycleKey,
    });
    if (result.sent) {
      sent++;
      await prisma.marketingConsentLog.createMany({ data: claimed.map((row) => ({ email, channel: row.channel, action: "REMINDER_NOTICE", source: "CRON", note: `cycle from ${cycleKey}` })) });
    } else {
      failed++;
      // Release the claim so the next daily run tries again.
      for (const row of claimed) await prisma.marketingConsent.updateMany({ where: { id: row.id, reminderAt: now }, data: { reminderAt: row.reminderAt } });
    }
    await pause();
  }
  console.log(`[cron marketing] reminders: ${sent} sent, ${failed} failed, ${skipped} already claimed, ${byEmail.size} due`);
  return { due: byEmail.size, sent, failed, skipped };
}
