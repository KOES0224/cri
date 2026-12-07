"use client";

import { useState, useTransition } from "react";
import { unsubscribeByToken, type UnsubscribeResult } from "@/app/actions/marketing-consent";
import { useT } from "@/i18n/client";

/** The single button of the unsubscribe page. Receives only the opaque token from the link. */
export default function UnsubscribeForm({ token }: { token: string }) {
  const { t, locale } = useT();
  const u = t.member.unsubscribe;
  const [result, setResult] = useState<UnsubscribeResult | null>(null);
  const [pending, startTransition] = useTransition();

  if (result?.status === "done") {
    const when = result.processedAt
      ? new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Seoul" }).format(new Date(result.processedAt))
      : null;
    return (
      <div role="status" className="mt-6 rounded-2xl bg-blue-50 p-5 text-blue-900">
        <p className="font-semibold">{u.done}</p>
        {when && <p className="mt-2 text-sm">{u.processedOn(when)}</p>}
        {result.noticeSent && <p className="mt-1 text-sm">{u.noticeSent}</p>}
      </div>
    );
  }
  if (result?.status === "already") return <p role="status" className="mt-6 rounded-2xl bg-blue-50 p-5 text-blue-900">{u.already}</p>;

  const problem = result ? (result.status === "invalid" ? u.invalid : result.status === "rate" ? u.rate : u.error) : null;
  return (
    <div className="mt-6">
      <button
        type="button"
        disabled={pending}
        onClick={() => startTransition(async () => {
          try { setResult(await unsubscribeByToken(token, locale)); } catch { setResult({ status: "error" }); }
        })}
        className="w-full rounded-xl bg-gray-900 p-3 font-semibold text-white transition-colors hover:bg-gray-700 disabled:opacity-50"
      >
        {pending ? u.working : u.button}
      </button>
      {problem && <p role="alert" className="mt-3 text-sm text-red-700">{problem}</p>}
    </div>
  );
}
