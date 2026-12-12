/**
 * The admin test email (Settings → Email sender) against a disposable LOCAL PostgreSQL database with the current
 * schema. Email (src/lib/notify) is replaced with a recorder, so nothing leaves the machine.
 * Run: DATABASE_URL=postgresql://…@127.0.0.1:…/… npx tsx --test tests/mail-settings.integration.ts
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

const url = new URL(process.env.DATABASE_URL || 'http://missing');
if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Integration tests require a disposable LOCAL database.');
delete process.env.VERCEL_ENV;

let session: any = null;
type Mail = { to: string | string[]; subject: string; text: string; replyTo?: string; from?: string; idempotencyKey?: string };
const mails: Mail[] = [];
/** What the mail provider does next: accept, refuse with a reason, or not answer at all. */
let mailFailure: string | null = null;
let mailSilent = false;
let mailSeq = 0;

require.cache[require.resolve('next-auth')] = { exports: { getServerSession: async () => session } } as any;
require.cache[require.resolve('next/cache')] = { exports: { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: any) => fn } } as any;
require.cache[require.resolve('../src/lib/notify')] = { exports: {
  ADMISSIONS_EMAIL: 'admissions@example.test',
  SITE_ORIGIN: 'https://example.test',
  sendEmail: async (mail: Mail) => {
    if (mailSilent) return { sent: false, error: 'send failed', uncertain: true };
    if (mailFailure) return { sent: false, error: mailFailure };
    mails.push(mail);
    return { sent: true, id: `re-test-${++mailSeq}` };
  },
} } as any;

const { prisma: db } = require('../src/lib/prisma') as { prisma: PrismaClient };
const { sendTestEmail } = require('../src/app/actions/mailSettings') as typeof import('../src/app/actions/mailSettings');

const key = randomUUID().replaceAll('-', '').slice(0, 10);
const adminId = `adm-ms-${key}`, secondAdminId = `adm2-ms-${key}`, studentId = `stu-ms-${key}`, demotedId = `dem-ms-${key}`;
const adminEmail = `ms-${key}-admin@example.test`, secondAdminEmail = `ms-${key}-admin2@example.test`;
const SITE_SENDER = 'CRI Admissions <admissions@criglobal.example>';
const INBOX = 'replies@cri.example';
const saved = { key: process.env.RESEND_API_KEY, from: process.env.AUTH_EMAIL_FROM, inbox: process.env.ADMISSIONS_NOTIFY_EMAIL };
const limitKey = (id: string) => createHash('sha256').update(`mail-test:${id}`).digest('hex');
const as = (id: string, role = 'ADMIN') => { session = { user: { id, role, name: 'QA Admin' } }; };
const RESULT_KEYS = ['error', 'from', 'sent', 'success', 'to'];

before(async () => {
  // Not a real key: the recorder above stands in for the mail service.
  process.env.RESEND_API_KEY = 're_test_not_a_key';
  process.env.AUTH_EMAIL_FROM = SITE_SENDER;
  process.env.ADMISSIONS_NOTIFY_EMAIL = INBOX;
  await db.user.createMany({ data: [
    { id: adminId, email: adminEmail, role: 'ADMIN', name: 'QA Admin' },
    { id: secondAdminId, email: secondAdminEmail, role: 'ADMIN', name: 'QA Admin Two' },
    { id: studentId, email: `ms-${key}-student@example.test`, role: 'STUDENT', name: 'QA Student' },
    // Was an administrator when the session cookie was issued; is not one any more.
    { id: demotedId, email: `ms-${key}-demoted@example.test`, role: 'PARENT', name: 'QA Former Admin' },
  ] });
});

after(async () => {
  const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  restore('RESEND_API_KEY', saved.key); restore('AUTH_EMAIL_FROM', saved.from); restore('ADMISSIONS_NOTIFY_EMAIL', saved.inbox);
  await db.requestLimit.deleteMany({ where: { key: { in: [adminId, secondAdminId, studentId, demotedId].map(limitKey) } } });
  await db.user.deleteMany({ where: { id: { in: [adminId, secondAdminId, studentId, demotedId] } } });
  await db.$disconnect();
});

