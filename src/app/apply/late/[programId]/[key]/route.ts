import { NextResponse, type NextRequest } from "next/server";
import { LATE_COOKIE, lateApplicationKeyValid, lateCookieOptions, rememberLateKey } from "@/lib/late-application";

export const dynamic = "force-dynamic";

/**
 * The late-application link admissions hands out after a program closes (src/lib/late-application.ts). It renders
 * nothing: a valid key goes into an httpOnly cookie and the browser goes on to the normal application, so the key
 * never sits in an address that analytics or ad scripts can read. An invalid key goes to the programs list.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ programId: string; key: string }> }) {
  const { programId, key } = await params;
  const target = request.nextUrl.clone();
  target.search = "";
  if (!lateApplicationKeyValid(programId, key)) {
    target.pathname = "/research";
    return noStore(NextResponse.redirect(target, 303));
  }
  target.pathname = "/apply";
  target.searchParams.set("programId", programId);
  const response = NextResponse.redirect(target, 303);
  response.cookies.set(LATE_COOKIE, rememberLateKey(request.cookies.get(LATE_COOKIE)?.value, programId, key), lateCookieOptions());
  return noStore(response);
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex");
  return response;
}
