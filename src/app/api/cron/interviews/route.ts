import { NextResponse } from "next/server";
import { completePastInterviews, sendDueReminders } from "@/lib/interviews";

/**
 * Vercel Cron (vercel.json: every 15 minutes), production only; Vercel sends `Authorization: Bearer $CRON_SECRET`.
 * 1. Applications at Passed screening whose booked interview has ended move to Interview done (actor "Automatic").
 * 2. One reminder email per booking about 24 hours before (only for bookings made more than a day ahead).
 * Both are safe to repeat: a moved application is no longer at Passed screening, and a reminder is claimed on the slot
 * before it is sent (Resend idempotency keys catch the rest).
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
  console.log(`[cron interviews] done ${completed.completed} (failed ${completed.failed}); reminders ${reminders.sent} (failed ${reminders.failed})`);
  return NextResponse.json({ at: now.toISOString(), interviewsDone: completed, reminders });
}
