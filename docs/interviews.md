# Application steps and interview scheduling

Admin: `/dashboard/applications-admin` (steps, interview links) and `/dashboard/interviews` (interview times).
Applicant: `/interview/<token>` (no sign-in; Korean or English from the browser language).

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
   applicant (account, student and parent emails) gets the link. **Copy link** gives the same link for KakaoTalk.
3. The applicant picks a time. Bookings need 12 hours' notice; the applicant can change or cancel until 6 hours
   before. Admissions can cancel at any time from the applications list or the interviews page.
4. When Google Calendar is configured (`GOOGLE_CALENDAR_CLIENT_ID`, `_SECRET`, `_REFRESH_TOKEN`, optional
   `GOOGLE_CALENDAR_ID`, default the token's primary calendar), each booking becomes an event with the applicant as a
   guest and a Google Meet link, and Google emails the invitation. A time with its own fixed meeting link uses that
   link instead of Meet. Without Google, the confirmation email carries an .ics file.
5. `/api/cron/interviews` (vercel.json, every 15 minutes, `CRON_SECRET`) moves bookings whose end time has passed to
   Interview done and sends one reminder about a day before. The applications page runs the same check when it opens.

A no-show still moves to Interview done; move the applicant back by hand if needed (moving back to Passed screening
lets them book again).

## Deploying schema changes

`InterviewSlot` and `InterviewInvite` are new tables. Every Vercel build (previews too) runs `prisma db push` on the
production database, so a build of an older branch drops these tables while they are empty: add at least one interview
time right after the deploy, and merge `main` into older branches before their next build.
