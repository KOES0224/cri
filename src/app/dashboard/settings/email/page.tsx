import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin";
import { COMPANY } from "@/lib/company";
import { prisma } from "@/lib/prisma";
import { mailSettings, senderNotes, type SettingsNote } from "@/lib/mail-settings";
import { defaultMeeting } from "@/lib/interview-meeting";
import { GOOGLE_EMAILS_GUESTS, googleCalendarConfigured } from "@/lib/google-calendar";
import AdminLayout from "../../_components/AdminLayout";
import { ui } from "../../_components/admin-ui";
import TestEmail from "./TestEmail";

export const dynamic = "force-dynamic";

const noteClass = { problem: "bg-rose-50 text-rose-800", warning: "bg-amber-50 text-amber-900" } as const;

function Notes({ notes }: { notes: SettingsNote[] }) {
  if (notes.length === 0) return null;
  return <ul className="mt-2 space-y-1.5">{notes.map(note => <li key={note.text} className={`rounded-lg p-3 text-xs leading-relaxed ${noteClass[note.level]}`}>{note.text}</li>)}</ul>;
}

function Row({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 px-5 py-3.5 sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-sm font-semibold text-slate-600">{term}</dt>
      <dd className="min-w-0 text-sm leading-relaxed break-words text-slate-900">{children}</dd>
    </div>
  );
}

const hint = "mt-1 text-xs leading-relaxed text-slate-500";
const value = "font-mono text-[13px] break-all";

/** The host of a link ("us02web.zoom.us"), never the link itself: a meeting link is as good as a key to the room. */
function hostOf(url: string): string | null {
  try { return new URL(url).host; } catch { return null; }
}

/**
 * Settings → Email sender: which address every site email comes from, where replies go, whether the site can send
 * at all, and a test that shows the mail service's answer for the current sender or for one being considered.
 *
 * Read-only by design. The sender (AUTH_EMAIL_FROM) and the reply inbox (ADMISSIONS_NOTIFY_EMAIL) stay environment
 * variables in Vercel, because a value editable from the site could be changed by anyone who gets into an admin
 * session and would then reach every family; the page explains the change step by step instead.
 * Neither value is a secret (both are printed in every email); no part of the mail service key is ever shown.
 * The administrator is checked here, in the page function, before any setting is read.
 */
