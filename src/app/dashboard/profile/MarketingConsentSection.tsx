"use client";

import { useState, useTransition } from "react";
import { Mail } from "lucide-react";
import { setMyMarketingConsent, type MyConsentRow } from "@/app/actions/marketing-consent";
import { useT } from "@/i18n/client";

type Channel = "MARKETING_USE" | "EMAIL";

/**
 * "Email news (advertising)" in the profile: the two optional consents as switches, each with its state and date.
 * Switching on agrees, switching off withdraws; both send a confirmation email (src/lib/marketing-consent.ts).
 */
export default function MarketingConsentSection({ rows: initialRows, role }: { rows: MyConsentRow[]; role: string }) {
  const { t, locale } = useT();
  const p = t.member.profile;
  const [rows, setRows] = useState(initialRows);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const date = (iso: string) => new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Seoul" }).format(new Date(iso));
  const row = (channel: Channel) => rows.find((r) => r.channel === channel);
  const on = (channel: Channel) => row(channel)?.status === "GRANTED";
  const state = (channel: Channel) => {
    const r = row(channel);
    if (r?.status === "GRANTED" && r.grantedAt) return p.agreedOn(date(r.grantedAt));
    if (r?.status === "WITHDRAWN" && r.withdrawnAt) return p.withdrawnOn(date(r.withdrawnAt));
    return p.notReceiving;
  };

  function toggle(channel: Channel) {
    const next = !on(channel);
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await setMyMarketingConsent({ [channel]: next }, locale);
        if (!result.ok) { setMessage({ ok: false, text: p.error }); return; }
        setRows(result.rows);
        setMessage({ ok: true, text: result.noticeSent ? p.saved : p.savedQuiet });
      } catch {
        setMessage({ ok: false, text: p.error });
      }
    });
  }

  const items: Array<[Channel, string]> = [["MARKETING_USE", p.useSwitch], ["EMAIL", p.emailSwitch]];
  return (
    <section aria-labelledby="email-news-title" className="mt-6 overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm">
      <div className="border-b border-gray-100 bg-gray-50/50 px-6 py-5">
        <h3 id="email-news-title" className="flex items-center text-lg font-medium tracking-tight text-gray-900">
          <Mail className="mr-2 h-5 w-5 text-gray-600" aria-hidden="true" /> {p.title}
        </h3>
        <p className="mt-1 text-sm text-gray-500">{p.lead}</p>
      </div>
      <div className="space-y-4 p-6 sm:p-8">
        {items.map(([channel, label]) => (
          <div key={channel} className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-900">{label}</p>
              <p className="mt-0.5 text-xs text-gray-500">{state(channel)}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={on(channel)}
              aria-label={label}
              disabled={pending}
              onClick={() => toggle(channel)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:opacity-50 ${on(channel) ? "bg-blue-600" : "bg-gray-300"}`}
            >
              <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${on(channel) ? "translate-x-5" : "translate-x-0.5"}`} />
            </button>
          </div>
        ))}
        {role === "STUDENT" && <p className="text-xs text-gray-500">{p.studentNote}</p>}
        {pending && <p className="text-xs text-gray-500">{p.saving}</p>}
        {message && <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-green-700" : "text-red-700"}`}>{message.text}</p>}
      </div>
    </section>
  );
}
