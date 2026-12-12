# Admissions emails: invitation, acceptance letter, scholarship, one sender

What the dashboard sends by itself at each admissions step, what staff still do by hand, and how the sender address
is set. Interview scheduling itself (times, booking, reminders, time zones) is in `docs/interviews.md`.

| When admissions… | The family gets | By hand |
|---|---|---|
| passes round 1 (**Pass screening & send interview link**, or choosing Passed screening in the Step select of a row at Applied) | The invitation: passed the first review, round 2 is an online interview (it says Zoom when every offered time is a Zoom link), the offered times, the booking link | Ticking the times; a reply "none of these times work" |
| (the family books) | Confirmation with the meeting link and a calendar file; a reminder the day before | Nothing |
| accepts (**Accept & send letter**, or choosing Passed interview in a Step select) | The acceptance letter, with the scholarship paragraph only when a scholarship was chosen | Choosing the scholarship, reading the preview; the registration notice and contract afterwards |
| declines | Nothing: there is no rejection email | Telling the family |

Every one of these goes out from the one sender (see "The sender"), with Reply-To the admissions inbox, so a reply
reaches a person.

## The acceptance letter

Sent only from the **Acceptance letter** window (`src/app/dashboard/applications-admin/AcceptanceDialog.tsx`), never
as a side effect of a step change (`changeApplication` sends nothing: the cron, scripts and tests use it). The window
opens:

- when **Passed interview** is chosen in the Step select of the Applications list or the full-screen sheet (the step is
  not saved until a button in the window is pressed). Not on a row at Enrolled: an enrolled student cannot go back to
  Passed interview, and the screen says so instead of opening the window;
- from **Accept & send letter** on an Interview done row;
- from **Letter & scholarship** on a row that is already at Passed interview or Enrolled (to send the letter, send it
  again, or correct the scholarship).

It shows who the letter goes to (the account that applied, the student email and the parent email from the form, each
labelled, each can be unticked; an agency account is called out), the scholarship panel, and the email exactly as it
will be sent. Buttons:

- **Accept … & email the letter**: saves the scholarship shown, moves the application to Passed interview, records
  the letter and emails it.
- **Accept without emailing**: the same without the email (the family was told another way; the letter can follow
  later from the row). The applicant's portal shows "Accepted" as soon as the step moves, with or without the email.
- On an accepted row: **Email the letter** / **again** / **the corrected letter**, and **Save without emailing** to
  correct the scholarship on record only.

Moving an application out of Passed interview after a letter was emailed asks first (the server checks it, so a list
that does not know about the letter cannot skip it); the letter stays on record and the family is not told by the
change. Going straight to Enrolled sends no letter; **Letter & scholarship** on the enrolled row can send one later
(it then leaves out the "next step is registration" paragraph).

### Scholarship

Chosen in the same window (`src/lib/admission-offer.ts`):

| Choice | The letter says (Korean / English) |
|---|---|
| No scholarship | Nothing about scholarships, anywhere in the letter or its subject |
| Scholarship, no figure | 아울러 … CRI 장학생으로 선발하였습니다. 장학금 내용은 등록 안내와 함께 알려 드리겠습니다. / … has also been selected for a CRI scholarship. We will send the details together with the registration information. |
| Amount (US dollars or won) | … 장학금은 미화 2,000달러이며, 수업료에서 차감됩니다. 세부 조건은 프로그램 계약서에 따릅니다. / … a CRI scholarship of USD 2,000, which is deducted from the program tuition. The program contract sets out the terms. |
| Share of the tuition | … 장학금은 수업료의 20%이며, 납부하실 수업료에서 차감됩니다. … / … a CRI scholarship of 20% of the program tuition, which is deducted from the tuition you pay. … |
| 100% | … 장학금은 수업료 전액입니다. … / … a full-tuition CRI scholarship. … (and the next step no longer mentions paying tuition) |

A half-filled choice is refused, never read as "none". The wording is fixed, so nothing typed by staff reaches a
family unread. The registration notice and the contract are written by hand and must show the scholarship the letter
named.

### Wording rules

- Plain text, Korean first and then English, like the interview emails. Subject: `[CRI] 김민준 학생 최종 합격 안내 /
  Acceptance letter`.
- The course is never named by its bare title ("Oxford Psychology" would read as admission to the university): it is
  "CRI Winter Online Research Program의 Oxford Psychology 과정" / "the Oxford Psychology course of the CRI Winter Online
  Research Program". When the sheet's **Final course** differs from the program applied to, the letter names the final
  course and says the student was placed there.
