"use client";

/** "Print" on the acceptance-letter page. The page's own print rules leave only the letter on the paper. */
export default function PrintButton({ className, children }: { className?: string; children: React.ReactNode }) {
  return <button type="button" onClick={() => window.print()} className={className}>{children}</button>;
}
