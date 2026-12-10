import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirect, notFound } from "next/navigation";
import { getUserDetails } from "@/app/actions/users";
import AdminLayout from "../../_components/AdminLayout";
import Link from "next/link";
import { ArrowLeft, User, Mail, Phone, Calendar, ClipboardCheck, MessageSquare, History } from "lucide-react";
import { format } from "date-fns";
import UserActivityTimeline from "./UserActivityTimeline";
import UserApplicationsList from "./UserApplicationsList";
import GuardianLinkPanel from "./GuardianLinkPanel";
import { prisma } from "@/lib/prisma";
import { segmentLabel, segmentOf } from "@/lib/contacts";
import { adConsentSummary } from "@/lib/marketing-consent";
import { adminWithdrawMarketingConsent } from "@/app/actions/marketing-consent";

const CHANNEL_LABELS: Record<string, string> = { MARKETING_USE: "Marketing use of personal data", EMAIL: "Advertising email", SMS: "Advertising text messages", KAKAO: "Advertising KakaoTalk" };
const SOURCE_LABELS: Record<string, string> = { SIGNUP_FORM: "sign-up form", ONBOARDING: "Google sign-up", PROFILE: "profile", DASHBOARD_PROMPT: "dashboard question", UNSUBSCRIBE_LINK: "unsubscribe link", RESEND_UNSUBSCRIBE: "Resend unsubscribe", RESEND_COMPLAINT: "spam complaint", ADMIN: "administrator", CRON: "2-year reminder" };
const kst = (d: Date) => new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Seoul" }).format(d);

