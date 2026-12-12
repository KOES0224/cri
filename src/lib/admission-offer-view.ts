import type { PipelineStep } from "@/lib/application-pipeline";
import { scholarshipLabel, type Scholarship } from "@/lib/admission-offer";
import { formatKST } from "@/lib/formatKST";

/**
 * What an admin list row shows about an application's scholarship and acceptance letter: the summary of
 * src/lib/admission-offers.ts (`OfferSummary`) as plain strings, so it can cross from the server to the list, the
 * sheet and the CSV export. Pure; shared by the Applications list (OfferCell.tsx) and the full-screen sheet.
 * `available: false`: the details could not be read, which is never the same as "none".
 */
export type OfferCellData = {
  available: boolean;
  /** The "Acceptance letter" window was used for this application (with or without a scholarship). */
  decided: boolean;
  /** "USD 2,000", "20% of tuition", "Awarded (no figure)" … or "" for none. */
  scholarship: string;
  /** The last letter the mail service accepted. */
  letterSentAt: string | null;
  letterNumber: number;
  /** What that letter said about the scholarship ("" = nothing), when it is no longer what is saved; null otherwise. */
  letterSaid: string | null;
  /** A bounce was reported for that letter: the addresses it went to (the report does not say which one bounced). */
  bouncedTo: string | null;
  /** The newest letter was started and never confirmed: it may have reached the family. */
  unconfirmed: boolean;
  /** The last attempt was refused by the mail service: nothing reached the family. */
  failure: string | null;
};

export const NO_OFFER: OfferCellData = { available: true, decided: false, scholarship: "", letterSentAt: null, letterNumber: 0, letterSaid: null, bouncedTo: null, unconfirmed: false, failure: null };

type Summary = {
  decided: boolean;
  scholarship: Scholarship | null;
  letter: { number: number; sentAt: Date; scholarship: Scholarship | null; bouncedTo: string | null } | null;
  changedSinceLetter: boolean;
  unconfirmed: boolean;
  failure: { error: string } | null;
};

/** A row's cell data from `offerSummariesFor` (`available`: its flag; `summary`: its entry for the application, if any). */
export function offerCellData(available: boolean, summary: Summary | undefined): OfferCellData {
  if (!available) return { ...NO_OFFER, available: false };
  if (!summary) return NO_OFFER;
  return {
    available: true,
    decided: summary.decided,
    scholarship: scholarshipLabel(summary.scholarship),
    letterSentAt: summary.letter ? summary.letter.sentAt.toISOString() : null,
    letterNumber: summary.letter?.number ?? 0,
    letterSaid: summary.letter && summary.changedSinceLetter ? scholarshipLabel(summary.letter.scholarship) : null,
    bouncedTo: summary.letter?.bouncedTo ?? null,
    unconfirmed: summary.unconfirmed,
    failure: summary.failure?.error ?? null,
  };
}

const accepted = (step: PipelineStep) => step === "OFFERED" || step === "ENROLLED";

/** The scholarship as one cell of text (sheet column, CSV): the label, "" for none, "unavailable" when unreadable. */
export function scholarshipText(offer: OfferCellData): string {
  return offer.available ? offer.scholarship : "unavailable";
}

/** The state of the acceptance letter in words, as one cell of text (sheet column, CSV). */
export function letterStateText(offer: OfferCellData, step: PipelineStep): string {
  if (!offer.available) return "unavailable";
  const parts: string[] = [];
  if (offer.letterSentAt) parts.push(`Emailed ${formatKST(offer.letterSentAt, "yyyy-MM-dd HH:mm")} KST${offer.letterNumber > 1 ? ` (no. ${offer.letterNumber})` : ""}`);
  if (offer.letterSaid !== null) parts.push(`said ${offer.letterSaid || "no scholarship"}`);
  if (offer.bouncedTo) parts.push(`bounce reported (sent to ${offer.bouncedTo})`);
  if (offer.unconfirmed) parts.push("a newer letter was not confirmed");
  if (offer.failure) parts.push(`not sent: ${offer.failure}`);
  if (!parts.length && offer.decided && accepted(step)) return "Accepted without a letter";
  return parts.join(" · ");
}
