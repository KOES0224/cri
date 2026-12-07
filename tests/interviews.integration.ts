/**
 * Interview scheduling and the application pipeline against a disposable LOCAL PostgreSQL database with the current
 * schema. Email (src/lib/notify) and Google Calendar (googleapis) are replaced with recorders, so nothing leaves the
 * machine. Run: DATABASE_URL=postgresql://…@127.0.0.1:…/… npx tsx --test tests/interviews.integration.ts
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
const url = new URL(process.env.DATABASE_URL || 'http://missing');
if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Integration tests require a disposable LOCAL database.');

const H = 3600_000;
process.env.GOOGLE_CALENDAR_CLIENT_ID = 'test-client';
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-secret';
process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = 'test-refresh';
delete process.env.GOOGLE_CALENDAR_ID;

let session: any = null;
type Mail = { to: string | string[]; subject: string; text: string; idempotencyKey?: string; attachments?: Array<{ filename: string; content: string }> };
const mails: Mail[] = [];
let mailFailure: string | null = null;
const google = { inserts: [] as any[], patches: [] as any[], deletes: [] as any[], fail: false };
let eventSeq = 0;

require.cache[require.resolve('next-auth')] = { exports: { getServerSession: async () => session } } as any;
require.cache[require.resolve('next/cache')] = { exports: { revalidatePath: () => {}, revalidateTag: () => {} } } as any;
require.cache[require.resolve('../src/lib/notify')] = { exports: {
  ADMISSIONS_EMAIL: 'admissions@example.test',
  SITE_ORIGIN: 'https://example.test',
  sendEmail: async (mail: Mail) => {
    if (mailFailure) return { sent: false, error: mailFailure };
    mails.push(mail);
    return { sent: true };
  },
} } as any;
require.cache[require.resolve('googleapis')] = { exports: { google: {
  auth: { OAuth2: class { setCredentials() {} } },
  calendar: () => ({ events: {
    insert: async (args: any) => {
      if (google.fail) throw new Error('google down');
      google.inserts.push(args);
      const n = ++eventSeq;
      return { data: { id: `evt-${n}`, hangoutLink: `https://meet.google.com/test-${n}`, conferenceData: args.conferenceDataVersion ? { entryPoints: [{ entryPointType: 'video', uri: `https://meet.google.com/test-${n}` }] } : undefined } };
    },
    patch: async (args: any) => { if (google.fail) throw new Error('google down'); google.patches.push(args); return { data: {} }; },
    delete: async (args: any) => { if (google.fail) throw new Error('google down'); google.deletes.push(args); return { data: {} }; },
  } }),
} } } as any;

const { prisma: db } = require('../src/lib/prisma') as { prisma: PrismaClient };
const workflow = require('../src/lib/application-workflow');
const pipeline = require('../src/lib/application-pipeline');
const interviews = require('../src/lib/interviews');
const overview = require('../src/lib/admin-overview');
const { kstDateKey } = require('../src/lib/interview-slots');
const adminActions = require('../src/app/actions/adminApplications');
const interviewActions = require('../src/app/actions/interviews');

const key = randomUUID().replaceAll('-', '').slice(0, 10);
const adminId = `adm-iv-${key}`;
const admin = { id: adminId, name: 'QA Admin' };
const programA = `iv-a-${key}`, programB = `iv-b-${key}`, programC = `iv-c-${key}`;
const SLOT_NOTE = `itest-${key}`;
const STANDARD_STEPS = [
  { title: 'Application Submitted', status: 'COMPLETED', order: 1 },
  { title: 'Admissions Review', status: 'IN_PROGRESS', order: 2 },
  { title: 'Admissions Interview', status: 'UPCOMING', order: 3 },
  { title: 'Final Decision', status: 'UPCOMING', order: 4 },
];

const emails = (n: number) => ({ account: `iv-${key}-u${n}@example.test`, student: `iv-${key}-s${n}@example.test`, parent: `iv-${key}-p${n}@example.test` });

async function makeApplicant(n: number, programId = programA) {
  const e = emails(n);
  const userId = `iv-${key}-u${n}`;
  await db.user.create({ data: { id: userId, email: e.account, role: 'STUDENT', name: `Account ${n}` } });
  return db.application.create({ data: {
    userId, programId, status: 'PENDING', stage: 'REVIEW',
    // The parent email repeats the student one in upper case once, to check de-duplication.
    content: JSON.stringify({ studentFirstName: `Test${n}`, studentLastName: 'Student', studentEmail: e.student, parentEmail: n === 2 ? e.student.toUpperCase() : e.parent }),
    steps: { create: STANDARD_STEPS },
  } });
}

async function current(id: string) {
  return db.application.findUniqueOrThrow({ where: { id } });
}

/** An application at Passed screening with an emailed link. */
async function screened(n: number, programId = programA) {
  const app = await makeApplicant(n, programId);
  await workflow.changeApplicationStep(app.id, 'SCREENED', admin, app.updatedAt);
  const invite = await interviews.sendInvite(app.id, { createdBy: adminId });
  return { app, token: invite.token as string };
}

