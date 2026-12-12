import { checkMeetingUrl } from "@/lib/interview-slots";

/**
 * Where interviews take place. A time's meeting link is, in this order: its own fixed link (typed when the time was
 * added), the link already issued for a booking (a Google Meet room, or the default as it was when the booking was
 * made), else the default link.
 *
 * The default is the environment variable INTERVIEW_MEETING_URL (server only, the same pattern as WEBINAR_JOIN_URL;
 * never NEXT_PUBLIC, never in the repository): one Zoom room for every interview time without a link of its own.
 * With it set, a booking gets no Google Meet room. Because every applicant receives the same link, the room must have
 * Zoom's Waiting Room on and must not expire; treat the link as known to every past applicant.
 *
 * Emails and pages say "Zoom" only when every time concerned really carries a zoom.us link (`interviewMedium`,
 * `offerMedium`); otherwise they keep the neutral "online interview". The pure helpers here are safe in client
 * components; only `defaultMeeting` (and the helpers that fall back to it when no default is passed in) reads the
 * environment.
 */

/** An https link on zoom.us or one of its subdomains (us02web.zoom.us …). */
export function isZoomUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "https:" && (host === "zoom.us" || host.endsWith(".zoom.us"));
  } catch { return false; }
}

/** A Google Meet room (https://meet.google.com/…): the one kind of link that belongs to a booking's calendar event. */
export function isGoogleMeetUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "meet.google.com";
  } catch { return false; }
}

export type InterviewMedium = "zoom" | "online";

/** "zoom" only when there is at least one link and every one of them is a Zoom link. */
export function interviewMedium(links: Array<string | null | undefined>): InterviewMedium {
  return links.length > 0 && links.every(isZoomUrl) ? "zoom" : "online";
}

export type DefaultMeeting = {
  /** The usable default link, or null when none is set or the value is unusable. */
  url: string | null;
  zoom: boolean;
  /** Set when INTERVIEW_MEETING_URL has a value that cannot be used (it is then ignored, as if not set). */
  problem: string | null;
};

/**
 * The default meeting link from INTERVIEW_MEETING_URL: any full https address except a Google Meet room; an unusable
 * value is ignored and reported. A Meet link is refused because a stored meet.google.com link is how a booking's own
 * room is recognised and kept when the booking moves (keptLink): as the shared default it would be mistaken for one
 * and survive a later change of the variable.
 */
export function defaultMeeting(env: Record<string, string | undefined> = process.env): DefaultMeeting {
  const raw = env.INTERVIEW_MEETING_URL?.trim();
  if (!raw) return { url: null, zoom: false, problem: null };
  // Only the link itself: a pasted invitation ("https://… Passcode: 123") would otherwise be read as one long address.
  if (/\s/.test(raw)) return { url: null, zoom: false, problem: "INTERVIEW_MEETING_URL holds more than a link (there is a space in it), so it is ignored. Put only the https:// address there." };
  const checked = checkMeetingUrl(raw);
  if (!checked.ok || !checked.url) return { url: null, zoom: false, problem: "INTERVIEW_MEETING_URL is not a full https:// address, so it is ignored." };
  if (isGoogleMeetUrl(checked.url)) return { url: null, zoom: false, problem: "INTERVIEW_MEETING_URL is a Google Meet link, which cannot be the shared default (a Meet room belongs to one booking), so it is ignored." };
  return { url: checked.url, zoom: isZoomUrl(checked.url), problem: null };
}

/** The link shown for an interview time, per the order above. */
export function effectiveMeetingLink(slot: { meetingUrl?: string | null; meetLink?: string | null }, fallback: string | null = defaultMeeting().url): string | null {
  return slot.meetingUrl || slot.meetLink || fallback || null;
}

/** The meeting fields of the booking an application already holds (the time it moves from). */
export type HeldMeeting = { meetingUrl?: string | null; meetLink?: string | null };

/**
 * The Google Meet room of a held booking, which stays with the booking when it moves to another time without a fixed
 * link (the room belongs to the booking's calendar event, and the event moves with it). Nothing else travels: a fixed
 * link belongs to its time, and a stored default is read afresh, so a booking that moves after INTERVIEW_MEETING_URL
 * changed gets the link of that day in its new confirmation.
 */
function keptLink(held: HeldMeeting | null | undefined): string | null {
  return held && !held.meetingUrl && isGoogleMeetUrl(held.meetLink) ? held.meetLink || null : null;
}

/**
 * The link a booking on `slot` gets, as far as it is known before Google is asked (null: a Google Meet room when
 * Google Calendar answers, else no link). In this order: the time's own fixed link; for an application that moves a
 * booking (`held`) which has a Google Meet room, that room, so a family that was given Meet keeps it when it only
 * changes the time; else the default. Bookings, the invitation's wording and the admin dialog all decide with this
 * one rule.
 */
export function bookingLink(slot: { meetingUrl?: string | null }, held: HeldMeeting | null | undefined, fallback: string | null = defaultMeeting().url): string | null {
  return slot.meetingUrl || keptLink(held) || fallback || null;
}

