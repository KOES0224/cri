"use client";

import { useState, useTransition } from "react";
import { sendTestEmail, type TestEmailResult } from "@/app/actions/mailSettings";
import { parseSender } from "@/lib/mail-settings";
import { ui } from "../../_components/admin-ui";

type Outcome = { kind: "site" | "tried"; result: TestEmailResult };

const box = "rounded-lg p-3 text-sm leading-relaxed";

/**
 * The two tests on the "Email sender" page. "Send a test email to me" uses the sender the site has now; "Try another
 * sender" sends one email from a sender typed here and changes nothing, so a new address can be checked before
 * AUTH_EMAIL_FROM is touched in Vercel. Both go to the signed-in administrator's own address: the server decides
 * that, and the subject and text too (src/app/actions/mailSettings.ts). The field is checked here only to answer a
 * typing mistake at once; the server checks it again.
 */
export default function TestEmail({ to, currentSender, inbox, apiKeySet }: { to: string | null; currentSender: string | null; inbox: string; apiKeySet: boolean }) {
  const [pending, startTransition] = useTransition();
  const [typed, setTyped] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  function run(kind: Outcome["kind"], from?: string) {
    if (pending) return;
    setOutcome(null);
    startTransition(async () => {
      try {
        const result = await sendTestEmail(from ? { from } : undefined);
        setOutcome({ kind, result });
      } catch {
        setOutcome({ kind, result: { success: false, sent: false, error: "The test could not be started. Check your connection and try again.", to: null, from: null } });
      }
    });
  }

  function tryAnother(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = typed.trim();
    if (!value) { setFieldError("Type the sender to try first, for example CRI Admissions <admissions@cri.kr>."); return; }
    if (!parseSender(value)) { setFieldError("This is not a sender the site can read. Write one address, as Name <address@domain> or address@domain."); return; }
    setFieldError(null);
    run("tried", value);
  }

  const blocked = !apiKeySet || !to;

  return (
    <section className={ui.card} aria-labelledby="test-email">
      <div className={ui.cardHeader}>
        <div>
          <h2 id="test-email" className={ui.cardTitle}>Send a test email</h2>
          <p className={ui.cardLead}>{to ? `A test always goes to your own address, ${to}, and to nobody else. At most 5 tests in 10 minutes.` : "Your account has no email address, so a test cannot be sent from it."}</p>
        </div>
      </div>
      <div className="space-y-6 p-5">
        {!apiKeySet && <p className={`${box} bg-rose-50 text-rose-800`}>The site cannot send email on this deployment (the mail service key is not set), so a test cannot be sent either.</p>}

        <div>
          <button type="button" onClick={() => run("site")} disabled={pending || blocked || !currentSender} className={ui.btnPrimary}>Send a test email to me</button>
          <p className="mt-1.5 text-xs text-slate-500">{currentSender ? <>Uses the sender the site has now: <span className="font-semibold text-slate-700">{currentSender}</span></> : "The site has no sender yet, so only the field below can be used."}</p>
        </div>

        <form onSubmit={tryAnother} noValidate>
          <label htmlFor="try-sender" className={ui.label}>Try another sender</label>
          <div className="flex flex-wrap items-start gap-2">
            <input
              id="try-sender"
              type="text"
              value={typed}
              onChange={event => { setTyped(event.target.value); if (fieldError) setFieldError(null); }}
              maxLength={320}
              placeholder="CRI Admissions <admissions@cri.kr>"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-describedby="try-sender-help"
              aria-invalid={fieldError ? true : undefined}
              className={`${ui.input} max-w-md flex-[1_1_18rem]`}
            />
            <button type="submit" disabled={pending || blocked} className={ui.btnSecondary}>Send</button>
          </div>
          {fieldError && <p role="alert" className="mt-1.5 text-xs font-semibold text-rose-700">{fieldError}</p>}
          <p id="try-sender-help" className="mt-1.5 max-w-2xl text-xs leading-relaxed text-slate-500">Sends one test from the sender typed here. Nothing on the site changes. Use it to find out whether a new address works before you put it in Vercel: if the mail service refuses it, its reason is shown below.</p>
        </form>

        <div role="status" aria-live="polite">
          {pending && <p className={`${box} bg-slate-50 text-slate-600`}>Sending…</p>}
          {!pending && outcome && <Result outcome={outcome} inbox={inbox} />}
        </div>
      </div>
    </section>
  );
}

function Result({ outcome, inbox }: { outcome: Outcome; inbox: string }) {
  const { kind, result } = outcome;

  if (result.sent) {
    return (
      <div className={`${box} bg-emerald-50 text-emerald-900`}>
        <p className="font-semibold">Sent. The mail service accepted the test.</p>
        <dl className="mt-1.5 space-y-0.5">
          <div className="flex flex-wrap gap-x-2"><dt className="font-semibold">To:</dt><dd className="min-w-0 break-all">{result.to}</dd></div>
          <div className="flex flex-wrap gap-x-2"><dt className="font-semibold">From:</dt><dd className="min-w-0 break-all">{result.from}</dd></div>
        </dl>
        <p className="mt-1.5">Look for it in your inbox and in the spam folder. Then reply to it: the reply should arrive at {inbox}.</p>
        {kind === "tried" && <p className="mt-1.5">The site itself still uses its old sender. If the test arrived, this sender can be used: put exactly the From line above into AUTH_EMAIL_FROM in Vercel (step 5 below).</p>}
      </div>
    );
  }

  // The mail service answered and said no: its own words, unchanged, are what tells what to fix.
  if (result.success) {
    return (
      <div className={`${box} bg-rose-50 text-rose-900`}>
        <p className="font-semibold">Not sent. The mail service refused the test and answered:</p>
        <p className="mt-1.5 rounded-md border border-rose-200 bg-white px-3 py-2 font-mono text-xs break-words text-rose-900">{result.error}</p>
        <dl className="mt-1.5 space-y-0.5">
          <div className="flex flex-wrap gap-x-2"><dt className="font-semibold">From:</dt><dd className="min-w-0 break-all">{result.from}</dd></div>
          <div className="flex flex-wrap gap-x-2"><dt className="font-semibold">To:</dt><dd className="min-w-0 break-all">{result.to}</dd></div>
        </dl>
        <p className="mt-1.5">{kind === "tried"
          ? "Nothing on the site changed. Do not put this sender into Vercel until a test from it is sent and arrives."
          : "This is the sender every site email uses, so those emails are being refused in the same way until this is fixed."}</p>
      </div>
    );
  }

  // The site itself said no (limit, unreadable sender, nothing set) or got no answer: its message says which.
  return <p className={`${box} bg-amber-50 text-amber-900`}>{result.error || "The test could not be sent."}</p>;
}