async function makeSlot(hoursFromNow: number, minutes = 30, extra: Record<string, unknown> = {}) {
  const startsAt = new Date(Math.round((Date.now() + hoursFromNow * H) / 60_000) * 60_000);
  return db.interviewSlot.create({ data: { startsAt, endsAt: new Date(startsAt.getTime() + minutes * 60_000), note: SLOT_NOTE, ...extra } });
}

async function holdSlot(slotId: string, applicationId: string, bookedAt: Date) {
  const slot = await db.interviewSlot.update({ where: { id: slotId }, data: { applicationId, bookedAt } });
  await db.application.update({ where: { id: applicationId }, data: { interviewDate: slot.startsAt } });
  return slot;
}

async function cleanup() {
  const users = await db.user.findMany({ where: { OR: [{ id: { startsWith: `iv-${key}` } }, { id: adminId }] }, select: { id: true } });
  const apps = await db.application.findMany({ where: { OR: [{ userId: { in: users.map(u => u.id) } }, { programId: { in: [programA, programB, programC] } }] }, select: { id: true } });
  await db.interviewInvite.deleteMany({ where: { applicationId: { in: apps.map(a => a.id) } } });
  await db.interviewSlot.deleteMany({ where: { OR: [{ note: { startsWith: 'itest-' } }, { createdBy: { startsWith: 'adm-iv-' } }, { applicationId: { in: apps.map(a => a.id) } }] } });
  await db.contact.deleteMany({ where: { email: { contains: key } } });
  await db.user.deleteMany({ where: { id: { in: users.map(u => u.id) } } });
  await db.program.deleteMany({ where: { id: { in: [programA, programB, programC] } } });
}

before(async () => {
  // Outside a request every caller shares the client key "unknown"; start each run with a fresh per-IP allowance.
  await db.requestLimit.deleteMany({ where: { key: createHash('sha256').update('interview-ip:unknown').digest('hex') } });
  await db.interviewSlot.deleteMany({ where: { OR: [{ note: { startsWith: 'itest-' } }, { createdBy: { startsWith: 'adm-iv-' } }] } });
  await db.user.create({ data: { id: adminId, email: `${adminId}@example.test`, role: 'ADMIN', name: 'QA Admin' } });
  const future = new Date(Date.now() + 90 * 86400_000);
  await db.program.createMany({ data: [
    { id: programA, title: 'QA Interview Program A', description: 'Local only', category: 'Winter', status: 'OPEN', endDate: future },
    { id: programB, title: 'QA Interview Program B', description: 'Local only', category: 'Winter', status: 'OPEN', endDate: future },
    { id: programC, title: 'QA Interview Program C', description: 'Local only', category: 'Winter', status: 'OPEN', endDate: future },
  ] });
  session = { user: { id: adminId, role: 'ADMIN', name: 'QA Admin' } };
});

after(async () => {
  await cleanup();
  await db.$disconnect();
});

