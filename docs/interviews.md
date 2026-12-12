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
   the date: see Time zones below; a window may run past midnight for up to 12 hours; overlapping times are
   refused). Adding a time offers it to nobody yet.
2. On an Applied row, **Pass screening & send interview link** opens the **Interview times** dialog
   (`src/app/dashboard/applications-admin/OfferTimesDialog.tsx`, also used by the full-screen sheet): it lists the
   bookable open times (not booked, more than 12 hours ahead, for the application's program or any program) by day in
   the time zone chosen at its top, and you tick the ones this applicant may choose from (at least one, at most 50; **Add times** in the dialog
   creates new pool times with the same rules, including an optional fixed meeting link, and ticks them; the help
   under that field says what an empty one uses: the default interview link, a Google Meet room, or nothing, and only
   in the last case is it prefilled with the fixed link used last). **Email N times to the applicant** moves the
   application to Passed screening and emails the link with those times listed (account, student and parent emails);
   **Copy link with N times** does the same without email, for KakaoTalk. No link is made or sent without a time.
   Above the Email button one line says what the email will tell the family: "This email will say: interview on
   Zoom.", or in amber that it will say "online interview", with how many ticked times have no Zoom link and why
   (see Meeting link and Zoom below). The footer names the inbox replies go to.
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
4. A booking gets its meeting link at once (see Meeting link and Zoom below): the time's own fixed link, else the
   default interview link, else a Google Meet room. The site emails the confirmation with the link and an .ics
   calendar file, always. When Google Calendar is configured (`GOOGLE_CALENDAR_CLIENT_ID`, `_SECRET`,
   `_REFRESH_TOKEN`, optional `GOOGLE_CALENDAR_ID`, default the token's primary calendar), each booking also becomes
   an event on the admissions calendar with the applicant's addresses as guests; Google itself emails them nothing
   (see One sender below).
5. `/api/cron/interviews` (vercel.json, every 15 minutes, `CRON_SECRET`) moves bookings whose end time has passed to
   Interview done, sends one reminder about a day before and tells admissions about offered times that ran out
   (one email per time, keyed on it). The applications page runs the completion check when it opens.

A no-show still moves to Interview done; move the applicant back by hand if needed (leaving Passed screening switches
the link off, so after moving back, send times again with Send link). Moving an application to any other step before
its booked time frees the time and deletes the calendar event without emailing the applicant.

## Meeting link and Zoom

Rules: `src/lib/interview-meeting.ts`. The link of an interview time is, in this order:

1. the time's own **fixed meeting link** (typed when the time was added: the link only, a passcode or other text
   after it is refused; it cannot be edited afterwards: delete an
   open time and add it again);
2. the link stored for its booking: a Google Meet room made when it was booked, or the default link as it was on
   the day of the booking;
3. the **default interview link**: the environment variable `INTERVIEW_MEETING_URL` (Vercel, Production; server
   only, like `WEBINAR_JOIN_URL`; never in the repository, which is public). Any full `https://` address is taken
   except a Google Meet link (a Meet room belongs to one booking: a stored meet.google.com link is how a booking's
   own room is recognised and kept); anything else (http, text pasted around the link, a space in it) is ignored and
   reported on the Interviews page and in the dialog. Changing it takes a new deployment.

Without any of the three, a booking gets a Google Meet room when Google Calendar is connected, and otherwise no
link ("we will email you the meeting link": admissions must then send one by hand; the notice to admissions says so).

Before setting the variable for the first time, look at `/dashboard/interviews` for booked times that show no link:
from the next deployment their page and their reminder give the default link, so tell those families if you had
already sent them another one.

With the default set:

- A booking on a time without a fixed link gets the default. No Google Meet room is requested; the Google event
  carries the link as its location.
- The link is written to the booking, so a booking keeps the link it was confirmed with when the variable changes
  later. Only bookings made, or moved to another time, after the change get the new link. When a room stops
  working, the families already booked have to be told by hand (the Interviews page lists them with their link),
  or their booking cancelled there: they are emailed to choose again and the new booking gets the new link.
- A booking that already has a Google Meet room (made before the default was set) keeps it, also when the applicant
  moves it to another time without a fixed link. A cancelled and re-made booking is a new one and gets the default.
- On `/dashboard/interviews` the gap between interviews starts at 10 minutes instead of none, and in the dialog's
  **Add times** too: every interview is in the same room and families are told to join a few minutes early.

**Zoom-side requirements for one shared room** (set in Zoom, not here; confirm them before setting the variable):

- **Waiting Room on**, and "join before host" off: the next family, a parent who opens the link early, or anyone
  who still has the link waits outside until the interviewer admits them. Families are asked to join under the
  student's name, so the interviewer knows whom to admit.
- **A room that does not expire** (a personal meeting room or a recurring meeting with no end date). A one-off
  meeting's link stops working after a while, and the times and bookings that carry it cannot be edited.
- **Treat the link as known to every past applicant.** The same link, with its passcode if it is part of the
  link, goes to the account, student and parent addresses of everyone who books, and is shown on their booking
  page, their dashboards (also to a linked guardian) and in the calendar file. The Waiting Room is the gate, not
  the link.

**When emails and pages say "Zoom".** Only when it is true for that family: every time offered with their link
would be booked with a `zoom.us` link (the time's own, or the default), and a booking they already hold has one
too. Then the first invitation says "Zoom으로 진행하는 짧은 온라인 인터뷰 / a short online interview on Zoom", all
three kinds of invitation (first, new times, times again) add that the Zoom link appears on the booking page right
after booking and comes in the confirmation email, and the page's intro says Zoom. In every other case (a time
with a different fixed link, a time that would get Google Meet or nothing, a default that is not a zoom.us link, no
default) they keep the neutral "online interview" and promise no particular link. The meeting link itself is never
in an invitation and never sent to the browser before a booking exists. The confirmation and the reminder add
"Zoom에는 학생 이름으로 접속해 주세요 / Please join Zoom under the student's name" when the booking's own link is a
Zoom link.

**What admissions sees.** `/dashboard/interviews` has one status line ("Interview meeting link: default Zoom link
set", "default link set, not a zoom.us link (emails say “online interview”)", "not set: bookings get a Google Meet
room", "not set: bookings get no link", or the problem with the value) and shows each time's link. The Interview
times dialog says above the Email button what this email will say, from the ticked times.

After the first deployment with the variable set, make one test booking with your own address and check the
confirmation, the calendar entry and the link, before families get invitations that say Zoom.

## One sender

Every email of this flow (invitation, confirmation, change, cancellation, reminder, notices to admissions) is sent
by the site from `AUTH_EMAIL_FROM`, with replies going to the admissions inbox (`ADMISSIONS_NOTIFY_EMAIL`, default
support@cri.kr). Google Calendar used to email the family its own invitation, change and cancellation from the
Google account that owns the calendar; that is switched off (`GOOGLE_EMAILS_GUESTS` at the top of
`src/lib/google-calendar.ts`: events are created, moved and deleted with `sendUpdates: "none"`). The event stays on
the admissions calendar with the family as guests, so a Google Meet room admits them, and the site's confirmation
always attaches the .ics calendar file. Three things to know: a guest whose address is a Google account may still
see the event appear in their own Google Calendar (without an email); a family that also opens the .ics file then
has two entries for the same interview; and a calendar file cannot take back an entry it added, so after a change or
a cancellation the earlier entry stays in the family's calendar (the "time changed" and "cancelled" emails ask them
to delete it). Setting the constant to true brings Google's emails back and the .ics goes out only when Google made
no event, as before.

Names in these emails: the student's name comes from the application form through `letterName`
(`src/lib/admission-offer.ts`). Korean names are written family name first (김민준). Only text with the shape of a
name is printed: at most four words, a Korean name as one word of two to four syllables with at most an English name
beside it, Latin words with a hyphen or apostrophe at most, a period only as initials, no comma, digit or link (a
line break counts as a space), and none of the words an admissions email uses itself (합격, 장학, 학비, scholarship
…); anything else is left out and the email is worded without a name (the full rule is in
`docs/admissions-automation.md`, "Wording rules"). It is a filter, not a proof. These emails have no preview, so the
Interview times window says, under its buttons, which name the emails will use. Without a student name
in the form, the account's name stands in only on a student's own account, never a parent's or an agency's. The
subject of every email to the family starts with the student ("[CRI] 김민준 학생 …"). The calendar entry, which the
family's guests can see, uses the same name as the emails. Admin screens and the notices to admissions keep the name
as typed, on one line.

The course is never named by its bare title in what the family reads ("Oxford Psychology 인터뷰" is what a real
Oxford interview is called): the first invitation, the "프로그램:" line of the confirmation and the reminder, and the
booking page say "CRI Winter Online Research Program의 Oxford Psychology 과정"; the later invitations say "CRI 입학
인터뷰(Oxford Psychology 과정)".

## When a family replies that no time works

Every invitation asks for it in a usable form: "맞는 시간이 없으시면 가능하신 요일과 시간대를 두세 가지 적어 이
메일에 회신해 주세요. 입학팀 담당자가 직접 시간을 조율해 드립니다." / "reply to this email with two or three days
and times that do. A member of the admissions team will arrange a time with you directly." The reply arrives in the
admissions inbox (the dialog's footer names it); nothing changes in the dashboard by itself, and the row keeps
saying the link was emailed and nothing is booked. A person then:

1. agrees on a time with the family by email (or phone, KakaoTalk);
2. opens **Change offered times** on the applicant's row, adds that time under **Add times** (it is ticked
   automatically), clears the other ticks so only the agreed time is ticked, and presses **Email 1 time to the
   applicant**;
3. the family opens the link and confirms with one click. From there everything is automatic again: the meeting
   link, the confirmation with the calendar file, the reminder a day before (only when the family confirms more than
   24 hours ahead) and the move to Interview done.

A time that starts within 12 hours cannot be offered at all. For one that near, send the meeting link yourself and
move the step by hand afterwards.

Do not type the agreed date into the sheet's "Interview date" column instead (Applications then shows "Interview
date (set by hand)"): the family gets no link, no confirmation and no reminder, and the application does not move to
Interview done by itself. There is no button that books a time on a family's behalf; the one click is theirs.

Applications that were already at the old "interview" stage before this feature show as Passed screening. Before
relying on the applicant-facing wording, list them with `npx tsx scripts/interview-stage-check.ts` (dry run, live
database) and, if their interviews already happened, move them with `--apply`.

## Time zones

Interview times are stored as instants (UTC); a time zone only changes how they are typed and read
(`src/lib/time-zones.ts`: the zone list, DST-correct conversion, formatting). Korea time stays the reference.

- **Zones offered.** Korea, US Eastern, Central, Mountain and Pacific, Hawaii, UK, Central Europe, UAE, India,
  Thailand, Vietnam, Indonesia (Jakarta), China, Hong Kong, Taiwan, Singapore, Malaysia, Philippines, Japan,
  Australia Western and Eastern, New Zealand (`ZONE_OPTIONS`), plus the device's own zone when the list lacks it.
  Labels give the abbreviation and offset for the times on the screen: `US Eastern (EST, UTC−5)`, or
  `US Eastern (EST/EDT, UTC−5/−4)` when the clocks change between them (each day heading then names its own).
- **Interviews page.** A **Time zone** select above the date on `/dashboard/interviews` sets the zone the date and
  times are typed in and the lists are shown in (upcoming times, recent interviews, the "Creates N times" preview),
  with Korea time in grey when the clocks differ (and the Korean day when it is another day). It starts in Korea time
  and is kept only for the browser tab (sessionStorage `cri-admin-interview-tz`), so a later visit starts in Korea
  time again; another zone is called out in amber above the date. The date starts as tomorrow in the chosen zone and
  follows the zone until you pick one.
- **Interview times dialog.** Its own **Time zone** select, in Korea time every time the dialog opens (nothing is
  remembered, so a zone picked for one applicant never reaches the next one's email). The listed times and **Add
  times** follow it, and an emailed link lists each time in it as well as in Korea time. While it is not Korea time,
  amber notes say so above the times and under the Email button.
- **Windows past midnight.** A "to" earlier than "from" ends the next day, for up to 12 hours on the clock: Korean
  office hours typed in US Eastern time are 19:00 to 04:00. The preview says "Ends the next day: …". A longer one
  (e.g. 12:00 to 10:00) is refused as a slip, and the same start and end are refused.
- **Daylight saving.** A time the clocks skip (e.g. 02:30 on the second Sunday of March in New York) is refused with a
  message naming it and its day, a time that happens twice (fall back) is the first of the two, and a window across
  the change gets its real length. Overlap checks, the 12-hour booking lead and the 6-hour change cutoff work on
  instants and durations, so the zone does not change them.
- **Emails and other admin views.** Applications, the sheet, the admin notices and the applicant dashboard keep Korea
  time. The invitation and the later "new times" / "times again" emails list each time in Korea time and, when the
  dialog shows another zone, in that zone too; an unknown zone falls back to Korea time only. Copy link sends nothing,
  so it ignores the zone. A line then reads:
  `- 2026년 12월 16일 (수) 오전 10:00–10:30 (한국 시간) · 12월 15일 (화) 오후 8:00–8:30 (미국 동부)`
- **Applicant.** `/interview` has a **시간 표시 기준 / Times shown in** select: it starts with the device's zone (the
  server renders Korea time and the page switches as soon as it loads), offers the listed zones plus the device's, and
  the choice is remembered in the browser (`cri-interview-tz`). Times are grouped by that zone's days, with the Korea
  time under each when it differs; the booked time is shown the same way. The zone chosen is sent with the booking
  (`InterviewSlot.bookedTimeZone`, any valid IANA zone). The confirmation, reminder and cancellation emails then add
  a line named after that zone, not "your time", since a parent may pick a child's zone:
  `미국 동부 시간: 12월 15일 (화) 오후 8:00–8:30` / `US Eastern time: Tue 15 Dec, 8:00–8:30 PM`.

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
