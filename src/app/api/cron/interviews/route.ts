import { NextResponse } from "next/server";
import { completePastInterviews, releaseOrphanedBookings, sendDueReminders } from "@/lib/interviews";

/**
 * Vercel Cron (vercel.json: every 15 minutes), production only; Vercel sends `Authorization: Bearer $CRON_SECRET`.
 * 1. Applications at Passed screening whose booked interview has ended move to Interview done (actor "Automatic").
 * 2. One reminder email per booking about 24 hours before (only for bookings made more than a day ahead).
 * 3. Bookings whose application no longer exists (deleted outside the admin actions) are freed and their Google events
 *    deleted.
 * All are safe to repeat: a moved application is no longer at Passed screening, a reminder is claimed on the slot
 * before it is sent (Resend idempotency keys catch the rest) and a slot is released with a conditional update.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const now = new Date();
  const completed = await completePastInterviews(now).catch((error) => {
    console.error("[cron interviews] completion failed:", error instanceof Error ? error.message : error);
    return { completed: 0, failed: -1 };
  });
  const reminders = await sendDueReminders(now).catch((error) => {
    console.error("[cron interviews] reminders failed:", error instanceof Error ? error.message : error);
    return { sent: 0, failed: -1 };
  });
  const orphaned = await releaseOrphanedBookings(now).catch((error) => {
    console.error("[cron interviews] orphan cleanup failed:", error instanceof Error ? error.message : error);
    return -1;
  });
  console.log(`[cron interviews] done ${completed.completed} (failed ${completed.failed}); reminders ${reminders.sent} (failed ${reminders.failed}); orphaned bookings freed ${orphaned}`);
  return NextResponse.json({ at: now.toISOString(), interviewsDone: completed, reminders, orphanedFreed: orphaned });
}
