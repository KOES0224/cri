import { NextResponse, type NextRequest } from "next/server";
import { INTERVIEW_COOKIE, interviewCookieOptions, interviewPagePath, rememberInviteToken, validInviteToken } from "@/lib/interview-link";

export const dynamic = "force-dynamic";

/**
 * The link in the interview emails, /interview/<token>. It renders nothing: the token goes into an httpOnly cookie and
 * the browser is sent on to /interview?v=<ref> (src/lib/interview-link.ts), so no page, and no analytics or ad script
 * on it, ever sees the token in its address. The page checks the token against the database.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const target = request.nextUrl.clone();
  target.search = "";
  if (!validInviteToken(token)) {
    target.pathname = "/interview";
    target.searchParams.set("link", "invalid");
    return noStore(NextResponse.redirect(target, 303));
  }
  const page = new URL(interviewPagePath(token), target);
  const response = NextResponse.redirect(page, 303);
  response.cookies.set(INTERVIEW_COOKIE, rememberInviteToken(request.cookies.get(INTERVIEW_COOKIE)?.value, token), interviewCookieOptions());
  return noStore(response);
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex");
  return response;
}
