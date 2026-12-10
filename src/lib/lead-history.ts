/**
 * One timeline for an inquiry: its own notes, the notes kept on the person record of the same person, and the other
 * inquiries that person sent. Pure helpers for getLeadDetails and getUserDetails (src/app/actions).
 */

/** Addresses are compared trimmed and lower-cased. */
export const emailKey = (email: string | null | undefined) => (email ?? "").trim().toLowerCase();

/**
 * True when both are the same non-empty address. Prisma's `mode: "insensitive"` is ILIKE on PostgreSQL, where "_" and
 * "%" inside the value are wildcards (kim_minji@… also finds kimxminji@…), so rows found that way are confirmed here.
 */
export const sameEmail = (a: string | null | undefined, b: string | null | undefined) => emailKey(a) !== "" && emailKey(a) === emailKey(b);

/**
 * The addresses to look up in the database: lower-cased, no blanks, no repeats, and none with a "\" (the escape
 * character of the database's pattern match: no real address has one, and one at the end makes the query fail).
 */
export const emailsToMatch = (...emails: (string | null | undefined)[]) => [...new Set(emails.map(emailKey))].filter(key => key !== "" && !key.includes("\\"));

/**
 * Does another inquiry belong on the page of an inquiry whose person is `personId` (the linked account, or the account
 * with the same email; null when there is none) and whose addresses are `emails` (the inquiry's and the account's)?
 * - Linked to that account: yes.
 * - Linked to a different account: no, whatever email was typed (the contact form does not verify it).
 * - Otherwise: only with one of the same addresses.
 */
export function isRelatedInquiry(other: { userId: string | null; email: string | null }, personId: string | null, emails: (string | null | undefined)[]) {
  if (personId && other.userId === personId) return true;
  if (personId && other.userId) return false;
  return emails.some(email => sameEmail(other.email, email));
}

type Entry = { id: string; action: string; adminName: string | null; content: string | null; createdAt: Date };

export type LeadHistoryItem = Entry & {
  /** Where the entry is kept: this inquiry, the person record, or another inquiry from the same person. */
  origin: "lead" | "person" | "otherLead";
  otherLeadId?: string;
  otherLeadName?: string;
  /** For another inquiry's entries: did that inquiry arrive before or after the one being viewed? */
  otherLeadWhen?: "earlier" | "later";
};

/** The arrival of the inquiry being viewed. */
export const RECEIVED = "RECEIVED";
/** The arrival of another inquiry; `content` is its message and `adminName` the name on it. */
export const INQUIRY = "INQUIRY";

const entry = (row: Entry): Entry => ({ id: row.id, action: row.action, adminName: row.adminName, content: row.content, createdAt: row.createdAt });

export function buildLeadHistory(
  lead: { id: string; createdAt: Date; activities: Entry[] },
  personActivities: Entry[],
  otherLeads: { id: string; name: string; notes: string | null; createdAt: Date; activities: Entry[] }[],
): LeadHistoryItem[] {
  const items: LeadHistoryItem[] = [
    { id: `received-${lead.id}`, action: RECEIVED, adminName: null, content: null, createdAt: lead.createdAt, origin: "lead" },
    ...lead.activities.map(row => ({ ...entry(row), origin: "lead" as const })),
    ...personActivities.map(row => ({ ...entry(row), origin: "person" as const })),
    ...otherLeads.flatMap(other => {
      const from = { origin: "otherLead" as const, otherLeadId: other.id, otherLeadName: other.name, otherLeadWhen: other.createdAt.getTime() < lead.createdAt.getTime() ? "earlier" as const : "later" as const };
      return [
        { id: `inquiry-${other.id}`, action: INQUIRY, adminName: other.name, content: other.notes, createdAt: other.createdAt, ...from },
        ...other.activities.map(row => ({ ...entry(row), ...from })),
      ];
    }),
  ];
  // Oldest first. Array.prototype.sort is stable, so an arrival stays ahead of the notes saved in the same millisecond.
  return items.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}