test('pass screening emails a link; resending reuses it; a new link switches the older one off', async () => {
  const app = await makeApplicant(1);
  const result = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt);
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.step, 'SCREENED');
  assert.equal(result.emailed, true);
  const row = await current(app.id);
  assert.deepEqual({ status: row.status, stage: row.stage }, { status: 'PENDING', stage: 'INTERVIEW' });
  const invites = await db.interviewInvite.findMany({ where: { applicationId: app.id } });
  assert.equal(invites.length, 1);
  const token = invites[0].token;
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const e = emails(1);
  assert.equal(invites[0].sentTo, [e.account, e.student, e.parent].join(', '));
  const mail = mails.at(-1)!;
  assert.deepEqual(mail.to, [e.account, e.student, e.parent]);
  assert.match(mail.subject, /Interview invitation/);
  assert.ok(mail.text.includes(`https://example.test/interview/${token}`));
  assert.ok(mail.text.indexOf('안녕하세요') < mail.text.indexOf('Hello from CRI'), 'Korean first, then English');
  assert.ok(mail.idempotencyKey);
  // The applicant's tracker follows: review done, interview in progress.
  const steps = await db.applicationStep.findMany({ where: { applicationId: app.id }, orderBy: { order: 'asc' } });
  assert.deepEqual(steps.map(s => s.status), ['COMPLETED', 'COMPLETED', 'IN_PROGRESS', 'UPCOMING']);
  const audit = await db.userActivity.findFirstOrThrow({ where: { userId: app.userId, action: 'STATUS_CHANGE' } });
  assert.match(audit.content!, /Step: Applied → Passed screening/);

  const resent = await adminActions.sendInterviewLink(app.id);
  assert.equal(resent.success, true);
  assert.equal(resent.url, `https://example.test/interview/${token}`);
  assert.equal(await db.interviewInvite.count({ where: { applicationId: app.id, revokedAt: null } }), 1);
  const copied = await adminActions.getInterviewLink(app.id);
  assert.equal(copied.url, resent.url);

  const fresh = await interviews.createInvite(app.id, { createdBy: adminId });
  assert.notEqual(fresh.token, token);
  assert.ok((await db.interviewInvite.findUniqueOrThrow({ where: { token } })).revokedAt);
  assert.equal((await interviews.activeInvite(app.id)).token, fresh.token);
  // An old link can no longer book.
  const slot = await makeSlot(40);
  assert.deepEqual(await interviews.bookSlot(token, slot.id), { ok: false, code: 'linkInactive' });

  // Only Applied or Passed screening get a link.
  const declined = await makeApplicant(20);
  await workflow.changeApplicationStep(declined.id, 'NOT_ACCEPTED', admin, declined.updatedAt);
  const refused = await adminActions.passScreeningAndSendInvite(declined.id, (await current(declined.id)).updatedAt);
  assert.equal(refused.success, false);
});

