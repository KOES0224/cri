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

1. Add interview times at `/dashboard/interviews` (Korea time; overlapping times are refused).
2. On an Applied row, **Pass screening & send interview link**: the application moves to Passed screening and the
   applicant (account, student and parent emails) gets the link. The confirm dialog says how many open times the
   applicant can choose from, and asks first when there are none. **Copy link** gives the same link for KakaoTalk; a
   link whose email failed shows "Link made, not emailed".
3. The applicant picks a time. Bookings need 12 hours' notice; the applicant can change or cancel until 6 hours
   before. Admissions can cancel at any time from the applications list or the interviews page.
4. When Google Calendar is configured (`GOOGLE_CALENDAR_CLIENT_ID`, `_SECRET`, `_REFRESH_TOKEN`, optional
   `GOOGLE_CALENDAR_ID`, default the token's primary calendar), each booking becomes an event with the applicant as a
   guest and a Google Meet link, and Google emails the invitation. A time with its own fixed meeting link uses that
   link instead of Meet. Without Google, the confirmation email carries an .ics file.
5. `/api/cron/interviews` (vercel.json, every 15 minutes, `CRON_SECRET`) moves bookings whose end time has passed to
   Interview done and sends one reminder about a day before. The applications page runs the same check when it opens.

A no-show still moves to Interview done; move the applicant back by hand if needed (moving back to Passed screening
lets them book again). Moving an application to any other step before its booked time frees the time and deletes the
calendar event without emailing the applicant.

Applications that were already at the old "interview" stage before this feature show as Passed screening. Before
relying on the applicant-facing wording, list them with `npx tsx scripts/interview-stage-check.ts` (dry run, live
database) and, if their interviews already happened, move them with `--apply`.

## Deploying the new tables

This change adds four tables: `InterviewSlot`, `InterviewInvite`, `MarketingConsent` and `MarketingConsentLog`. Every
Vercel build, PR previews included, runs `prisma db push` on the production database, so:

1. The first build of this branch (its PR preview, minutes after the push) creates all four tables in production.
2. While all four are empty, a build of any branch cut before this change (open PRs, Codex branches) drops them
   silently. Once any one of them holds a row, such a build fails instead and nothing is dropped.
3. So put one real row in as early as possible: right after the preview build, add a real interview time at
   `/dashboard/interviews` on the preview URL if you can sign in there (it writes to the production database); otherwise
   merge and add one at once on criglobal.org, before any other branch is pushed. Then merge `main` into other open
   branches before their next build. If the tables are dropped anyway, the next build of `main` creates them again
   (empty); dashboards keep working without interview details meanwhile.
