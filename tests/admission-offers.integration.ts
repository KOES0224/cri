/**
 * Acceptance letters and scholarships against a disposable LOCAL PostgreSQL database with the current schema. Email
 * (src/lib/notify) is replaced with a recorder, so nothing leaves the machine.
 * Run: DATABASE_URL=postgresql://…@127.0.0.1:…/… npx tsx --test tests/admission-offers.integration.ts
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

const url = new URL(process.env.DATABASE_URL || 'http://missing');
if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Integration tests require a disposable LOCAL database.');
delete process.env.VERCEL_ENV;

let session: any = null;
type Mail = { to: string | string[]; subject: string; text: string; replyTo?: string; idempotencyKey?: string };
const mails: Mail[] = [];
/** What the mail provider does next: accept, refuse with a reason, or not answer at all. */
let mailFailure: string | null = null;
let mailSilent = false;
let mailSeq = 0;

require.cache[require.resolve('next-auth')] = { exports: { getServerSession: async () => session } } as any;
require.cache[require.resolve('next/cache')] = { exports: { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: any) => fn } } as any;
require.cache[require.resolve('next/headers')] = { exports: { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) } } as any;
require.cache[require.resolve('../src/lib/indexnow')] = { exports: { notifySearchEngines: () => {} } } as any;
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
require.cache[require.resolve('googleapis')] = { exports: { google: { auth: { OAuth2: class { setCredentials() {} } }, calendar: () => ({ events: { insert: async () => ({ data: {} }), patch: async () => ({ data: {} }), delete: async () => ({ data: {} }) } }) } } } as any;

const { prisma: db } = require('../src/lib/prisma') as { prisma: PrismaClient };
const offers = require('../src/lib/admission-offers');
const offerActions = require('../src/app/actions/admissionOffers');
const adminActions = require('../src/app/actions/adminApplications');
const pipeline = require('../src/lib/application-pipeline');

const key = randomUUID().replaceAll('-', '').slice(0, 10);
const adminId = `adm-of-${key}`;
const actor = { id: adminId, name: 'QA Admin' };
const programA = `of-a-${key}`, programB = `of-b-${key}`, programOther = `of-c-${key}`;
const STANDARD_STEPS = [
  { title: 'Application Submitted', status: 'COMPLETED', order: 1 },
  { title: 'Admissions Review', status: 'IN_PROGRESS', order: 2 },
  { title: 'Admissions Interview', status: 'UPCOMING', order: 3 },
  { title: 'Final Decision', status: 'UPCOMING', order: 4 },
];
/** Every way a letter could speak of a scholarship, in either language. */
const SCHOLARSHIP_WORDS = /장학|scholarship|award/i;
const COURSE_A_KO = 'CRI Winter Online Research Program의 QA Offer Course A 과정';
const COURSE_A_EN = 'the QA Offer Course A course of the CRI Winter Online Research Program';

const emails = (n: number) => ({ account: `of-${key}-u${n}@example.test`, student: `of-${key}-s${n}@example.test`, parent: `of-${key}-p${n}@example.test` });

async function makeApplicant(n: number, options: { programId?: string; role?: string; form?: Record<string, unknown>; accountEmail?: string; accountName?: string; agency?: string } = {}) {
  const e = emails(n);
  const userId = `of-${key}-u${n}`;
  await db.user.create({ data: { id: userId, email: options.accountEmail ?? e.account, role: options.role ?? 'STUDENT', name: options.accountName ?? `Account ${n}`, ...(options.agency ? { isAgency: true, agencyName: options.agency } : {}) } });
  return db.application.create({ data: {
    userId, programId: options.programId ?? programA, status: 'PENDING', stage: 'REVIEW',
    content: JSON.stringify(options.form ?? { studentFirstName: 'Tester', studentLastName: `Number${'abcdefghijklmnopqrstuvwxyz'[n % 26]}`, studentEmail: e.student, parentEmail: e.parent }),
    steps: { create: STANDARD_STEPS },
  } });
}
/** The name makeApplicant gives applicant n in the form (letters only, as a real name). */
const nameOf = (n: number) => `Tester Number${'abcdefghijklmnopqrstuvwxyz'[n % 26]}`;

const current = (id: string) => db.application.findUniqueOrThrow({ where: { id } });
const stepNow = async (id: string) => { const app = await current(id); return pipeline.stepOf(app.status, app.stage); };
const letterRows = (applicationId: string) => db.acceptanceLetter.findMany({ where: { applicationId }, orderBy: { number: 'asc' } });
const summaryOf = async (applicationId: string) => (await offers.offerSummariesFor([applicationId])).byId.get(applicationId);
type Dialog = { updatedAt: string; offerVersion: string; letters: Array<{ id: string; number: number; sentAt: string | null; sending: boolean; body: string; subject: string }>; recipients: Array<{ address: string; sources: string[] }>; course: { title: string; programName: string | null }; appliedTitle: string | null; studentName: string; nameLeftOut: string | null; agency: string | null; scholarship: any; step: string; portalUrl: string; tuition: number | null };
/** What the dialog loads when it opens: the tokens it sends back with its buttons. */
async function opened(applicationId: string): Promise<Dialog> {
  const loaded = await offerActions.getAcceptanceOffer(applicationId);
  assert.equal(loaded.success, true, JSON.stringify(loaded));
  return loaded.offer;
}
/** The dialog's primary button, with what it loaded. */
async function press(applicationId: string, dialog: Dialog, input: Record<string, unknown> = {}) {
  return offerActions.acceptAndEmailLetter(applicationId, { updatedAt: dialog.updatedAt, offerVersion: dialog.offerVersion, scholarship: dialog.scholarship, expectedLetters: dialog.letters.length, ...input });
}
/** Opens the dialog and presses "Accept & email" (or what `input` says). */
async function accept(applicationId: string, input: Record<string, unknown> = {}) {
  const result = await press(applicationId, await opened(applicationId), input);
  assert.equal(result.success, true, JSON.stringify(result));
  return result;
}

before(async () => {
  await db.user.create({ data: { id: adminId, email: `${adminId}@example.test`, role: 'ADMIN', name: 'QA Admin' } });
  const future = new Date(Date.now() + 90 * 86400_000);
  await db.program.createMany({ data: [
    { id: programA, title: 'QA Offer Course A', description: 'Local only', category: 'Winter Online Research Program', status: 'OPEN', endDate: future, tuition: 6500 },
    { id: programB, title: 'QA Offer Course B', description: 'Local only', category: 'Seoul Research Program', status: 'OPEN', endDate: future },
    { id: programOther, title: 'QA Offer Workshop', description: 'Local only', category: 'Workshop', status: 'OPEN', endDate: future },
  ] });
  session = { user: { id: adminId, role: 'ADMIN', name: 'QA Admin' } };
});

after(async () => {
  // Offers and letters go with their applications (foreign key, cascade): nothing else to delete here.
  await db.contact.deleteMany({ where: { email: { contains: key } } });
  await db.user.deleteMany({ where: { OR: [{ id: { startsWith: `of-${key}` } }, { id: adminId }] } });
  await db.program.deleteMany({ where: { id: { in: [programA, programB, programOther] } } });
  await db.$disconnect();
});