test('two applicants claiming the same time: exactly one wins and gets the calendar event', async () => {
  const a = await screened(2), b = await screened(3);
  const slot = await makeSlot(48);
  const results = await Promise.all([interviews.bookSlot(a.token, slot.id, { timeZone: 'America/New_York' }), interviews.bookSlot(b.token, slot.id)]);
  assert.equal(results.filter((r: any) => r.ok).length, 1, JSON.stringify(results));
  assert.deepEqual(results.find((r: any) => !r.ok), { ok: false, code: 'slotTaken' });
  const winner = results[0].ok ? a : b;
  const held = await db.interviewSlot.findUniqueOrThrow({ where: { id: slot.id } });
  assert.equal(held.applicationId, winner.app.id);
  assert.match(held.calendarEventId ?? '', /^evt-/);
  assert.match(held.meetLink ?? '', /^https:\/\/meet\.google\.com\//);
  assert.equal((await current(winner.app.id)).interviewDate?.getTime(), slot.startsAt.getTime());
  const insert = google.inserts.at(-1);
  assert.equal(insert.sendUpdates, 'all');
  assert.equal(insert.conferenceDataVersion, 1);
  assert.ok(insert.requestBody.conferenceData.createRequest.requestId);
  assert.equal(insert.requestBody.start.timeZone, 'Asia/Seoul');
  const confirmation = mails.find(m => /Interview confirmed/.test(m.subject) && JSON.stringify(m.to).includes(`u${winner === a ? 2 : 3}@`))!;
  assert.ok(confirmation, 'confirmation sent');
  assert.equal(confirmation.attachments, undefined, 'Google sent the invitation, so no .ics');
  assert.ok(confirmation.text.includes(held.meetLink!));
  if (winner === a) {
    // Student and (upper-case duplicate) parent email collapse into one recipient.
    assert.deepEqual(confirmation.to, [emails(2).account, emails(2).student]);
    assert.match(confirmation.text, /Your time: .*America\/New_York/);
  }
  assert.ok(mails.some(m => m.to === 'admissions@example.test' && /\[CRI interview\] booked/.test(m.subject)));
});

test('moving a booking frees the old time; the same time is a no-op; 12-hour lead and program are enforced', async () => {
  const c = await screened(4);
  const s1 = await makeSlot(50), s2 = await makeSlot(52);
  const first = await interviews.bookSlot(c.token, s1.id);
  assert.equal(first.ok, true);
  const eventId = (await db.interviewSlot.findUniqueOrThrow({ where: { id: s1.id } })).calendarEventId;
  const same = await interviews.bookSlot(c.token, s1.id);
  assert.equal(same.ok && same.unchanged, true, 'booking the time already held changes nothing');
  const patches = google.patches.length;
  const moved = await interviews.bookSlot(c.token, s2.id);
  assert.equal(moved.ok && moved.changed, true);
  const [old, now] = await Promise.all([db.interviewSlot.findUniqueOrThrow({ where: { id: s1.id } }), db.interviewSlot.findUniqueOrThrow({ where: { id: s2.id } })]);
  assert.equal(old.applicationId, null);
  assert.equal(old.calendarEventId, null);
  assert.equal(now.applicationId, c.app.id);
  assert.equal(now.calendarEventId, eventId, 'the Google event moved with the booking');
  assert.equal(google.patches.length, patches + 1);
  assert.equal(google.patches.at(-1).sendUpdates, 'all');
  assert.equal((await current(c.app.id)).interviewDate?.getTime(), s2.startsAt.getTime());
  assert.ok(mails.some(m => /Interview time changed/.test(m.subject)));

  const tooSoon = await makeSlot(10);
  assert.deepEqual(await interviews.bookSlot(c.token, tooSoon.id), { ok: false, code: 'slotTaken' });
  const otherProgram = await makeSlot(54, 30, { programId: programB });
  assert.deepEqual(await interviews.bookSlot(c.token, otherProgram.id), { ok: false, code: 'slotTaken' });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: s2.id } })).applicationId, c.app.id, 'a refused change keeps the booking');
  const own = (await interviews.openSlotsFor({ programId: programA })).map((s: any) => s.id);
  assert.ok(!own.includes(tooSoon.id) && !own.includes(otherProgram.id) && !own.includes(s2.id) && own.includes(s1.id));

  // Google down: the booking still stands and the email carries an .ics file instead.
  google.fail = true;
  try {
    const s3 = await makeSlot(56, 30, { meetingUrl: 'https://zoom.example.test/j/123' });
    const viaFile = await interviews.bookSlot(c.token, s3.id);
    assert.equal(viaFile.ok, true);
    assert.equal(viaFile.slot.meetingLink, 'https://zoom.example.test/j/123');
    const mail = mails.at(-2)!;
    assert.match(mail.subject, /Interview time changed/);
    assert.equal(mail.attachments?.[0].filename, 'cri-interview.ics');
    const ics = Buffer.from(mail.attachments![0].content, 'base64').toString('utf8');
    assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
    assert.match(ics, /LOCATION:https:\/\/zoom\.example\.test\/j\/123/);
    assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: s3.id } })).calendarEventId, null);
  } finally { google.fail = false; }
});

test('one application never holds two times, even with two bookings at once', async () => {
  const d = await screened(5);
  const x = await makeSlot(60), y = await makeSlot(62);
  const results = await Promise.all([interviews.bookSlot(d.token, x.id), interviews.bookSlot(d.token, y.id)]);
  assert.ok(results.every((r: any) => r.ok), JSON.stringify(results));
  assert.equal(await db.interviewSlot.count({ where: { applicationId: d.app.id } }), 1);
});

test('the applicant can change or cancel until 6 hours before; admissions can cancel later', async () => {
  const e = await screened(6);
  const near = await makeSlot(5);
  await holdSlot(near.id, e.app.id, new Date(Date.now() - 86400_000));
  const later = await makeSlot(70);
  assert.deepEqual(await interviews.bookSlot(e.token, later.id), { ok: false, code: 'tooLateToChange' });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: near.id } })).applicationId, e.app.id);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: later.id } })).applicationId, null);
  assert.deepEqual(await interviews.cancelBookingByToken(e.token), { ok: false, code: 'tooLateToChange' });

  const cancelled = await adminActions.cancelInterviewBooking(e.app.id);
  assert.equal(cancelled.success, true, JSON.stringify(cancelled));
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: near.id } })).applicationId, null);
  assert.equal((await current(e.app.id)).interviewDate, null);
  const apology = mails.at(-1)!;
  assert.match(apology.subject, /Interview booking cancelled/);
  assert.match(apology.text, /We are sorry/);
  assert.ok(apology.text.includes(`https://example.test/interview/${e.token}`), 'same link to choose again');

  // Far enough ahead, the applicant cancels by themselves; Google tells the attendees.
  assert.equal((await interviews.bookSlot(e.token, later.id)).ok, true);
  const eventId = (await db.interviewSlot.findUniqueOrThrow({ where: { id: later.id } })).calendarEventId;
  assert.deepEqual(await interviews.cancelBookingByToken(e.token), { ok: true });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: later.id } })).applicationId, null);
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventId, updates: 'all' });
  assert.ok(mails.some(m => m.to === 'admissions@example.test' && /\[CRI interview\] cancelled/.test(m.subject)));
  assert.deepEqual(await interviews.cancelBookingByToken(e.token), { ok: false, code: 'noBooking' });
});