export default async function AdminUserProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);

  if (!session || session.user.role !== "ADMIN") {
    redirect("/dashboard");
  }

  const { id } = await params;
  const user = await getUserDetails(id);

  if (!user) {
    notFound();
  }

  const customer = await prisma.contact.findFirst({ where: { OR: [{ userId: user.id }, { parentUserId: user.id }, { email: user.email.toLowerCase() }] }, include: { programs: { orderBy: { cohortKey: "desc" } } } });
  const [consentRows, consentLog] = await Promise.all([
    prisma.marketingConsent.findMany({ where: { email: user.email.trim().toLowerCase() }, orderBy: { channel: "asc" } }),
    prisma.marketingConsentLog.findMany({ where: { email: user.email.trim().toLowerCase() }, orderBy: { createdAt: "desc" }, take: 6 }),
  ]);
  const consent = adConsentSummary(consentRows);

  // One timeline: notes on this person record, and each inquiry of this person (its message, then the notes written on it).
  const combinedActivities = [
    ...(user.activities || []).map(a => ({ ...a, source: 'user' })),
    ...(user.leads || []).flatMap(l => [
      ...(l.notes ? [{ id: `inquiry-${l.id}`, action: 'INQUIRY', adminName: `Inquiry from ${l.name}`, content: l.notes, createdAt: l.createdAt, source: 'lead', leadId: l.id, leadName: l.name }] : []),
      ...(l.activities || []).map(a => ({ ...a, source: 'lead', leadName: l.name })),
    ]),
  ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return (
    <AdminLayout>
      <div className="mb-8 flex flex-col md:flex-row md:items-start justify-between gap-4">
        <div>
          <Link href="/dashboard/users" className="inline-flex items-center text-sm font-medium text-gray-500 hover:text-gray-900 transition-colors mb-4">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to People
          </Link>
          <h1 className="text-3xl font-bold tracking-tight text-gray-900 flex items-center gap-3">
            Person: {user.name}
          </h1>
        </div>
        <div className="flex bg-blue-50 px-3 py-1.5 rounded-lg border border-blue-100 items-center">
            <User className="h-4 w-4 mr-2 text-blue-600" />
            <span className="text-xs font-bold text-blue-700 uppercase tracking-wider">Registered Member</span>
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[22rem_minmax(0,1fr)]">

        {/* Left Column: Details */}
        <div className="min-w-0 space-y-6">
          <GuardianLinkPanel user={{ id: user.id, role: user.role }} guardian={user.parent} children={user.children} />
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
            <h3 className="text-lg font-bold text-gray-900">Customer record</h3>
            {customer ? <div className="mt-3 text-sm text-gray-700">
              <p className="font-semibold">{customer.firstName} {customer.lastName} <span className="ml-2 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">{segmentLabel(segmentOf(customer.studentLevel, customer.gradYear))}</span></p>
              <ul className="mt-2 space-y-1 text-xs text-gray-600">{customer.programs.map(p => <li key={p.id}>{p.cohortLabel}{p.professor ? ` · ${p.professor.replace(/\s*\(.*$/, "")}` : ""} <span className="text-gray-400">({p.status.toLowerCase()})</span></li>)}</ul>
              {customer.pinnedNote && <p className="mt-2 whitespace-pre-line rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{customer.pinnedNote}</p>}
              <Link href={`/dashboard/contacts?q=${encodeURIComponent(customer.email)}&status=all`} className="mt-3 inline-block text-sm font-semibold text-blue-700 hover:underline">Open in Customers →</Link>
            </div> : <p className="mt-2 text-sm text-gray-500">Not in the customer directory yet. A record appears when this person applies or is enrolled.</p>}
          </div>
          <section className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6" aria-labelledby="email-ads-heading">
            <h3 id="email-ads-heading" className="text-lg font-bold text-gray-900">Email ads</h3>
            <p className="mt-1 text-sm text-gray-600">{consent.state === "AGREED" ? "May receive advertising email." : consent.state === "NOT_ASKED" ? "Not asked yet. No advertising email." : "No advertising email."}</p>
            {consentRows.length > 0 && <ul className="mt-3 space-y-1.5 text-xs text-gray-600">{consentRows.map(row => <li key={row.id}><span className="font-semibold text-gray-800">{CHANNEL_LABELS[row.channel] ?? row.channel}</span>: {row.status === "GRANTED" ? `agreed ${row.grantedAt ? kst(row.grantedAt) : ""}` : row.status === "WITHDRAWN" ? `withdrawn ${row.withdrawnAt ? kst(row.withdrawnAt) : ""}` : "declined"} <span className="text-gray-400">({SOURCE_LABELS[row.source] ?? row.source}{row.noticeVersion ? `, wording ${row.noticeVersion}` : ""})</span></li>)}</ul>}
            {consentLog.length > 0 && <details className="mt-3 text-xs text-gray-500"><summary className="cursor-pointer font-semibold text-gray-600">Consent log</summary><ul className="mt-2 space-y-1">{consentLog.map(entry => <li key={entry.id}>{kst(entry.createdAt)} · {entry.action.toLowerCase().replace("_", " ")} · {CHANNEL_LABELS[entry.channel] ?? entry.channel} · {SOURCE_LABELS[entry.source] ?? entry.source}{entry.actor ? ` · ${entry.actor}` : ""}{entry.source === "ADMIN" && entry.note ? ` · ${entry.note}` : ""}</li>)}</ul></details>}
            {consentRows.some(row => row.status === "GRANTED") && (
              // Two steps: open, then say how the request came in. Only the member can agree again afterwards.
              <details className="mt-4 rounded-lg border border-rose-100 px-3 py-2">
                <summary className="cursor-pointer text-xs font-semibold text-rose-700">Withdraw on their request…</summary>
                <form action={adminWithdrawMarketingConsent} className="mt-3 space-y-2">
                  <input type="hidden" name="userId" value={user.id} />
                  <label className="block text-xs font-semibold text-gray-700">
                    How did they ask?
                    <input name="note" required minLength={3} maxLength={300} placeholder="e.g. phone call to the office, or their email" className="mt-1 w-full rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-normal text-gray-900" />
                  </label>
                  <button className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700">Withdraw all advertising consent of {user.name || user.email} and email them a notice</button>
                  <p className="text-[11px] text-gray-500">This cannot be undone here: only they can agree again. The note is kept in the consent log.</p>
                </form>
              </details>
            )}
          </section>
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="p-6 border-b border-gray-100 bg-gray-50/50 flex justify-between items-center">
              <h3 className="text-lg font-bold text-gray-900 flex items-center">
                <User className="w-5 h-5 mr-2 text-blue-600" />
                Identity Details
              </h3>
            </div>
            
            <div className="p-6 space-y-5">
              <div className="flex items-center">
                {user.image ? (
                  <img src={user.image} className="w-16 h-16 rounded-full mr-4" alt="" />
                ) : (
                  <div className="w-16 h-16 rounded-full bg-blue-100 text-blue-600 flex items-center justify-center font-bold text-xl mr-4 uppercase">
                    {user.name?.charAt(0) || user.email.charAt(0)}
                  </div>
                )}
                <div>
                  <h4 className="font-bold text-gray-900 text-lg">{user.name || "Anonymous"}</h4>
                  <p className="text-sm font-mono text-gray-500 mt-1 flex items-center">
                    {user.studentCode ? (
                      <span className="bg-gray-100 px-2 py-0.5 rounded mr-2">{user.studentCode}</span>
                    ) : (
                      "No Code "
                    )}
                    - {user.role}
                  </p>
                </div>
              </div>

              <hr className="border-gray-100" />

              <div className="space-y-3">
                <div className="flex items-start">
                  <Mail className="w-4 h-4 text-gray-400 mr-3 mt-0.5" />
                  <div>
                    <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Email</p>
                    <p className="text-sm text-gray-900 font-medium">{user.email}</p>
                  </div>
                </div>
                
                <div className="flex items-start">
                  <Calendar className="w-4 h-4 text-gray-400 mr-3 mt-0.5" />
                  <div>
                    <p className="text-xs font-bold text-gray-500 uppercase tracking-wider">Joined</p>
                    <p className="text-sm text-gray-900 font-medium">{format(new Date(user.createdAt), 'PPP')}</p>
                  </div>
                </div>

                {user.leads && user.leads.length > 0 && (
                  <div className="pt-3">
                    <p className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Inquiries</p>
                    <div className="space-y-2">
                       {user.leads.map(lead => (
                         <Link key={lead.id} href={`/dashboard/leads/${lead.id}`} className="block border border-gray-200 rounded-lg p-3 hover:border-blue-300 hover:bg-blue-50 transition-all group">
                            <div className="flex justify-between items-center gap-2 text-sm font-medium text-gray-700 group-hover:text-blue-700">
                               <span className="min-w-0 break-words">{lead.name}</span>
                               <span className="flex shrink-0 items-center gap-1">
                                 {/* Sent without signing in: found by its email, not linked to the account. */}
                                 {!lead.userId && <span className="text-[10px] bg-amber-50 text-amber-800 px-2 py-0.5 rounded-full">same email</span>}
                                 <span className="text-[10px] bg-gray-100 group-hover:bg-blue-100 px-2 py-0.5 rounded-full">{lead.status}</span>
                               </span>
                            </div>
                         </Link>
                       ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Applications & Timeline */}
        <div className="min-w-0 space-y-6">
          <section className="rounded-2xl border border-gray-200 bg-white p-6"><h2 className="text-lg font-bold">Enrollments</h2><p className="mt-1 text-sm text-gray-500">Admission offers and confirmed registrations are tracked separately.</p><ul className="mt-4 divide-y divide-gray-100">{user.enrollments.map(item => <li key={item.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm"><span className="font-medium">{item.program.title}</span><span className="text-gray-500">{item.status === "ONGOING" ? "Registered / active" : item.status === "ACCEPTED" ? "Admitted · registration pending" : "Past enrollment"}</span></li>)}</ul>{user.enrollments.length === 0 && <p className="mt-4 text-sm text-gray-500">No enrollments yet.</p>}</section>
           <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
             <div className="p-6 border-b border-gray-100 bg-orange-50/30 flex justify-between items-center">
               <h3 className="text-lg font-bold text-gray-900 flex items-center">
                 <ClipboardCheck className="w-5 h-5 mr-2 text-orange-600" />
                 Submitted Applications
               </h3>
             </div>
             <UserApplicationsList applications={user.applications} />
           </div>

           <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
             <div className="p-6 border-b border-gray-100 bg-gray-50/50 flex justify-between items-center">
               <h3 className="text-lg font-bold text-gray-900 flex items-center">
                 <History className="w-5 h-5 mr-2 text-gray-500" />
                 Activity & reminders
               </h3>
             </div>
             <UserActivityTimeline user={user} activities={combinedActivities} />
           </div>
        </div>

      </div>
    </AdminLayout>
  );
}
