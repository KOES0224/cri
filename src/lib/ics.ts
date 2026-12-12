/**
 * iCalendar (RFC 5545) for one event: the "Add to calendar" download on the interview page and the attachment of
 * every booking confirmation email (Google Calendar emails the family nothing of its own: GOOGLE_EMAILS_GUESTS in
 * src/lib/google-calendar.ts). Pure, no dependencies.
 * - CRLF line endings; lines longer than 75 octets are folded (CRLF + one space), never inside a UTF-8 character.
 * - TEXT values escape backslash, semicolon, comma and newlines; times are written in UTC ("...Z").
 */

export type IcsEvent = {
  uid: string;
  start: Date;
  end: Date;
  summary: string;
  description?: string | null;
  location?: string | null;
  url?: string | null;
  /** Defaults to now. */
  stamp?: Date;
};

/** 2026-12-16T01:00:00.000Z → 20261216T010000Z */
export function icsDate(at: Date): string {
  return at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Escapes a TEXT value: \ ; , and newlines (CRLF, CR or LF become the two characters \n). */
export function escapeIcsText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\r|\n/g, "\\n");
}

const encoder = new TextEncoder();

/** Splits one content line into physical lines of at most 75 octets; continuation lines start with a space. */
export function foldIcsLine(line: string): string {
  if (encoder.encode(line).length <= 75) return line;
  const out: string[] = [];
  let current = "", size = 0, limit = 75;
  for (const char of line) {
    const bytes = encoder.encode(char).length;
    if (size + bytes > limit) {
      out.push(current);
      current = " "; size = 1; limit = 75;
    }
    current += char; size += bytes;
  }
  out.push(current);
  return out.join("\r\n");
}

/** A complete VCALENDAR with one VEVENT (METHOD:PUBLISH: a calendar entry, not a meeting request). */
export function buildIcs(event: IcsEvent): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CRI//Admissions interview//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${event.uid.replace(/[\r\n]/g, "")}`,
    `DTSTAMP:${icsDate(event.stamp ?? new Date())}`,
    `DTSTART:${icsDate(event.start)}`,
    `DTEND:${icsDate(event.end)}`,
    `SUMMARY:${escapeIcsText(event.summary)}`,
    event.description ? `DESCRIPTION:${escapeIcsText(event.description)}` : null,
    event.location ? `LOCATION:${escapeIcsText(event.location)}` : null,
    // URL is a URI value, not TEXT: it is not escaped, but it may never break the line.
    event.url ? `URL:${event.url.replace(/[\r\n\s]/g, "")}` : null,
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter((line): line is string => line !== null);
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}