test('an interview whose time has passed moves the application to Interview done, once', async () => {
  const f = await screened(7), g = await screened(8);
  const past = await makeSlot(-2, 60);
  await holdSlot(past.id, f.app.id, new Date(Date.now() - 3 * 86400_000));
  const future = await makeSlot(30);
  assert.equal((await interviews.bookSlot(g.token, future.id)).ok, true);

  const first = await interviews.completePastInterviews(new Date());
  assert.ok(first.completed >= 1, JSON.stringify(first));
  const done = await current(f.app.id);
  assert.deepEqual({ status: done.status, stage: done.stage }, { status: 'PENDING', stage: 'INTERVIEWED' });
  assert.equal(pipeline.stepOf(done.status, done.stage), 'INTERVIEWED');
  assert.equal((await current(g.app.id)).stage, 'INTERVIEW', 'a future interview is left alone');
  assert.equal(await db.userActivity.count({ where: { userId: f.app.userId, adminName: 'Automatic' } }), 1);
  assert.equal(await db.interviewInvite.count({ where: { applicationId: f.app.id, revokedAt: null } }), 0, 'the link stops working');
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: past.id } })).applicationId, f.app.id, 'the interview stays as history');
  const steps = await db.applicationStep.findMany({ where: { applicationId: f.app.id }, orderBy: { order: 'asc' } });
  assert.deepEqual(steps.map(s => s.status), ['COMPLETED', 'COMPLETED', 'COMPLETED', 'IN_PROGRESS']);

  await interviews.completePastInterviews(new Date());
  assert.equal(await db.userActivity.count({ where: { userId: f.app.userId, adminName: 'Automatic' } }), 1, 'idempotent');

  // Back to Passed screening (e.g. the interview did not happen): the old time is detached, nothing completes it again.
  const reopened = await adminActions.setApplicationStep(f.app.id, 'SCREENED', done.updatedAt);
  assert.equal(reopened.success, true, JSON.stringify(reopened));
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: past.id } })).applicationId, null);
  await interviews.completePastInterviews(new Date());
  assert.equal((await current(f.app.id)).stage, 'INTERVIEW');
});

test('one reminder per booking, about a day ahead, never twice', async () => {
  const h = await screened(9), late = await screened(10), retry = await screened(11);
  const now = new Date();
  const soon = await makeSlot(20);
  await holdSlot(soon.id, h.app.id, new Date(now.getTime() - 2 * 86400_000));
  const lateSlot = await makeSlot(21);
  await holdSlot(lateSlot.id, late.app.id, new Date(now.getTime() - H)); // booked less than a day before the start
  const before = mails.length;
  const runs = await Promise.all([interviews.sendDueReminders(now), interviews.sendDueReminders(now)]);
  assert.equal(runs[0].sent + runs[1].sent, 1, JSON.stringify(runs));
  const reminders = mails.slice(before).filter(m => /Interview reminder/.test(m.subject));
  assert.equal(reminders.length, 1);
  assert.ok(JSON.stringify(reminders[0].to).includes(emails(9).account));
  assert.ok((await db.interviewSlot.findUniqueOrThrow({ where: { id: soon.id } })).reminderSentAt);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: lateSlot.id } })).reminderSentAt, null);
  assert.equal((await interviews.sendDueReminders(now)).sent, 0);

  // A failed send gives the claim back for the next run.
  const retrySlot = await makeSlot(22);
  await holdSlot(retrySlot.id, retry.app.id, new Date(now.getTime() - 2 * 86400_000));
  mailFailure = 'send failed';
  try { assert.deepEqual(await interviews.sendDueReminders(now), { sent: 0, failed: 1 }); } finally { mailFailure = null; }
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: retrySlot.id } })).reminderSentAt, null);
  assert.equal((await interviews.sendDueReminders(now)).sent, 1);
});

