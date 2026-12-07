"use client";

import Link from "@/i18n/link";
import { useT } from "@/i18n/client";

/**
 * The two optional advertising consents (src/lib/marketing-consent.ts), always unticked until the person ticks them,
 * and separate from creating the account. Used by sign-up, Google onboarding and the dashboard question. Student
 * accounts confirm they are 14 or older in the same sentence; under-14s are pointed to a guardian's account.
 * Wording version: MARKETING_NOTICE_VERSION.
 */
export type MarketingChoices = { marketingUse: boolean; marketingEmail: boolean };
export const NO_MARKETING: MarketingChoices = { marketingUse: false, marketingEmail: false };

export default function MarketingConsentFields({ role, value, onChange, idPrefix = "marketing", compact = false }: {
  role: "STUDENT" | "PARENT";
  value: MarketingChoices;
  onChange: (next: MarketingChoices) => void;
  idPrefix?: string;
  /** No legend and no frame (inside a card that already has a title). */
  compact?: boolean;
}) {
  const { t } = useT();
  const c = t.member.consent;
  const student = role === "STUDENT";
  const box = "mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-blue-600 focus:ring-blue-500";
  const fields = (
    <div className="space-y-4">
      <div>
        <div className="flex items-start gap-3">
          <input id={`${idPrefix}-use`} type="checkbox" checked={value.marketingUse} onChange={(e) => onChange({ ...value, marketingUse: e.target.checked })} className={box} />
          <label htmlFor={`${idPrefix}-use`} className="text-sm leading-snug text-gray-800">{student ? c.useLabelStudent : c.useLabel}</label>
        </div>
        <details className="ml-7 mt-1.5 text-xs leading-relaxed text-gray-600">
          <summary className="cursor-pointer select-none text-gray-500 underline underline-offset-2">{c.details}</summary>
          <dl className="mt-2 space-y-1">
            <div><dt className="inline">{c.purposeLabel}: </dt><dd className="inline font-bold text-gray-900">{c.purpose}</dd></div>
            <div><dt className="inline">{c.itemsLabel}: </dt><dd className="inline">{c.items}</dd></div>
            <div><dt className="inline">{c.retentionLabel}: </dt><dd className="inline font-bold text-gray-900">{c.retention}</dd></div>
          </dl>
          <p className="mt-1">{c.refuse}</p>
        </details>
      </div>
      <div>
        <div className="flex items-start gap-3">
          <input id={`${idPrefix}-email`} type="checkbox" checked={value.marketingEmail} onChange={(e) => onChange({ ...value, marketingEmail: e.target.checked })} className={box} />
          <label htmlFor={`${idPrefix}-email`} className="text-sm leading-snug text-gray-800">{student ? c.emailLabelStudent : c.emailLabel}</label>
        </div>
        <p className="ml-7 mt-1 text-xs leading-relaxed text-gray-600">{c.emailDetail}</p>
      </div>
      <p className="text-xs text-gray-500">{c.hint}</p>
      {student && <p className="text-xs text-gray-500">{c.under14}</p>}
    </div>
  );
  if (compact) return fields;
  return (
    <fieldset className="rounded-xl border border-gray-200 px-4 pb-4 pt-2">
      <legend className="px-1 text-sm font-medium text-gray-700">{c.legend}</legend>
      {fields}
    </fieldset>
  );
}

/** "By creating an account you agree to the Terms and the Privacy Policy" with links (terms Art. 5(1)). */
export function TermsNote({ variant = "create", className = "" }: { variant?: "create" | "continue"; className?: string }) {
  const { t } = useT();
  const note = variant === "create" ? t.member.auth.termsNote : t.member.auth.termsNoteContinue;
  return (
    <p className={`text-center text-xs leading-relaxed text-gray-500 ${className}`}>
      {note.a}<Link href="/terms" className="underline underline-offset-2 hover:text-gray-800">{note.terms}</Link>{note.b}<Link href="/privacy" className="underline underline-offset-2 hover:text-gray-800">{note.privacy}</Link>{note.c}
    </p>
  );
}
