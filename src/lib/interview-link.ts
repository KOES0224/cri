import { createHash } from "node:crypto";

/**
 * The applicant's scheduling link without the secret in a page address.
 *
 * The emailed link /interview/<token> is a route handler (src/app/interview/[token]/route.ts) that keeps the token in
 * an httpOnly cookie and redirects (303) to /interview?v=<ref>. No page ever runs at an address that holds the token,
 * so page views, referrers and click events sent to analytics and ad tools (Vercel Analytics, GA4/GTM, Meta Pixel)
 * never carry it. `ref` is a short hash of the token: it picks the right link when one browser holds several (two
 * applications), and it is worth nothing without the cookie. The token stays the only key to view, book or cancel.
 */

export const INTERVIEW_COOKIE = "cri_interview";
/** Tokens remembered per browser (most recent first). */
export const MAX_REMEMBERED_INVITES = 5;
const COOKIE_MAX_AGE = 60 * 60 * 24 * 60;

/** 32 random bytes, base64url: 43 characters. */
export function validInviteToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
}

/** The page reference for a token: 12 characters of its SHA-256, base64url. */
export function inviteRef(token: string): string {
  return createHash("sha256").update(token).digest("base64url").slice(0, 12);
}

export function validInviteRef(ref: unknown): ref is string {
  return typeof ref === "string" && /^[A-Za-z0-9_-]{12}$/.test(ref);
}

/** Tokens stored in the cookie, most recent first; anything malformed is dropped. */
export function readInviteTokens(cookie: string | null | undefined): string[] {
  if (!cookie) return [];
  return Array.from(new Set(cookie.split(".").filter(validInviteToken))).slice(0, MAX_REMEMBERED_INVITES);
}

/** The cookie value after opening `token`: it moves to the front; the oldest drop off past five. */
export function rememberInviteToken(cookie: string | null | undefined, token: string): string {
  return [token, ...readInviteTokens(cookie).filter((other) => other !== token)].slice(0, MAX_REMEMBERED_INVITES).join(".");
}

/** The token a page or action means: the one whose ref matches, or the most recent one when no ref is given. */
export function pickInviteToken(tokens: string[], ref: string | null | undefined): string | null {
  if (ref === undefined || ref === null || ref === "") return tokens[0] ?? null;
  if (!validInviteRef(ref)) return null;
  return tokens.find((token) => inviteRef(token) === ref) ?? null;
}

/** Cookie settings: only sent to /interview pages and actions, never readable by page scripts. */
export function interviewCookieOptions() {
  return { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/interview", maxAge: COOKIE_MAX_AGE };
}

/** The applicant page for a token, as the redirect target: /interview?v=<ref>. */
export function interviewPagePath(token: string): string {
  return `/interview?v=${inviteRef(token)}`;
}