/**
 * What an invitation and the applicant's page may say about a set of offered times: "zoom" only when every one of
 * them would be booked with a Zoom link and the booking the application already holds, if any, has one too.
 */
export function offerMedium(slots: Array<{ meetingUrl?: string | null }>, held: HeldMeeting | null | undefined, fallback: string | null = defaultMeeting().url): InterviewMedium {
  return interviewMedium([...slots.map((slot) => bookingLink(slot, held, fallback)), ...(held ? [effectiveMeetingLink(held, fallback)] : [])]);
}

/**
 * What a booking on a listed time will get, for the admin dialog (never the link itself):
 * "zoom" a Zoom link (the time's own, or the default); "fixed" the time's own link, not Zoom; "kept" the Google Meet
 * room of the applicant's current booking, which moves with it; "default" the default link, which is not a zoom.us
 * link; "meet" a new Google Meet room; "none" no link at all.
 */
export type MeetingKind = "zoom" | "fixed" | "kept" | "default" | "meet" | "none";

export function meetingKind(slot: { meetingUrl?: string | null }, options: { held?: HeldMeeting | null; fallback: string | null; google: boolean }): MeetingKind {
  if (slot.meetingUrl) return isZoomUrl(slot.meetingUrl) ? "zoom" : "fixed";
  const kept = keptLink(options.held);
  if (kept) return isZoomUrl(kept) ? "zoom" : "kept";
  if (options.fallback) return isZoomUrl(options.fallback) ? "zoom" : "default";
  return options.google ? "meet" : "none";
}

/** The default link's state for admin screens: whether one is set and is a Zoom link, or why the value is ignored. */
export type DefaultMeetingState = { set: boolean; zoom: boolean; problem: string | null };

export function defaultMeetingState(meeting: DefaultMeeting = defaultMeeting()): DefaultMeetingState {
  return { set: Boolean(meeting.url), zoom: meeting.zoom, problem: meeting.problem };
}

/** What a booking on a time without a fixed link gets, in words: the Interviews page's status line and the forms' help texts. */
export function emptyLinkOutcome(state: DefaultMeetingState, google: boolean): string {
  if (state.set) return state.zoom ? "the default Zoom link" : "the default interview link";
  return google ? "a Google Meet room" : "no link";
}

/**
 * One line for the Interviews page: "Interview meeting link: default Zoom link set" / "… default link set, not a
 * zoom.us link (emails say “online interview”)" / "… not set: bookings get a Google Meet room" / "… not set: bookings
 * get no link", or the problem with the value and what bookings get meanwhile.
 */
export function meetingStatusLine(state: DefaultMeetingState, google: boolean): string {
  const fallback = `bookings get ${google ? "a Google Meet room" : "no link"}`;
  if (state.problem) return `Interview meeting link: ${state.problem} Until it is corrected, ${fallback}.`;
  if (!state.set) return `Interview meeting link: not set: ${fallback}`;
  return state.zoom ? "Interview meeting link: default Zoom link set" : "Interview meeting link: default link set, not a zoom.us link (emails say “online interview”)";
}

/**
 * The line above the "Interview times" dialog's Email button, from the ticked times' kinds: whether the email will say
 * "Zoom", and when it will not, how many ticked times have no Zoom link and why. `bookingNotZoom`: the applicant
 * already holds a booking whose link is not a Zoom link (it counts, as in offerMedium). Null with nothing ticked.
 */
export function mediumNotice(kinds: MeetingKind[], options: { bookingNotZoom?: boolean; defaultLink: DefaultMeetingState }): { zoom: boolean; text: string } | null {
  if (!kinds.length) return null;
  const without = kinds.filter((kind) => kind !== "zoom").length;
  if (!without && !options.bookingNotZoom) return { zoom: true, text: "This email will say: interview on Zoom." };
  const noDefault = options.defaultLink.problem ? "the default interview link cannot be used and is ignored (the Interviews page says why)" : "no default Zoom link is set";
  const why: Record<Exclude<MeetingKind, "zoom">, string> = {
    fixed: "a different fixed link",
    default: "the default interview link is not a zoom.us link",
    meet: `${noDefault}, so a booking gets a Google Meet room`,
    none: `${noDefault}, so a booking gets no link`,
    kept: "the applicant’s current booking keeps its Google Meet room",
  };
  const found = (Object.keys(why) as Array<keyof typeof why>).map((kind) => ({ kind, count: kinds.filter((item) => item === kind).length })).filter((entry) => entry.count > 0);
  const reasons = found.length === 1 ? why[found[0].kind] : found.map((entry) => `${entry.count}: ${why[entry.kind]}`).join("; ");
  const parts = [
    without ? `${without} of the ticked times ${without === 1 ? "has" : "have"} no Zoom link (${reasons})` : null,
    options.bookingNotZoom ? "the applicant’s current booking is not on Zoom" : null,
  ].filter((part): part is string => part !== null);
  return { zoom: false, text: `This email will say “online interview”: ${parts.join("; ")}.` };
}
