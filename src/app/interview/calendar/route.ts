import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { stepOf } from "@/lib/application-pipeline";
import { INTERVIEW_COOKIE, pickInviteToken, readInviteTokens } from "@/lib/interview-link";
import { interviewIcs, interviewUrl, loadInterviewApplication } from "@/lib/interviews";
import { effectiveMeetingLink } from "@/lib/interview-meeting";

export const dynamic = "force-dynamic";

/**
 * "Add to calendar" on /interview: the booked interview as an .ics file (same UID as the email attachment). The link is
 * /interview/calendar?v=<ref>; the token comes from the cookie the emailed link set (src/lib/interview-link.ts).
 * The meeting link in it is the one the page shows: the time's own, else the booking's stored one, else the default.
 */
export async function GET(request: Request) {
  const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const ref = new URL(request.url).searchParams.get("v");
  const token = pickInviteToken(readInviteTokens((await cookies()).get(INTERVIEW_COOKIE)?.value), ref);
  if (!token) return notFound();
  const invite = await prisma.interviewInvite.findUnique({ where: { token } });
  if (!invite || invite.revokedAt) return notFound();
  const [app, slot] = await Promise.all([
    loadInterviewApplication(invite.applicationId),
    prisma.interviewSlot.findUnique({ where: { applicationId: invite.applicationId } }),
  ]);
  if (!app || !slot || stepOf(app.status, app.stage) !== "SCREENED") return notFound();
  const body = interviewIcs({ slot: { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, bookedAt: slot.bookedAt, meetingLink: effectiveMeetingLink(slot) }, programTitle: app.programTitle, url: interviewUrl(token) });
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="cri-interview.ics"',
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