export default async function EmailSenderPage() {
  const admin = await requireAdmin().catch(() => null);
  if (!admin) redirect("/dashboard");

  const me = await prisma.user.findUnique({ where: { id: admin.id }, select: { email: true } });
  const settings = mailSettings();
  const notes = senderNotes(settings);
  const meeting = defaultMeeting();
  const meetingHost = meeting.url ? hostOf(meeting.url) : null;
  const google = googleCalendarConfigured();
  const preview = process.env.VERCEL_ENV === "preview";

  return <AdminLayout>
    <header className={ui.pageHeader}>
      <div>
        <h1 className={ui.pageTitle}>Email sender</h1>
        <p className={ui.pageLead}>Every email the site sends by itself (interview invitations, acceptance letters, confirmations, reminders, password resets and the notices to admissions) comes from one sender. This page shows that sender and where replies go, and lets you test a sender before and after changing it. The values are kept in Vercel, so nothing can be changed by accident here.</p>
      </div>
      <Link href="/dashboard/settings" prefetch={false} className={ui.btnSecondary}>Back to Settings</Link>
    </header>

    {preview && <p role="note" className="mb-6 rounded-lg bg-amber-50 p-3 text-sm leading-relaxed text-amber-900">This is a preview deployment, not the live site. The values below are the ones set for Preview in Vercel and can differ from Production, so check the sender again on criglobal.org itself. A test email sent from here is a real email.</p>}

    <div className="space-y-6">
      <section className={`${ui.card} overflow-hidden`} aria-labelledby="current-settings">
        <div className={ui.cardHeader}>
          <div>
            <h2 id="current-settings" className={ui.cardTitle}>Current settings</h2>
            <p className={ui.cardLead}>As this deployment reads them right now.</p>
          </div>
        </div>
        <dl className="divide-y divide-slate-100">
          <Row term="Sender (From)">
            {settings.from ? <span className={value}>{settings.from}</span> : <span className="font-semibold text-rose-700">Not set</span>}
            <p className={hint}>Set in Vercel as AUTH_EMAIL_FROM.</p>
            <Notes notes={notes} />
          </Row>
          {settings.sender && <>
            <Row term="Name families see">
              {settings.sender.name ?? <span className="text-slate-500">None</span>}
            </Row>
            <Row term="Address">
              <span className={value}>{settings.sender.address}</span>
            </Row>
            <Row term="Domain">
              <span className={value}>{settings.sender.domain}</span>
              <p className={hint}>This domain must show as Verified in Resend, under Domains. Resend keeps no list of sender addresses: any address at a verified domain can be the sender.</p>
            </Row>
          </>}
          <Row term="Reply inbox">
            <span className={value}>{settings.inbox}</span>
            <p className={hint}>{settings.inboxIsDefault ? "This is the built-in default: ADMISSIONS_NOTIFY_EMAIL is not set in Vercel." : "Set in Vercel as ADMISSIONS_NOTIFY_EMAIL."} A reply to an email for a family arrives here (for example “none of these interview times work”), and so do all notices for admissions.</p>
            {!settings.inboxValid && <Notes notes={[{ level: "problem", text: "This is not an email address. Notices for admissions reach nobody and emails to families carry no reply address until ADMISSIONS_NOTIFY_EMAIL is corrected in Vercel." }]} />}
          </Row>
          <Row term="The site can send email">
            {settings.configured
              ? <span className="font-semibold text-emerald-700">Yes</span>
              : <span className="font-semibold text-rose-700">No</span>}
            <p className={hint}>{settings.configured
              ? "A sender and a mail service key are set. Whether the mail service accepts this sender is what the test below shows."
              : !settings.apiKeySet && !settings.from
                ? "Neither the mail service key (RESEND_API_KEY) nor the sender (AUTH_EMAIL_FROM) is set on this deployment."
                : !settings.apiKeySet
                  ? "The mail service key (RESEND_API_KEY) is not set on this deployment."
                  : "The sender (AUTH_EMAIL_FROM) is not set on this deployment."}</p>
          </Row>
        </dl>
      </section>

      <TestEmail to={me?.email ?? null} currentSender={settings.from} inbox={settings.inbox} apiKeySet={settings.apiKeySet} />

      <section className={`${ui.card} overflow-hidden`} aria-labelledby="interview-settings">
        <div className={ui.cardHeader}>
          <div>
            <h2 id="interview-settings" className={ui.cardTitle}>Interviews</h2>
            <p className={ui.cardLead}>Two more settings kept in Vercel that decide what the interview emails say.</p>
          </div>
        </div>
        <dl className="divide-y divide-slate-100">
          <Row term="Default interview link">
            {meeting.problem
              ? <span className="font-semibold text-rose-700">{meeting.problem}</span>
              : !meeting.url
                ? <span className="font-semibold text-slate-700">Not set</span>
                : meeting.zoom
                  ? <span className="font-semibold text-emerald-700">Default Zoom link set{meetingHost ? ` (${meetingHost})` : ""}</span>
                  : <span className="font-semibold text-amber-800">Set, not a zoom.us link{meetingHost ? ` (${meetingHost})` : ""}</span>}
            <p className={hint}>Set in Vercel as INTERVIEW_MEETING_URL: one meeting room used for every interview time that has no link of its own. An invitation says “Zoom” only when every time offered in it has a zoom.us link; otherwise it says “online interview”. Only the host of the link is shown here.</p>
          </Row>
          <Row term="Google Calendar">
            {google ? <span className="font-semibold text-emerald-700">Connected</span> : <span className="font-semibold text-slate-700">Not connected</span>}
            <p className={hint}>{!google
              ? "Booked interviews are not put on a calendar. Families hear about a booking only from the sender above."
              : GOOGLE_EMAILS_GUESTS
                ? "Booked interviews are put on the admissions calendar. Google also emails the family its own calendar invitation: that one comes from the calendar’s Google account, not from the sender above."
                : "Booked interviews are put on the admissions calendar. Google sends the family no email of its own: everything about a booking comes from the sender above."}</p>
          </Row>
        </dl>
      </section>

      <section className={ui.card} aria-labelledby="change-sender">
        <div className={ui.cardHeader}>
          <div>
            <h2 id="change-sender" className={ui.cardTitle}>How to change the sender</h2>
            <p className={ui.cardLead}>Do the steps in this order. Until step 5 nothing changes for families.</p>
          </div>
        </div>
        <div className="p-5">
          <ol className="max-w-3xl list-decimal space-y-3 pl-5 text-sm leading-relaxed text-slate-800">
            <li><span className="font-semibold">Add the domain in Resend.</span> Sign in at resend.com, open Domains, press Add domain and type the part after @ of the new address (for admissions@cri.kr that is cri.kr). Leave Receiving switched off.</li>
            <li><span className="font-semibold">Add the DNS records.</span> Resend shows 2 or 3 records. Add each one exactly as shown at the place where that domain’s DNS is managed. Do not change or delete the records already there for mail (MX, SPF, DMARC): the mailboxes keep working as before.</li>
            <li><span className="font-semibold">Wait for Verified.</span> Resend marks the domain Verified, usually within 15 minutes and at the latest within 3 days.</li>
            <li><span className="font-semibold">Test it here first.</span> Type the new sender under “Try another sender” above and press Send. The test must arrive in your inbox. If the mail service refuses it, its reason is shown and nothing else has changed.</li>
            <li><span className="font-semibold">Only then change it in Vercel.</span> Project cri-portal-2024, Settings, Environment Variables: set AUTH_EMAIL_FROM for Production to the sender you tested (and ADMISSIONS_NOTIFY_EMAIL if replies should go to another inbox). Then open Deployments and redeploy the current Production deployment, not an older one: a changed value is used only by a new deployment.</li>
            <li><span className="font-semibold">Test again.</span> Come back to this page, check the sender shown at the top, press “Send a test email to me” and reply to the email to see where the reply lands.</li>
          </ol>
          <ul className="mt-5 max-w-3xl list-disc space-y-1.5 border-t border-slate-100 pt-4 pl-5 text-xs leading-relaxed text-slate-600">
            <li>The key the site uses (Resend, API Keys) must be a Full access key. A key limited to one domain cannot send from another.</li>
            <li>Keep criglobal.org verified in Resend after the change. If the new sender ever fails, the old one can be put back in Vercel at once.</li>
            <li>As checked on 11 December 2026: criglobal.org is verified in Resend and has no mailboxes, so a reply reaches a person only through the reply inbox. cri.kr has the Google Workspace mailboxes and is not in Resend yet, so a cri.kr sender is refused until steps 1 to 3 are done.</li>
            <li>Not covered by this sender: an email written as a Broadcast inside Resend has its own From field, typed there for each broadcast.</li>
            <li>The contact line printed at the foot of the emails ({COMPANY.email}) is fixed text in the site’s code. It does not follow the sender or the reply inbox.</li>
          </ul>
        </div>
      </section>
    </div>
  </AdminLayout>;
}
