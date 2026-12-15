import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { admissionState, type ProgramLike } from "@/lib/program-policy";

/**
 * Late applications: after a program closes (status not OPEN), admissions can hand a family a link that still lets
 * them apply. The link is /apply/late/<program id>/<key>; the key is an HMAC of the program id with NEXTAUTH_SECRET,
 * so every program has one fixed link and nobody can make one without the secret. Opening it puts the key in an
 * httpOnly cookie and sends the browser to the normal application, so sign-up and sign-in on the way keep it.
 * The application lands in the usual list; its submitted date (after the deadline) and `lateLink: true` in its form
 * JSON tell admissions it came this way. A program whose dates have passed (ENDED) takes no applications even here.
 */
export const LATE_COOKIE = "cri_late_apply";
const MAX_PROGRAMS = 10;

function secret(): string {
  const value = process.env.NEXTAUTH_SECRET;
  if (!value) throw new Error("NEXTAUTH_SECRET is not set");
  return value;
}

export function lateApplicationKey(programId: string): string {
  return createHmac("sha256", secret()).update(`late-application:${programId}`).digest("base64url").slice(0, 24);
}

export function lateApplicationKeyValid(programId: string, key: string | null | undefined): boolean {
  if (!programId || !key) return false;
  const expected = Buffer.from(lateApplicationKey(programId));
  const given = Buffer.from(key);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export function lateApplicationPath(programId: string): string {
  return `/apply/late/${encodeURIComponent(programId)}/${lateApplicationKey(programId)}`;
}

/** Cookie value: `<program id>.<key>` entries joined by `~`, newest first. */
function parseCookie(value: string | undefined): Map<string, string> {
  const entries = new Map<string, string>();
  for (const part of (value || "").split("~")) {
    const dot = part.indexOf(".");
    if (dot > 0) entries.set(part.slice(0, dot), part.slice(dot + 1));
  }
  return entries;
}

export function rememberLateKey(current: string | undefined, programId: string, key: string): string {
  const entries = parseCookie(current);
  entries.delete(programId);
  return [[programId, key], ...entries].slice(0, MAX_PROGRAMS).map(([id, k]) => `${id}.${k}`).join("~");
}

export function lateCookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge: 60 * 60 * 24 * 60 };
}

export function lateKeyInCookie(cookieValue: string | undefined, programId: string): boolean {
  return lateApplicationKeyValid(programId, parseCookie(cookieValue).get(programId));
}

/**
 * Whether this visitor may apply to the program now: it is OPEN, or it is CLOSED and this browser opened the
 * program's late link. Use it wherever applications are started, saved or submitted.
 */
export async function applicationAccess(program: ProgramLike & { id: string }): Promise<{ open: boolean; late: boolean }> {
  if (admissionState(program) !== "CLOSED") return accessWithCookie(program, undefined);
  let value: string | undefined;
  try { value = (await cookies()).get(LATE_COOKIE)?.value; } catch { value = undefined; }
  return accessWithCookie(program, value);
}

/** The rule behind applicationAccess, given the cookie's value. */
export function accessWithCookie(program: ProgramLike & { id: string }, cookieValue: string | undefined, now: Date = new Date()): { open: boolean; late: boolean } {
  const state = admissionState(program, now);
  if (state === "OPEN") return { open: true, late: false };
  const late = state === "CLOSED" && lateKeyInCookie(cookieValue, program.id);
  return { open: late, late };
}
