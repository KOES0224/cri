"use client";

import { Award, Mail, MailWarning, Send } from "lucide-react";
import type { PipelineStep } from "@/lib/application-pipeline";
import { formatKST } from "@/lib/formatKST";
import type { OfferCellData } from "@/lib/admission-offer-view";
import { ui, tone } from "../_components/admin-ui";

/**
 * Under the interview details of a row on the Applications list: the scholarship and the acceptance letter, with the
 * button that opens the "Acceptance letter" window (AcceptanceDialog.tsx; `onOpen`). Interview done rows get
 * "Accept & send letter"; accepted and enrolled rows "Letter & scholarship". States are kept apart on purpose:
 * emailed, bounced, not confirmed (may have arrived), not sent (nothing arrived, with the mail service's reason),
 * accepted without a letter (a choice), and nothing at all for applications accepted before this window existed.
 */
export default function OfferCell({ offer, step, disabled, onOpen }: { offer: OfferCellData; step: PipelineStep; disabled: boolean; onOpen: () => void }) {
  const accepted = step === "OFFERED" || step === "ENROLLED";
  if (!accepted && step !== "INTERVIEWED" && !offer.scholarship && !offer.letterSentAt) return null;
  const line = "flex items-start gap-1.5 text-xs";
  return (
    <div className="mt-2 w-[208px] space-y-1 border-t border-slate-100 pt-2">
      {!offer.available && <p className="text-xs text-slate-500">Letter and scholarship details are unavailable right now.</p>}
      {offer.scholarship && <p><span className={`${ui.badge} ${tone.emerald} gap-1`}><Award className="h-3 w-3" aria-hidden="true" />Scholarship · {offer.scholarship}</span></p>}
      {offer.letterSentAt && <p className={`${line} text-slate-700`}><Mail className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" /><span>Letter emailed <span className="whitespace-nowrap">{formatKST(offer.letterSentAt, "MMM d, HH:mm")}</span>{offer.letterNumber > 1 ? ` (no. ${offer.letterNumber})` : ""}{!accepted ? " · earlier acceptance" : ""}</span></p>}
      {offer.bouncedTo && <p className={`${line} font-medium text-rose-700`} title={`Sent to ${offer.bouncedTo}`}><MailWarning className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span>A bounce was reported for this letter: open to see the addresses and check them.</span></p>}
      {accepted && offer.letterSaid !== null && <p className="text-[11px] font-medium text-amber-700">That letter said {offer.letterSaid || "no scholarship"}: the family has not been told of the change.</p>}
      {accepted && offer.unconfirmed && <p className="text-[11px] font-medium text-amber-700">A letter was started but not confirmed: it may have reached the family. Open to settle it.</p>}
      {accepted && offer.failure && <p className="text-[11px] font-medium text-rose-700 line-clamp-3" title={offer.failure}>Letter not sent: {offer.failure}</p>}
      {accepted && offer.available && offer.decided && !offer.letterSentAt && !offer.unconfirmed && !offer.failure && <p className="text-xs text-slate-500">Accepted without a letter</p>}
      {step === "INTERVIEWED"
        ? <button type="button" disabled={disabled} onClick={onOpen} className={ui.btnSmall.replace("whitespace-nowrap", "text-left")}><Send className="h-3.5 w-3.5 shrink-0" />Accept &amp; send letter</button>
        : accepted && <button type="button" disabled={disabled} onClick={onOpen} className={ui.btnSmall}><Mail className="h-3.5 w-3.5" />Letter &amp; scholarship</button>}
    </div>
  );
}
