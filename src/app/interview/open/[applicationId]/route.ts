import { NextResponse, type NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { INTERVIEW_COOKIE, interviewCookieOptions, inviteRef, rememberInviteToken } from "@/lib/interview-link";
import { activeInvite, mayFollowApplication } from "@/lib/interviews";

export const dynamic = "force-dynamic";

/**
 * "Choose your interview time" / "Change or cancel the time" on the applicant's dashboards. The button links here by
 * application id, so the dashboards never put the scheduling token in a link (click events of analytics and ad
 * scripts record link targets). Signed-in applicant, student or linked guardian only; the current link goes into the
 * cookie and the browser is sent on to /interview?v=<ref>, as from the email.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ applicationId: string }> }) {
  const { applicationId } = await params;
  const go = (path: string, query: Record<string, string> = {}) => {
    const url = request.nextUrl.clone();
    url.pathname = path;
    url.search = "";
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const response = NextResponse.redirect(url, 303);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(applicationId)) return go("/dashboard");
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return go("/auth/login", { callbackUrl: `/interview/open/${applicationId}` });
  const app = await prisma.application.findUnique({ where: { id: applicationId }, select: { userId: true, studentId: true } });
  if (!app || !(await mayFollowApplication(session.user.id, app))) return go("/dashboard");
  const invite = await activeInvite(applicationId);
  if (!invite) return go("/dashboard");
  const response = go("/interview", { v: inviteRef(invite.token) });
  response.cookies.set(INTERVIEW_COOKIE, rememberInviteToken(request.cookies.get(INTERVIEW_COOKIE)?.value, invite.token), interviewCookieOptions());
  return response;
}