test('only an administrator, by the role in the database, can send a test', async () => {
  session = null;
  assert.deepEqual(await sendTestEmail(), { success: false, sent: false, error: 'Administrator access required.', to: null, from: null });
  as(studentId, 'STUDENT');
  assert.deepEqual(await sendTestEmail({ from: 'CRI <a@cri.example>' }), { success: false, sent: false, error: 'Administrator access required.', to: null, from: null });
  // The session still says ADMIN; the database does not.
  as(demotedId, 'ADMIN');
  assert.deepEqual(await sendTestEmail(), { success: false, sent: false, error: 'Administrator access required.', to: null, from: null });
  // An account that no longer exists.
  as(`gone-${key}`, 'ADMIN');
  assert.equal((await sendTestEmail()).success, false);
  assert.equal(mails.length, 0);
  // A refusal counts nothing against anyone.
  assert.equal(await db.requestLimit.count({ where: { key: { in: [studentId, demotedId].map(limitKey) } } }), 0);
});

test('the test goes to the administrator\'s own address with the fixed subject and text, whatever is passed', async () => {
  as(adminId);
  const plain = await sendTestEmail();
  assert.deepEqual(plain, { success: true, sent: true, error: null, to: adminEmail, from: SITE_SENDER });
  assert.deepEqual(Object.keys(plain).sort(), RESULT_KEYS);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, adminEmail);
  assert.equal(mails[0].subject, '[CRI] Test email from the site');
  assert.equal(mails[0].replyTo, INBOX);
  // No sender override: notify uses AUTH_EMAIL_FROM itself.
  assert.equal(mails[0].from, undefined);
  assert.equal(mails[0].idempotencyKey, undefined);
  assert.match(mails[0].text, /보낸 사람: CRI Admissions <admissions@criglobal\.example>/);
  assert.match(mails[0].text, /A reply to this email goes to replies@cri\.example\./);
  assert.ok(mails[0].text.indexOf('테스트 메일입니다') < mails[0].text.indexOf('This is a test email'));

  // Everything a forged request might add is ignored: recipient, subject, text, reply address.
  const forged = await (sendTestEmail as any)({ to: 'victim@example.test', email: 'victim@example.test', recipient: 'victim@example.test', subject: 'You won a prize', text: 'Click here', body: 'Click here', replyTo: 'attacker@example.test', from: '' }, 'victim@example.test');
  assert.deepEqual(forged, { success: true, sent: true, error: null, to: adminEmail, from: SITE_SENDER });
  assert.equal(mails.length, 2);
  assert.equal(mails[1].to, adminEmail);
  assert.equal(mails[1].subject, mails[0].subject);
  assert.equal(mails[1].text, mails[0].text);
  assert.equal(mails[1].replyTo, INBOX);
  assert.doesNotMatch(JSON.stringify(mails[1]), /victim|attacker|prize|Click here/);
});

test('a sender that cannot be read is refused before anything is counted or sent', async () => {
  as(adminId);
  const before = mails.length;
  for (const from of ['admissions', 'a@cri.example, b@cri.example', 'CRI <a@cri.example>\nBcc: victim@example.test', 'CRI <a@cri.example> <b@cri.example>', `${'x'.repeat(400)}@cri.example`, 42, { address: 'a@cri.example' }, ['a@cri.example'], true]) {
    const result = await sendTestEmail({ from });
    assert.equal(result.success, false, String(from));
    assert.equal(result.sent, false);
    assert.match(result.error!, /That sender could not be read/);
    assert.equal(result.to, null);
    assert.equal(result.from, null);
    assert.deepEqual(Object.keys(result).sort(), RESULT_KEYS);
  }
  assert.equal(mails.length, before);
  // Two tests were sent so far; none of these refusals was counted.
  assert.equal((await db.requestLimit.findUniqueOrThrow({ where: { key: limitKey(adminId) } })).count, 2);
});

test('a readable sender is tried as the From and printed nowhere in the email', async () => {
  as(adminId);
  const tried = await sendTestEmail({ from: '  CRI 입학팀 <Admissions@cri.example>  ' });
  assert.deepEqual(tried, { success: true, sent: true, error: null, to: adminEmail, from: 'CRI 입학팀 <Admissions@cri.example>' });
  const mail = mails[mails.length - 1];
  assert.equal(mail.from, 'CRI 입학팀 <Admissions@cri.example>');
  assert.equal(mail.to, adminEmail);
  assert.equal(mail.subject, '[CRI] Test email from the site');
  assert.equal(mail.replyTo, INBOX);
  assert.doesNotMatch(mail.text, /입학팀|admissions@cri\.example/i);
  assert.match(mail.text, /Try another sender/);
  assert.match(mail.text, /The sender the site really uses has not changed\./);
});

