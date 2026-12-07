import Link from "next/link";
import type { StartedDraft } from "@/lib/admin-overview";
import { formatKST } from "@/lib/formatKST";
import { ui, tone } from "../_components/admin-ui";

const STEP_NAMES = ["Personal details", "Research interests", "Review & submit"];

/** "Started, not submitted": people who saved an application draft but have not submitted it (newest first). */
export default function DraftsTable({ drafts, total, limit }: { drafts: StartedDraft[]; total: number; limit: number }) {
  return <div>
    <p className="border-b border-slate-200 px-5 py-3 text-xs text-slate-500">
      Drafts save while someone fills in the form; they disappear once the application is submitted. Payment-review test accounts are left out.
      {total > drafts.length && <span className="ml-1 font-semibold text-amber-700">Showing the newest {limit} of {total}.</span>}
    </p>
    <div className={ui.tableWrap}>
      <table className={`${ui.table} min-w-[880px]`}>
        <thead className={ui.thead}>
          <tr>
            <th className={ui.th}>Account</th>
            <th className={ui.th}>Student (as typed)</th>
            <th className={ui.th}>Program</th>
            <th className={ui.th}>Reached</th>
            <th className={ui.th}>Last saved (KST)</th>
            <th className={`${ui.th} text-right`}><span className="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {drafts.length === 0 ? (
            <tr><td colSpan={6} className={ui.empty}>Nobody has an unsubmitted application right now.</td></tr>
          ) : drafts.map(draft => {
            const step = Math.min(3, Math.max(1, draft.step));
            return <tr key={draft.id} className="hover:bg-slate-50/60">
              <td className={`${ui.td} min-w-[160px]`}>
                <div className="font-semibold text-slate-900">{draft.account.name || "—"}</div>
                <div className="break-all text-xs text-slate-500">{draft.account.email}</div>
                <span className={`${ui.badge} mt-1 ${draft.account.role === "PARENT" ? tone.violet : tone.slate}`}>{draft.account.role === "PARENT" ? "Parent / agency" : draft.account.role === "STUDENT" ? "Student" : draft.account.role.toLowerCase()}</span>
              </td>
              <td className={`${ui.td} min-w-[160px]`}>
                {draft.student.name ? <div className="font-medium text-slate-800">{draft.student.name}</div> : <div className="text-slate-300">No name yet</div>}
                {draft.student.email && <div className="break-all text-xs text-slate-500">{draft.student.email}</div>}
                {draft.student.phone && <div className="whitespace-nowrap text-xs text-slate-500">{draft.student.phone}</div>}
                {(draft.student.parentEmail || draft.student.parentPhone) && <div className="mt-0.5 text-xs text-slate-400">Parent: {[draft.student.parentEmail, draft.student.parentPhone].filter(Boolean).join(" · ")}</div>}
              </td>
              <td className={ui.td}><div className="line-clamp-2 w-44 text-slate-700" title={draft.programTitle || draft.programId}>{draft.programTitle || <span className="text-slate-400">Removed program</span>}</div></td>
              <td className={`${ui.td} whitespace-nowrap`}><span className="text-slate-800">Step {step} of 3</span><div className="text-xs text-slate-500">{STEP_NAMES[step - 1]}</div></td>
              <td className={`${ui.td} whitespace-nowrap text-slate-600`}>{formatKST(draft.updatedAt, "MMM d, yyyy")}<div className="text-xs text-slate-500">{formatKST(draft.updatedAt, "HH:mm")}</div></td>
              <td className={`${ui.td} whitespace-nowrap text-right`}><Link href={`/dashboard/users/${draft.userId}`} prefetch={false} className={ui.btnSmall} title="Open this person's record">Open</Link></td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
  </div>;
}
