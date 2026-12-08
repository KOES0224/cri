"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarX2, Trash2 } from "lucide-react";
import { cancelSlotBooking, deleteInterviewSlot } from "@/app/actions/interviews";
import { CANCELLED } from "../applications-admin/InterviewCell";
import { ui } from "../_components/admin-ui";

const dangerSmall = ui.btnSmall.replace("border-slate-200", "border-rose-200").replace("text-slate-700", "text-rose-700").replace("hover:bg-slate-50", "hover:bg-rose-50");

/**
 * Delete an open time (it also disappears from the links that offered it), or cancel the booking on a booked one (the
 * applicant is emailed to choose another offered time, or told new times will follow when none is open). What the
 * applicant was told stays under the button after the page refreshes (the row is now an open time).
 */
export function SlotActions({ slotId, booked, label, offeredTo = 0 }: { slotId: string; booked: boolean; label: string; offeredTo?: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ text: string; ok: boolean } | null>(null);

  async function act() {
    const question = booked
      ? `Cancel the booking on ${label}? The time becomes free for anyone else it is offered to, and it is taken off this applicant's offered times. The applicant is emailed to choose another of their offered times (or told new times will follow when none is open).`
      : offeredTo > 0
        ? `Delete the open time ${label}? It is offered to ${offeredTo} applicant${offeredTo === 1 ? "" : "s"} and disappears from their choices.`
        : `Delete the open time ${label}?`;
    if (!window.confirm(question)) return;
    setBusy(true); setError(""); setDone(null);
    if (booked) {
      const result = await cancelSlotBooking(slotId);
      setBusy(false);
      if (!result.success) { setError(result.error || "Something went wrong."); return; }
      if (result.email) setDone({ text: CANCELLED[result.email], ok: result.email !== "failed" });
    } else {
      const result = await deleteInterviewSlot(slotId);
      setBusy(false);
      if (!result.success) { setError(result.error || "Something went wrong."); return; }
    }
    router.refresh();
  }

  return <div className="flex shrink-0 flex-col items-end gap-1">
    <button type="button" disabled={busy} onClick={() => void act()} className={booked ? dangerSmall : ui.btnSmall}>
      {booked ? <><CalendarX2 className="h-3.5 w-3.5" />Cancel booking</> : <><Trash2 className="h-3.5 w-3.5" />Delete</>}
    </button>
    {error && <p role="alert" className="max-w-[220px] text-right text-xs text-rose-700">{error}</p>}
    {done && <p role="status" className={`max-w-[260px] text-right text-xs ${done.ok ? "text-emerald-700" : "text-rose-700"}`}>{done.text}</p>}
  </div>;
}
