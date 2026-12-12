"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2, Mail, X } from "lucide-react";
import { acceptAndEmailLetter, discardUnconfirmedAcceptanceLetter, getAcceptanceOffer, getOfferCell, resendUnconfirmedAcceptanceLetter, saveApplicationScholarship, type AcceptanceOfferData } from "@/app/actions/admissionOffers";
import type { OfferCellData } from "@/lib/admission-offer-view";
import { SCHOLARSHIP_CURRENCIES, acceptanceLetter, parseScholarship, replacesEarlier, scholarshipKey, scholarshipLabel, type Scholarship } from "@/lib/admission-offer";
import { STEP_META } from "@/lib/application-pipeline";
import { formatKST } from "@/lib/formatKST";
import { ui } from "../_components/admin-ui";

/** What changed for the row: the step (when it moved) and its scholarship and letter state as the lists show it. */
export type AcceptanceChange = { status?: string; stage?: string; updatedAt?: string; offer?: OfferCellData };
export type AcceptanceNote = { text: string; ok: boolean };

type Kind = "NONE" | "AWARD" | "AMOUNT" | "PERCENT";
type Busy = "email" | "quiet" | "resend" | "discard" | null;

const SOURCE: Record<"account" | "student" | "parent", string> = { account: "account that applied", student: "student email in the form", parent: "parent email in the form" };
const when = (iso: string) => `${formatKST(iso, "MMM d, HH:mm")} KST`;
const box = { amber: "rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900", rose: "rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800", slate: "rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600" };

/**
 * "Acceptance letter for <student>": the one place an acceptance letter is sent from, on the Applications list and the
 * full-screen sheet. It opens when admissions chooses Passed interview (2차 인터뷰 합격) for an applicant, and from
 * "Letter & scholarship" on a row that is already accepted or enrolled. It shows who the letter goes to, the
 * scholarship panel and the exact email, so nothing reaches a family that was not read first:
 * - No scholarship: the letter does not mention scholarships. With one: the letter gains one paragraph per language.
 * - "Accept & email the letter" saves the scholarship shown, moves the application to Passed interview and emails the
 *   letter to the ticked addresses. "Accept without emailing" does the same without the email.
 * - On an accepted row: "Email the letter" (again), or "Save without emailing" to correct the record only. A letter
 *   after an earlier one says that it replaces it (or repeats it), and changing a scholarship a family already holds
 *   in writing asks for a tick first.
 * The server builds the letter itself from the application; what is typed here is only the scholarship and the choice
 * of addresses. Enter never sends: every action is a button. Rules: src/lib/admission-offers.ts.
 */
/**
 * What the letter that just went out promised the family, as a reminder at the end of the success notice: the
 * registration notice (every letter to a student who is not enrolled yet) and, for a scholarship without a figure,
 * its details (with that notice, or separately once the student is enrolled).
 */
function promised(enrolled: boolean, noFigure: boolean): string {
  if (enrolled) return noFigure ? " The letter says admissions will send the scholarship details separately: send them." : "";
  return ` The letter says the registration details will follow: send them.${noFigure ? " It also says the scholarship details come with them." : ""}`;
}

