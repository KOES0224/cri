# Application steps and interview scheduling

Admin: `/dashboard/applications-admin` (steps, interview links) and `/dashboard/interviews` (interview times).
Applicant: the emailed link `/interview/<token>` (no sign-in; Korean or English from the browser language) puts the
token in an httpOnly cookie and redirects to `/interview?v=<ref>`, so analytics and ad scripts never see the token
(`src/lib/interview-link.ts`). Signed-in applicants reach the same page from their dashboard through
`/interview/open/<applicationId>`; the calendar file is `/interview/calendar`.

## Steps

| Step (admin label) | 단계 | Stored as (status + stage) |
|---|---|---|
| Applied | 지원 | PENDING + REVIEW |
| Passed screening | 1차 서류 합격 (인터뷰 일정 전달) | PENDING + INTERVIEW |
| Interview done | 인터뷰 완료 | PENDING + INTERVIEWED |
| Passed interview | 2차 인터뷰 합격 | ACCEPTED + PAYMENT |
| Enrolled | 등록 완료 | ACCEPTED + ENROLLED |
| Not accepted | 불합격 | REJECTED + REJECTED |

Rules: `src/lib/application-pipeline.ts` (mapping, filters) and `src/lib/application-workflow.ts` (every change, with
the enrollment and customer-directory side effects). "Started, not submitted" lists `ApplicationDraft` rows whose
account has no application for that program.

## Interview flow

1. Add interview times to the pool at `/dashboard/interviews` (in Korea time, or in another time zone chosen above
   the date: see Time zones below; overlapping times are refused). Adding a time offers it to nobody yet.