- The student's name comes from the application form (`joinName` in `src/lib/admission-offer.ts`); Korean names are
  printed family name first (민준 + 김 → 김민준). The form asks 이름 then 성 and pre-fills them from the account's name,
  and families type names in every way, so: a whole name typed into one field or into both is printed once (김민준 +
  김 → 김민준; Kim Minjun + Kim → Kim Minjun), and the two fields the other way round are put right when the first can
  only be a family name (김 + 민준 → 김민준). Two pairs cannot be told apart by code. 김민 + 김 is a whole name in the
  first field, 서연 + 서 a given name that begins with the family syllable: the whole-name reading is used (a doubled
  김김민 is the worse mistake) unless the account's own name is the doubled form, and the window shows "Check the name"
  with both readings. Two single syllables the wrong way round (김 + 민) print as typed (민김).
- Only text with the shape of a name is printed (`looksLikeName`): at most four words and 40 characters, and one of
  three shapes. Korean: one word of two to four syllables, with at most one more word beside it, an English name
  written plainly or in brackets (김민준, 김민준 (Daniel)). Latin letters: words with a hyphen or an apostrophe inside
  at most, a period only as initials or Jr./Sr./St. (A.J. Kim), and at most one more name in brackets. Another script
  (Chinese characters, kana, Cyrillic, Arabic, Devanagari, Thai): only when the whole name is in it. No comma, colon,
  digit, slash or quote anywhere (a line break counts as a space), and none of the letter's own words (합격, 장학,
  학비, 수업료, scholarship, tuition, free, sponsored …; the English ones are also caught with an accent, a hyphen or
  an l typed for an i). Anything else is left out and the email is worded without a name. This is a filter, not a
  proof (a single unlisted word still passes): the acceptance window prints the name it will use ("Name printed", or
  a note that the typed name was left out) above the exact email, and the Interview times window says which name the
  interview emails will use, so staff see the name before anything is sent. The interview emails and the booking
  page use the same rule.
- The next step it names is registration: the program contract and tuition, "admissions will send the registration
  details separately". No tuition figure, deadline or class date is printed.
- A later letter says in its first line that it replaces the earlier one (subject `(수정) … / Updated acceptance
  letter`) when its scholarship or its course differs from the last letter the mail service accepted; otherwise that
  it repeats it. When the family already holds a letter naming a scholarship and the new one says something else, the
  window asks staff to confirm they spoke to the family first (the tick clears whenever the choice changes again).
- For a student who is already enrolled the letter leaves out the "next step is registration" paragraph, a scholarship
  without a figure reads "admissions will send the details separately" instead of "with the registration
  information", and a share of the tuition is "deducted from the tuition" instead of "from the tuition you pay".
- After a letter goes out, also with Send again, the green notice repeats what the letter promised the family (the
  registration details; the scholarship details for a scholarship without a figure), so it is not forgotten.

### What is stored, and the safeguards

Two tables (`prisma/schema.prisma`), both with a foreign key to the application, so they are deleted with it:

- `AdmissionOffer`: the scholarship decision (also "none", once the window was used) and the last email attempt the
  mail service refused.
- `AcceptanceLetter`: one row per letter with the exact text, the recipients, who sent it and when, the mail service's
  id of the email, and a bounce when one was reported (`/api/webhooks/resend`; needs the Resend webhook with
  `email.bounced`). The list then says "A bounce was reported" with the addresses the report named; whether a report
  names only the address that failed is to be checked with the first real bounce.

Rules (`src/lib/admission-offers.ts`, tested in `tests/admission-offers.integration.ts`):

