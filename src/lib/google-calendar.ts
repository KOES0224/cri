/**
 * Interview events on the admissions Google Calendar (best effort: every function returns null/false instead of
 * throwing, so a booking never fails because Google did). Uses the same OAuth refresh token as the user page's
 * "schedule a meeting" (GOOGLE_CALENDAR_CLIENT_ID / _SECRET / _REFRESH_TOKEN); the calendar is GOOGLE_CALENDAR_ID or
 * the account's primary one. Google emails the attendees itself (sendUpdates "all"), so the applicant gets a real
 * calendar invitation with the Meet link and later the change or cancellation.
 */

type Config = { clientId: string; clientSecret: string; refreshToken: string; calendarId: string };

function config(): Config | null {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID, clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET, refreshToken = process.env.GOOGLE_CALENDAR_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) return null;
  return { clientId, clientSecret, refreshToken, calendarId: process.env.GOOGLE_CALENDAR_ID || "primary" };
}

/** True when the three Google Calendar settings exist (the admin page says whether Meet links are created). */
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
  /** A fixed meeting link (e.g. Zoom) on the slot: no Meet room is created and the link goes in the event. */
  meetingUrl?: string | null;
};

function meetLinkOf(data: { hangoutLink?: string | null; conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> } }): string | null {
  const video = data.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")?.uri;
  return video || data.hangoutLink || null;
}

/** Creates the event; returns its id and the Meet link (null when a fixed link was used or Google gave none). */
export async function createInterviewEvent(input: InterviewEventInput): Promise<{ eventId: string; meetLink: string | null } | null> {
  const cfg = config();
  if (!cfg) return null;
  try {
    const calendar = calendarClient(cfg);
    const fixed = input.meetingUrl || null;
    const response = await calendar.events.insert({
      calendarId: cfg.calendarId,
      sendUpdates: "all",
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

/** Moves an existing event to a new time (attendees are told). */
export async function moveInterviewEvent(eventId: string, start: Date, end: Date, description?: string): Promise<boolean> {
  const cfg = config();
  if (!cfg || !eventId) return false;
  try {
    await calendarClient(cfg).events.patch({
      calendarId: cfg.calendarId,
      eventId,
      sendUpdates: "all",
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
 * Deletes the event. Attendees get Google's cancellation unless `notify` is false (a booking released because the
 * application left the interview step: the applicant hears the decision from admissions, not from a calendar).
 * An event that is already gone counts as deleted.
 */
export async function cancelInterviewEvent(eventId: string, options: { notify?: boolean } = {}): Promise<boolean> {
  const cfg = config();
  if (!cfg || !eventId) return false;
  try {
    await calendarClient(cfg).events.delete({ calendarId: cfg.calendarId, eventId, sendUpdates: options.notify === false ? "none" : "all" });
    return true;
  } catch (error) {
    const status = (error as { code?: number; status?: number } | null)?.code ?? (error as { status?: number } | null)?.status;
    if (status === 404 || status === 410) return true;
    console.error("[google-calendar] cancel failed:", error instanceof Error ? error.message : error);
    return false;
  }
}
