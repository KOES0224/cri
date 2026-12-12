/**
 * Whether Google itself emails the guests of an interview event (its own invitation, and later its notices of a
 * changed or cancelled event). Those mails come from the Google account that owns the admissions calendar, not from
 * the site's one sender address (AUTH_EMAIL_FROM), so this is OFF: events are created, moved and deleted with
 * sendUpdates "none". The event still sits on the admissions calendar with the family as guests (so a Google Meet
 * room admits them without a knock), and the family hears everything from the site's own emails; the confirmation
 * always carries the .ics file (src/lib/interviews.ts, afterBooking).
 * To let Google email the guests again, set this to true: events then go out with sendUpdates "all", the
 * confirmation says "Google Calendar has sent you an invitation as well" and attaches the .ics only when Google made
 * no event, exactly as before.
 */
export const GOOGLE_EMAILS_GUESTS: boolean = false;

/** The sendUpdates value for an event change the guests would normally be told about. */
function guestUpdates(wanted = true): "all" | "none" {
  return GOOGLE_EMAILS_GUESTS && wanted ? "all" : "none";
}

/**
 * Interview events on the admissions Google Calendar (best effort: every function returns null/false instead of
 * throwing, so a booking never fails because Google did). Uses the same OAuth refresh token as the user page's
 * "schedule a meeting" (GOOGLE_CALENDAR_CLIENT_ID / _SECRET / _REFRESH_TOKEN); the calendar is GOOGLE_CALENDAR_ID or
 * the account's primary one. The applicant's addresses are the event's guests; whether Google emails them is the
 * constant above (off: the site's own emails carry the time, the link and the .ics file).
 */

type Config = { clientId: string; clientSecret: string; refreshToken: string; calendarId: string };

function config(): Config | null {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID, clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET, refreshToken = process.env.GOOGLE_CALENDAR_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken, calendarId: process.env.GOOGLE_CALENDAR_ID || "primary" };
}

/** True when the three Google Calendar settings exist (the admin pages say what a booking without a link gets). */
export function googleCalendarConfigured(): boolean {
  return config() !== null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function calendarClient(cfg: Config): any {
  // Loaded on first use: googleapis is large and only these calls need it.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { google } = require("googleapis");
  const auth = new google.auth.OAuth2(cfg.clientId, cfg.clientSecret);
  auth.setCredentials({ refresh_token: cfg.refreshToken });
  return google.calendar({ version: "v3", auth });
}

export type InterviewEventInput = {
  /** Unique per booking: Google creates one Meet room per request id. */
  requestId: string;
  summary: string;
  description: string;
  start: Date;
  end: Date;
  attendees: string[];
  /**
   * The booking's meeting link when it is known already (the time's fixed link, or the default interview link): no
   * Meet room is created and the link goes in the event as its location. Left out, Google makes a Meet room.
   */
  meetingUrl?: string | null;
};

function meetLinkOf(data: { hangoutLink?: string | null; conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> } }): string | null {
  const video = data.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")?.uri;
  return video || data.hangoutLink || null;
}

/** Creates the event; returns its id and the Meet link (null when a link was given or Google made none). */
export async function createInterviewEvent(input: InterviewEventInput): Promise<{ eventId: string; meetLink: string | null } | null> {
  const cfg = config();
  if (!cfg) return null;
  try {
    const calendar = calendarClient(cfg);
    const fixed = input.meetingUrl || null;
    const response = await calendar.events.insert({
      calendarId: cfg.calendarId,
      sendUpdates: guestUpdates(),
      conferenceDataVersion: fixed ? 0 : 1,
      requestBody: {
        summary: input.summary,
        description: fixed ? `${input.description}\n\nMeeting link: ${fixed}` : input.description,
        ...(fixed ? { location: fixed } : {}),
        start: { dateTime: input.start.toISOString(), timeZone: "Asia/Seoul" },
        end: { dateTime: input.end.toISOString(), timeZone: "Asia/Seoul" },
        attendees: input.attendees.map((email) => ({ email })),
        ...(fixed ? {} : { conferenceData: { createRequest: { requestId: input.requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } } }),
        reminders: { useDefault: true },
      },
    });
    const eventId = response?.data?.id;
    if (!eventId) return null;
    return { eventId, meetLink: fixed ? null : meetLinkOf(response.data) };
  } catch (error) {
    console.error("[google-calendar] create failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Moves an existing event to a new time (Google tells the guests only when GOOGLE_EMAILS_GUESTS is on). */
export async function moveInterviewEvent(eventId: string, start: Date, end: Date, description?: string): Promise<boolean> {
  const cfg = config();
  if (!cfg || !eventId) return false;
  try {
    await calendarClient(cfg).events.patch({
      calendarId: cfg.calendarId,
      eventId,
      sendUpdates: guestUpdates(),
      requestBody: {
        start: { dateTime: start.toISOString(), timeZone: "Asia/Seoul" },
        end: { dateTime: end.toISOString(), timeZone: "Asia/Seoul" },
        ...(description ? { description } : {}),
      },
    });
    return true;
  } catch (error) {
    console.error("[google-calendar] move failed:", error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * Deletes the event. With GOOGLE_EMAILS_GUESTS on, the guests get Google's cancellation unless `notify` is false (a
 * booking released because the application left the interview step: the applicant hears the decision from
 * admissions, not from a calendar); with it off, Google never emails them and `notify` changes nothing.
 * An event that is already gone counts as deleted.
 */
export async function cancelInterviewEvent(eventId: string, options: { notify?: boolean } = {}): Promise<boolean> {
  const cfg = config();
  if (!cfg || !eventId) return false;
  try {
    await calendarClient(cfg).events.delete({ calendarId: cfg.calendarId, eventId, sendUpdates: guestUpdates(options.notify !== false) });
    return true;
  } catch (error) {
    const status = (error as { code?: number; status?: number } | null)?.code ?? (error as { status?: number } | null)?.status;
    if (status === 404 || status === 410) return true;
    console.error("[google-calendar] cancel failed:", error instanceof Error ? error.message : error);
    return false;
  }
}