2. On an Applied row, **Pass screening & send interview link** opens the **Interview times** dialog
   (`src/app/dashboard/applications-admin/OfferTimesDialog.tsx`, also used by the full-screen sheet): it lists the
   bookable open times (not booked, more than 12 hours ahead, for the application's program or any program) by day in
   the time zone chosen at its top, and you tick the ones this applicant may choose from (at least one, at most 50; **Add times** in the dialog
   creates new pool times with the same rules, including an optional fixed meeting link, prefilled with the last one
   used when Google Calendar is not connected, and ticks them). **Email N times to the applicant** moves the
   application to Passed screening and emails the link with those times listed (account, student and parent emails);
   **Copy link with N times** does the same without email, for KakaoTalk. No link is made or sent without a time.
   On a Passed screening row, **Send link** / **Resend link**, **Copy link** and **Change offered times** open the
   same dialog with the link's offered times that are still open already ticked. The application keeps one link:
   new times replace the old set on the same address, so earlier emails keep working. Only the first email with a link
   is the invitation ("passed screening, congratulations"); later emails with it give the times again ("인터뷰 시간 새로
   안내 / New interview times" when the set changed, "다시 안내" when it did not). A link whose email failed shows
   "Link made, not emailed"; the row shows "Offered N times · M still open", and in red when none is left.
   A time may be offered to several applicants (the dialog shows "Also offered to N", the interviews page "Offered to
   N", with the names on hover): the first booking takes it, and it then disappears from the others' choices.
3. The applicant sees and books only the offered times that are still open (the server checks it too, under the
   same lock as admissions' changes). Bookings need 12 hours' notice; the applicant can change to another offered time
   or cancel until 6 hours before (cancelling between 12 and 6 hours before with no other open time says first that
   new times will follow). When none of the offered times is open any more, the page and the dashboard say admissions
   will send new times, so admissions is told: the booking notice names the other applicants a booked time was the
   last open one for, the cron emails when an applicant's last offered time passes the 12-hour line unbooked, and the
   Interviews page, the overview's "Needs attention" and Applications (Passed screening, **Show only these**:
   `?step=SCREENED&needs=times`) list everyone with nothing to book (also those with no link yet). Admissions can
   cancel at any time from the applications list or the interviews page; that time is then taken off the applicant's
   offered times, the applicant is emailed to choose another (or told new times will follow), and the page says which.
4. When Google Calendar is configured (`GOOGLE_CALENDAR_CLIENT_ID`, `_SECRET`, `_REFRESH_TOKEN`, optional
   `GOOGLE_CALENDAR_ID`, default the token's primary calendar), each booking becomes an event with the applicant as a
   guest and a Google Meet link, and Google emails the invitation. A time with its own fixed meeting link uses that
   link instead of Meet. Without Google, the confirmation email carries an .ics file.
5. `/api/cron/interviews` (vercel.json, every 15 minutes, `CRON_SECRET`) moves bookings whose end time has passed to
   Interview done, sends one reminder about a day before and tells admissions about offered times that ran out
   (one email per time, keyed on it). The applications page runs the completion check when it opens.

A no-show still moves to Interview done; move the applicant back by hand if needed (leaving Passed screening switches
the link off, so after moving back, send times again with Send link). Moving an application to any other step before
its booked time frees the time and deletes the calendar event without emailing the applicant.

Applications that were already at the old "interview" stage before this feature show as Passed screening. Before
relying on the applicant-facing wording, list them with `npx tsx scripts/interview-stage-check.ts` (dry run, live
database) and, if their interviews already happened, move them with `--apply`.

## Time zones

Interview times are stored as instants (UTC); a time zone only changes how they are typed and read
(`src/lib/time-zones.ts`: the zone list, DST-correct conversion, formatting). Korea time stays the reference.

- **Admin.** A **Time zone** select above the date on `/dashboard/interviews` and at the top of the **Interview times**
  dialog (Korea time until another is picked; remembered per browser in localStorage `cri-admin-interview-tz`, shared
  by both screens) sets the zone the date and times are typed in. The lists on those screens (upcoming times, recent
  interviews, the dialog's times and the "Creates N times" preview) are shown in that zone, with Korea time in grey
  when the clocks differ (and the Korean day when it is another day). Daylight saving is handled: a time the clocks
  skip (e.g. 02:30 on the second Sunday of March in New York) is refused with a message naming it, a time that happens
  twice (fall back) is the first of the two, and a window across the change gets its real length. Overlap checks, the
  12-hour booking lead and the 6-hour change cutoff work on instants and durations, so the zone does not change them.
- **Emails and other admin views.** Applications, the sheet, the admin notices and the applicant dashboard keep Korea
  time. The invitation and the later "new times" / "times again" emails list each time in Korea time and, when the
  dialog shows another zone, in that zone too; an unknown zone falls back to Korea time only. Copy link sends nothing,
  so it ignores the zone. A line then reads:
  `- 2026년 12월 16일 (수) 오전 10:00–10:30 (한국 시간) · 12월 15일 (화) 오후 8:00–8:30 (미국 동부)`
- **Applicant.** `/interview` has a **시간 표시 기준 / Times shown in** select: it starts with the device's zone (the
  server renders Korea time and the page switches as soon as it loads), offers the listed zones plus the device's, and
  the choice is remembered in the browser (`cri-interview-tz`). Times are grouped by that zone's days, with the Korea
  time under each when it differs; the booked time is shown the same way. The zone chosen is sent with the booking
  (`InterviewSlot.bookedTimeZone`, any valid IANA zone) and gives the "your time" lines of the confirmation, reminder
  and cancellation emails.

## Deploying the new tables

This change adds four tables: `InterviewSlot`, `InterviewInvite` (with `slotIds`, the times offered with each link),
`MarketingConsent` and `MarketingConsentLog`. Every
Vercel build, PR previews included, runs `prisma db push` on the production database, so:

1. The first build of this branch (its PR preview, minutes after the push) creates all four tables in production.
2. While all four are empty, a build of any branch cut before this change (open PRs, Codex branches) drops them
   silently. Once any one of them holds a row, such a build fails instead and nothing is dropped.
3. So put one real row in as early as possible: right after the preview build, add a real interview time at
   `/dashboard/interviews` on the preview URL if you can sign in there (it writes to the production database); otherwise
   merge and add one at once on criglobal.org, before any other branch is pushed. Then merge `main` into other open
   branches before their next build. If the tables are dropped anyway, the next build of `main` creates them again
   (empty); dashboards keep working without interview details meanwhile.