test('step changes: Enrolled needs the confirmation; going back frees a booked time quietly; forward keeps it', async () => {
  const k = await screened(12);
  const slotK = await makeSlot(80);
  assert.equal((await interviews.bookSlot(k.token, slotK.id)).ok, true);
  const eventK = (await db.interviewSlot.findUniqueOrThrow({ where: { id: slotK.id } })).calendarEventId;
  const mailCount = mails.length;
  const back = await adminActions.setApplicationStep(k.app.id, 'APPLIED', (await current(k.app.id)).updatedAt);
  assert.equal(back.success, true, JSON.stringify(back));
  assert.equal(back.step, 'APPLIED');
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotK.id } })).applicationId, null);
  assert.equal((await current(k.app.id)).interviewDate, null);
  assert.equal(await db.interviewInvite.count({ where: { applicationId: k.app.id, revokedAt: null } }), 0);
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventK, updates: 'none' });
  assert.equal(mails.length, mailCount, 'no email to the applicant');
  const kSteps = await db.applicationStep.findMany({ where: { applicationId: k.app.id }, orderBy: { order: 'asc' } });
  assert.deepEqual(kSteps.map(s => s.status), ['COMPLETED', 'COMPLETED', 'UPCOMING', 'UPCOMING']);

  const m = await screened(13);
  const slotM = await makeSlot(82);
  assert.equal((await interviews.bookSlot(m.token, slotM.id)).ok, true);
  const done = await adminActions.setApplicationStep(m.app.id, 'INTERVIEWED', (await current(m.app.id)).updatedAt);
  assert.equal(done.success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotM.id } })).applicationId, m.app.id, 'kept as history');
  assert.equal(await db.interviewInvite.count({ where: { applicationId: m.app.id, revokedAt: null } }), 0);
  const offered = await adminActions.setApplicationStep(m.app.id, 'OFFERED', done.updatedAt);
  assert.equal(offered.success, true);
  assert.deepEqual({ status: offered.status, stage: offered.stage }, { status: 'ACCEPTED', stage: 'PAYMENT' });
  assert.equal((await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: m.app.userId, programId: programA } } })).status, 'ACCEPTED');
  const stale = await adminActions.setApplicationStep(m.app.id, 'NOT_ACCEPTED', done.updatedAt);
  assert.equal(stale.success, false);
  assert.match(stale.error, /changed since you opened it/);
  const unconfirmed = await adminActions.setApplicationStep(m.app.id, 'ENROLLED', offered.updatedAt, false);
  assert.equal(unconfirmed.success, false);
  assert.match(unconfirmed.error, /Confirm tuition arrangements and registration/);
  const enrolled = await adminActions.setApplicationStep(m.app.id, 'ENROLLED', offered.updatedAt, true);
  assert.equal(enrolled.success, true, JSON.stringify(enrolled));
  assert.equal((await db.enrollment.findUniqueOrThrow({ where: { userId_programId: { userId: m.app.userId, programId: programA } } })).status, 'ONGOING');
  const leave = await adminActions.setApplicationStep(m.app.id, 'NOT_ACCEPTED', enrolled.updatedAt);
  assert.equal(leave.success, false);
  assert.match(leave.error, /active or completed enrollment/);
  assert.equal((await adminActions.setApplicationStep(m.app.id, 'WITHDRAWN', enrolled.updatedAt)).success, false);

  // Passed interview → Not accepted removes the upcoming enrollment; reopening works.
  const n = await makeApplicant(14);
  const nOffer = await adminActions.setApplicationStep(n.id, 'OFFERED', n.updatedAt);
  assert.equal(await db.enrollment.count({ where: { userId: n.userId, programId: programA } }), 1);
  const nNo = await adminActions.setApplicationStep(n.id, 'NOT_ACCEPTED', nOffer.updatedAt);
  assert.equal(nNo.success, true);
  assert.equal(await db.enrollment.count({ where: { userId: n.userId, programId: programA } }), 0);
  const nSteps = await db.applicationStep.findMany({ where: { applicationId: n.id }, orderBy: { order: 'asc' } });
  assert.deepEqual(nSteps.map(s => s.status), ['COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED'], 'interview completed when passing it, kept on decline');
  assert.equal((await adminActions.setApplicationStep(n.id, 'APPLIED', nNo.updatedAt)).success, true);

  // The old single-field editors still work, and odd pairs are refused.
  const legacy = await makeApplicant(15);
  const accepted = await adminActions.updateApplicationStatus(legacy.id, 'ACCEPTED', legacy.updatedAt);
  assert.equal(accepted.success, true);
  assert.equal(accepted.stage, 'PAYMENT');
  await assert.rejects(() => workflow.changeApplication(legacy.id, { status: 'PENDING', stage: 'PAYMENT' }, admin, accepted.updatedAt), /do not belong together/);
  assert.equal((await adminActions.updateApplicationProcessingFields(legacy.id, { stage: 'INTERVIEWED' }, accepted.updatedAt)).success, false);
});

