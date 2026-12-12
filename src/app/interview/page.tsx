import type { Metadata } from "next";
import { cookies } from "next/headers";
import { CalendarClock } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { COMPANY } from "@/lib/company";
import { getDictionary, getLocale } from "@/i18n";
import { stepOf } from "@/lib/application-pipeline";
import { applicantCanChange, canRebookAfterCancel } from "@/lib/interview-slots";
import { INTERVIEW_COOKIE, inviteRef, pickInviteToken, readInviteTokens } from "@/lib/interview-link";
import { activeInvite, loadInterviewApplication, openSlotsFor } from "@/lib/interviews";
import { defaultMeeting, effectiveMeetingLink, offerMedium } from "@/lib/interview-meeting";
import { courseLabel, letterName } from "@/lib/admission-offer";
import { programFacts } from "@/lib/program-policy";
import InterviewPicker from "./InterviewPicker";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLocale()).interview;
  return { title: t.metaTitle, robots: { index: false, follow: false } };
}

type StateKey = "invalid" | "missing" | "replaced" | "interviewed" | "decided" | "inactive";

/**
 * The applicant's scheduling page (no sign-in: the emailed link is the key). The link /interview/<token> stores the
 * token in a cookie and lands here as /interview?v=<ref> (src/lib/interview-link.ts), so the address never holds the
 * token. Shows the times admissions offered with this link that are still open, or the booked one with "Add to
 * calendar", "Change time" (to another offered time, until 6 hours before) and cancel. When none of the offered times
 * is open any more, it says admissions will send new ones; cancelling when nothing could be booked again (no other
 * open time, and the booked one within 12 hours) says so before and after. Rules: src/lib/interviews.ts.
 * The intro says "Zoom" only when every time that can be booked here will be held on Zoom (and the booked one is),
 * decided on the server: the page gets that one flag, never the meeting link of a time that is not booked. The link
 * of the booked time is its own fixed link, else the one stored for the booking, else the default interview link
 * (src/lib/interview-meeting.ts).
 */
export default async function InterviewPage({ searchParams }: { searchParams: Promise<{ v?: string | string[]; link?: string | string[] }> }) {
  const query = await searchParams;
  const locale = await getLocale();
  const t = getDictionary(locale).interview;
  const contact = <p className="mt-6 text-sm text-slate-600">{t.contact}: <a href={`mailto:${COMPANY.email}`} className="font-semibold text-blue-700 underline">{COMPANY.email}</a> · <a href={COMPANY.phoneHref} className="whitespace-nowrap">{locale === "ko" ? COMPANY.phoneDomestic : COMPANY.phone}</a></p>;
  const shell = (children: React.ReactNode) => (
    <div className="min-h-screen bg-slate-50 px-4 pb-24 pt-32 sm:px-6">
      <div className="mx-auto max-w-2xl">
        <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-blue-700"><CalendarClock className="h-4 w-4" aria-hidden="true" />{t.eyebrow}</p>
        {children}
        {contact}
      </div>
    </div>
  );
  const state = (key: StateKey) => shell(
    <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
      <h1 className="text-2xl font-black tracking-tight text-slate-900">{t.states[key].title}</h1>
      <p className="mt-3 text-slate-600">{t.states[key].body}</p>
    </section>,
  );

  if (query.link === "invalid") return state("invalid");
  const ref = typeof query.v === "string" ? query.v : null;
  const token = pickInviteToken(readInviteTokens((await cookies()).get(INTERVIEW_COOKIE)?.value), ref);
  // Opened without the emailed link on this browser (a copied address, cleared cookies): ask for the link again.
  if (!token) return state("missing");
  const invite = await prisma.interviewInvite.findUnique({ where: { token } });
  if (!invite) return state("invalid");
  const app = await loadInterviewApplication(invite.applicationId);
  if (!app) return state("invalid");
  const step = stepOf(app.status, app.stage);
  if (step === "INTERVIEWED") return state("interviewed");
  if (step === "OFFERED" || step === "ENROLLED") return state("decided");
  if (step !== "SCREENED") return state("inactive");
  if (invite.revokedAt) return state((await activeInvite(app.id)) ? "replaced" : "inactive");

  const now = new Date();
  const [held, open] = await Promise.all([
    prisma.interviewSlot.findUnique({ where: { applicationId: app.id } }),
    openSlotsFor(app, invite.slotIds, now),
  ]);
  // The cron moves the step a few minutes after the end; until then the page already says it is over.
  if (held && held.endsAt.getTime() <= now.getTime()) return state("interviewed");
  // The given name from the form when it reads as a name (the rule of the emails: letterName); the account's name stands
  // in only on a student's own account, so a parent or an agency is never greeted as the student.
  const firstName = letterName({ first: app.form.studentFirstName, last: "", fallback: app.accountRole === "STUDENT" ? app.accountName?.trim().split(/\s+/)[0] : null }).name;
  // Like the invitation email: the course with the CRI program it belongs to, never the bare title ("Oxford Psychology"
  // alone reads as the university's own admission).
  const facts = programFacts({ category: app.programCategory });
  const course = courseLabel({ title: app.programTitle, programName: facts.kind === "other" ? null : facts.name })[locale === "ko" ? "ko" : "en"];
  const others = open.filter(slot => slot.id !== held?.id);
  const fallback = defaultMeeting().url;
  const zoom = offerMedium(others, held, fallback) === "zoom";

  return shell(
    <InterviewPicker
      inviteRef={inviteRef(token)}
      locale={locale}
      firstName={firstName}
      course={course}
      booking={held ? { id: held.id, startsAt: held.startsAt.toISOString(), endsAt: held.endsAt.toISOString(), meetingLink: effectiveMeetingLink(held, fallback), changeable: applicantCanChange(held.startsAt, now), rebookable: canRebookAfterCancel({ otherOpenTimes: others.length, booked: held, offeredIds: invite.slotIds, now }) } : null}
      slots={others.map(slot => ({ id: slot.id, startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt.toISOString() }))}
      zoom={zoom}
    />,
  );
}
