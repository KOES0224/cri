# CRI (criglobal.org)

Public site + student/admin portal for CRI student research programs.
Stack: Next.js 16 (App Router), React 19, Tailwind 4, Prisma 5 (PostgreSQL on Supabase), next-auth 4, Toss Payments, Vercel Blob, Resend.

## Deploy
- GitHub `KOES0224/cri`, branch `main` auto-deploys to Vercel project `cri-portal-2024` (criglobal.org). The older project `cri-portal` is not used.
- Secrets live in `.env` locally and in Vercel project settings. Never commit `.env`.
- `npm run build` runs `npx prisma db push` first, which mutates the **production** database. For a local compile check use `npx next build` instead.
- Every Vercel build does the same, previews of pull requests included. While a new column or table is still empty, a build of any branch that lacks it drops it again without warning, so put data in it before merging the code that reads it. `@unique` on a new column of a table that has rows fails the build.

## Commands
- `npm run dev` — local dev server (uses `.env` DATABASE_URL, i.e. the live DB; be careful with writes)
- `npx next build` — production compile check without touching the DB
- `npm test` — unit tests (`tests/*.test.ts`)
- `npm run test:integration` — needs a disposable local PostgreSQL
- `npm run inventory:programs` / `inventory:review` — program/faculty data scripts (`--apply` to persist)

## Key paths
- Public pages: `src/app/page.tsx` (home), `src/app/research/*` (programs), `src/app/research/program/[id]` (detail + Apply), `src/app/apply/*` (application + Toss checkout), `src/app/admissions`, `src/app/contact`
- Shared program facts: `src/lib/program-policy.ts`; application rules: `src/lib/application-*.ts`
- Late applications: every program has one fixed link, `/apply/late/<program id>/<key>` (key = HMAC with `NEXTAUTH_SECRET`), copied from the link icon on `/dashboard/programs`. It opens a CLOSED program (never an ended one) for that browser via a cookie; the application joins the usual list, marked "late link" next to its Submitted date. Gate every apply/save/submit with `applicationAccess` (`src/lib/late-application.ts`), not `admissionState` alone.
- Auth: `src/lib/auth.ts`, `src/app/auth/*`
- Admin dashboard: `src/app/dashboard/*`; full-screen applications sheet (outside the admin shell): `src/app/admin/applications-sheet/*`. Shared admin classes: `src/app/dashboard/_components/admin-ui.ts` (tables keep short cells on one line and scroll sideways instead of squeezing).
- Application steps (지원 → 1차 서류 합격 → 인터뷰 완료 → 2차 인터뷰 합격 → 등록 완료, 불합격) and interview scheduling: `src/lib/application-pipeline.ts`, `src/lib/application-workflow.ts`, `src/lib/interviews.ts`, admin `/dashboard/interviews`, applicant link `/interview/<token>` (sets a cookie, redirects to `/interview`), cron `/api/cron/interviews`; see `docs/interviews.md`
- Acceptance letter and scholarship: sent only from the "Acceptance letter" window on Applications and the sheet (choosing Passed interview opens it; a step change alone emails nothing). Wording `src/lib/admission-offer.ts`, storage and sending `src/lib/admission-offers.ts` (the letter's row is written before the email goes out), actions `src/app/actions/admissionOffers.ts`, family page `/acceptance/<application id>`. One sender for every site email (`AUTH_EMAIL_FROM`; its domain must be verified in Resend), shown and tested at `/dashboard/settings/email` (`src/lib/mail-settings.ts`). The default Zoom link for interviews is `INTERVIEW_MEETING_URL` (`src/lib/interview-meeting.ts`). The letter page's address is kept from the Meta and Tag Manager tags (`src/lib/letter-privacy.ts`; link to it with a plain `<a>`, never `<Link>`). See `docs/admissions-automation.md`. Its two tables are the exception to "data first" above: merge, then at once on `main`: `git pull`, `npx prisma generate`, `npx tsx scripts/admission-offer-tables.ts --apply` (a row written while `main` lacks the tables fails `main`'s builds).
- Members-only reading (blog category "Research Ideas" / 논문 아이디어 and every success story): rules in `src/lib/members-only.ts`, the cut in `src/lib/lead-in.ts` (the hidden part never reaches a signed-out browser), verified Google crawler in `src/lib/googlebot.ts`
- Advertising-email consent (Korean law: separate optional opt-ins, result notice, 2-year reminder, one-click withdraw): `src/lib/marketing-consent.ts`, `/unsubscribe/[token]`, cron `/api/cron/marketing`; see `docs/marketing-consent.md`. Never send ads to members without it.
- Customer directory (enrolled students across cohorts, segments, Resend audiences): `src/app/dashboard/contacts/*`, rules in `src/lib/contacts.ts`, import `scripts/import-contacts.ts`; see `docs/customers.md`
- Inquiries and person records share one history: an inquiry page (`/dashboard/leads/[id]`) shows the notes on the person record and the same person's other inquiries, and the person page (`/dashboard/users/[id]`) shows the inquiries. Who is the same person (linked account, else the account with exactly the same email) and the merged timeline: `src/lib/lead-history.ts`, used by `getLeadDetails` (`src/app/actions/crm.ts`) and `getUserDetails` (`src/app/actions/users.ts`). Prisma's `mode: "insensitive"` is `ILIKE` (`_` and `%` are wildcards), so confirm email matches with `sameEmail`.
- KakaoTalk channel chatbot (Open Builder skill → Claude; the channel's 1:1 chat is off, so person-only topics get the office phone): `src/app/api/kakao/skill`, `src/lib/kakao/*`, log at `/dashboard/kakao`; see `docs/kakao-chatbot.md`
- Data model: `prisma/schema.prisma`
- Rollout notes from the last UX pass: `docs/program-ux-rollout.md`

## Languages, URLs and SEO
- Public pages have a Korean URL: `/research` is English, `/ko/research` is Korean. `src/proxy.ts` rewrites `/ko/*` onto the same routes; `src/i18n/routing.ts` lists the public sections and which pages have Korean content (hreflang). Portal pages (auth, apply, dashboard) stay unprefixed and follow the `lang` cookie.
- Outside the dashboard, import `Link` from `@/i18n/link`, not `next/link`, so links stay on `/ko` URLs. A new public section needs `PUBLIC_SECTIONS` and the proxy matcher; add it to `KOREAN_CONTENT` once its body is translated.
- Program pages are addressed by slug: `/research/program/oxford-psychology` (`Program.slug`; rules in `src/lib/program-slug.ts`, database side in `src/lib/program-slug-store.ts`). Build links with `programPath(program)`, never from the id. The id and earlier slugs still find the page and the proxy redirects them (308), so renaming in the dashboard's "Page address" field is safe. `npx tsx scripts/program-slugs.ts --apply` gives a slug to programs that have none.
- Page metadata goes through `pageMetadata()` in `src/lib/seo.ts` (canonical + hreflang). JSON-LD lives in `src/lib/structured-data.tsx`; it carries no professor data by decision.
- `/llms.txt` summarizes the site for AI assistants. Admin publish actions ping IndexNow (`src/lib/indexnow.ts`); `npx tsx scripts/indexnow-submit.ts --apply` resubmits the whole sitemap.
- Search-console ownership tags come from Vercel env `GOOGLE_SITE_VERIFICATION`, `NAVER_SITE_VERIFICATION`, `BING_SITE_VERIFICATION` (the content value only).

## Business priority
Visitor → program page → application. Public funnel work comes before admin tooling.