test('interview times are added in batches; overlapping batches are refused, also when sent at once', async () => {
  const date = kstDateKey(new Date(Date.now() + 45 * 86400_000));
  const base = { programId: null, meetingUrl: null, note: null, createdBy: adminId };
  assert.deepEqual(await interviews.createSlots({ ...base, date, from: '10:00', to: '12:00', length: 30, gap: 0 }), { ok: true, created: 4 });
  const clash = await interviews.createSlots({ ...base, date, from: '11:15', to: '13:00', length: 30, gap: 0 });
  assert.equal(clash.ok, false);
  assert.match(clash.error, /overlaps an existing time/);
  assert.deepEqual(await interviews.createSlots({ ...base, date, from: '12:00', to: '13:00', length: 30, gap: 0 }), { ok: true, created: 2 });
  const date2 = kstDateKey(new Date(Date.now() + 46 * 86400_000));
  const race = await Promise.all([
    interviews.createSlots({ ...base, date: date2, from: '10:00', to: '11:00', length: 30, gap: 0 }),
    interviews.createSlots({ ...base, date: date2, from: '10:30', to: '11:30', length: 30, gap: 0 }),
  ]);
  assert.equal(race.filter((r: any) => r.ok).length, 1, JSON.stringify(race));

  // Through the admin form: a fixed link must be https; a booked time cannot be deleted.
  const form = new FormData();
  for (const [name, value] of Object.entries({ date: kstDateKey(new Date(Date.now() + 47 * 86400_000)), from: '09:00', to: '10:00', length: '20', gap: '10', programId: programA, meetingUrl: 'http://insecure.example.test', note: '' })) form.set(name, value);
  assert.match((await interviewActions.createInterviewSlots({}, form)).error, /https/);
  form.set('meetingUrl', 'https://zoom.example.test/j/1');
  assert.deepEqual(await interviewActions.createInterviewSlots({}, form), { ok: true, created: 2 });
  const created = await db.interviewSlot.findMany({ where: { createdBy: adminId, programId: programA } });
  assert.equal(created.length, 2);
  assert.ok(created.every(s => s.meetingUrl === 'https://zoom.example.test/j/1'));
  assert.equal((await interviewActions.deleteInterviewSlot(created[0].id)).success, true);
  const p = await screened(16);
  assert.equal((await interviews.bookSlot(p.token, created[1].id)).ok, true);
  assert.equal((await interviewActions.deleteInterviewSlot(created[1].id)).success, false);
  assert.equal((await interviewActions.cancelSlotBooking(created[1].id)).success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: created[1].id } })).applicationId, null);
});

test('public actions: booking through the page action, rate limit and bad input', async () => {
  const q = await screened(17);
  const slot = await makeSlot(90);
  assert.deepEqual(await interviewActions.bookInterviewTime('not-a-token', slot.id), { ok: false, code: 'invalidLink' });
  const booked = await interviewActions.bookInterviewTime(q.token, slot.id, 'Europe/London');
  assert.equal(booked.ok, true, JSON.stringify(booked));
  assert.equal(booked.slot.startsAt, slot.startsAt.toISOString());
  assert.deepEqual(await interviewActions.cancelInterviewTime(q.token), { ok: true });
  // 20 requests per link per 10 minutes (booking and cancelling together).
  const answers = [];
  for (let i = 0; i < 19; i++) answers.push(await interviewActions.cancelInterviewTime(q.token));
  assert.deepEqual(answers.slice(0, 18).map((a: any) => a.code), Array(18).fill('noBooking'));
  assert.deepEqual(answers[18], { ok: false, code: 'rate' });
});

test('deleting an application frees its time; a booking left by a deleted account is freed by the interviews page', async () => {
  const r = await screened(18), s = await screened(19);
  const slotR = await makeSlot(95), slotS = await makeSlot(97);
  assert.equal((await interviews.bookSlot(r.token, slotR.id)).ok, true);
  assert.equal((await interviews.bookSlot(s.token, slotS.id)).ok, true);
  assert.equal((await adminActions.deleteApplication(r.app.id)).success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotR.id } })).applicationId, null);
  assert.equal(google.deletes.at(-1).sendUpdates, 'none');
  await db.user.delete({ where: { id: s.app.userId } }); // cascades to the application, not to the slot
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotS.id } })).applicationId, s.app.id);
  const board = await interviews.getInterviewBoard();
  const row = board.upcoming.find((slot: any) => slot.id === slotS.id);
  assert.equal(row.booking, null);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotS.id } })).applicationId, null);
});

