"use client";

import { useState } from "react";
import { finishAudienceSync, pushAudienceBatch, startAudienceSync, type Recipient } from "@/app/actions/contacts";
import { finishMemberAudienceSync, pushMemberAudienceBatch, startMemberAudienceSync, type MemberRecipient } from "@/app/actions/marketing-consent";

type Recent = { id: string; name: string; recipient: string; audienceId: string | null; total: number; added: number; failed: number; status: string; createdAt: string };
type Result = { audienceId: string; added: number; existing: number; failed: string[] };
type Purpose = "ADS" | "CUSTOMER_ADS" | "SERVICE";
const PURPOSE_OPTIONS: Array<[Purpose, string]> = [
  ["ADS", "Advertising email (광고): only people who agreed to it"],
  ["CUSTOMER_ADS", "Advertising to customers (광고): within 6 months after their program, same kind of program"],
  ["SERVICE", "Service information only: no advertising at all"],
];

/**
 * "Send to Resend audience": builds a Resend audience one contact at a time. The server computes who may be in it
 * (consent, refusals, opt-outs, bounces) and checks every batch again, so the list the browser loops over cannot add anyone.
 * - mode "contacts" (Customers page): the current filters, student / parent emails, and the kind of email.
 * - mode "members" (People page): members who agreed to advertising email.
 */
export default function AudienceSync({ filters = {}, total, defaultName, recent, mode = "contacts" }: { filters?: Record<string, string>; total: number; defaultName: string; recent: Recent[]; mode?: "contacts" | "members" }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(defaultName);
  const [recipient, setRecipient] = useState("STUDENT");
  const [purpose, setPurpose] = useState<Purpose>("ADS");
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const members = mode === "members";

  async function run() {
    setBusy(true); setResult(null); setProgress("Creating audience…");
    try {
      const started = members ? await startMemberAudienceSync({ name }) : await startAudienceSync({ filters, recipient, name, purpose });
      if ("error" in started && started.error) { setProgress(started.error); setBusy(false); return; }
      const { syncId, audienceId, recipients } = started as { syncId: string; audienceId: string; recipients: Array<Recipient | MemberRecipient> };
      let added = 0, existing = 0; const failed: string[] = [];
      for (let i = 0; i < recipients.length; i += 10) {
        setProgress(`Adding ${Math.min(i + 10, recipients.length)} of ${recipients.length}…`);
        const slice = recipients.slice(i, i + 10);
        const res = members ? await pushMemberAudienceBatch(syncId, slice as MemberRecipient[]) : await pushAudienceBatch(syncId, slice as Recipient[]);
        if ("error" in res && res.error) { failed.push(res.error); break; }
        added += res.added ?? 0; existing += res.existing ?? 0; failed.push(...(res.failed ?? []));
      }
      const status = failed.length && !added && !existing ? "FAILED" : "DONE";
      if (members) await finishMemberAudienceSync(syncId, status); else await finishAudienceSync(syncId, status);
      setProgress(null); setResult({ audienceId, added, existing, failed });
    } catch (e) {
      setProgress(e instanceof Error ? e.message : "Something went wrong.");
    } finally { setBusy(false); }
  }

  return <>
    <button type="button" onClick={() => setOpen(true)} className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700">Send to Resend audience</button>
    {open && <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 pt-16" role="dialog" aria-modal="true" aria-labelledby="audience-title" onClick={e => { if (e.target === e.currentTarget && !busy) setOpen(false); }}>
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 text-left shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 id="audience-title" className="text-base font-bold text-slate-900">Create a Resend audience</h3>
            <p className="mt-1 text-xs text-slate-500">{members
              ? `The ${total} members who agreed to both marketing use and advertising email are added one by one; the list is worked out on the server.`
              : `People matching the current filters (${total}) are added one by one; opted-out, bounced and withdrawn addresses are skipped.`} Write and send the email in Resend → Broadcasts, where every recipient gets their own copy with an unsubscribe link.</p>
          </div>
          <button type="button" onClick={() => !busy && setOpen(false)} className="rounded-lg px-2 py-1 text-sm text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close">✕</button>
        </div>
        <label className="mt-4 block text-xs font-semibold text-slate-600">Audience name<input value={name} onChange={e => setName(e.target.value)} maxLength={120} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" /></label>
        {!members && <>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Recipients<select value={recipient} onChange={e => setRecipient(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"><option value="STUDENT">Student emails</option><option value="PARENT">Parent / guardian emails</option><option value="BOTH">Students and parents</option></select></label>
          <label className="mt-3 block text-xs font-semibold text-slate-600">Kind of email<select value={purpose} onChange={e => setPurpose(PURPOSE_OPTIONS.find(([value]) => value === e.target.value)?.[0] ?? "ADS")} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">{PURPOSE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">Advertising may go only to people who agreed to it, or to customers within 6 months after their program ended, and then only about the same kind of program. The customer option leaves out everyone who declined when asked or withdrew. Service information must not promote anything. If you are not sure, choose Advertising email.</p>
        </>}
        <div className="mt-4 flex items-center gap-2">
          <button type="button" disabled={busy || total === 0} onClick={run} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? "Working…" : "Create audience"}</button>
          <button type="button" disabled={busy} onClick={() => setOpen(false)} className="px-2 py-2 text-xs text-slate-500">Close</button>
          {progress && <span className="text-xs text-slate-700">{progress}</span>}
        </div>
        {result && <div className="mt-4 rounded-lg bg-emerald-50 p-3 text-xs text-emerald-900">
          <p className="font-semibold">Audience ready: {result.added} added{result.existing ? `, ${result.existing} already in Resend` : ""}{result.failed.length ? `, ${result.failed.length} failed` : ""}.</p>
          <a href={`https://resend.com/audiences/${result.audienceId}`} target="_blank" rel="noreferrer" className="mt-1 inline-block font-semibold underline">Open in Resend</a>
          {result.failed.length > 0 && <ul className="mt-2 list-disc pl-4 text-rose-700">{result.failed.slice(0, 5).map(f => <li key={f}>{f}</li>)}</ul>}
          <p className="mt-2 text-emerald-800">For advertising: start the subject with (광고), and keep the sender name, email, phone, address and the unsubscribe line (수신거부 / Unsubscribe) in the footer. See docs/marketing-consent.md.</p>
        </div>}
        {recent.length > 0 && <div className="mt-5 border-t border-slate-100 pt-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Recent audiences</p>
          <ul className="mt-1 space-y-1 text-xs text-slate-600">{recent.map(s => <li key={s.id} className="flex items-center justify-between gap-2"><span className="truncate">{s.name} · {s.recipient.toLowerCase()} · {s.added}/{s.total}</span>{s.audienceId && <a href={`https://resend.com/audiences/${s.audienceId}`} target="_blank" rel="noreferrer" className="shrink-0 text-blue-700 hover:underline">open</a>}</li>)}</ul>
        </div>}
      </div>
    </div>}
  </>;
}