test('the mail service\'s refusal comes back word for word; no answer is not reported as its verdict', async () => {
  as(adminId);
  const reason = 'The cri.example domain is not verified. Please, add and verify your domain on https://resend.com/domains';
  mailFailure = reason;
  try {
    assert.deepEqual(await sendTestEmail({ from: 'CRI Admissions <admissions@cri.example>' }), { success: true, sent: false, error: reason, to: adminEmail, from: 'CRI Admissions <admissions@cri.example>' });
  } finally { mailFailure = null; }
  mailSilent = true;
  try {
    const silent = await sendTestEmail();
    assert.equal(silent.success, false);
    assert.equal(silent.sent, false);
    assert.match(silent.error!, /did not answer, so this test may or may not have gone out/);
    assert.equal(silent.to, adminEmail);
    assert.equal(silent.from, SITE_SENDER);
  } finally { mailSilent = false; }
});

test('the sixth test within ten minutes is refused, for that administrator only', async () => {
  as(adminId);
  // Five went to the mail service above (two plain, one tried, one refused by it, one unanswered).
  assert.equal((await db.requestLimit.findUniqueOrThrow({ where: { key: limitKey(adminId) } })).count, 5);
  const before = mails.length;
  const sixth = await sendTestEmail();
  assert.equal(sixth.success, false);
  assert.equal(sixth.sent, false);
  assert.match(sixth.error!, /You have sent 5 test emails in the last 10 minutes/);
  assert.equal((await sendTestEmail({ from: 'CRI <a@cri.example>' })).success, false);
  assert.equal(mails.length, before);

  as(secondAdminId);
  assert.deepEqual(await sendTestEmail(), { success: true, sent: true, error: null, to: secondAdminEmail, from: SITE_SENDER });
  assert.equal(mails[mails.length - 1].to, secondAdminEmail);

  // Once the window is over the count starts again.
  await db.requestLimit.update({ where: { key: limitKey(adminId) }, data: { resetAt: new Date(Date.now() - 1000) } });
  as(adminId);
  assert.equal((await sendTestEmail()).sent, true);
});

test('nothing is sent or counted when the site has no mail key or no sender, and a broken reply inbox is left out', async () => {
  as(secondAdminId);
  const before = mails.length;
  const counted = async () => (await db.requestLimit.findUniqueOrThrow({ where: { key: limitKey(secondAdminId) } })).count;
  assert.equal(await counted(), 1);

  delete process.env.RESEND_API_KEY;
  const noKey = await sendTestEmail({ from: 'CRI <a@cri.example>' });
  assert.equal(noKey.success, false);
  assert.match(noKey.error!, /RESEND_API_KEY\) is not set/);
  assert.doesNotMatch(JSON.stringify(noKey), /re_test/);
  process.env.RESEND_API_KEY = 're_test_not_a_key';

  delete process.env.AUTH_EMAIL_FROM;
  const noSender = await sendTestEmail();
  assert.equal(noSender.success, false);
  assert.match(noSender.error!, /AUTH_EMAIL_FROM is not set/);
  assert.equal(mails.length, before);
  assert.equal(await counted(), 1);
  // A sender can still be tried before the site has one of its own.
  const tried = await sendTestEmail({ from: 'CRI <a@cri.example>' });
  assert.deepEqual(tried, { success: true, sent: true, error: null, to: secondAdminEmail, from: 'CRI <a@cri.example>' });
  process.env.AUTH_EMAIL_FROM = SITE_SENDER;

  process.env.ADMISSIONS_NOTIFY_EMAIL = 'the admissions team';
  assert.equal((await sendTestEmail()).sent, true);
  const mail = mails[mails.length - 1];
  assert.equal(mail.replyTo, undefined);
  assert.match(mail.text, /is not a valid email address, so a reply to this email goes to the sender's address\./);
  process.env.ADMISSIONS_NOTIFY_EMAIL = INBOX;
});
