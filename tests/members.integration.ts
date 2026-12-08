/**
 * Advertising consent end to end, against a disposable LOCAL PostgreSQL database with the current schema: sign-up and
 * onboarding, profile switches, the one-click link, the Resend webhook, the 2-year reminder cron, member audiences and
 * account deletion. Email (notify.sendEmail), Resend, Meta and request context are stubbed, so nothing leaves the machine;
 * the notice texts themselves are built for real (src/lib/marketing-mail.ts) and checked.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

const url = new URL(process.env.DATABASE_URL || 'http://missing');
if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Integration tests require a disposable LOCAL database.');
process.env.NEXTAUTH_SECRET = 'integration-only-secret-0123456789abcdef';
process.env.CRON_SECRET = 'integration-only-cron-secret';
process.env.RESEND_WEBHOOK_SECRET = `whsec_${Buffer.from('integration-only-webhook-key-32b').toString('base64')}`;
process.env.RESEND_API_KEY = 're_integration_stub';

type Mail = { to: string | string[]; subject: string; text: string; idempotencyKey?: string };
const mails: Mail[] = [];
let mailWorks = true;
let session: any = null;
const ip = `198.51.100.${Math.floor(Math.random() * 200) + 20}`;
const pushed: Array<Record<string, unknown>> = [];

require.cache[require.resolve('next-auth')] = { exports: { getServerSession: async () => session } } as any;
require.cache[require.resolve('next-auth/next')] = { exports: { getServerSession: async () => session } } as any;
require.cache[require.resolve('next/cache')] = { exports: { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: any) => fn } } as any;
require.cache[require.resolve('next/headers')] = { exports: { headers: async () => new Headers({ 'x-real-ip': ip }), cookies: async () => ({ get: () => undefined }) } } as any;
require.cache[require.resolve('../src/lib/notify')] = { exports: {
  SITE_ORIGIN: 'https://criglobal.org',
  ADMISSIONS_EMAIL: 'admissions@example.test',
  sendEmail: async (mail: Mail) => { mails.push(mail); return mailWorks ? { sent: true } : { sent: false, error: 'stubbed failure' }; },
} } as any;
require.cache[require.resolve('../src/lib/meta/capi')] = { exports: { sendMetaEvent: async () => ({ data: {} }) } } as any;
require.cache[require.resolve('resend')] = { exports: { Resend: class {
  audiences = { create: async ({ name }: { name: string }) => ({ data: { id: `aud_${createHash('sha256').update(name).digest('hex').slice(0, 8)}` }, error: null }) };
  contacts = { create: async (args: Record<string, unknown>) => { pushed.push(args); return { data: { id: 'c' }, error: null }; } };
} } } as any;

const { prisma: db } = require('../src/lib/prisma') as { prisma: PrismaClient };
const { POST: register } = require('../src/app/api/auth/register/route');
const { POST: onboard } = require('../src/app/api/auth/onboard/route');
const { POST: resendWebhook } = require('../src/app/api/webhooks/resend/route');
const { GET: marketingCron } = require('../src/app/api/cron/marketing/route');
const { setMyMarketingConsent, answerMarketingPrompt, unsubscribeByToken, startMemberAudienceSync, pushMemberAudienceBatch, exportAgreedMembersCsv, adminWithdrawMarketingConsent } = require('../src/app/actions/marketing-consent');
const { startAudienceSync, pushAudienceBatch } = require('../src/app/actions/contacts');
const { deleteUser } = require('../src/app/actions/users');
const { recordMarketingConsent, marketingPromptFor } = require('../src/lib/marketing-consent');

const key = randomUUID().replaceAll('-', '').slice(0, 12);
const address = (name: string) => `${name}-${key}@example.test`;
const emails: string[] = [];
const contactIds: string[] = [];
const userIds: string[] = [];
const PASSWORD = 'correct horse battery staple';

function post(path: string, body: unknown) {
  return new Request(`http://localhost${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
async function signUp(name: string, body: Record<string, unknown>) {
  const email = address(name);
  emails.push(email);
  const res = await register(post('/api/auth/register', { name: 'Test Member', email, password: PASSWORD, role: 'PARENT', ...body }));
  assert.equal(res.status, 200, await res.clone().text());
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  userIds.push(user.id);
  return user;
}
const rows = (email: string) => db.marketingConsent.findMany({ where: { email }, orderBy: { channel: 'asc' } });
const logs = (email: string) => db.marketingConsentLog.findMany({ where: { email }, orderBy: { createdAt: 'asc' } });
const mailsTo = (email: string) => mails.filter((m) => (Array.isArray(m.to) ? m.to : [m.to]).includes(email));
const kstToday = (locale: 'ko' | 'en') => new Intl.DateTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Seoul' }).format(new Date());
const limitKey = (scope: string, id: string) => createHash('sha256').update(`${scope}:${id}`).digest('hex');

function signedWebhook(body: unknown) {
  const raw = JSON.stringify(body);
  const id = `msg_${randomUUID()}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const secret = Buffer.from(process.env.RESEND_WEBHOOK_SECRET!.replace(/^whsec_/, ''), 'base64');
  const signature = `v1,${createHmac('sha256', secret).update(`${id}.${timestamp}.${raw}`).digest('base64')}`;
  return new Request('http://localhost/api/webhooks/resend', { method: 'POST', headers: { 'svix-id': id, 'svix-timestamp': timestamp, 'svix-signature': signature }, body: raw });
}

after(async () => {
  await db.marketingConsentLog.deleteMany({ where: { email: { in: emails } } });
  await db.marketingConsent.deleteMany({ where: { email: { in: emails } } });
  await db.contactAudienceSync.deleteMany({ where: { name: { contains: key } } });
  await db.contact.deleteMany({ where: { id: { in: contactIds } } });
  await db.user.deleteMany({ where: { id: { in: userIds } } });
  await db.requestLimit.deleteMany({ where: { key: { in: [
    limitKey('unsubscribe-ip', ip),
    ...emails.flatMap((e) => [limitKey('unsubscribe', e), limitKey('register', e)]),
    ...userIds.map((id) => limitKey('marketing-consent', id)),
  ] } } });
  await db.$disconnect();
});

test('email sign-up: ticked boxes are recorded as consent and confirmed by email; unticked ones as declined, each confirmed by email', async () => {
  const yes = await signUp('yes', { marketingUse: true, marketingEmail: true, locale: 'ko' });
  const r = await rows(yes.email);
  assert.deepEqual(r.map((x) => [x.channel, x.status, x.source, x.noticeVersion, x.locale, x.userId]), [
    ['EMAIL', 'GRANTED', 'SIGNUP_FORM', '2026-12', 'ko', yes.id],
    ['MARKETING_USE', 'GRANTED', 'SIGNUP_FORM', '2026-12', 'ko', yes.id],
  ]);
  assert.ok(r.every((x) => x.grantedAt && x.resultNoticeAt && !x.withdrawnAt));
  assert.deepEqual((await logs(yes.email)).map((l) => l.action).sort(), ['GRANT', 'GRANT', 'RESULT_NOTICE', 'RESULT_NOTICE']);
  const [notice] = mailsTo(yes.email);
  assert.equal(mailsTo(yes.email).length, 1);
  assert.equal(notice.subject, '[CRI] 광고성 정보 수신 동의 처리 결과 안내 / Your email preference was updated');
  assert.ok(notice.text.includes('전송자: CRI (Elite Research Co., Ltd.)'));
  assert.ok(notice.text.includes(`처리 일자: ${kstToday('ko')}`) && notice.text.includes(kstToday('en')));
  assert.ok(notice.text.includes('- 홍보·마케팅 목적의 개인정보 수집·이용: 동의') && notice.text.includes('- 광고성 정보 수신 (이메일): 동의'));
  assert.ok(notice.text.includes('처리 결과: 정상 처리') && notice.text.includes('Result: processed'));
  assert.ok(notice.text.includes('https://criglobal.org/unsubscribe/') && notice.text.includes('https://criglobal.org/dashboard/profile'));
  assert.ok(!notice.text.includes('(광고)') && !notice.subject.includes('(광고)'), 'a notice is not an advertisement');
  assert.ok(!notice.text.includes('오늘'), 'the date is written out');
  assert.ok(notice.text.indexOf('안녕하세요') < notice.text.indexOf('Hello from CRI'), 'Korean first');
  assert.ok(notice.idempotencyKey?.startsWith('marketing-result-'));

  // A form loaded before the consent boxes existed sends neither field: nothing is recorded, so the member is still
  // "not asked" and later sees the dashboard card.
  const legacy = await signUp('legacy', {});
  assert.equal((await rows(legacy.email)).length, 0, 'no consent recorded when the form did not show the boxes');
  assert.deepEqual(await marketingPromptFor(legacy.id), { role: 'PARENT' });
  assert.equal(mailsTo(legacy.email).length, 0);

  const no = await signUp('no', { marketingUse: false, marketingEmail: false });
  assert.deepEqual((await rows(no.email)).map((x) => [x.channel, x.status]), [['EMAIL', 'DECLINED'], ['MARKETING_USE', 'DECLINED']]);
  assert.deepEqual((await logs(no.email)).map((l) => l.action), ['DECLINE', 'DECLINE', 'RESULT_NOTICE', 'RESULT_NOTICE']);
  // An unticked box is a refusal, and a refusal gets a result notice too (정보통신망법 제50조⑦), without the one-click link.
  const noNotice = mailsTo(no.email);
  assert.equal(noNotice.length, 1, 'one notice for a refusal at sign-up');
  assert.ok(noNotice[0].text.includes('- 광고성 정보 수신 (이메일): 동의하지 않음 (수신 거부)') && noNotice[0].text.includes('not agreed (declined)'));
  assert.ok(!noNotice[0].text.includes('/unsubscribe/'), 'nothing to withdraw, so no one-click link');

  // Only the email box: recorded as such, but no advertising (both are needed).
  const half = await signUp('half', { marketingUse: false, marketingEmail: true, role: 'STUDENT', locale: 'en' });
  assert.deepEqual((await rows(half.email)).map((x) => [x.channel, x.status]), [['EMAIL', 'GRANTED'], ['MARKETING_USE', 'DECLINED']]);
  const halfNotice = mailsTo(half.email)[0];
  assert.ok(halfNotice.text.includes('- 광고성 정보 수신 (이메일): 동의\n') && halfNotice.text.includes('- 홍보·마케팅 목적의 개인정보 수집·이용: 동의하지 않음 (수신 거부)'));

  // A later unticked box never overrides an agreement; nothing is logged or sent.
  const before = mails.length;
  const again = await recordMarketingConsent({ email: yes.email, choices: { MARKETING_USE: false, EMAIL: false }, source: 'SIGNUP_FORM' });
  assert.deepEqual([again.ok, again.changes.length], [true, 0]);
  assert.deepEqual((await rows(yes.email)).map((x) => x.status), ['GRANTED', 'GRANTED']);
  assert.equal(mails.length, before);

  // Sign-up never depends on email working.
  mailWorks = false;
  const quiet = await signUp('quiet', { marketingUse: true, marketingEmail: true });
  mailWorks = true;
  assert.deepEqual((await rows(quiet.email)).map((x) => [x.status, x.resultNoticeAt]), [['GRANTED', null], ['GRANTED', null]]);
});

test('Google onboarding records the boxes; the dashboard question appears only for members never asked', async () => {
  const email = address('google');
  emails.push(email);
  const user = await db.user.create({ data: { email, name: 'Google Member', role: 'STUDENT' } });
  userIds.push(user.id);
  assert.deepEqual(await marketingPromptFor(user.id), { role: 'STUDENT' });
  session = null;
  assert.equal((await onboard(post('/api/auth/onboard', { role: 'STUDENT' }))).status, 401);
  session = { user: { id: user.id, email, role: 'STUDENT' } };
  const res = await onboard(post('/api/auth/onboard', { role: 'STUDENT', marketingUse: true, marketingEmail: true, locale: 'en' }));
  assert.equal(res.status, 200);
  assert.deepEqual((await rows(email)).map((x) => [x.channel, x.status, x.source, x.locale]), [['EMAIL', 'GRANTED', 'ONBOARDING', 'en'], ['MARKETING_USE', 'GRANTED', 'ONBOARDING', 'en']]);
  assert.equal(mailsTo(email).length, 1);
  assert.equal(await marketingPromptFor(user.id), null, 'answered: no question');

  // A second submit (a returning member pressing the button while the page loads, another tab) changes nothing, is
  // no second sign-up and records nothing.
  const set = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.ok(set.studentCode);
  const logCount = (await logs(email)).length;
  const again = await onboard(post('/api/auth/onboard', { role: 'PARENT', marketingUse: false, marketingEmail: false }));
  assert.equal(again.status, 409);
  assert.equal(await again.text(), 'already');
  const unchanged = await db.user.findUniqueOrThrow({ where: { id: user.id } });
  assert.deepEqual([unchanged.role, unchanged.studentCode], ['STUDENT', set.studentCode]);
  assert.equal((await logs(email)).length, logCount);
  assert.equal(mailsTo(email).length, 1);

  // The question itself: "No thanks" records both as declined.
  const askEmail = address('ask');
  emails.push(askEmail);
  const asked = await db.user.create({ data: { email: askEmail, role: 'PARENT' } });
  userIds.push(asked.id);
  // A parent account is never turned into a student by the onboarding form.
  session = { user: { id: asked.id, email: askEmail, role: 'PARENT' } };
  assert.equal((await onboard(post('/api/auth/onboard', { role: 'STUDENT' }))).status, 409);
  assert.deepEqual(await db.user.findUniqueOrThrow({ where: { id: asked.id }, select: { role: true, studentCode: true } }), { role: 'PARENT', studentCode: null });
  assert.equal((await rows(askEmail)).length, 0, 'nothing recorded by the refused onboarding');
  const reviewer = await db.user.create({ data: { email: address('reviewer'), role: 'PARENT', paymentReviewer: true } });
  userIds.push(reviewer.id); emails.push(reviewer.email);
  assert.equal(await marketingPromptFor(reviewer.id), null, 'never the payment-review account');
  session = { user: { id: asked.id, email: askEmail, role: 'PARENT' } };
  const declined = await answerMarketingPrompt({ MARKETING_USE: false, EMAIL: false }, 'ko');
  assert.equal(declined.ok, true);
  assert.deepEqual((await rows(askEmail)).map((x) => [x.status, x.source]), [['DECLINED', 'DASHBOARD_PROMPT'], ['DECLINED', 'DASHBOARD_PROMPT']]);
  assert.equal(mailsTo(askEmail).length, 1, '"No thanks" is a refusal: one result notice');
  assert.equal(await marketingPromptFor(asked.id), null);
});

test('profile switches act on the signed-in account only: off withdraws, on agrees again, each confirmed by email', async () => {
  const email = address('yes');
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  session = null;
  assert.deepEqual(await setMyMarketingConsent({ EMAIL: false }, 'ko'), { ok: false, error: 'unauthorized' });
  session = { user: { id: user.id, email, role: 'PARENT' } };
  const sent = mailsTo(email).length;
  const off = await setMyMarketingConsent({ EMAIL: false }, 'ko');
  assert.equal(off.ok, true);
  assert.equal(off.noticeSent, true);
  const emailRow = off.rows.find((x: any) => x.channel === 'EMAIL');
  assert.equal(emailRow.status, 'WITHDRAWN');
  assert.ok(emailRow.withdrawnAt);
  const withdrawalNotice = mailsTo(email)[sent];
  assert.ok(withdrawalNotice.text.includes('광고성 정보 수신 (이메일): 동의 철회 (수신 거부)'));
  const on = await setMyMarketingConsent({ EMAIL: true }, 'ko');
  const back = on.rows.find((x: any) => x.channel === 'EMAIL');
  assert.deepEqual([back.status, back.withdrawnAt], ['GRANTED', null]);
  assert.equal(mailsTo(email).length, sent + 2);
  // Unknown channels and non-boolean values are ignored.
  assert.deepEqual(await setMyMarketingConsent({ SMS: true, EMAIL: 'yes' } as any, 'ko'), { ok: false, error: 'form' });
  assert.deepEqual((await logs(email)).filter((l) => l.source === 'PROFILE' && l.action !== 'RESULT_NOTICE').map((l) => l.action), ['WITHDRAW', 'GRANT']);
  assert.equal((await logs(email)).filter((l) => l.source === 'PROFILE' && l.action === 'RESULT_NOTICE').length, 2);
});

test('the one-click link in the notice withdraws everything without login, once', async () => {
  const email = address('yes');
  session = null;
  const link = mailsTo(email).map((m) => /https:\/\/criglobal\.org\/unsubscribe\/(\S+)/.exec(m.text)?.[1]).find(Boolean);
  assert.ok(link, 'the notice carries the link');
  assert.ok(!link!.includes('example'), 'the link does not show the address');
  const before = mailsTo(email).length;
  const done = await unsubscribeByToken(link, 'ko');
  assert.equal(done.status, 'done');
  assert.equal(done.noticeSent, true);
  assert.deepEqual((await rows(email)).map((x) => [x.status, x.source]), [['WITHDRAWN', 'UNSUBSCRIBE_LINK'], ['WITHDRAWN', 'UNSUBSCRIBE_LINK']]);
  assert.equal(mailsTo(email).length, before + 1);
  const notice = mailsTo(email).at(-1)!;
  assert.ok(notice.text.includes('동의 철회 (수신 거부)') && !notice.text.includes('로그인 없이 수신 거부'), 'no unsubscribe link in a withdrawal notice');
  assert.deepEqual(await unsubscribeByToken(link, 'ko'), { status: 'already' });
  assert.equal(mailsTo(email).length, before + 1, 'a repeated click sends nothing');
  assert.deepEqual(await unsubscribeByToken(`${link}x`, 'ko'), { status: 'invalid' });
  assert.deepEqual(await unsubscribeByToken('', 'ko'), { status: 'invalid' });
});

test('Resend webhook: an unsubscribe withdraws email ads with a notice; a complaint withdraws without one', async () => {
  const email = address('google');
  const bad = signedWebhook({ type: 'contact.updated', data: { email, unsubscribed: true } });
  bad.headers.set('svix-signature', 'v1,AAAA');
  assert.equal((await resendWebhook(bad)).status, 401);
  const before = mailsTo(email).length;
  assert.equal((await resendWebhook(signedWebhook({ type: 'contact.updated', data: { email: email.toUpperCase(), unsubscribed: true } }))).status, 200);
  const r = await rows(email);
  assert.deepEqual(r.map((x) => [x.channel, x.status, x.source]), [['EMAIL', 'WITHDRAWN', 'RESEND_UNSUBSCRIBE'], ['MARKETING_USE', 'GRANTED', 'ONBOARDING']]);
  assert.equal(r[0].userId, (await db.user.findUniqueOrThrow({ where: { email } })).id, 'linked to the account by address');
  assert.equal(mailsTo(email).length, before + 1);
  assert.ok(mailsTo(email).at(-1)!.text.includes('로그인 없이 수신 거부: https://criglobal.org/unsubscribe/'), 'marketing use still agreed: the one-click link is offered');

  const complainer = await signUp('complainer', { marketingUse: true, marketingEmail: true });
  const sent = mailsTo(complainer.email).length;
  assert.equal((await resendWebhook(signedWebhook({ type: 'email.complained', data: { to: [complainer.email] } }))).status, 200);
  assert.deepEqual((await rows(complainer.email)).map((x) => [x.channel, x.status, x.source]), [['EMAIL', 'WITHDRAWN', 'RESEND_COMPLAINT'], ['MARKETING_USE', 'GRANTED', 'SIGNUP_FORM']]);
  assert.equal(mailsTo(complainer.email).length, sent, 'no notice to someone who reported spam');

  // A withdrawal that could not be stored (here: the transaction fails, as on a pooler timeout) is not acknowledged,
  // so Resend delivers the event again; the repeat stores it and sends the notice.
  const retry = await signUp('retry', { marketingUse: true, marketingEmail: true });
  const transaction = db.$transaction;
  (db as any).$transaction = async () => { throw new Error('stub: interactive transaction timed out'); };
  let status = 0;
  try {
    status = (await resendWebhook(signedWebhook({ type: 'contact.updated', data: { email: retry.email, unsubscribed: true } }))).status;
  } finally {
    (db as any).$transaction = transaction;
  }
  assert.equal(status, 500);
  assert.deepEqual((await rows(retry.email)).map((x) => x.status), ['GRANTED', 'GRANTED'], 'nothing stored yet');
  const beforeRetry = mailsTo(retry.email).length;
  assert.equal((await resendWebhook(signedWebhook({ type: 'contact.updated', data: { email: retry.email, unsubscribed: true } }))).status, 200);
  assert.deepEqual((await rows(retry.email)).map((x) => [x.channel, x.status, x.source]), [['EMAIL', 'WITHDRAWN', 'RESEND_UNSUBSCRIBE'], ['MARKETING_USE', 'GRANTED', 'SIGNUP_FORM']]);
  assert.equal(mailsTo(retry.email).length, beforeRetry + 1, 'the result notice goes out with the stored withdrawal');
  // An address the consent rules cannot use is acknowledged: no repeat could ever store it.
  assert.equal((await resendWebhook(signedWebhook({ type: 'contact.updated', data: { email: 'someone@localhost', unsubscribed: true } }))).status, 200);
});

test('2-year reminder cron: sends once per cycle, retries after a failure, lists every consent with its date', async () => {
  assert.equal((await marketingCron(new Request('http://localhost/api/cron/marketing'))).status, 401);
  const call = () => marketingCron(new Request('http://localhost/api/cron/marketing', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } })).then((r: Response) => r.json());
  const old = await signUp('old', { marketingUse: true, marketingEmail: true });
  const flaky = await signUp('flaky', { marketingUse: true, marketingEmail: true });
  const grantedAt = new Date(Date.now() - 720 * 86_400_000);
  await db.marketingConsent.updateMany({ where: { email: { in: [old.email, flaky.email] } }, data: { grantedAt } });
  // Not yet due: a consent from last month.
  const fresh = await signUp('fresh', { marketingUse: true, marketingEmail: true });
  // The sign-up whose result notice failed (email was down): retried by the same run, once.
  const quiet = address('quiet');
  await db.marketingConsent.updateMany({ where: { email: quiet }, data: { grantedAt: new Date(Date.now() - 3600_000) } });
  assert.equal(mailsTo(quiet).filter((m) => m.subject.includes('처리 결과')).length, 1, 'the failed attempt');

  // First run: email fails for the flaky address only, so its claim is released.
  let failFor: string | null = flaky.email;
  const notifyStub = require.cache[require.resolve('../src/lib/notify')]!.exports as any;
  const send = notifyStub.sendEmail;
  notifyStub.sendEmail = async (mail: Mail) => (mail.to === failFor ? (mails.push(mail), { sent: false, error: 'stub' }) : send(mail));
  const first = await call();
  assert.deepEqual([first.reminders.due, first.reminders.sent, first.reminders.failed], [2, 1, 1]);
  assert.deepEqual([first.notices.due, first.notices.sent], [1, 1]);
  assert.equal(mailsTo(quiet).filter((m) => m.subject.includes('처리 결과')).length, 2);
  assert.ok((await rows(quiet)).every((x) => x.resultNoticeAt));
  assert.deepEqual((await logs(quiet)).filter((l) => l.action === 'RESULT_NOTICE').map((l) => l.source), ['CRON', 'CRON']);
  const reminder = mailsTo(old.email).find((m) => m.subject === '[CRI] 광고성 정보 수신 동의 현황 안내 / Your CRI email consent status')!;
  assert.ok(reminder, 'reminder sent');
  const grantedKo = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Seoul' }).format(grantedAt);
  assert.ok(reminder.text.includes(`- 광고성 정보 수신 (이메일): ${grantedKo} 동의`) && reminder.text.includes(`- 홍보·마케팅 목적의 개인정보 수집·이용: ${grantedKo} 동의`));
  assert.ok(reminder.text.includes('/unsubscribe/') && !reminder.text.includes('(광고)'));
  assert.ok((await rows(old.email)).find((x) => x.channel === 'EMAIL')!.reminderAt);
  assert.equal((await rows(flaky.email)).find((x) => x.channel === 'EMAIL')!.reminderAt, null, 'claim released after the failed send');
  assert.deepEqual((await logs(old.email)).filter((l) => l.action === 'REMINDER_NOTICE').map((l) => l.channel), ['EMAIL']);

  // Second run: the old address is done for this cycle; the flaky one is retried and goes out.
  failFor = null;
  const second = await call();
  assert.deepEqual([second.reminders.due, second.reminders.sent, second.reminders.failed, second.notices.due], [1, 1, 0, 0]);
  // Third run: nothing left.
  const third = await call();
  assert.deepEqual([third.reminders.due, third.reminders.sent, third.notices.due], [0, 0, 0]);
  assert.equal(mailsTo(quiet).filter((m) => m.subject.includes('처리 결과')).length, 2, 'the retried notice goes once');
  assert.equal(mailsTo(old.email).filter((m) => m.subject.includes('현황 안내')).length, 1, 'never twice');
  assert.equal(mailsTo(fresh.email).filter((m) => m.subject.includes('현황 안내')).length, 0);
  notifyStub.sendEmail = send;
});

test('member audiences and CSV: only agreed members, recomputed on the server; Resend unsubscribe flags are left alone', async () => {
  const adminEmail = address('admin');
  emails.push(adminEmail);
  const admin = await db.user.create({ data: { email: adminEmail, name: 'QA Admin', role: 'ADMIN' } });
  userIds.push(admin.id);
  session = { user: { id: admin.id, email: adminEmail, role: 'ADMIN' } };
  const agreed = address('old');
  const started = await startMemberAudienceSync({ name: `QA members ${key}` });
  assert.ok(started.syncId, JSON.stringify(started));
  const recipients = started.recipients.map((r: any) => r.email);
  assert.ok(recipients.includes(agreed));
  for (const notAgreed of [address('no'), address('half'), address('yes'), address('google'), address('complainer')]) assert.ok(!recipients.includes(notAgreed), notAgreed);
  pushed.length = 0;
  const batch = await pushMemberAudienceBatch(started.syncId, [{ email: agreed, firstName: 'x', lastName: '' }, { email: address('no'), firstName: 'forged', lastName: '' }]);
  assert.equal(batch.added, 1);
  assert.equal(batch.failed.length, 1);
  assert.deepEqual(pushed.map((p) => p.email), [agreed]);
  assert.ok(pushed.every((p) => !('unsubscribed' in p)));
  const csv = await exportAgreedMembersCsv();
  assert.ok(csv.csv.includes(agreed) && !csv.csv.includes(address('half')));

  // A member who agreed to both, then switched off only the marketing-use consent in the profile.
  const useOff = await signUp('useoff', { marketingUse: true, marketingEmail: true });
  session = { user: { id: useOff.id, email: useOff.email, role: 'PARENT' } };
  assert.equal((await setMyMarketingConsent({ MARKETING_USE: false }, 'ko')).ok, true);
  assert.deepEqual((await rows(useOff.email)).map((x) => [x.channel, x.status]), [['EMAIL', 'GRANTED'], ['MARKETING_USE', 'WITHDRAWN']]);
  session = { user: { id: admin.id, email: adminEmail, role: 'ADMIN' } };

  // Customers page: who each kind of email may reach.
  const make = async (email: string) => {
    const c = await db.contact.create({ data: { firstName: 'QA', lastName: key, email, programs: { create: { cohortKey: `qa-${key}`, cohortLabel: 'QA cohort', status: 'ENROLLED' } } } });
    contactIds.push(c.id);
  };
  const neverAsked = address('customer');
  emails.push(neverAsked);
  await make(agreed); // agreed to both
  await make(address('no')); // left the sign-up boxes unticked
  await make(address('ask')); // "받지 않기" on the dashboard question
  await make(useOff.email); // took back the marketing-use consent only
  await make(address('yes')); // withdrew everything with the one-click link
  await make(neverAsked); // a customer without an account: never asked
  const audience = (purpose: string) => startAudienceSync({ filters: { q: key, status: 'all' }, recipient: 'STUDENT', name: `QA ${purpose} ${key}`, purpose });
  const emailsOf = (sync: any) => sync.recipients.map((r: any) => r.email).sort();
  const ads = await audience('ADS');
  assert.deepEqual(emailsOf(ads), [agreed]);
  // Advertising to recent customers without consent: every recorded "no" is left out (정보통신망법 제50조②).
  const customers = await audience('CUSTOMER_ADS');
  assert.deepEqual(emailsOf(customers), [agreed, neverAsked].sort());
  // Service information: only the address that withdrew advertising email is left out.
  const service = await audience('SERVICE');
  assert.deepEqual(emailsOf(service), [agreed, address('no'), address('ask'), useOff.email, neverAsked].sort());
  // Anything else is treated as advertising to agreed addresses only.
  assert.deepEqual(emailsOf(await audience('INFO')), [agreed]);
  pushed.length = 0;
  const forged = await pushAudienceBatch(ads.syncId, [{ contactId: 'x', email: address('no'), firstName: 'QA', lastName: key }]);
  assert.deepEqual([forged.added, forged.failed.length, pushed.length], [0, 1, 0]);
  // The stored kind is re-checked on every batch: a refusal cannot be pushed into the customer audience either.
  const refusedPush = await pushAudienceBatch(customers.syncId, [{ contactId: 'x', email: address('ask'), firstName: 'QA', lastName: key }, { contactId: 'x', email: neverAsked, firstName: 'QA', lastName: key }]);
  assert.deepEqual([refusedPush.added, refusedPush.failed.length], [1, 1]);
  assert.deepEqual(pushed.map((p) => p.email), [neverAsked]);
});

test('an administrator withdraws on request only with a note on how it came in; the log keeps the note', async () => {
  const admin = await db.user.findUniqueOrThrow({ where: { email: address('admin') } });
  session = { user: { id: admin.id, email: admin.email, role: 'ADMIN' } };
  const member = await signUp('phoned', { marketingUse: true, marketingEmail: true });
  const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
  const sent = mailsTo(member.email).length;
  await adminWithdrawMarketingConsent(form({ userId: member.id }));
  await adminWithdrawMarketingConsent(form({ userId: member.id, note: '   ' }));
  assert.deepEqual((await rows(member.email)).map((x) => x.status), ['GRANTED', 'GRANTED'], 'no note, no withdrawal');
  await adminWithdrawMarketingConsent(form({ userId: member.id, note: ' Phone call to the office,\n Dec 8 ' }));
  assert.deepEqual((await rows(member.email)).map((x) => [x.status, x.source]), [['WITHDRAWN', 'ADMIN'], ['WITHDRAWN', 'ADMIN']]);
  const withdrawals = (await logs(member.email)).filter((l) => l.action === 'WITHDRAW');
  assert.deepEqual(withdrawals.map((l) => [l.actor, l.note]), Array(2).fill(['QA Admin', "On the member's request: Phone call to the office, Dec 8"]));
  assert.equal(mailsTo(member.email).length, sent + 1, 'the member gets the result notice');
  session = { user: { id: member.id, email: member.email, role: 'PARENT' } };
  await assert.rejects(adminWithdrawMarketingConsent(form({ userId: member.id, note: 'not an administrator' })));
});

test('deleting an account forgets its consent state and log, and leaves its customer records opted out of email', async () => {
  const email = address('yes'); // withdrew everything earlier; has a customer record from the audience test
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  await db.marketingConsent.create({ data: { email, channel: 'SMS', status: 'DECLINED', source: 'ADMIN' } });
  assert.ok((await logs(email)).length > 0);
  // A second customer record where the same person is the parent (stored in another case).
  const child = await db.contact.create({ data: { firstName: 'QA', lastName: key, email: address('child'), parentEmail: email.toUpperCase(), programs: { create: { cohortKey: `qa-${key}`, cohortLabel: 'QA cohort', status: 'ENROLLED' } } } });
  contactIds.push(child.id);
  const admin = await db.user.findUniqueOrThrow({ where: { email: address('admin') } });
  session = { user: { id: admin.id, email: admin.email, role: 'ADMIN' } };
  const others = await db.contact.count({ where: { lastName: key, emailOptOutAt: { not: null } } });
  assert.equal(others, 0);
  assert.deepEqual(await deleteUser(user.id), { success: true });
  assert.equal((await rows(email)).length, 0);
  assert.equal((await logs(email)).length, 0);
  // Leaving counts as withdrawing, and the refusal was only in the deleted rows: the customer records keep it.
  const records = await db.contact.findMany({ where: { lastName: key, emailOptOutAt: { not: null } }, select: { email: true } });
  assert.deepEqual(records.map((c) => c.email).sort(), [email, address('child')].sort());
  for (const purpose of ['CUSTOMER_ADS', 'SERVICE']) {
    const sync = await startAudienceSync({ filters: { q: key, status: 'all' }, recipient: 'BOTH', name: `QA after deletion ${purpose} ${key}`, purpose });
    const list = sync.recipients.map((r: any) => r.email);
    assert.ok(!list.includes(email) && !list.includes(address('child')), `${purpose}: the deleted member's address came back`);
    assert.ok(list.includes(address('old')), `${purpose}: other customers stay mailable`);
  }
  // A deletion that fails changes nothing.
  assert.deepEqual(await deleteUser('no-such-account'), { success: false, error: 'Failed to delete user.' });
});