export default function AcceptanceDialog({ applicationId, studentName, rowUpdatedAt, rowAccepted = false, onChanged, onNotice, onClose }: {
  applicationId: string;
  /** Shown until the application loads (then the name the letter prints, or the account). */
  studentName: string;
  /** The list row's `updatedAt`: used only for the plain acceptance when scholarships and letters are unavailable. */
  rowUpdatedAt: string;
  /** The list row is already at Passed interview or Enrolled: then there is no plain acceptance left to offer. */
  rowAccepted?: boolean;
  /** The application changed (step, updatedAt): the list patches its row and refreshes. */
  onChanged: (change: AcceptanceChange) => void;
  onNotice: (note: AcceptanceNote) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<AcceptanceOfferData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [kind, setKind] = useState<Kind>("NONE");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"" | (typeof SCHOLARSHIP_CURRENCIES)[number]>("");
  const [percent, setPercent] = useState("");
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const [spoken, setSpoken] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState("");
  const panel = useRef<HTMLDivElement>(null);

  const loaded = useRef(false);
  const show = useCallback((offer: AcceptanceOfferData, keepForm: boolean) => {
    setData(offer);
    // Every address starts ticked; after that her choice stands, also across a reload after a failed send (an address
    // she unticked is never ticked again behind her back; one that is new to the application starts unticked).
    const first = !loaded.current;
    loaded.current = true;
    setTicked(previous => new Set(first ? offer.recipients.map(r => r.address) : offer.recipients.map(r => r.address).filter(address => previous.has(address))));
    if (keepForm) return;
    const saved = offer.scholarship as Scholarship | null;
    setKind(saved?.kind ?? "NONE");
    setAmount(saved?.kind === "AMOUNT" ? String(saved.amount) : "");
    setCurrency(saved?.kind === "AMOUNT" ? saved.currency : "");
    setPercent(saved?.kind === "PERCENT" ? String(saved.percent) : "");
    setSpoken(false);
  }, []);

  /** Tells the list what changed, with the row's letter and scholarship state read again. */
  const report = useCallback(async (change: AcceptanceChange) => {
    const offer = await getOfferCell(applicationId).catch(() => null);
    onChanged({ ...change, ...(offer ? { offer } : {}) });
  }, [applicationId, onChanged]);

  const load = useCallback(async (keepForm: boolean) => {
    const result = await getAcceptanceOffer(applicationId).catch(() => null);
    if (!result) { setLoadError("The acceptance letter could not be loaded."); return; }
    if (!result.success) { setLoadError(result.error); setUnavailable(result.unavailable); return; }
    setLoadError(""); setUnavailable(false);
    show(result.offer, keepForm);
  }, [applicationId, show]);

  useEffect(() => { void load(false); }, [load]);

  // Focus moves into the dialog and back to the control that opened it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    return () => opener?.focus();
  }, []);

  const form = useMemo(() => parseScholarship(kind === "NONE" ? null : kind === "AWARD" ? { kind } : kind === "AMOUNT" ? { kind, amount, currency } : { kind, percent }), [kind, amount, currency, percent]);
  const scholarship = form.ok ? form.scholarship : null;
  const saved = (data?.scholarship ?? null) as Scholarship | null;
  const dirty = Boolean(data) && (!form.ok || scholarshipKey(scholarship) !== scholarshipKey(saved));
  const step = data?.step;
  const alreadyAccepted = step === "OFFERED" || step === "ENROLLED";
  const name = data ? data.studentName || data.accountName : studentName;
  const lastSent = data?.letters.find(letter => letter.sentAt) ?? null;
  const pending = data?.letters[0] && !data.letters[0].sentAt ? data.letters[0] : null;
  const lastSaid = (lastSent?.scholarship ?? null) as Scholarship | null;
  const replaces = lastSent && data ? { sentAt: lastSent.sentAt!, changed: replacesEarlier({ scholarship: scholarshipKey(lastSaid), body: lastSent.body }, { scholarship, course: data.course }) } : null;
  // The family holds a letter naming a scholarship and this one would name another, or none.
  const takesBack = Boolean(lastSent && lastSaid && scholarshipKey(lastSaid) !== scholarshipKey(scholarship));
  // "I have spoken to the family" is given for one change: any other choice of scholarship asks again.
  const formKey = form.ok ? scholarshipKey(scholarship) : "incomplete";
  useEffect(() => { setSpoken(false); }, [formKey]);
  const preview = useMemo(() => (data && form.ok ? acceptanceLetter({ studentName: data.studentName, course: data.course, appliedTitle: data.appliedTitle, scholarship: form.scholarship, portalUrl: data.portalUrl, registered: data.step === "ENROLLED", replaces }) : null), [data, form, replaces?.sentAt, replaces?.changed]); // eslint-disable-line react-hooks/exhaustive-deps
  const recipients = data?.recipients ?? [];
  const to = recipients.map(r => r.address).filter(address => ticked.has(address));

  const unlikely = !form.ok || !scholarship || scholarship.kind !== "AMOUNT" ? null
    : scholarship.currency === "KRW" && scholarship.amount < 100_000 ? `${scholarshipLabel(scholarship)} is a very small amount in won. Check the currency.`
    : scholarship.currency === "USD" && data?.tuition && scholarship.amount > data.tuition ? `${scholarshipLabel(scholarship)} is more than this program's tuition (USD ${data.tuition.toLocaleString("en-US")}). Check the amount and the currency.`
    : null;

  const close = useCallback(() => {
    if (busy) return;
    if (dirty && !window.confirm("Close without saving the scholarship you changed?")) return;
    onClose();
  }, [busy, dirty, onClose]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  /** "Accept & email", "Accept without emailing", "Email the letter (again)". */
  async function submit(email: boolean) {
    if (busy || !data || !form.ok) return;
    if (email && takesBack && !spoken) return;
    setBusy(email ? "email" : "quiet"); setError("");
    try {
      const result = await acceptAndEmailLetter(applicationId, { updatedAt: data.updatedAt, offerVersion: data.offerVersion, scholarship: kind === "NONE" ? { kind: "NONE" } : scholarship, email, expectedLetters: data.letters.length, to });
      if (!result.success) { setError(result.error); await load(true); return; }
      await report({ status: result.status, stage: result.stage, updatedAt: result.updatedAt });
      const award = result.scholarship ? ` Scholarship: ${result.scholarship}.` : "";
      if (result.warning) {
        onNotice({ text: `${name}: ${result.warning}`, ok: false });
        setError(result.warning);
        await load(false);
        return;
      }
      const letterNo = result.letter && result.letter.number > 1 ? ` no. ${result.letter.number}` : "";
      const done = result.emailed
        ? `${result.moved ? "moved to Passed interview; " : ""}acceptance letter${letterNo} emailed to ${result.recipients.join(", ")}.${award}${promised(data.step === "ENROLLED", kind === "AWARD")}`
        : `${result.moved ? "moved to Passed interview" : "scholarship saved"} (nothing emailed).${award}`;
      onNotice({ text: `${name}: ${done}`, ok: true });
      onClose();
    } catch {
      setError("Something went wrong. Close this window and open it again before trying once more.");
    } finally { setBusy(null); }
  }

  /** "Save without emailing" on an accepted row. */
  async function saveOnly() {
    if (busy || !data || !form.ok) return;
    setBusy("quiet"); setError("");
    try {
      const result = await saveApplicationScholarship(applicationId, { scholarship: kind === "NONE" ? { kind: "NONE" } : scholarship, offerVersion: data.offerVersion });
      if (!result.success) { setError(result.error); await load(true); return; }
      await report({});
      onNotice({ text: `${name}: scholarship ${result.scholarship ? `set to ${result.scholarship}` : "removed"} (nothing emailed).${lastSent ? " The family still holds the earlier letter." : ""}`, ok: true });
      onClose();
    } catch {
      setError("Something went wrong. Close this window and open it again before trying once more.");
    } finally { setBusy(null); }
  }

  async function settlePending(action: "resend" | "discard") {
    if (busy || !pending) return;
    if (action === "discard" && !window.confirm("Remove this letter from the record? Do this only when you know it did not reach the family.")) return;
    setBusy(action); setError("");
    try {
      const result = action === "resend" ? await resendUnconfirmedAcceptanceLetter(pending.id) : await discardUnconfirmedAcceptanceLetter(pending.id);
      if (!result.success) setError(result.error);
      else if (action === "resend") onNotice({ text: `${name}: acceptance letter no. ${pending.number} emailed to ${pending.sentTo.join(", ")}.${promised(data?.step === "ENROLLED", pending.scholarship?.kind === "AWARD")}`, ok: true });
      await report({});
      await load(false);
    } catch {
      setError("Something went wrong. Close this window and open it again.");
    } finally { setBusy(null); }
  }

  /** While scholarships and letters are unavailable (their tables are missing): the plain step change only. */
  async function acceptPlainly() {
    if (busy) return;
    setBusy("quiet"); setError("");
    try {
      const result = await acceptAndEmailLetter(applicationId, { updatedAt: rowUpdatedAt, offerVersion: "", scholarship: null, email: false });
      if (!result.success) { setError(result.error); return; }
      await report({ status: result.status, stage: result.stage, updatedAt: result.updatedAt });
      onNotice({ text: `${studentName}: ${result.warning || "moved to Passed interview (nothing emailed)."}`, ok: !result.warning });
      onClose();
    } catch {
      setError("Something went wrong. Refresh the list and try again.");
    } finally { setBusy(null); }
  }

  const sendLabel = !data ? "Email the letter"
    : `${alreadyAccepted ? (lastSent ? (replaces?.changed ? "Email the corrected letter" : "Email the letter again") : "Email the letter") : `Accept ${name} & email the letter`} · ${!form.ok ? "scholarship not complete" : !scholarship ? "no scholarship" : scholarship.kind === "AWARD" ? "scholarship, no figure" : `scholarship ${scholarshipLabel(scholarship)}`}`;
  const cannotSend = !data || !form.ok || !to.length || !data.emailReady || data.preview || Boolean(pending) || (takesBack && !spoken);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm" role="presentation">
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="acceptance-title" className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl focus:outline-none">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="min-w-0">
            <h3 id="acceptance-title" className="text-lg font-bold text-slate-900">Acceptance letter for {name}</h3>
            <p className="mt-0.5 text-xs text-slate-500">{data ? <>{data.course.title}{data.studentName && data.accountName !== data.studentName ? ` · applied by ${data.accountName}` : ""} · now at <span className="font-semibold text-slate-700">{STEP_META[data.step].label}</span>{alreadyAccepted ? "" : " → Passed interview (2차 인터뷰 합격)"}</> : "Nothing is saved or emailed until you press a button below."}</p>
          </div>
          <button type="button" onClick={close} disabled={Boolean(busy)} className={ui.iconButton} aria-label="Close"><X className="h-5 w-5" /></button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {loadError ? (
            <div className="space-y-3">
              <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{loadError}</p>
              {unavailable && !rowAccepted && <p className="text-sm text-slate-600">You can still move this applicant to Passed interview without a scholarship and without a letter, and send the letter later from the row.</p>}
            </div>
          ) : !data ? (
            <p className="flex items-center justify-center gap-2 p-10 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading…</p>
          ) : <>
            {data.preview && <p role="alert" className={box.rose}>This is a preview deployment. Scholarships are saved and letters are emailed on criglobal.org only.</p>}
            {!data.emailReady && !data.preview && <p role="alert" className={box.rose}>Email is not set up on this server, so no letter can be emailed from here (Settings → Email sender shows what is missing). You can still accept without emailing.</p>}
            {!alreadyAccepted && (data.step === "APPLIED" || data.step === "SCREENED") && <p className={box.amber}>This applicant is at {STEP_META[data.step].label}: no interview is on record yet. Accepting now skips it.</p>}
            {!alreadyAccepted && data.step === "NOT_ACCEPTED" && <p className={box.amber}>This applicant is at Not accepted. Accepting now reverses that decision.</p>}

            <section aria-labelledby="acceptance-to">
              <h4 id="acceptance-to" className="text-sm font-semibold text-slate-900">Goes to</h4>
              {recipients.length === 0 ? <p className={`mt-1.5 ${box.amber}`}>This application has no valid email address. Accept without emailing and tell the family another way.</p> : (
                <ul className="mt-1.5 space-y-1">
                  {recipients.map(recipient => (
                    <li key={recipient.address}>
                      <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-800">
                        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600" checked={ticked.has(recipient.address)} onChange={event => setTicked(previous => { const next = new Set(previous); if (event.target.checked) next.add(recipient.address); else next.delete(recipient.address); return next; })} />
                        <span className="min-w-0 break-all">{recipient.address} <span className="text-xs text-slate-500">· {recipient.sources.map(source => SOURCE[source]).join(", ")}</span></span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-1.5 text-xs text-slate-500">One email to the ticked addresses (they see each other’s address). From {data.sender || "the site’s sender"}; a reply goes to {data.replyTo}.</p>
              {data.agency && <p className={`mt-2 ${box.amber}`}>Agency account: {data.agency}. The account’s copy of the letter and the portal page go to the agency, not to the family. Check that a family address is ticked, or tell the family yourself.</p>}
            </section>

            <section aria-labelledby="acceptance-award">
              <h4 id="acceptance-award" className="text-sm font-semibold text-slate-900">Scholarship</h4>
              <p className="mt-0.5 text-xs text-slate-500">Without a scholarship the letter does not mention scholarships at all. With one, the letter gains one paragraph in each language (see the preview).</p>
              <div className="mt-2 space-y-2" role="radiogroup" aria-labelledby="acceptance-award">
                <label className="flex items-center gap-2 text-sm"><input type="radio" name="award-kind" className="h-4 w-4 accent-blue-600" checked={kind === "NONE"} onChange={() => setKind("NONE")} />No scholarship</label>
                <label className="flex items-center gap-2 text-sm"><input type="radio" name="award-kind" className="h-4 w-4 accent-blue-600" checked={kind === "AWARD"} onChange={() => setKind("AWARD")} />Scholarship, no figure in the letter <span className="text-xs text-slate-500">(“details follow with the registration information”)</span></label>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <label className="flex items-center gap-2"><input type="radio" name="award-kind" className="h-4 w-4 accent-blue-600" checked={kind === "AMOUNT"} onChange={() => setKind("AMOUNT")} />Amount</label>
                  <input aria-label="Scholarship amount" inputMode="numeric" value={amount} onChange={event => { setKind("AMOUNT"); setAmount(event.target.value); }} placeholder="2,000" className={ui.input.replace("w-full", "w-32")} />
                  <select aria-label="Scholarship currency" value={currency} onChange={event => { setKind("AMOUNT"); setCurrency(event.target.value as typeof currency); }} className={ui.select}>
                    <option value="">Currency…</option>
                    <option value="USD">US dollars (USD)</option>
                    <option value="KRW">Korean won (KRW)</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <label className="flex items-center gap-2"><input type="radio" name="award-kind" className="h-4 w-4 accent-blue-600" checked={kind === "PERCENT"} onChange={() => setKind("PERCENT")} />Share of the tuition</label>
                  <input aria-label="Share of the tuition in percent" inputMode="numeric" value={percent} onChange={event => { setKind("PERCENT"); setPercent(event.target.value); }} placeholder="20" className={ui.input.replace("w-full", "w-20")} />
                  <span className="text-slate-600">% <span className="text-xs text-slate-500">(100 = full tuition)</span></span>
                </div>
              </div>
              {!form.ok && <p role="alert" className={`mt-2 ${box.amber}`}>{form.error}</p>}
              {unlikely && <p className={`mt-2 ${box.amber}`}>{unlikely}</p>}
              {scholarship && scholarship.kind !== "AWARD" && <p className="mt-2 text-xs text-slate-500">The letter says the scholarship is deducted from the tuition and that the program contract sets out the terms: the registration notice and the contract must show it.</p>}
              {takesBack && (
                <div className={`mt-2 ${box.rose}`}>
                  <p className="flex items-start gap-1.5 font-semibold"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />The family holds a letter of {when(lastSent!.sentAt!)} naming {scholarshipLabel(lastSaid)}. A new email does not take that back.</p>
                  <label className="mt-1.5 flex cursor-pointer items-start gap-2"><input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-rose-600" checked={spoken} onChange={event => setSpoken(event.target.checked)} /><span>I have spoken to the family about the change. The new letter says that it replaces the earlier one.</span></label>
                </div>
              )}
            </section>

            <section aria-labelledby="acceptance-preview">
              <h4 id="acceptance-preview" className="text-sm font-semibold text-slate-900">The email, exactly as it will be sent</h4>
              {data.studentName && <p className="mt-1.5 text-xs text-slate-500">Name printed in the letter (from the application form): <span className="font-semibold text-slate-900">{data.studentName}</span></p>}
              {data.studentName && data.nameCheck && <p className={`mt-1.5 ${box.amber}`}>Check the name: the form’s two name fields can be read as “{data.studentName}” or as “{data.nameCheck}”. The letter prints “{data.studentName}”. If the student is “{data.nameCheck}”, do not email the letter from here: the name cannot be changed in this window.</p>}
              {!data.studentName && <p className={`mt-1.5 ${box.amber}`}>{data.nameLeftOut ? `The name typed in the application (“${data.nameLeftOut}”) is not printed: it does not have the shape of a name (more than four words or 40 characters, a sign such as a comma, colon or digit, or words of the letter’s own). The letter is worded without a name.` : "The application has no student name, so the letter is worded without a name."}</p>}
              {data.appliedTitle && <p className={`mt-1.5 ${box.amber}`}>The final course ({data.course.title}) is not the program applied to ({data.appliedTitle}): the letter names the final course and says the student was placed there.</p>}
              {preview ? <>
                <p className="mt-2 text-xs text-slate-500">Subject: <span className="font-medium text-slate-800">{preview.subject}</span></p>
                <pre className="mt-1.5 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-white p-3 font-sans text-[13px] leading-relaxed text-slate-800">{preview.text}</pre>
              </> : <p className={`mt-1.5 ${box.slate}`}>Complete the scholarship above to see the letter.</p>}
            </section>

            {data.letters.length > 0 && (
              <section aria-labelledby="acceptance-sent">
                <h4 id="acceptance-sent" className="text-sm font-semibold text-slate-900">Letters so far</h4>
                <ul className="mt-1.5 space-y-2">
                  {data.letters.map(letter => (
                    <li key={letter.id} className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-700">
                      <p>
                        <span className="font-semibold text-slate-900">No. {letter.number}</span>
                        {letter.sentAt ? <> · emailed {when(letter.sentAt)}</> : letter.sending ? <> · <span className="font-semibold text-amber-700">being sent now</span></> : <> · <span className="font-semibold text-amber-700">sending not confirmed</span> (started {when(letter.startedAt)})</>}
                        {" "}· to {letter.sentTo.join(", ")}{letter.sentBy ? ` · by ${letter.sentBy}` : ""} · scholarship: {scholarshipLabel(letter.scholarship as Scholarship | null) || "none"}
                        {letter.bouncedTo && <span className="font-semibold text-rose-700"> · the mail service reported a bounce for this email</span>}
                      </p>
                      <button type="button" onClick={() => setViewing(viewing === letter.id ? null : letter.id)} aria-expanded={viewing === letter.id} className="mt-1 font-semibold text-blue-700 hover:underline">{viewing === letter.id ? "Hide the text" : "View the text"}</button>
                      {viewing === letter.id && <pre className="mt-1.5 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded border border-slate-200 bg-slate-50 p-2 font-sans text-[12px] leading-relaxed text-slate-800">{`Subject: ${letter.subject}\n\n${letter.body}`}</pre>}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {pending && (
              <div className={box.amber} role="status">
                {pending.sending ? <p>Letter no. {pending.number} is being sent right now. Wait a minute, then close this window and open it again.</p> : <>
                  <p className="font-semibold">Letter no. {pending.number} may or may not have reached the family: the mail service did not answer when it was sent.</p>
                  <p className="mt-1">“Send again” sends the same letter to the same addresses; if the first try did go out, the mail service does not send a second copy (within a day of the first try). Use “Remove” only when you know it did not arrive.</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" onClick={() => void settlePending("resend")} disabled={Boolean(busy)} className={ui.btnSmall}>{busy === "resend" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Mail className="h-3.5 w-3.5" aria-hidden="true" />}Send again</button>
                    <button type="button" onClick={() => void settlePending("discard")} disabled={Boolean(busy)} className={ui.btnSmall}>{busy === "discard" ? "Removing…" : "Remove: it did not arrive"}</button>
                  </div>
                </>}
              </div>
            )}
          </>}
        </div>

        <div className="border-t border-slate-200 px-5 py-4">
          {error && <p role="alert" className="mb-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {loadError ? <>
              <button type="button" onClick={onClose} disabled={Boolean(busy)} className={ui.btnSecondary}>Close</button>
              {unavailable && !rowAccepted && <button type="button" onClick={() => void acceptPlainly()} disabled={Boolean(busy)} className={ui.btnPrimary}>{busy ? "Moving…" : "Move to Passed interview without a letter"}</button>}
            </> : <>
              {data && !alreadyAccepted && <button type="button" onClick={() => void submit(false)} disabled={Boolean(busy) || !form.ok || data.preview} className="mr-auto text-sm font-semibold text-slate-500 hover:text-slate-800 hover:underline disabled:opacity-50">{busy === "quiet" ? "Accepting…" : "Accept without emailing"}</button>}
              {data && alreadyAccepted && dirty && <button type="button" onClick={() => void saveOnly()} disabled={Boolean(busy) || !form.ok || data.preview} className="mr-auto text-sm font-semibold text-slate-500 hover:text-slate-800 hover:underline disabled:opacity-50">{busy === "quiet" ? "Saving…" : "Save without emailing"}</button>}
              <button type="button" onClick={close} disabled={Boolean(busy)} className={ui.btnSecondary}>Cancel</button>
              <button type="button" onClick={() => void submit(true)} disabled={Boolean(busy) || cannotSend} className={`${ui.btnPrimary} max-w-full whitespace-normal text-left`}>{busy === "email" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" /> : <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />}{sendLabel}</button>
            </>}
          </div>
          {data && !loadError && <p className="mt-2 text-right text-xs text-slate-500">{alreadyAccepted ? "Nothing changes until you press a button." : "The applicant’s portal shows “Accepted” as soon as you accept, with or without the email."}{recipients.length > 0 && !to.length ? " Tick at least one address to email the letter." : ""}</p>}
        </div>
      </div>
    </div>
  );
}