test('accepting without a scholarship emails a letter that never mentions scholarships, and records it', async () => {
  const app = await makeApplicant(1);
  const e = emails(1);
  const dialog = await opened(app.id);
  assert.deepEqual(dialog.recipients, [{ address: e.account, sources: ['account'] }, { address: e.student, sources: ['student'] }, { address: e.parent, sources: ['parent'] }]);
  assert.deepEqual({ letters: dialog.letters.length, version: dialog.offerVersion, course: dialog.course, applied: dialog.appliedTitle, name: dialog.studentName, tuition: dialog.tuition, step: dialog.step, agency: dialog.agency },
    { letters: 0, version: '', course: { title: 'QA Offer Course A', programName: 'Winter Online Research Program' }, applied: null, name: nameOf(1), tuition: 6500, step: 'APPLIED', agency: null });
  assert.equal(dialog.portalUrl, `https://example.test/acceptance/${app.id}`);
  const before = mails.length;
  const result = await press(app.id, dialog);
  assert.equal(result.success, true, JSON.stringify(result));
  assert.deepEqual({ step: result.step, status: result.status, stage: result.stage, moved: result.moved, emailed: result.emailed, unconfirmed: result.unconfirmed, warning: result.warning, scholarship: result.scholarship },
    { step: 'OFFERED', status: 'ACCEPTED', stage: 'PAYMENT', moved: true, emailed: true, unconfirmed: false, warning: null, scholarship: '' });
  assert.deepEqual(result.recipients, [e.account, e.student, e.parent]);
  assert.equal(mails.length, before + 1);
  const mail = mails.at(-1)!;
  assert.deepEqual(mail.to, [e.account, e.student, e.parent]);
  assert.equal(mail.subject, `[CRI] ${nameOf(1)} 학생 최종 합격 안내 / Acceptance letter`);
  assert.equal(mail.replyTo, 'admissions@example.test', 'a reply reaches admissions');
  assert.ok(mail.text.includes(`${nameOf(1)} 학생이 ${COURSE_A_KO}에 최종 합격하셨습니다. 진심으로 축하드립니다.`), mail.text);
  assert.ok(mail.text.includes(`We are pleased to let you know that ${nameOf(1)} has been accepted to ${COURSE_A_EN}. Congratulations.`), mail.text);
  assert.ok(mail.text.indexOf('안녕하세요') < mail.text.indexOf('Hello from CRI'), 'Korean first, then English');
  assert.ok(mail.text.includes(`https://example.test/acceptance/${app.id}`));
  assert.doesNotMatch(mail.text, SCHOLARSHIP_WORDS);
  assert.doesNotMatch(mail.subject, SCHOLARSHIP_WORDS);
  assert.doesNotMatch(mail.text, /대신합니다|다시 보내 드립니다|replaces|Here again/, 'a first letter replaces nothing');
  // The record: one letter with exactly what was emailed, an offer row without a scholarship, the audit lines, the step.
  const rows = await letterRows(app.id);
  assert.equal(rows.length, 1);
  assert.deepEqual({ number: rows[0].number, sentTo: rows[0].sentTo, sentBy: rows[0].sentBy, subject: rows[0].subject, body: rows[0].body, scholarship: rows[0].scholarship, sent: Boolean(rows[0].sentAt), resendId: rows[0].resendId },
    { number: 1, sentTo: [e.account, e.student, e.parent].join(', '), sentBy: 'QA Admin', subject: mail.subject, body: mail.text, scholarship: '', sent: true, resendId: `re-test-${mailSeq}` });
  assert.equal(mail.idempotencyKey, `acceptance-${rows[0].id}`, 'the row is the key: the same letter can never be sent twice');
  const offer = await db.admissionOffer.findUniqueOrThrow({ where: { applicationId: app.id } });
  assert.deepEqual({ kind: offer.scholarshipKind, error: offer.letterError }, { kind: null, error: null });
  assert.equal((await current(app.id)).updatedAt.toISOString(), result.updatedAt, 'the returned updatedAt is the row\'s, so the next edit is not refused as stale');
  const audit = await db.userActivity.findMany({ where: { userId: app.userId }, orderBy: { createdAt: 'asc' } });
  assert.deepEqual(audit.map(a => a.action), ['STATUS_CHANGE', 'ACCEPTANCE_LETTER']);
  assert.match(audit[0].content!, /Step: Applied → Passed interview/);
  assert.match(audit[1].content!, new RegExp(`Acceptance letter for application ${app.id} emailed to .*Scholarship named in it: none\\.`));
  assert.equal((await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: app.userId, programId: programA } } })).status, 'ACCEPTED');
  // The lists read it back.
  const summary = await summaryOf(app.id);
  assert.deepEqual({ decided: summary.decided, scholarship: summary.scholarship, number: summary.letter.number, to: summary.letter.sentTo, changed: summary.changedSinceLetter, unconfirmed: summary.unconfirmed, failure: summary.failure },
    { decided: true, scholarship: null, number: 1, to: [e.account, e.student, e.parent], changed: false, unconfirmed: false, failure: null });
});