test('“Started, not submitted” lists drafts without an application for the same program', async () => {
  const mk = async (n: number, reviewer = false) => {
    const id = `iv-${key}-d${n}`;
    await db.user.create({ data: { id, email: `iv-${key}-d${n}@example.test`, role: n === 4 ? 'PARENT' : 'STUDENT', name: `Draft ${n}`, paymentReviewer: reviewer } });
    return id;
  };
  const [d1, d2, d3, d4] = [await mk(1), await mk(2), await mk(3, true), await mk(4)];
  const form = (n: number) => ({ studentFirstName: `Draft${n}`, studentLastName: 'Kim', studentEmail: `iv-${key}-ds${n}@example.test`, studentPhone: '010-0000-0000', parentEmail: `iv-${key}-dp${n}@example.test` });
  await db.applicationDraft.createMany({ data: [
    { userId: d1, programId: programA, formData: form(1), step: 2 },
    { userId: d2, programId: programA, formData: form(2), step: 3 },
    { userId: d3, programId: programA, formData: form(3), step: 1 },
    { userId: d4, programId: programB, formData: form(4), step: 1 },
  ] });
  await db.application.create({ data: { userId: d2, programId: programA } });
  await db.application.create({ data: { userId: d4, programId: programA } });
  assert.equal(await overview.countStartedDrafts({ q: key }), 2);
  const rows = await overview.getStartedDrafts({ q: key });
  assert.deepEqual(rows.map((r: any) => r.userId).sort(), [d1, d4].sort());
  const one = rows.find((r: any) => r.userId === d1);
  assert.deepEqual({ name: one.student.name, email: one.student.email, phone: one.student.phone, program: one.programTitle, step: one.step, role: one.account.role }, { name: 'Draft1 Kim', email: `iv-${key}-ds1@example.test`, phone: '010-0000-0000', program: 'QA Interview Program A', step: 2, role: 'STUDENT' });
  assert.equal(await overview.countStartedDrafts({ q: key, programId: programB }), 1);
  assert.equal(await overview.countStartedDrafts({ q: `${key}-ds1` }), 1, 'search reaches what was typed in the form');
  assert.equal(await overview.countStartedDrafts({ q: `${key}%` }), 0, 'wildcards are taken literally');
});

test('the step query matches stepOf for every pair in the database', async () => {
  const pairs = [
    ['PENDING', 'REVIEW'], ['PENDING', 'INTERVIEW'], ['PENDING', 'INTERVIEWED'], ['PENDING', 'PAYMENT'], ['PENDING', 'ENROLLED'], ['PENDING', 'REJECTED'], ['PENDING', 'ODD'],
    ['ACCEPTED', 'REVIEW'], ['ACCEPTED', 'PAYMENT'], ['ACCEPTED', 'ENROLLED'], ['REJECTED', 'INTERVIEW'], ['REJECTED', 'REJECTED'],
  ];
  const created: Array<{ id: string; status: string; stage: string }> = [];
  for (const [i, [status, stage]] of pairs.entries()) {
    const userId = `iv-${key}-w${i}`;
    await db.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    created.push(await db.application.create({ data: { userId, programId: programC, status, stage } }));
  }
  for (const step of pipeline.PIPELINE_STEPS) {
    const found = await db.application.findMany({ where: { AND: [{ programId: programC }, pipeline.stepWhere(step)] }, select: { id: true } });
    const expected = created.filter(app => pipeline.stepOf(app.status, app.stage) === step).map(app => app.id).sort();
    assert.deepEqual(found.map(app => app.id).sort(), expected, step);
  }
  const grouped = await db.application.groupBy({ by: ['status', 'stage'], where: { programId: programC }, _count: { _all: true } });
  const counts = pipeline.countSteps(grouped.map((row: any) => ({ status: row.status, stage: row.stage, count: row._count._all })));
  assert.deepEqual(counts, { APPLIED: 2, SCREENED: 1, INTERVIEWED: 1, OFFERED: 3, ENROLLED: 2, NOT_ACCEPTED: 3 });
});
