# Advertising email: consent and how to send lawfully

CRI may send advertising (광고성 정보: program openings, seminar and event news, newsletters) by email only to people
who agreed to it. A free account, a free application or a webinar sign-up is not a transaction, so the existing-customer
exception does not cover them (정보통신망법 제50조①, KISA 「불법스팸 방지를 위한 정보통신망법 안내서」 8th ed., 2026.11).
This page describes what the site does and what the owner does when sending. It is not legal advice.

## What the site collects

Two separate, optional consents, never ticked in advance and never a condition of anything:

| Key | What it is | Law |
| --- | --- | --- |
| `MARKETING_USE` | [선택] 홍보·마케팅 목적의 개인정보 수집·이용 (purpose, items: name and email, kept until withdrawal or account deletion) | 개인정보 보호법 제22조①7호 |
| `EMAIL` | [선택] 광고성 정보 수신 동의 (이메일), sender CRI | 정보통신망법 제50조① |

Advertising email may go only to an address with **both** `GRANTED`. `SMS` and `KAKAO` exist in the data model but are
not asked anywhere yet.

Where people are asked:
- Email sign-up (`/auth/register`) and Google onboarding (`/onboarding`), above the submit button. Student accounts
  confirm "만 14세 이상이며, …" in the same sentence; children under 14 need a guardian's consent, so they are told to
  receive news through a guardian's account.
- Profile (`/dashboard/profile` → 광고성 정보 수신): two switches with the date of agreement or withdrawal.
- Members who were never asked: a small card on the member dashboard (`MarketingConsentPrompt`). Never email members
  only to ask for consent: such an email is itself an unconsented advertisement.

What happens automatically (rules in `src/lib/marketing-consent.ts`):
- Every agreement and withdrawal is confirmed by email at once ("처리 결과 안내"; the law allows 14 days): sender, what
  changed, the date in Korea time, result. No (광고) label and no promotional content. If email was down at that
  moment, the daily cron (`/api/cron/marketing`) sends it later within the 14 days.
- An unticked box records "declined" only when nothing was recorded before; it never undoes an agreement.
- Withdrawal always wins: profile switch, the one-click link in our notices (`/unsubscribe/<token>`, no login), Resend's
  unsubscribe link (via the webhook; if the site cannot store it, the webhook answers 500 and Resend sends it again)
  and spam complaints (withdrawn without a notice).
- An administrator can record a withdrawal asked for by phone or email (People → person → "Withdraw on their
  request…"). It asks how the request came in; that note is kept in the log. Only the member can agree again.
- Every two years from the day of agreement, a reminder lists what was agreed and when, with a one-click withdrawal
  link (daily cron `/api/cron/marketing`, 10:00 KST). Doing nothing keeps the consent.
- Deleting an account deletes its consent records. Leaving counts as withdrawing consent (KISA Q&A 07-10), so the
  person's customer records (as student or parent) are first marked "Opted out" of email; otherwise customer audiences
  would treat them as never asked. Re-enable email in Customers only if they ask for it.
- Everything is logged in `MarketingConsentLog` (who, when, where, which wording version, which notices went out).

When the consent wording changes (`member.consent` in `src/i18n/en.ts` / `ko.ts`), raise `MARKETING_NOTICE_VERSION`.

## Sending an advertisement (owner's steps)

1. **People** (`/dashboard/users`) → "Email ads: Agreed to email ads" shows who agreed. "Export agreed (CSV)" downloads
   them with their consent dates.
2. "Send to Resend audience" creates a new Resend audience with exactly those members. The list is computed on the
   server; build a fresh audience for every send, so people who withdrew since are left out.
3. In Resend → Broadcasts, write the email to that audience:
   - The subject starts with **(광고)**, exactly like that: not (광/고), (ad) or an image.
   - The footer names the sender and how to reach CRI: **CRI (Elite Research Co., Ltd.), support@cri.kr,
     02-6203-8999, 서울특별시 강남구 논현로153길 53**.
   - The footer has a one-click unsubscribe line in Korean and English, e.g.
     `수신을 원하지 않으시면 [수신거부]를 눌러 주세요. / To stop these emails, click [Unsubscribe].` linked to Resend's
     `{{{RESEND_UNSUBSCRIBE_URL}}}`. That link works without login; the webhook then withdraws the consent here and sends
     the result notice.
4. The Resend webhook must be configured (Resend → Webhooks → `https://criglobal.org/api/webhooks/resend`, events
   `contact.updated`, `email.bounced`, `email.complained`, secret in Vercel as `RESEND_WEBHOOK_SECRET`). Without it,
   unsubscribes in Resend never reach the site.
5. Someone who unsubscribed in Resend stays unsubscribed there even if they later agree again on the site (the site
   never resets Resend's flag). Resubscribe them in Resend only when they ask for it.

Email may arrive at night; the 21:00–08:00 rule does not apply to email.

## Customers (Customers page)

`/dashboard/contacts` → "Send to Resend audience" asks for the kind of email:
- **Advertising email (광고)**: only addresses that agreed to advertising email (joined by email address).
- **Advertising to customers (광고)**: customers who paid may receive advertising about the same kind of program until
  6 months after their program ended, without consent (정보통신망법 제50조①1호, 시행령 제61조①). Pick those cohorts
  with the filters; the site does not know when a program ended. Everyone who was asked and did not agree (an unticked
  sign-up box, "받지 않기" on the dashboard question) or who withdrew either consent is left out: after a refusal no
  advertising may be sent, this exception included (제50조②). After the 6 months, or for anything else, use the
  advertising option.
- **Service information only**: no promotion at all (schedules, cancellations). Anything that promotes a program,
  seminar or event is advertising.
Addresses that withdrew advertising email, opted out or bounced are left out of all three. Audiences no longer reset
anyone's unsubscribe flag in Resend.

## Not covered yet

- SMS and KakaoTalk advertising. They need their own consent per channel, (광고) and a free opt-out number in every
  message, and never arrive between **20:50 and 08:00** (Kakao's limit is stricter than the law's 21:00–08:00). The data
  model has room for them (`SMS`, `KAKAO`), but no form asks for them.
- AlimTalk (알림톡) may carry information only, never advertising.
- Uploading member emails to ad platforms (e.g. Meta custom audiences) is a provision to a third party and needs its own
  consent; it is not covered by these consents.

## Deploying the new tables (shared with interview scheduling)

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