test('accepting with a scholarship adds the award to the same letter in both languages', async () => {
  for (const [n, scholarship, ko, en, stored, label] of [
    [2, { kind: 'AWARD' }, '장학금 내용은 등록 안내와 함께 알려 드리겠습니다.', 'has also been selected for a CRI scholarship. We will send the details together with the registration information.', 'AWARD', 'Awarded (no figure)'],
    [3, { kind: 'AMOUNT', amount: '2,000', currency: 'USD' }, '장학금은 미화 2,000달러이며, 수업료에서 차감됩니다.', 'has also been selected for a CRI scholarship of USD 2,000, which is deducted from the program tuition.', 'AMOUNT:2000:USD', 'USD 2,000'],
    [4, { kind: 'AMOUNT', amount: 1500000, currency: 'KRW' }, '장학금은 1,500,000원이며, 수업료에서 차감됩니다.', 'has also been selected for a CRI scholarship of KRW 1,500,000, which is deducted from the program tuition.', 'AMOUNT:1500000:KRW', 'KRW 1,500,000'],
    [5, { kind: 'PERCENT', percent: 30 }, '장학금은 수업료의 30%이며, 납부하실 수업료에서 차감됩니다.', 'has also been selected for a CRI scholarship of 30% of the program tuition, which is deducted from the tuition you pay.', 'PERCENT:30', '30% of tuition'],
  ] as const) {
    const app = await makeApplicant(n);
    const result = await accept(app.id, { scholarship });
    assert.equal(result.emailed, true);
    assert.equal(result.scholarship, label);
    const mail = mails.at(-1)!;
    assert.ok(mail.text.includes(`아울러 ${nameOf(n)} 학생을 CRI 장학생으로 선발하였습니다. ${ko}`), mail.text);
    assert.ok(mail.text.includes(`${nameOf(n)} ${en}`), mail.text);
    assert.ok(mail.text.indexOf(ko) < mail.text.indexOf('──────────') && mail.text.indexOf('──────────') < mail.text.indexOf(en), 'each language carries its own paragraph');
    assert.doesNotMatch(mail.subject, SCHOLARSHIP_WORDS, 'the subject line does not announce the scholarship');
    const [row] = await letterRows(app.id);
    assert.deepEqual({ scholarship: row.scholarship, body: row.body }, { scholarship: stored, body: mail.text });
    assert.equal((await db.admissionOffer.findUniqueOrThrow({ where: { applicationId: app.id } })).setBy, 'QA Admin');
    const audit = await db.userActivity.findMany({ where: { userId: app.userId }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(audit.map(a => a.action), ['SCHOLARSHIP', 'STATUS_CHANGE', 'ACCEPTANCE_LETTER']);
    assert.ok(audit[0].content!.endsWith(`none → ${label}.`), audit[0].content!);
    assert.ok(audit[2].content!.endsWith(`Scholarship named in it: ${label}.`));
  }
  // Only those with a scholarship are in the recipients filter.
  const recipients = await offers.scholarshipApplicationIds();
  const all = await db.application.findMany({ where: { userId: { startsWith: `of-${key}` } }, select: { id: true, userId: true } });
  assert.deepEqual(all.filter(a => recipients.includes(a.id)).map(a => a.userId).sort(), [2, 3, 4, 5].map(n => `of-${key}-u${n}`));
});

test('"Accept without emailing" moves the step and sends nothing; the letter can follow later, to the ticked addresses only', async () => {
  const app = await makeApplicant(6);
  const e = emails(6);
  const before = mails.length;
  const moved = await accept(app.id, { email: false });
  assert.deepEqual({ step: moved.step, moved: moved.moved, emailed: moved.emailed, letter: moved.letter, warning: moved.warning }, { step: 'OFFERED', moved: true, emailed: false, letter: null, warning: null });
  assert.equal(mails.length, before);
  assert.equal((await letterRows(app.id)).length, 0);
  // The lists can tell "accepted through the dialog, no letter" from an application accepted before the feature.
  assert.deepEqual(await summaryOf(app.id), { decided: true, scholarship: null, letter: null, changedSinceLetter: false, unconfirmed: false, failure: null });
  const old = await makeApplicant(7);
  assert.equal((await adminActions.setApplicationStep(old.id, 'OFFERED', old.updatedAt)).success, true);
  assert.equal(await summaryOf(old.id), undefined);
  // Later, from the row's "Letter & scholarship": the letter goes out without touching the step, to the ticked addresses.
  const again = await opened(app.id);
  assert.equal(again.step, 'OFFERED');
  const sent = await press(app.id, again, { to: [e.parent, e.account] });
  assert.deepEqual({ success: sent.success, moved: sent.moved, emailed: sent.emailed, number: sent.letter.number, recipients: sent.recipients }, { success: true, moved: false, emailed: true, number: 1, recipients: [e.account, e.parent] });
  assert.deepEqual(mails.at(-1)!.to, [e.account, e.parent], 'the student address was unticked');
  assert.equal((await letterRows(app.id))[0].sentTo, `${e.account}, ${e.parent}`);
  assert.equal(await db.userActivity.count({ where: { userId: app.userId, action: 'STATUS_CHANGE' } }), 1, 'no second step change');
  // An address the application does not name is never mailed, whatever the browser sends; nor is an empty choice.
  const third = await opened(app.id);
  const foreign = await press(app.id, third, { to: [e.account, 'someone.else@example.test'] });
  assert.match(foreign.warning, /addresses of this application changed/);
  assert.equal(foreign.emailed, false);
  const none = await press(app.id, await opened(app.id), { to: [] });
  assert.match(none.warning, /Tick at least one address/);
  for (const to of ['a@example.test', [1], Array(11).fill(e.account)]) assert.equal((await press(app.id, third, { to })).success, false);
  assert.equal(mails.length, before + 1);
  assert.equal((await letterRows(app.id)).length, 1);
});

test('a letter the mail provider refuses leaves the acceptance in place, records the reason, and a retry works', async () => {
  const app = await makeApplicant(8);
  const before = mails.length;
  mailFailure = 'The cri.kr domain is not verified. Please, add and verify your domain on https://resend.com/domains';
  let failed: any;
  try { failed = await accept(app.id, { scholarship: { kind: 'PERCENT', percent: 100 } }); } finally { mailFailure = null; }
  assert.deepEqual({ step: failed.step, moved: failed.moved, emailed: failed.emailed, unconfirmed: failed.unconfirmed, letter: failed.letter }, { step: 'OFFERED', moved: true, emailed: false, unconfirmed: false, letter: null });
  assert.match(failed.warning, /Moved to Passed interview, but the acceptance letter was not emailed \(The cri\.kr domain is not verified/);
  assert.match(failed.warning, /Nothing reached the family/);
  assert.equal(mails.length, before);
  assert.equal(await stepNow(app.id), 'OFFERED');
  assert.equal((await letterRows(app.id)).length, 0, 'a refused letter leaves no letter row');
  assert.equal(await db.userActivity.count({ where: { userId: app.userId, action: 'ACCEPTANCE_LETTER' } }), 0);
  // The reason stays on the row for the lists and the "needs attention" filter, after the notice is gone.
  let summary = await summaryOf(app.id);
  assert.match(summary.failure.error, /cri\.kr domain is not verified/);
  assert.ok(summary.failure.at instanceof Date);
  assert.ok((await offers.letterAttentionApplicationIds()).includes(app.id));
  // The scholarship typed in the dialog was kept, so the retry sends the same letter; the failure is cleared.
  const retry = await opened(app.id);
  assert.deepEqual(retry.scholarship, { kind: 'PERCENT', percent: 100 });
  const sent = await press(app.id, retry);
  assert.deepEqual({ success: sent.success, moved: sent.moved, emailed: sent.emailed, warning: sent.warning, number: sent.letter.number }, { success: true, moved: false, emailed: true, warning: null, number: 1 });
  assert.match(mails.at(-1)!.text, /장학금은 수업료 전액입니다/);
  assert.match(mails.at(-1)!.text, /등록은 프로그램 계약서 작성으로 완료되며/);
  assert.match(mails.at(-1)!.text, /a full-tuition CRI scholarship/);
  summary = await summaryOf(app.id);
  assert.deepEqual({ failure: summary.failure, number: summary.letter.number }, { failure: null, number: 1 });
  assert.ok(!(await offers.letterAttentionApplicationIds()).includes(app.id));
});

test('when the mail provider does not answer, the letter is kept as "not confirmed" and sending it again never makes a second copy', async () => {
  const app = await makeApplicant(9);
  const before = mails.length;
  mailSilent = true;
  let unsure: any;
  try { unsure = await accept(app.id, { scholarship: { kind: 'AWARD' } }); } finally { mailSilent = false; }
  assert.deepEqual({ emailed: unsure.emailed, unconfirmed: unsure.unconfirmed, step: unsure.step }, { emailed: false, unconfirmed: true, step: 'OFFERED' });
  assert.match(unsure.warning, /may not have gone out.*It may still have reached the family.*Send again/);
  let rows = await letterRows(app.id);
  assert.deepEqual(rows.map(r => ({ number: r.number, sentAt: r.sentAt, scholarship: r.scholarship })), [{ number: 1, sentAt: null, scholarship: 'AWARD' }], 'the record exists before anything is known');
  let summary = await summaryOf(app.id);
  assert.deepEqual({ letter: summary.letter, unconfirmed: summary.unconfirmed, failure: summary.failure }, { letter: null, unconfirmed: true, failure: null });
  assert.ok((await offers.letterAttentionApplicationIds()).includes(app.id));
  assert.equal(await offers.portalLetterFor(app.id, app.userId), null, 'the family is not shown a letter that may not exist');
  // Right away it counts as still being sent: no second letter, no send-again.
  let dialog = await opened(app.id);
  assert.deepEqual(dialog.letters.map(l => ({ number: l.number, sentAt: l.sentAt, sending: l.sending })), [{ number: 1, sentAt: null, sending: true }]);
  const tooSoon = await press(app.id, dialog);
  assert.match(tooSoon.warning, /being sent right now/);
  assert.match((await offerActions.resendUnconfirmedAcceptanceLetter(rows[0].id)).error, /being sent right now/);
  assert.match((await offerActions.discardUnconfirmedAcceptanceLetter(rows[0].id)).error, /cannot be removed/);
  // Two minutes later it is "not confirmed": Send again uses the same row, text and key, so the provider drops a repeat.
  await db.acceptanceLetter.update({ where: { id: rows[0].id }, data: { createdAt: new Date(Date.now() - 120_000) } });
  dialog = await opened(app.id);
  assert.equal(dialog.letters[0].sending, false);
  const resent = await offerActions.resendUnconfirmedAcceptanceLetter(rows[0].id);
  assert.deepEqual({ success: resent.success, number: resent.number }, { success: true, number: 1 });
  assert.equal(mails.length, before + 1);
  assert.deepEqual({ key: mails.at(-1)!.idempotencyKey, subject: mails.at(-1)!.subject, text: mails.at(-1)!.text }, { key: `acceptance-${rows[0].id}`, subject: rows[0].subject, text: rows[0].body });
  rows = await letterRows(app.id);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].sentAt);
  summary = await summaryOf(app.id);
  assert.deepEqual({ number: summary.letter.number, unconfirmed: summary.unconfirmed }, { number: 1, unconfirmed: false });
  assert.match((await offerActions.resendUnconfirmedAcceptanceLetter(rows[0].id)).error, /not waiting to be sent again/);
  // A letter admissions knows never arrived can be removed instead.
  const other = await makeApplicant(10);
  mailSilent = true;
  try { await accept(other.id); } finally { mailSilent = false; }
  const [pending] = await letterRows(other.id);
  await db.acceptanceLetter.update({ where: { id: pending.id }, data: { createdAt: new Date(Date.now() - 120_000) } });
  assert.equal((await offerActions.discardUnconfirmedAcceptanceLetter(pending.id)).success, true);
  assert.equal((await letterRows(other.id)).length, 0);
  const fresh = await accept(other.id);
  assert.deepEqual({ emailed: fresh.emailed, number: fresh.letter.number }, { emailed: true, number: 1 });
});

test('nothing is changed or emailed for an incomplete scholarship, a missing address, or a non-admin', async () => {
  const app = await makeApplicant(11);
  const dialog = await opened(app.id);
  const before = mails.length;
  for (const scholarship of [{ kind: 'AMOUNT', amount: '', currency: 'USD' }, { kind: 'AMOUNT', amount: 2000 }, { kind: 'PERCENT', percent: 0 }, { kind: 'PERCENT', percent: 250 }, 'USD 2000', { kind: 'AMOUNT', amount: 100001, currency: 'USD' }]) {
    assert.equal((await press(app.id, dialog, { scholarship })).success, false, JSON.stringify(scholarship));
    assert.equal((await offerActions.saveApplicationScholarship(app.id, { scholarship, offerVersion: dialog.offerVersion })).success, false);
  }
  // The dialog's tokens are required: emailing needs the letter count, every save the scholarship version.
  assert.equal((await offerActions.acceptAndEmailLetter(app.id, { updatedAt: dialog.updatedAt, offerVersion: '', scholarship: null })).success, false);
  assert.equal((await offerActions.acceptAndEmailLetter(app.id, { updatedAt: dialog.updatedAt, scholarship: null, expectedLetters: 0 })).success, false);
  assert.equal((await offerActions.acceptAndEmailLetter(app.id, { offerVersion: '', scholarship: null, expectedLetters: 0, email: false })).success, false, 'no updatedAt, no step change');
  assert.equal((await offerActions.saveApplicationScholarship(app.id, { scholarship: null })).success, false);
  assert.equal(await stepNow(app.id), 'APPLIED');
  assert.equal((await current(app.id)).updatedAt.toISOString(), app.updatedAt.toISOString(), 'the application was not touched');

  // No valid address anywhere: refused before the step moves; accepting without email still works.
  const silent = await makeApplicant(12, { accountEmail: `of-${key}-no-address`, form: { studentFirstName: 'No', studentLastName: 'Address', studentEmail: 'not an email', parentEmail: '' } });
  const silentDialog = await opened(silent.id);
  assert.deepEqual(silentDialog.recipients, []);
  const noAddress = await press(silent.id, silentDialog);
  assert.equal(noAddress.success, false);
  assert.match(noAddress.error, /no valid email address/);
  assert.equal(await stepNow(silent.id), 'APPLIED');
  assert.equal((await press(silent.id, silentDialog, { email: false })).success, true);
  assert.equal(await stepNow(silent.id), 'OFFERED');

  // Anyone but an administrator: refused by every action, whatever they send.
  const student = await current(app.id);
  const [someLetter] = await db.acceptanceLetter.findMany({ take: 1 });
  for (const who of [null, { user: { id: student.userId, role: 'STUDENT', name: 'Applicant' } }, { user: { id: student.userId, role: 'ADMIN', name: 'Claims to be admin' } }]) {
    session = who;
    try {
      assert.equal((await offerActions.getAcceptanceOffer(app.id)).success, false);
      assert.equal((await offerActions.saveApplicationScholarship(app.id, { scholarship: { kind: 'PERCENT', percent: 100 }, offerVersion: dialog.offerVersion })).success, false);
      assert.equal((await press(app.id, dialog)).success, false);
      assert.equal((await press(app.id, dialog, { email: false })).success, false);
      assert.equal((await offerActions.resendUnconfirmedAcceptanceLetter(someLetter.id)).success, false);
      assert.equal((await offerActions.discardUnconfirmedAcceptanceLetter(someLetter.id)).success, false);
    } finally { session = { user: { id: adminId, role: 'ADMIN', name: 'QA Admin' } }; }
  }
  assert.equal(await stepNow(app.id), 'APPLIED');
  assert.equal(await db.admissionOffer.count({ where: { applicationId: app.id } }), 0);
  assert.equal(mails.length, before);
  for (const id of ['', 'no such id', "x'; DROP TABLE \"Application\"; --", 'a'.repeat(65), 5, null]) {
    assert.equal((await offerActions.getAcceptanceOffer(id)).success, false);
    assert.equal((await offerActions.acceptAndEmailLetter(id, { updatedAt: dialog.updatedAt, offerVersion: '', scholarship: null, expectedLetters: 0 })).success, false);
    assert.equal((await offerActions.resendUnconfirmedAcceptanceLetter(id)).success, false);
  }
});

test('a decision made in a window that is out of date is refused: no step change, no letter, and nobody else\'s edit is broken', async () => {
  const app = await makeApplicant(13);
  // Two administrators open the dialog. The first saves a scholarship; the second, still looking at "no scholarship", accepts.
  const first = await opened(app.id), second = await opened(app.id);
  const accepted = await press(app.id, first, { email: false });
  assert.equal(accepted.success, true);
  const firstAgain = await opened(app.id);
  const saved = await offerActions.saveApplicationScholarship(app.id, { scholarship: { kind: 'AMOUNT', amount: 3000, currency: 'USD' }, offerVersion: firstAgain.offerVersion });
  assert.deepEqual({ success: saved.success, changed: saved.changed, scholarship: saved.scholarship }, { success: true, changed: true, scholarship: 'USD 3,000' });
  assert.notEqual(saved.offerVersion, firstAgain.offerVersion);
  assert.equal((await current(app.id)).updatedAt.toISOString(), accepted.updatedAt, 'saving a scholarship does not move the application\'s updatedAt, so a colleague\'s open row still saves');
  const before = mails.length;
  // The second window still holds the version from before the first save.
  const stale = await press(app.id, { ...second, updatedAt: accepted.updatedAt });
  assert.equal(stale.success, false);
  assert.match(stale.error, /changed since you opened this window/);
  assert.equal(mails.length, before);
  assert.equal((await db.admissionOffer.findUniqueOrThrow({ where: { applicationId: app.id } })).scholarshipAmount, 3000, 'the first administrator\'s scholarship stands');
  assert.equal((await offerActions.saveApplicationScholarship(app.id, { scholarship: null, offerVersion: firstAgain.offerVersion })).success, false);
  // The same save again changes nothing.
  const same = await offerActions.saveApplicationScholarship(app.id, { scholarship: { kind: 'AMOUNT', amount: '3000', currency: 'USD' }, offerVersion: saved.offerVersion });
  assert.deepEqual({ success: same.success, changed: same.changed, version: same.offerVersion }, { success: true, changed: false, version: saved.offerVersion });
  assert.equal(await db.userActivity.count({ where: { userId: app.userId, action: 'SCHOLARSHIP' } }), 1);
  // A step change made elsewhere since the dialog opened stops an acceptance the same way.
  const other = await makeApplicant(14);
  const otherDialog = await opened(other.id);
  assert.equal((await adminActions.setApplicationStep(other.id, 'SCREENED', other.updatedAt)).success, true);
  const late = await press(other.id, otherDialog, { scholarship: { kind: 'AWARD' } });
  assert.equal(late.success, false);
  assert.match(late.error, /changed since you opened it/);
  assert.equal(await stepNow(other.id), 'SCREENED');
  assert.equal(await db.admissionOffer.count({ where: { applicationId: other.id } }), 0, 'nothing at all was saved from the out-of-date window');
  assert.equal(mails.length, before);
  // With the current window it goes through, with the saved scholarship in the letter.
  const ok = await accept(app.id);
  assert.equal(ok.emailed, true);
  assert.match(mails.at(-1)!.text, /장학금은 미화 3,000달러이며/);
  // A window opened before that letter cannot change the scholarship unseen, nor send another letter.
  assert.equal((await offerActions.saveApplicationScholarship(app.id, { scholarship: null, offerVersion: saved.offerVersion })).success, false);
  assert.equal((await press(app.id, { ...firstAgain, offerVersion: saved.offerVersion })).success, false);
});

test('one click sends one letter: repeats and overlapping requests are refused, a deliberate second letter is numbered and says what it is', async () => {
  const app = await makeApplicant(15);
  const dialog = await opened(app.id);
  const first = await press(app.id, dialog, { scholarship: { kind: 'AMOUNT', amount: 1000, currency: 'USD' } });
  assert.equal(first.emailed, true);
  const before = mails.length;
  // The same request arriving again (a second click, a retry by the browser): it still says "0 letters", one exists.
  const repeat = await press(app.id, { ...dialog, updatedAt: first.updatedAt }, { scholarship: { kind: 'AMOUNT', amount: 1000, currency: 'USD' } });
  assert.equal(repeat.success, false);
  assert.match(repeat.error, /emailed for this application a moment ago, so nothing more was sent/);
  assert.equal(mails.length, before);
  assert.equal((await letterRows(app.id)).length, 1);

  // A deliberate second letter with the same content, from a dialog that lists the first: numbered 2, and it says it is a repeat.
  const reopened = await opened(app.id);
  assert.equal(reopened.letters.length, 1);
  assert.equal(reopened.letters[0].body, mails.at(-1)!.text, 'the dialog shows what the first letter said');
  const second = await press(app.id, reopened);
  assert.deepEqual({ success: second.success, emailed: second.emailed, number: second.letter.number, moved: second.moved }, { success: true, emailed: true, number: 2, moved: false });
  assert.notEqual(mails.at(-1)!.idempotencyKey, mails.at(-2)!.idempotencyKey);
  assert.equal(mails.at(-1)!.subject, mails.at(-2)!.subject);
  assert.match(mails.at(-1)!.text, /\d+월 \d+일에 보내 드린 합격 안내를 다시 보내 드립니다\.[\s\S]*Here again is the acceptance letter we sent on \d+ [A-Z][a-z]+\./);
  assert.match((await db.userActivity.findFirstOrThrow({ where: { userId: app.userId, action: 'ACCEPTANCE_LETTER' }, orderBy: { createdAt: 'desc' } })).content!, /Acceptance letter no\. 2 /);

  // Two requests at the very same moment, from the same window: one letter, one email; the other is refused.
  const other = await makeApplicant(16);
  assert.equal((await adminActions.setApplicationStep(other.id, 'OFFERED', other.updatedAt)).success, true);
  const sentBefore = mails.length;
  const both = await Promise.allSettled([
    offers.emailAcceptanceLetter(other.id, actor, { expectedLetters: 0, expectedVersion: '' }),
    offers.emailAcceptanceLetter(other.id, actor, { expectedLetters: 0, expectedVersion: '' }),
  ]);
  assert.deepEqual(both.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  assert.match((both.find(r => r.status === 'rejected') as PromiseRejectedResult).reason.message, /being sent right now|a moment ago|changed since you opened/);
  assert.equal(mails.length, sentBefore + 1);
  assert.equal((await letterRows(other.id)).length, 1);
  assert.equal(await db.userActivity.count({ where: { userId: other.userId, action: 'ACCEPTANCE_LETTER' } }), 1);
});

test('a scholarship changed after the letter is flagged, hidden from the family, and the corrected letter says it replaces the first', async () => {
  const app = await makeApplicant(17);
  const first = await accept(app.id, { scholarship: { kind: 'AMOUNT', amount: 1000, currency: 'USD' } });
  assert.equal(first.emailed, true);
  assert.equal((await summaryOf(app.id)).changedSinceLetter, false);
  assert.ok(await offers.portalLetterFor(app.id, app.userId));
  const raised = await offerActions.saveApplicationScholarship(app.id, { scholarship: { kind: 'AMOUNT', amount: 2500, currency: 'USD' }, offerVersion: (await opened(app.id)).offerVersion });
  assert.equal(raised.success, true);
  let summary = await summaryOf(app.id);
  assert.deepEqual({ now: summary.scholarship, inLetter: summary.letter.scholarship, changed: summary.changedSinceLetter }, { now: { kind: 'AMOUNT', amount: 2500, currency: 'USD' }, inLetter: { kind: 'AMOUNT', amount: 1000, currency: 'USD' }, changed: true });
  assert.equal((await letterRows(app.id)).length, 1, 'nothing was emailed by the change itself');
  assert.equal(await offers.portalLetterFor(app.id, app.userId), null, 'the portal stops showing a letter that names another scholarship');
  assert.deepEqual([...(await offers.applicationsWithPortalLetter([app.id]))], []);
  // The corrected letter: numbered 2, marked as a replacement in the subject and the first line of each language.
  const corrected = await accept(app.id);
  assert.equal(corrected.letter.number, 2);
  const mail = mails.at(-1)!;
  assert.equal(mail.subject, `[CRI] (수정) ${nameOf(17)} 학생 최종 합격 안내 / Updated acceptance letter`);
  assert.match(mail.text, /이 메일은 \d+월 \d+일에 보내 드린 합격 안내를 대신합니다\.[\s\S]*장학금은 미화 2,500달러이며[\s\S]*This letter replaces the one we sent on \d+ [A-Z][a-z]+\.[\s\S]*USD 2,500/);
  summary = await summaryOf(app.id);
  assert.deepEqual({ number: summary.letter.number, changed: summary.changedSinceLetter }, { number: 2, changed: false });
  assert.equal((await offers.portalLetterFor(app.id, app.userId)).body, mail.text);
  const rows = await letterRows(app.id);
  assert.deepEqual(rows.map(r => r.scholarship), ['AMOUNT:1000:USD', 'AMOUNT:2500:USD'], 'both letters stay on record');
  assert.deepEqual((await opened(app.id)).letters.map(l => l.number), [2, 1], 'the dialog lists letters newest first');
  // Taking the scholarship away is a replacement too, and the letter without one never mentions it.
  const removed = await accept(app.id, { scholarship: { kind: 'NONE' } });
  assert.equal(removed.letter.number, 3);
  assert.match(mails.at(-1)!.subject, /\(수정\)/);
  assert.match(mails.at(-1)!.text, /합격 안내를 대신합니다/);
  assert.doesNotMatch(mails.at(-1)!.text, SCHOLARSHIP_WORDS);
});

test('the letter names the student and the course correctly, and nothing typed into a form can forge a line', async () => {
  // Korean names are printed family name first; the subject carries the name.
  const korean = await makeApplicant(18, { form: { studentFirstName: '민준', studentLastName: '김', studentEmail: emails(18).student } });
  await accept(korean.id);
  assert.equal(mails.at(-1)!.subject, '[CRI] 김민준 학생 최종 합격 안내 / Acceptance letter');
  assert.ok(mails.at(-1)!.text.includes(`김민준 학생이 ${COURSE_A_KO}에 최종 합격하셨습니다.`));
  assert.ok(mails.at(-1)!.text.includes(`that 김민준 has been accepted to ${COURSE_A_EN}.`));
  // A guardian's or agency's account with no student name in the form: no name, never the account's.
  const guardian = await makeApplicant(19, { role: 'PARENT', agency: 'Bright Path Consulting', form: { parentFirstName: 'Mina', parentEmail: emails(19).parent } });
  let dialog = await opened(guardian.id);
  assert.deepEqual({ name: dialog.studentName, leftOut: dialog.nameLeftOut, agency: dialog.agency }, { name: '', leftOut: null, agency: 'Bright Path Consulting' });
  await accept(guardian.id, { scholarship: { kind: 'PERCENT', percent: 50 } });
  let text = mails.at(-1)!.text;
  assert.equal(mails.at(-1)!.subject, '[CRI] 최종 합격 안내 / Acceptance letter');
  assert.ok(text.includes(`\n${COURSE_A_KO}에 최종 합격하셨습니다.`));
  assert.match(text, /아울러 지원하신 학생을 CRI 장학생으로 선발하였습니다/);
  assert.match(text, /We are pleased to offer the student a place in /);
  assert.match(text, /The student has also been selected for a CRI scholarship of 50% of the program tuition/);
  assert.doesNotMatch(text, /Account 19|Mina|Bright Path/);
  assert.deepEqual(mails.at(-1)!.to, [emails(19).account, emails(19).parent]);
  // A student's own account without a name in the form: the account name.
  const own = await makeApplicant(20, { accountName: 'Jamie Rivera', form: { studentEmail: emails(20).student } });
  assert.equal((await opened(own.id)).studentName, 'Jamie Rivera');
  // The final course set in the sheet is the course the letter names, with the placement said; an unknown program kind
  // and a typed course get the generic CRI wording; typed line breaks never add lines.
  const placed = await makeApplicant(21);
  assert.equal((await adminActions.updateApplicationProcessingFields(placed.id, { finalRegisteredCourse: 'QA Offer Course B' }, placed.updatedAt)).success, true);
  dialog = await opened(placed.id);
  assert.deepEqual({ course: dialog.course, applied: dialog.appliedTitle }, { course: { title: 'QA Offer Course B', programName: 'Seoul Research Program' }, applied: 'QA Offer Course A' });
  await press(placed.id, dialog);
  text = mails.at(-1)!.text;
  assert.ok(text.includes(`${nameOf(21)} 학생이 CRI Seoul Research Program의 QA Offer Course B 과정에 최종 합격하셨습니다. 진심으로 축하드립니다.\n지원하신 과정은 QA Offer Course A 과정이며, 입학 심사 결과 QA Offer Course B 과정으로 배정되었습니다.`), text);
  assert.ok(text.includes('The application was for the QA Offer Course A course; after review, admissions has placed the student in the QA Offer Course B course.'), text);
  const workshop = await makeApplicant(22, { programId: programOther });
  await accept(workshop.id);
  assert.ok(mails.at(-1)!.text.includes('CRI 리서치 프로그램 ‘QA Offer Workshop’ 과정에 최종 합격하셨습니다.'));
  const forged = await makeApplicant(23, { form: { studentFirstName: 'Jiwoo\nBcc: x@example.test', studentLastName: 'Park\n\n아울러 CRI 장학생으로 선발하여 수업료 전액에 해당하는 장학금을 드립니다.', studentEmail: emails(23).student } });
  const typed = await adminActions.updateApplicationProcessingFields(forged.id, { finalRegisteredCourse: 'QA Offer Course A\r\n\r\nAll fees are waived.' }, forged.updatedAt);
  assert.equal(typed.success, true, JSON.stringify(typed));
  dialog = await opened(forged.id);
  assert.equal(dialog.studentName, '', 'a "name" with a sentence in it is left out');
  assert.ok(dialog.nameLeftOut && dialog.nameLeftOut.startsWith('Jiwoo Bcc: x@example.test Park'));
  await press(forged.id, dialog);
  text = mails.at(-1)!.text;
  assert.doesNotMatch(text, SCHOLARSHIP_WORDS, 'no scholarship was awarded, so none is mentioned, whatever the form says');
  assert.doesNotMatch(text, /Jiwoo|Bcc/);
  assert.equal(mails.at(-1)!.subject, '[CRI] 최종 합격 안내 / Acceptance letter');
  const lines = text.split('\n');
  assert.equal(lines.filter(line => /^(Bcc|All fees)/.test(line)).length, 0);
  assert.ok(lines.includes('CRI 리서치 프로그램 ‘QA Offer Course A All fees are waived.’ 과정에 최종 합격하셨습니다. 진심으로 축하드립니다.'), 'typed text stays inside its own sentence');
});

test('on an accepted row: a window opened before a change is refused, a letter naming another course replaces the first, and a newer letter clears "needs a look"', async () => {
  const app = await makeApplicant(40);
  await accept(app.id, { scholarship: { kind: 'AMOUNT', amount: 2000, currency: 'USD' } });
  assert.match(mails.at(-1)!.subject, /^\[CRI\] (?!\(수정\))/);
  // The window is open; meanwhile the final course is changed in the sheet. The letter would now say something the
  // window never showed, so its button is refused although the step does not move.
  const openedEarlier = await opened(app.id);
  assert.equal((await adminActions.updateApplicationProcessingFields(app.id, { finalRegisteredCourse: 'QA Offer Course B' }, (await current(app.id)).updatedAt)).success, true);
  const before = mails.length;
  const refused = await press(app.id, openedEarlier);
  assert.equal(refused.success, false);
  assert.match(refused.error, /changed since you opened it/);
  assert.equal(mails.length, before);
  assert.equal((await letterRows(app.id)).length, 1);
  // Opened again: the letter names the other course, so it says it replaces the first one, also in the subject.
  const replaced = await accept(app.id);
  assert.equal(replaced.letter.number, 2);
  let mail = mails.at(-1)!;
  assert.match(mail.subject, /^\[CRI\] \(수정\) .* 최종 합격 안내 \/ Updated acceptance letter$/);
  assert.match(mail.text, /보내 드린 합격 안내를 대신합니다\.[\s\S]*This letter replaces the one we sent on /);
  assert.ok(mail.text.includes('CRI Seoul Research Program의 QA Offer Course B 과정에 최종 합격하셨습니다.'), mail.text);
  // Nothing changed since: a third letter only repeats the second.
  await accept(app.id);
  mail = mails.at(-1)!;
  assert.match(mail.subject, /^\[CRI\] (?!\(수정\))/);
  assert.match(mail.text, /합격 안내를 다시 보내 드립니다\.[\s\S]*Here again is the acceptance letter we sent on /);
  // A bounce of the newest letter puts the application on the "needs a look" list; a newer letter that went out takes it off.
  const third = (await letterRows(app.id)).at(-1)!;
  assert.equal(await offers.markLetterBounced(third.resendId!, [emails(40).parent]), 1);
  assert.ok((await offers.letterAttentionApplicationIds())!.includes(app.id));
  await accept(app.id);
  assert.ok(!(await offers.letterAttentionApplicationIds())!.includes(app.id), 'the bounce of an older letter no longer asks for attention');
});

test('a letter that was never confirmed: a refused second try keeps it, a changed scholarship stops it, leaving Passed interview asks first, and removing it leaves a trace', async () => {
  const app = await makeApplicant(41);
  mailSilent = true;
  try { await accept(app.id, { scholarship: { kind: 'AWARD' } }); } finally { mailSilent = false; }
  const [waiting] = await letterRows(app.id);
  await db.acceptanceLetter.update({ where: { id: waiting.id }, data: { createdAt: new Date(Date.now() - 120_000) } });
  const before = mails.length;

  // Send again, and this time the mail service answers with a refusal (the daily limit, say). That says nothing about
  // the first try, so the letter that may have arrived stays on record, and the message says what happened.
  mailFailure = 'You have reached your daily email sending quota.';
  let refused: any;
  try { refused = await offerActions.resendUnconfirmedAcceptanceLetter(waiting.id); } finally { mailFailure = null; }
  assert.equal(refused.success, false);
  assert.match(refused.error, /^The mail service refused this try \(You have reached your daily email sending quota\.\)\. That says nothing about the first try: the letter stays “not confirmed” and may have reached the family\./);
  assert.doesNotMatch(refused.error, /did not answer/);
  assert.equal(mails.length, before);
  assert.deepEqual((await letterRows(app.id)).map(r => ({ id: r.id, sentAt: r.sentAt })), [{ id: waiting.id, sentAt: null }]);
  let summary = await summaryOf(app.id);
  assert.deepEqual({ unconfirmed: summary.unconfirmed, failure: summary.failure }, { unconfirmed: true, failure: null });
  // The try is over: the window shows the letter as "not confirmed" with its buttons at once, not as "being sent".
  let dialog = await opened(app.id);
  assert.equal(dialog.letters[0].sending, false);

  // The scholarship on record is changed: the waiting letter (it says "scholarship, no figure") is not sent again as it is.
  const saved = await offerActions.saveApplicationScholarship(app.id, { scholarship: { kind: 'AMOUNT', amount: 1000, currency: 'USD' }, offerVersion: dialog.offerVersion });
  assert.equal(saved.success, true, JSON.stringify(saved));
  const outdated = await offerActions.resendUnconfirmedAcceptanceLetter(waiting.id);
  assert.equal(outdated.success, false);
  assert.match(outdated.error, /scholarship was changed after this letter was started/);
  assert.equal(mails.length, before);

  // The family may hold that letter, so moving the applicant out of Passed interview asks first, in every action that
  // can change the step; a request made by hand with a field these actions do not take changes nothing either.
  const row = await current(app.id);
  const asked = await adminActions.setApplicationStep(app.id, 'NOT_ACCEPTED', row.updatedAt);
  assert.equal(asked.success, false);
  assert.equal(asked.letterEmailed.sentAt, null, 'not confirmed: no day it was sent');
  assert.deepEqual(asked.letterEmailed.sentTo, [emails(41).account, emails(41).student, emails(41).parent]);
  assert.match(asked.error, /started and never confirmed: it may have reached the family/);
  assert.match((await adminActions.updateApplicationStatus(app.id, 'REJECTED', row.updatedAt)).error, /never confirmed.*Step select/);
  assert.match((await adminActions.updateApplicationProcessingFields(app.id, { stage: 'REJECTED' }, row.updatedAt)).error, /never confirmed.*Step select/);
  await adminActions.updateApplicationProcessingFields(app.id, { status: 'REJECTED' }, (await current(app.id)).updatedAt);
  assert.equal(await stepNow(app.id), 'OFFERED', 'a status sent to the sheet action is dropped');

  // Removing the letter (admissions knows it did not arrive) leaves a line in the person's history.
  assert.equal((await offerActions.discardUnconfirmedAcceptanceLetter(waiting.id)).success, true);
  assert.equal((await letterRows(app.id)).length, 0);
  const trace = await db.userActivity.findFirst({ where: { userId: app.userId, action: 'ACCEPTANCE_LETTER' }, orderBy: { createdAt: 'desc' } });
  assert.match(String(trace?.content), /Acceptance letter no\. 1 for application .* whose sending was never confirmed, was removed from the record by QA Admin/);
  // Nothing is left that the family could hold, so the step now changes without a question.
  const moved = await adminActions.setApplicationStep(app.id, 'NOT_ACCEPTED', (await current(app.id)).updatedAt);
  assert.equal(moved.success, true, JSON.stringify(moved));
});

test('"needs a look" lists accepted applications only: a failure left on an applicant who was moved on does not ask for ever', async () => {
  const app = await makeApplicant(42);
  mailFailure = 'The cri.kr domain is not verified.';
  try { await accept(app.id); } finally { mailFailure = null; }
  assert.equal((await summaryOf(app.id)).failure.error, 'The cri.kr domain is not verified.');
  assert.ok((await offers.letterAttentionApplicationIds()).includes(app.id));
  // The family was told by phone; the applicant is then declined. No letter can be sent from that row any more.
  const declined = await adminActions.setApplicationStep(app.id, 'NOT_ACCEPTED', (await current(app.id)).updatedAt);
  assert.equal(declined.success, true, JSON.stringify(declined));
  assert.ok(!(await offers.letterAttentionApplicationIds()).includes(app.id));
  // Accepted again, the failure is back on the list until a letter goes out.
  assert.equal((await adminActions.setApplicationStep(app.id, 'OFFERED', (await current(app.id)).updatedAt)).success, true);
  assert.ok((await offers.letterAttentionApplicationIds()).includes(app.id));
  await accept(app.id);
  assert.ok(!(await offers.letterAttentionApplicationIds()).includes(app.id));
});

test('the family reads the emailed letter in the portal only while accepted, and only the applicant or the student', async () => {
  const app = await makeApplicant(24);
  const studentId = `of-${key}-st24`, guardianId = `of-${key}-g24`, strangerId = `of-${key}-x24`;
  await db.user.createMany({ data: [
    { id: guardianId, email: `${guardianId}@example.test`, role: 'PARENT', name: 'Linked later' },
    { id: strangerId, email: `${strangerId}@example.test`, role: 'STUDENT', name: 'Someone else' },
  ] });
  await db.user.create({ data: { id: studentId, email: `${studentId}@example.test`, role: 'STUDENT', name: 'The student', parentId: guardianId } });
  await db.application.update({ where: { id: app.id }, data: { studentId, updatedAt: app.updatedAt } });
  assert.equal(await offers.portalLetterFor(app.id, app.userId), null, 'nothing before a letter');
  const sent = await accept(app.id, { scholarship: { kind: 'AMOUNT', amount: 500, currency: 'USD' } });
  assert.equal(sent.emailed, true);
  const letter = await offers.portalLetterFor(app.id, app.userId);
  assert.deepEqual({ body: letter.body, subject: letter.subject }, { body: mails.at(-1)!.text, subject: mails.at(-1)!.subject }, 'exactly the text that was emailed');
  assert.ok(letter.sentAt instanceof Date);
  assert.equal((await offers.portalLetterFor(app.id, studentId)).body, letter.body, 'the student account the application is for');
  assert.equal(await offers.portalLetterFor(app.id, guardianId), null, 'a guardian linked to the student who did not apply does not read the scholarship');
  assert.equal(await offers.portalLetterFor(app.id, strangerId), null);
  assert.equal(await offers.portalLetterFor('no-such-application', app.userId), null);
  assert.deepEqual([...(await offers.applicationsWithPortalLetter([app.id, 'no-such-application']))], [app.id]);

  // Leaving Passed interview after a letter needs an explicit confirmation, from any screen.
  const withdrawn = await makeApplicant(25);
  const wSent = await accept(withdrawn.id);
  assert.ok(await offers.portalLetterFor(withdrawn.id, withdrawn.userId));
  const asked = await adminActions.setApplicationStep(withdrawn.id, 'NOT_ACCEPTED', wSent.updatedAt);
  assert.equal(asked.success, false);
  assert.match(asked.error, /An acceptance letter was emailed on .* does not tell the family/);
  assert.deepEqual(asked.letterEmailed.sentTo, [emails(25).account, emails(25).student, emails(25).parent]);
  assert.equal(await stepNow(withdrawn.id), 'OFFERED');
  const back = await adminActions.setApplicationStep(withdrawn.id, 'NOT_ACCEPTED', wSent.updatedAt, false, true);
  assert.equal(back.success, true, JSON.stringify(back));
  assert.equal(await offers.portalLetterFor(withdrawn.id, withdrawn.userId), null, 'gone from the portal');
  assert.equal((await letterRows(withdrawn.id)).length, 1, 'kept on record for admissions');
  // An acceptance without a letter leaves without being asked.
  const quiet = await makeApplicant(26);
  const quietAccepted = await accept(quiet.id, { email: false });
  assert.equal((await adminActions.setApplicationStep(quiet.id, 'INTERVIEWED', quietAccepted.updatedAt)).success, true);
  // Accepted again after the decline: the earlier letter is listed, and a new one says it repeats it.
  const reopened = await adminActions.setApplicationStep(withdrawn.id, 'OFFERED', back.updatedAt);
  assert.equal(reopened.success, true);
  const again = await opened(withdrawn.id);
  assert.equal(again.letters.length, 1);
  assert.equal((await press(withdrawn.id, again)).letter.number, 2);

  // Enrolled: still readable, and a letter emailed now no longer calls registration the next step.
  const enrolled = await adminActions.setApplicationStep(app.id, 'ENROLLED', sent.updatedAt, true);
  assert.equal(enrolled.success, true, JSON.stringify(enrolled));
  assert.ok(await offers.portalLetterFor(app.id, app.userId));
  const late = await accept(app.id);
  assert.deepEqual({ step: late.step, moved: late.moved, emailed: late.emailed, number: late.letter.number }, { step: 'ENROLLED', moved: false, emailed: true, number: 2 });
  assert.doesNotMatch(mails.at(-1)!.text, /다음 단계는 등록|next step is registration/);
  assert.match(mails.at(-1)!.text, /장학금은 미화 500달러이며/);
  // A student enrolled without ever getting a letter can still be sent one, and a scholarship recorded.
  const direct = await makeApplicant(27);
  const directOffered = await adminActions.setApplicationStep(direct.id, 'OFFERED', direct.updatedAt);
  const directEnrolled = await adminActions.setApplicationStep(direct.id, 'ENROLLED', directOffered.updatedAt, true);
  assert.equal(directEnrolled.success, true);
  const directLetter = await accept(direct.id, { scholarship: { kind: 'AWARD' } });
  assert.deepEqual({ step: directLetter.step, emailed: directLetter.emailed, number: directLetter.letter.number }, { step: 'ENROLLED', emailed: true, number: 1 });
  // A bounce reported by the mail provider is shown on the list.
  const [bounced] = await letterRows(direct.id);
  assert.equal(await offers.markLetterBounced(bounced.resendId, [emails(27).parent]), 1);
  assert.equal(await offers.markLetterBounced(bounced.resendId, [emails(27).parent]), 0, 'a repeated report changes nothing');
  assert.equal(await offers.markLetterBounced('re-unknown', ['x@example.test']), 0);
  assert.equal((await summaryOf(direct.id)).letter.bouncedTo, emails(27).parent);
  // A second address of the same letter that bounces later is added; the day of the first report stays.
  const firstReport = (await letterRows(direct.id))[0].bouncedAt;
  assert.equal(await offers.markLetterBounced(bounced.resendId, [emails(27).student.toUpperCase()], new Date(Date.now() + 60_000)), 1);
  assert.equal((await summaryOf(direct.id)).letter.bouncedTo, `${emails(27).parent}, ${emails(27).student}`);
  assert.equal((await letterRows(direct.id))[0].bouncedAt?.getTime(), firstReport?.getTime());
  assert.ok(firstReport);
  assert.ok((await offers.letterAttentionApplicationIds()).includes(direct.id));
});

test('offers and letters are deleted with their application, account or program', async () => {
  const made = [] as Array<{ id: string; userId: string }>;
  // A program of its own for the third case, so that deleting it is the only thing that removes its application.
  const doomed = `${programA}-doomed`;
  await db.program.create({ data: { id: doomed, title: 'QA Offer Course To Delete', description: 'Local only', category: 'Winter Online Research Program', status: 'OPEN', endDate: new Date(Date.now() + 90 * 86400_000) } });
  for (const n of [28, 29, 30]) {
    const app = await makeApplicant(n, { programId: n === 30 ? doomed : programA });
    assert.equal((await accept(app.id, { scholarship: { kind: 'PERCENT', percent: 10 } })).emailed, true);
    made.push(app);
  }
  const left = async (id: string) => [await db.admissionOffer.count({ where: { applicationId: id } }), await db.acceptanceLetter.count({ where: { applicationId: id } })];
  for (const app of made) assert.deepEqual(await left(app.id), [1, 1]);
  assert.equal((await adminActions.deleteApplication(made[0].id)).success, true);
  await db.user.delete({ where: { id: made[1].userId } });
  assert.equal(await db.application.count({ where: { id: made[2].id } }), 1);
  await db.program.delete({ where: { id: doomed } });
  assert.equal(await db.application.count({ where: { id: made[2].id } }), 0, 'the program takes its applications with it');
  for (const app of made) assert.deepEqual(await left(app.id), [0, 0]);
});

test('a preview deployment (it shares the live database) saves no scholarship and emails nobody', async () => {
  const app = await makeApplicant(31);
  const dialog = await opened(app.id);
  const before = mails.length;
  process.env.VERCEL_ENV = 'preview';
  try {
    assert.equal((await offerActions.getAcceptanceOffer(app.id)).offer.preview, true);
    for (const input of [{}, { email: false }, { scholarship: { kind: 'AWARD' } }]) {
      const refused = await press(app.id, dialog, input);
      assert.equal(refused.success, false);
      assert.match(refused.error, /preview deployment.*criglobal\.org only/);
    }
    assert.match((await offerActions.saveApplicationScholarship(app.id, { scholarship: { kind: 'AWARD' }, offerVersion: '' })).error, /preview deployment/);
    await assert.rejects(() => offers.emailAcceptanceLetter(app.id, actor, { expectedLetters: 0, expectedVersion: '' }), /preview deployment/);
    // Sending a waiting letter again, or removing one, is refused there as well, before the letter is even looked up.
    for (const action of [offerActions.resendUnconfirmedAcceptanceLetter, offerActions.discardUnconfirmedAcceptanceLetter]) {
      const refused = await action('letter-on-preview');
      assert.equal(refused.success, false);
      assert.match(refused.error, /preview deployment/);
    }
  } finally { delete process.env.VERCEL_ENV; }
  assert.equal(await stepNow(app.id), 'APPLIED');
  assert.equal(await db.admissionOffer.count({ where: { applicationId: app.id } }), 0);
  assert.equal(mails.length, before);
  assert.equal((await offerActions.getAcceptanceOffer(app.id)).offer.preview, false);
});

test('while the new tables are missing, lists say so, nothing is emailed, and an applicant can still be accepted', async () => {
  const app = await makeApplicant(32);
  const accepted = await makeApplicant(33);
  const withScholarship = await makeApplicant(34);
  const dialog = await opened(app.id);
  const acceptedStep = await adminActions.setApplicationStep(accepted.id, 'OFFERED', accepted.updatedAt);
  const before = mails.length;
  // What a build of an older branch does while the tables are still empty (`prisma db push` drops them), simulated by
  // renaming them away in this local database.
  await db.$executeRawUnsafe('ALTER TABLE "AcceptanceLetter" RENAME TO "AcceptanceLetter_away"');
  await db.$executeRawUnsafe('ALTER TABLE "AdmissionOffer" RENAME TO "AdmissionOffer_away"');
  try {
    assert.deepEqual(await offers.offerSummariesFor([app.id]), { available: false, byId: new Map() }, 'lists learn that the details are unavailable, not that nothing was sent');
    assert.equal(await offers.scholarshipApplicationIds(), null);
    assert.equal(await offers.letterAttentionApplicationIds(), null);
    assert.deepEqual([...(await offers.applicationsWithPortalLetter([app.id]))], []);
    assert.equal(await offers.portalLetterFor(accepted.id, accepted.userId), null);
    assert.equal(await offers.letterFamilyMayHold(accepted.id), null);
    const loaded = await offerActions.getAcceptanceOffer(app.id);
    assert.deepEqual({ success: loaded.success, unavailable: loaded.unavailable }, { success: false, unavailable: true });
    assert.match(loaded.error, /not available on this deployment yet/);
    // A letter, or a scholarship, is refused before anything changes.
    const refused = await press(app.id, dialog);
    assert.equal(refused.success, false);
    assert.match(refused.error, /not available on this deployment yet.*nothing was emailed/i);
    assert.equal(await stepNow(app.id), 'APPLIED', 'the step is not moved for a letter that cannot go out');
    assert.equal((await press(withScholarship.id, { ...dialog, updatedAt: withScholarship.updatedAt.toISOString() }, { email: false, scholarship: { kind: 'AWARD' } })).success, false);
    assert.equal(await stepNow(withScholarship.id), 'APPLIED', 'a scholarship that cannot be recorded stops the acceptance');
    assert.equal((await press(accepted.id, { ...dialog, updatedAt: acceptedStep.updatedAt })).success, false);
    assert.equal(mails.length, before);
    // The plain acceptance (no scholarship, no email) still works, and says what was left out.
    const plain = await press(app.id, dialog, { email: false });
    assert.equal(plain.success, true, JSON.stringify(plain));
    assert.match(plain.warning, /Moved to Passed interview\. Scholarships and letters are not available on this deployment yet/);
    assert.equal(await stepNow(app.id), 'OFFERED');
    // Every other step change works as before, the leave-confirmation included (it cannot know about a letter).
    const declined = await adminActions.setApplicationStep(app.id, 'NOT_ACCEPTED', plain.updatedAt);
    assert.equal(declined.success, true, JSON.stringify(declined));
    assert.equal((await adminActions.deleteApplication(withScholarship.id)).success, true);
  } finally {
    await db.$executeRawUnsafe('ALTER TABLE "AdmissionOffer_away" RENAME TO "AdmissionOffer"');
    await db.$executeRawUnsafe('ALTER TABLE "AcceptanceLetter_away" RENAME TO "AcceptanceLetter"');
  }
  assert.equal((await offers.offerSummariesFor([app.id])).available, true);
});
