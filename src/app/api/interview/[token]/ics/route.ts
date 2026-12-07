import { prisma } from "@/lib/prisma";
import { stepOf } from "@/lib/application-pipeline";
import { interviewIcs, interviewUrl, loadInterviewApplication, validInviteToken } from "@/lib/interviews";

export const dynamic = "force-dynamic";

/** "Add to calendar" on /interview/<token>: the booked interview as an .ics file (same UID as the email attachment). */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!validInviteToken(token)) return notFound();
  const invite = await prisma.interviewInvite.findUnique({ where: { token } });
  if (!invite || invite.revokedAt) return notFound();
  const [app, slot] = await Promise.all([
    loadInterviewApplication(invite.applicationId),
    prisma.interviewSlot.findUnique({ where: { applicationId: invite.applicationId } }),
  ]);
  if (!app || !slot || stepOf(app.status, app.stage) !== "SCREENED") return notFound();
  const body = interviewIcs({ slot: { id: slot.id, startsAt: slot.startsAt, endsAt: slot.endsAt, bookedAt: slot.bookedAt, meetingLink: slot.meetingUrl || slot.meetLink }, programTitle: app.programTitle, url: interviewUrl(token) });
  return new Response(body, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'attachment; filename="cri-interview.ics"',
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