- The letter's row is written **before** the email is sent and is the email's idempotency key. Three outcomes:
  - The mail service accepted it: `sentAt` is set.
  - It refused it with a clear answer (unverified sender, quota, a bad address): the row is removed, the reason stays
    on the row of the list ("Letter not sent: …") and nothing reached the family.
  - No clear answer (the connection broke, a timeout, an error on the mail service's side): the row stays as "sending
    not confirmed", because the letter may have arrived. **Send again** in the window sends the same row once more;
    the mail service does not deliver one row twice within a day. A refusal of that second try keeps the row as not
    confirmed (the first try may have arrived) and the window says the try was refused and why. **Remove** deletes
    the row after staff checked that nothing arrived, and leaves a line in the person's history saying who removed
    which letter.
- **Send again** is refused when the scholarship on record no longer matches the waiting letter: remove it and send a
  new one.
- A repeated or overlapping click cannot send a second letter: the window sends back how many letters it listed, the
  scholarship version it loaded and the application's last change (also on a row that is already accepted), and
  anything that changed meanwhile is refused with "reload".
- Taking an application out of Passed interview (to an earlier step or to Not accepted) after a letter went out, or
  while one is not confirmed, asks first in the Step selects of the list and the sheet; the older status and stage
  fields refuse and point to the Step select. Moving on to Enrolled asks nothing about the letter.
- Lists read these tables fail-soft: when they cannot be read the cells say "unavailable", never "no letter". Sending
  reads strictly: when the scholarship cannot be read for certain, no letter goes out.
- A preview deployment (it shares the live database) saves no scholarship and emails no acceptance letter. Every other
  email sent from a preview is real: see "Deploying".

Where it shows: the fourth column of the Applications list ("Interview & letter"), two sheet columns ("Scholarship",
"Acceptance letter", also in the CSV), the filters "acceptance letters that need a look" (the last try was refused, the
newest letter is not confirmed, or the last letter sent bounced; only while the application is at Passed interview
or Enrolled, and a newer letter that went through clears it) and
"scholarship recipients", and the person page's history (audit lines `SCHOLARSHIP`, `ACCEPTANCE_LETTER`). When the
two tables cannot be read, the filter is not applied and a bar above the list says so.

### What the family sees in the portal

`/acceptance/<application id>` (linked from the letter and from "My Applications") shows the last emailed letter
exactly as sent, with a print button. Only the account that applied and the student account the application is for
can open it, and only while the application is accepted. A guardian or agency linked to the student later cannot: the
letter may name a scholarship. After the scholarship on record changes, the old letter is hidden until the corrected
one is emailed. Every refusal answers "not found" alike.

The address of this page is kept away from the advertising and analytics tags (`src/lib/letter-privacy.ts`), by three
rules. Once a browser tab has shown the letter, the sign-in page leading to it, or a page opened straight from one of
those, the Meta Pixel and the Google Tag Manager container (GA4, Google Ads, Kakao, Naver) are not loaded in that tab
any more, also after a reload (a mark in the tab's session storage, and the tab's own history where the browser
lists it). The only link to the letter, on My Applications, is a plain link, so the letter always opens as a full
page load (keep it one; the student's name stands beside it, not inside it). And every link out of the letter page
is a full page load as well, so Back never steps into the letter inside a page that has the tags running. What this
does not cover: Vercel's own page-view count records the path, as for every page; a browser without session storage
and without the history list keeps the first rule for the open page only; and Meta's "automatic events" (Events
Manager → the pixel's settings → track events automatically without code) must stay off, because with it the pixel
reports the text and target of every clicked button and link on every page, the admin screens included. Checked on
the live site on 2026-12-12: clicks sent no such event.

## The invitation after round 1

Already automatic since the interview scheduling was built (`docs/interviews.md`): **Pass screening & send interview
link** moves the application to Passed screening and emails the invitation with the ticked times. Added here:

- Choosing Passed screening in a Step select (list or sheet) on a row at Applied now opens the same Interview times
  window (before, it moved the application without any email). "Move without a link" in the window is the deliberate
  exception. A row moved back to Passed screening from a later step is saved at once and gets no email: send its
  times with **Send link** on the row.
- The invitation says the interview is on Zoom when every offered time carries a Zoom link (the default link, or the
  time's own); otherwise it says "online interview". The window says which it will be before the email goes out.
- "None of these times work": the invitation asks the family to reply with two or three days and times that do. The
  reply arrives in the admissions inbox; nothing changes in the dashboard by itself. To arrange it: add the agreed time
  in the Interview times window (it must start more than 12 hours from now), tick only that time and email it. The
  family confirms with one click and gets the link, and the reminder when the interview is more than a day away. For a
  time nearer than 12 hours, send the meeting link yourself.
- Every interview email names the student in its subject ("[CRI] 김민준 학생 인터뷰 예약 확인 …"), so a parent or an
  agency with two applicants can tell the mails apart, and names the course with its CRI program, never by the bare
  title. A changed or cancelled booking asks the family to delete the earlier entry from their calendar (a calendar
  file cannot take back an entry it added).

## The sender

Every email the site's code sends uses one sender: the environment variable `AUTH_EMAIL_FROM` in Vercel, either a
bare address or, better, a name with it: `CRI Admissions <admissions@cri.kr>`. **Settings → Email sender** in the
dashboard shows the current value, where replies go, and has a test button.

Resend keeps no list of sender addresses. The only condition is that the part after `@` is a domain verified in the
Resend account. As of December 2026 (public DNS): `criglobal.org` is verified in Resend and has no mailboxes;
`cri.kr` has the Google Workspace mailboxes and is not in Resend yet. To send from an `@cri.kr` address:

1. Resend → Domains → Add Domain → `cri.kr`. Leave "Receiving" off (it would divert the staff mailboxes).
2. Add the two or three DNS records Resend shows at the DNS host of `cri.kr`, exactly as shown. They sit on a DKIM
   name (`resend._domainkey`) and a `send` subdomain, so the existing Google mail records stay untouched.
3. Wait until Resend shows the domain as Verified (usually minutes).
4. Dashboard → Settings → Email sender → type the new sender under "Try another sender" and send the test. It must
   arrive. Until it does, change nothing else.
5. Vercel → project `cri-portal-2024` → Settings → Environment Variables → Production: set `AUTH_EMAIL_FROM` (and
   `ADMISSIONS_NOTIFY_EMAIL` if replies and admissions notices should go to another inbox than support@cri.kr), then
   redeploy the current production deployment. A changed variable only takes effect with a new deployment.
6. Send the test again, reply to it and check where the reply lands.

Notes: the Resend API key must be a Full access key (a sending key limited to one domain cannot send from another);
keep `criglobal.org` verified as a fallback; a wrong or unverified sender stops **every** site email at once
(invitations, confirmations, password resets), which is why step 4 comes before step 5.

Not from this sender: broadcasts written inside Resend (their sender is typed there each time). Google Calendar no
longer emails families at all (`docs/interviews.md`). The contact line printed in emails ("문의: support@cri.kr") comes
from `src/lib/company.ts`, not from the sender.

Resend's free plan allows 100 emails a day, counted per recipient (one letter to three addresses is three), and
queues nothing at the limit: the list then shows "Letter not sent" with the reason.

## Deploying

Nothing in this change runs until it is pushed, and a push is already a change to the live database: every Vercel
build, previews included, runs `prisma db push` there.

1. Push only when the owner says go. The first build (the pull request's preview) creates the two tables in
   production. The preview itself saves no scholarship and emails no acceptance letter. Everything else on it is
   live: it works on the production database, and if the mail variables are set for Preview in Vercel, an interview
   invitation, a cancellation or a test email sent from it is real. Do not use the preview on real rows.
2. Merge.
3. In the same sitting, on a checkout of `main` with the live `.env`: `git pull`, `npx prisma generate` (the local
   Prisma client must know the two tables, or the script stops with a type error), then
   `npx tsx scripts/admission-offer-tables.ts` (lists), then `--apply`. It writes an offer row ("no scholarship, no
   letter") for every application already accepted, which is simply true of them, and ends the empty state: from then
   on a build of an older branch fails instead of dropping the tables. When no application is accepted yet it writes
   nothing and says the tables are still empty; they then stay droppable until the first scholarship or letter is
   saved, so step 4 matters all the more. Do not run it before the merge: a row written while `main` lacks the tables
   makes `main`'s own builds fail. (This is the reverse of the usual "data first" order in `CLAUDE.md`, for that
   reason: the usual order suits a column the old code can live with; a whole table with rows stops old builds.)
4. Merge `main` into every other open branch before its next push.
5. If the tables are ever missing (dropped by an old branch's build before step 3): lists say "unavailable", no letter
   can be sent, and an applicant can still be accepted without a letter. Redeploying `main` creates them again.
6. To roll back, revert the code but keep the two models in `prisma/schema.prisma` while they hold rows.

Environment: `INTERVIEW_MEETING_URL` (optional, the default Zoom link: see `docs/interviews.md`), and the two mail
variables above. No other new variable.

### Checks after the first deploy

- Settings → Email sender: send the test (it goes only to the signed-in administrator's own address). In Gmail,
  "Show original" must say SPF, DKIM and DMARC pass. Reply to it and see where the reply arrives.
- Naver and Daum cannot be checked with that button. Use the test application below with a Naver address as the
  student email and a Daum (Kakao) address as the parent email, and look in both inboxes and spam folders.
- Resend → API Keys: Full access. Resend → Usage: the plan and the day's count.
- One test application of your own: pass screening, book a time (read the confirmation: one email, from the one
  sender, with the Zoom link and the calendar file), then accept it with a scholarship and read the letter on a phone.
  Open the letter's link signed out and signed in.
- Resend → Emails the day after a batch of letters: any "Bounced". A bounce also shows on the row when the Resend
  webhook (`email.bounced`) is set up.

## Not built

A rejection email; a designed certificate (PDF with a seal); tuition figures or deadlines in the letter; nudging
families who neither book nor reply; Korean versions of the portal's status texts.
