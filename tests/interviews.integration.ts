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

// The browser's cookies as next/headers sees them in server actions and route handlers (the scheduling token lives there).
const cookieJar = new Map<string, string>();
require.cache[require.resolve('next-auth')] = { exports: { getServerSession: async () => session } } as any;
require.cache[require.resolve('next/cache')] = { exports: { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (fn: any) => fn } } as any;
require.cache[require.resolve('next/headers')] = { exports: {
  headers: async () => new Headers(),
  cookies: async () => ({ get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined) }),
} } as any;
require.cache[require.resolve('../src/lib/indexnow')] = { exports: { notifySearchEngines: () => {} } } as any;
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
const userActions = require('../src/app/actions/users');
const programActions = require('../src/app/actions/programs');
const link = require('../src/lib/interview-link');
const sheet = require('../src/lib/admin-sheet');
const { GET: openEmailedLink } = require('../src/app/interview/[token]/route');
const { GET: openFromDashboard } = require('../src/app/interview/open/[applicationId]/route');
const { GET: calendarFile } = require('../src/app/interview/calendar/route');
const { NextRequest } = require('next/server');

const key = randomUUID().replaceAll('-', '').slice(0, 10);
const adminId = `adm-iv-${key}`;
const admin = { id: adminId, name: 'QA Admin' };
const programA = `iv-a-${key}`, programB = `iv-b-${key}`, programC = `iv-c-${key}`, programD = `iv-d-${key}`, programE = `iv-e-${key}`;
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

/** A GET as the browser sends it, with the interview cookie of the jar. */
function browserGet(path: string) {
  const headers = new Headers();
  const jar = cookieJar.get(link.INTERVIEW_COOKIE);
  if (jar) headers.set('cookie', `${link.INTERVIEW_COOKIE}=${jar}`);
  return new NextRequest(`https://example.test${path}`, { headers });
}

/** What the response would leave in the browser's jar. */
function keepCookie(response: Response) {
  const set = response.headers.get('set-cookie');
  const match = set && new RegExp(`${link.INTERVIEW_COOKIE}=([^;]*)`).exec(set);
  if (match) cookieJar.set(link.INTERVIEW_COOKIE, decodeURIComponent(match[1]));
  return set;
}

async function cleanup() {
  const users = await db.user.findMany({ where: { OR: [{ id: { startsWith: `iv-${key}` } }, { id: adminId }] }, select: { id: true } });
  const apps = await db.application.findMany({ where: { OR: [{ userId: { in: users.map(u => u.id) } }, { programId: { in: [programA, programB, programC, programD, programE] } }] }, select: { id: true } });
  await db.interviewInvite.deleteMany({ where: { applicationId: { in: apps.map(a => a.id) } } });
  await db.interviewSlot.deleteMany({ where: { OR: [{ note: { startsWith: 'itest-' } }, { createdBy: { startsWith: 'adm-iv-' } }, { applicationId: { in: apps.map(a => a.id) } }] } });
  await db.contact.deleteMany({ where: { email: { contains: key } } });
  await db.user.deleteMany({ where: { id: { in: users.map(u => u.id) } } });
  await db.program.deleteMany({ where: { id: { in: [programA, programB, programC, programD, programE] } } });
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
    { id: programD, title: 'QA Interview Program D', description: 'Local only', category: 'Winter', status: 'OPEN', endDate: future },
    { id: programE, title: 'QA Interview Program E', description: 'Local only', category: 'Winter', status: 'OPEN', endDate: future },
  ] });
  session = { user: { id: adminId, role: 'ADMIN', name: 'QA Admin' } };
});

after(async () => {
  await cleanup();
  await db.$disconnect();
});

test('pass screening emails a link; resending reuses it; a new link switches the older one off', async () => {
  const app = await makeApplicant(1);
  await makeSlot(36); // an open time, so the family can book something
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

test('no open interview time: pass screening and send link ask first; counts follow the applicant page', async () => {
  // Only this run's open times exist in the disposable database; take them away so program D has none.
  await db.interviewSlot.deleteMany({ where: { applicationId: null, note: SLOT_NOTE } });
  assert.equal(await interviews.openSlotCount(programD), 0, 'no other open time may exist in the test database');
  const app = await makeApplicant(40, programD);
  const refused = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt);
  assert.deepEqual({ success: refused.success, code: refused.code }, { success: false, code: 'noOpenTimes' });
  assert.match(refused.error, /no open interview times for QA Interview Program D/);
  assert.equal((await current(app.id)).stage, 'REVIEW', 'nothing changed');
  assert.equal(await db.interviewInvite.count({ where: { applicationId: app.id } }), 0);

  // Confirmed by the admin: moved and emailed anyway.
  const sent = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, { allowWithoutTimes: true });
  assert.equal(sent.success, true, JSON.stringify(sent));
  assert.equal(sent.emailed, true);
  const resend = await adminActions.sendInterviewLink(app.id);
  assert.equal(resend.code, 'noOpenTimes');
  assert.equal((await adminActions.sendInterviewLink(app.id, { allowWithoutTimes: true })).success, true);

  // Counts use the same rules as the applicant's page: own program or any program, 12+ hours ahead, not taken.
  const own = await makeSlot(30, 30, { programId: programD });
  await makeSlot(31, 30, { programId: programE });
  await makeSlot(6, 30, { programId: programD }); // too soon to book
  assert.equal(await interviews.openSlotCount(programD), 1);
  let counts = await interviews.openSlotCounts([programD, programE, programC]);
  assert.deepEqual([counts.get(programD), counts.get(programE), counts.get(programC)], [1, 1, 0]);
  await makeSlot(32);
  counts = await interviews.openSlotCounts([programD, programE, programC]);
  assert.deepEqual([counts.get(programD), counts.get(programE), counts.get(programC)], [2, 2, 1]);
  assert.deepEqual((await interviews.openSlotsFor({ programId: programD })).map((slot: any) => slot.id).sort(), (await db.interviewSlot.findMany({ where: { note: SLOT_NOTE, applicationId: null, startsAt: { gt: new Date(Date.now() + 12 * H) }, OR: [{ programId: null }, { programId: programD }] }, select: { id: true } })).map(slot => slot.id).sort());
  assert.ok((await interviews.openSlotsFor({ programId: programD })).some((slot: any) => slot.id === own.id));
  assert.equal((await adminActions.sendInterviewLink(app.id)).success, true, 'with open times no confirmation is needed');
});

test('a link whose email failed is not shown as emailed; a later send that works is', async () => {
  await makeSlot(34);
  const app = await makeApplicant(41);
  mailFailure = 'rate_limit_exceeded';
  let result: any;
  try { result = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt); } finally { mailFailure = null; }
  assert.equal(result.success, true, 'the step still moves');
  assert.equal(result.emailed, false);
  assert.match(result.warning, /email was not sent \(rate_limit_exceeded\)/);
  const invite = await db.interviewInvite.findFirstOrThrow({ where: { applicationId: app.id } });
  assert.equal(invite.sentTo, null);
  let info = (await interviews.interviewInfoFor([app.id])).get(app.id);
  assert.equal(info.invite.emailed, false, 'the list says "Link made, not emailed"');

  mailFailure = 'send failed';
  try { assert.equal((await adminActions.sendInterviewLink(app.id)).success, false); } finally { mailFailure = null; }
  assert.equal((await db.interviewInvite.findUniqueOrThrow({ where: { token: invite.token } })).sentTo, null);

  const resent = await adminActions.sendInterviewLink(app.id);
  assert.equal(resent.success, true);
  const after = await db.interviewInvite.findUniqueOrThrow({ where: { token: invite.token } });
  assert.equal(after.sentTo, [emails(41).account, emails(41).student, emails(41).parent].join(', '));
  info = (await interviews.interviewInfoFor([app.id])).get(app.id);
  assert.equal(info.invite.emailed, true);
  assert.equal(info.invite.path, `/interview/open/${app.id}`, 'the dashboards link by application, never by token');
  assert.ok(!info.invite.path.includes(invite.token));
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
  assert.equal(held.bookedTimeZone, winner === a ? 'America/New_York' : null, 'the booking keeps the browser zone for later emails');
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
  assert.match(apology.text, /인터뷰 시간\(.*, 한국 시간\)을 취소/, 'the Korean time says it is Korea time');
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
  await db.interviewSlot.update({ where: { id: soon.id }, data: { bookedTimeZone: 'America/Los_Angeles' } });
  const lateSlot = await makeSlot(21);
  await holdSlot(lateSlot.id, late.app.id, new Date(now.getTime() - H)); // booked less than a day before the start
  const before = mails.length;
  const runs = await Promise.all([interviews.sendDueReminders(now), interviews.sendDueReminders(now)]);
  assert.equal(runs[0].sent + runs[1].sent, 1, JSON.stringify(runs));
  const reminders = mails.slice(before).filter(m => /Interview reminder/.test(m.subject));
  assert.equal(reminders.length, 1);
  assert.ok(JSON.stringify(reminders[0].to).includes(emails(9).account));
  assert.match(reminders[0].text, /현지 시간: .*America\/Los_Angeles/);
  assert.match(reminders[0].text, /Your time: .*America\/Los_Angeles/);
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

test('step changes: Enrolled needs the confirmation; any move away frees a booked time quietly', async () => {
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
  assert.deepEqual(kSteps.map(s => s.status), ['COMPLETED', 'IN_PROGRESS', 'UPCOMING', 'UPCOMING'], 'back to "Under review": the review is in progress again');

  // Forward before the booked time (interviewed another way, or decided without it): the time is released too.
  const m = await screened(13);
  const slotM = await makeSlot(82);
  assert.equal((await interviews.bookSlot(m.token, slotM.id)).ok, true);
  const eventM = (await db.interviewSlot.findUniqueOrThrow({ where: { id: slotM.id } })).calendarEventId;
  const mailsM = mails.length;
  const done = await adminActions.setApplicationStep(m.app.id, 'INTERVIEWED', (await current(m.app.id)).updatedAt);
  assert.equal(done.success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotM.id } })).applicationId, null, 'a time that has not started is freed');
  assert.equal((await current(m.app.id)).interviewDate, null);
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventM, updates: 'none' });
  assert.equal(mails.length, mailsM, 'no email to the applicant');
  assert.ok((await interviews.openSlotsFor({ programId: programA })).some((slot: any) => slot.id === slotM.id), 'offered to others again');
  const audit = await db.userActivity.findFirstOrThrow({ where: { userId: m.app.userId, action: 'STATUS_CHANGE' }, orderBy: { createdAt: 'desc' } });
  assert.match(audit.content!, /Step: Passed screening → Interview done[\s\S]*Booked interview released/);
  assert.equal(await db.interviewInvite.count({ where: { applicationId: m.app.id, revokedAt: null } }), 0);

  // An interview that has started stays attached as history.
  const live = await screened(21);
  const slotLive = await makeSlot(-0.25, 45);
  await holdSlot(slotLive.id, live.app.id, new Date(Date.now() - 86400_000));
  assert.equal((await adminActions.setApplicationStep(live.app.id, 'INTERVIEWED', (await current(live.app.id)).updatedAt)).success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotLive.id } })).applicationId, live.app.id);

  // A future booking left on a later step (data from before this rule) is freed by a move to Not accepted too.
  const old = await screened(22);
  await adminActions.setApplicationStep(old.app.id, 'INTERVIEWED', (await current(old.app.id)).updatedAt);
  const slotOld = await makeSlot(84);
  await holdSlot(slotOld.id, old.app.id, new Date());
  await db.interviewSlot.update({ where: { id: slotOld.id }, data: { calendarEventId: 'evt-left-behind' } });
  assert.equal((await adminActions.setApplicationStep(old.app.id, 'NOT_ACCEPTED', (await current(old.app.id)).updatedAt)).success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotOld.id } })).applicationId, null);
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: 'evt-left-behind', updates: 'none' });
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
  cookieJar.set(link.INTERVIEW_COOKIE, link.rememberInviteToken(undefined, q.token));
  const ref = link.inviteRef(q.token);
  assert.deepEqual(await interviewActions.bookInterviewTime('not-a-ref', slot.id), { ok: false, code: 'invalidLink' });
  assert.deepEqual(await interviewActions.bookInterviewTime(q.token, slot.id), { ok: false, code: 'invalidLink' }, 'the token itself is never sent by the page');
  const booked = await interviewActions.bookInterviewTime(ref, slot.id, 'Europe/London');
  assert.equal(booked.ok, true, JSON.stringify(booked));
  assert.equal(booked.slot.startsAt, slot.startsAt.toISOString());
  assert.deepEqual(await interviewActions.cancelInterviewTime(ref), { ok: true });
  // 20 requests per link per 10 minutes (booking and cancelling together).
  const answers = [];
  for (let i = 0; i < 19; i++) answers.push(await interviewActions.cancelInterviewTime(ref));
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
  const eventS = (await db.interviewSlot.findUniqueOrThrow({ where: { id: slotS.id } })).calendarEventId;
  await db.user.delete({ where: { id: s.app.userId } }); // cascades to the application, not to the slot
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotS.id } })).applicationId, s.app.id);
  const deletes = google.deletes.length;
  const board = await interviews.getInterviewBoard();
  const row = board.upcoming.find((slot: any) => slot.id === slotS.id);
  assert.equal(row.booking, null);
  const freed = await db.interviewSlot.findUniqueOrThrow({ where: { id: slotS.id } });
  assert.deepEqual({ app: freed.applicationId, event: freed.calendarEventId }, { app: null, event: null });
  assert.equal(google.deletes.length, deletes + 1, 'the orphaned Google event is deleted');
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventS, updates: 'none' });
  await Promise.all([interviews.getInterviewBoard(), interviews.releaseOrphanedBookings()]);
  assert.equal(google.deletes.length, deletes + 1, 'never twice');
});

test('deleting an account or a program in the dashboard frees its interview times and deletes their events', async () => {
  const t = await screened(43);
  const slotT = await makeSlot(99);
  assert.equal((await interviews.bookSlot(t.token, slotT.id)).ok, true);
  const eventT = (await db.interviewSlot.findUniqueOrThrow({ where: { id: slotT.id } })).calendarEventId;
  assert.equal((await userActions.deleteUser(t.app.userId)).success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotT.id } })).applicationId, null);
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventT, updates: 'none' });

  const u = await screened(44, programE);
  const slotU = await makeSlot(101, 30, { programId: programE });
  assert.equal((await interviews.bookSlot(u.token, slotU.id)).ok, true);
  const eventU = (await db.interviewSlot.findUniqueOrThrow({ where: { id: slotU.id } })).calendarEventId;
  const openE = await makeSlot(103, 30, { programId: programE });
  const anyProgram = await makeSlot(105);
  assert.equal((await programActions.deleteProgram(programE)).success, true);
  assert.equal(await db.interviewSlot.count({ where: { id: { in: [slotU.id, openE.id] } } }), 0, "the program's own times go with it");
  assert.equal(await db.interviewSlot.count({ where: { id: anyProgram.id } }), 1);
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventU, updates: 'none' });
});

test('a mistaken decline, reopened: the applicant tracker follows the step again', async () => {
  const app = await makeApplicant(42);
  const statuses = async () => (await db.applicationStep.findMany({ where: { applicationId: app.id }, orderBy: { order: 'asc' } })).map(step => step.status);
  const no = await adminActions.setApplicationStep(app.id, 'NOT_ACCEPTED', app.updatedAt);
  assert.deepEqual(await statuses(), ['COMPLETED', 'COMPLETED', 'WAIVED', 'COMPLETED']);
  const back = await adminActions.setApplicationStep(app.id, 'APPLIED', no.updatedAt);
  assert.deepEqual(await statuses(), ['COMPLETED', 'IN_PROGRESS', 'UPCOMING', 'UPCOMING'], 'matches the "Under review" badge');
  const screenedAgain = await adminActions.setApplicationStep(app.id, 'SCREENED', back.updatedAt);
  assert.deepEqual(await statuses(), ['COMPLETED', 'COMPLETED', 'IN_PROGRESS', 'UPCOMING']);
  const done = await adminActions.setApplicationStep(app.id, 'INTERVIEWED', screenedAgain.updatedAt);
  assert.deepEqual(await statuses(), ['COMPLETED', 'COMPLETED', 'COMPLETED', 'IN_PROGRESS']);
  // An interview step an administrator waived stays waived.
  const interviewStep = await db.applicationStep.findFirstOrThrow({ where: { applicationId: app.id, title: 'Admissions Interview' } });
  assert.equal((await adminActions.updateApplicationStepStatus(interviewStep.id, 'WAIVED')).success, true);
  await adminActions.setApplicationStep(app.id, 'OFFERED', done.updatedAt);
  assert.deepEqual(await statuses(), ['COMPLETED', 'COMPLETED', 'WAIVED', 'COMPLETED']);
});

test('the emailed link keeps the token out of every page address; the page and its actions read it from the cookie', async () => {
  cookieJar.clear();
  const v = await screened(45);
  const slot = await makeSlot(107);
  const opened = await openEmailedLink(browserGet(`/interview/${v.token}`), { params: Promise.resolve({ token: v.token }) });
  assert.equal(opened.status, 303);
  const ref = link.inviteRef(v.token);
  assert.equal(opened.headers.get('location'), `https://example.test/interview?v=${ref}`);
  assert.ok(!opened.headers.get('location')!.includes(v.token));
  assert.equal(opened.headers.get('referrer-policy'), 'no-referrer');
  const setCookie = keepCookie(opened)!;
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Path=\/interview/);
  assert.match(setCookie, /SameSite=lax/i);
  assert.deepEqual(link.readInviteTokens(cookieJar.get(link.INTERVIEW_COOKIE)), [v.token]);
  const bad = await openEmailedLink(browserGet('/interview/short'), { params: Promise.resolve({ token: 'short' }) });
  assert.equal(bad.headers.get('location'), 'https://example.test/interview?link=invalid');
  assert.equal(bad.headers.get('set-cookie'), null);

  // The page names the link by ref; the actions and the calendar file take the token from the cookie.
  const booked = await interviewActions.bookInterviewTime(ref, slot.id, 'Asia/Tokyo');
  assert.equal(booked.ok, true, JSON.stringify(booked));
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slot.id } })).bookedTimeZone, 'Asia/Tokyo');
  const ics = await calendarFile(new Request(`https://example.test/interview/calendar?v=${ref}`));
  assert.equal(ics.status, 200);
  assert.match(await ics.text(), /^BEGIN:VCALENDAR/);
  // The same address in a browser without the cookie (a copied address bar) opens nothing.
  const saved = cookieJar.get(link.INTERVIEW_COOKIE)!;
  cookieJar.clear();
  assert.equal((await calendarFile(new Request(`https://example.test/interview/calendar?v=${ref}`))).status, 404);
  assert.deepEqual(await interviewActions.cancelInterviewTime(ref), { ok: false, code: 'invalidLink' });
  cookieJar.set(link.INTERVIEW_COOKIE, saved);

  // A second application's link in the same browser: both stay usable, each by its own ref.
  const w = await screened(46);
  keepCookie(await openEmailedLink(browserGet(`/interview/${w.token}`), { params: Promise.resolve({ token: w.token }) }));
  assert.deepEqual(link.readInviteTokens(cookieJar.get(link.INTERVIEW_COOKIE)), [w.token, v.token]);
  assert.deepEqual(await interviewActions.cancelInterviewTime(link.inviteRef(w.token)), { ok: false, code: 'noBooking' });
  assert.deepEqual(await interviewActions.cancelInterviewTime(ref), { ok: true });
});

test('the dashboard button opens the interview page by application, for the applicant and their guardian only', async () => {
  cookieJar.clear();
  const x = await screened(47);
  const call = (id: string) => openFromDashboard(browserGet(`/interview/open/${id}`), { params: Promise.resolve({ applicationId: id }) });
  try {
    session = null;
    let res = await call(x.app.id);
    assert.equal(res.headers.get('location'), `https://example.test/auth/login?callbackUrl=${encodeURIComponent(`/interview/open/${x.app.id}`)}`);
    session = { user: { id: x.app.userId, role: 'STUDENT' } };
    res = await call(x.app.id);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), `https://example.test/interview?v=${link.inviteRef(x.token)}`);
    keepCookie(res);
    assert.deepEqual(link.readInviteTokens(cookieJar.get(link.INTERVIEW_COOKIE)), [x.token]);

    cookieJar.clear();
    const other = `iv-${key}-other`, guardian = `iv-${key}-guardian`;
    await db.user.createMany({ data: [{ id: other, email: `${other}@example.test`, role: 'STUDENT' }, { id: guardian, email: `${guardian}@example.test`, role: 'PARENT' }] });
    session = { user: { id: other, role: 'STUDENT' } };
    res = await call(x.app.id);
    assert.equal(res.headers.get('location'), 'https://example.test/dashboard');
    assert.equal(res.headers.get('set-cookie'), null);
    await db.user.update({ where: { id: x.app.userId }, data: { parentId: guardian } });
    session = { user: { id: guardian, role: 'PARENT' } };
    res = await call(x.app.id);
    assert.equal(res.headers.get('location'), `https://example.test/interview?v=${link.inviteRef(x.token)}`);
  } finally {
    session = { user: { id: adminId, role: 'ADMIN', name: 'QA Admin' } };
  }
});

test('the sheet shows the booking and the link; a booked interview date cannot be typed over', async () => {
  const y = await screened(48);
  const slot = await makeSlot(109);
  assert.equal((await interviews.bookSlot(y.token, slot.id)).ok, true);
  const refused = await adminActions.updateApplicationProcessingFields(y.app.id, { interviewDate: new Date('2026-12-30') }, (await current(y.app.id)).updatedAt);
  assert.equal(refused.success, false);
  assert.match(refused.error, /booked interview/);
  assert.equal((await current(y.app.id)).interviewDate?.getTime(), slot.startsAt.getTime());
  const data = await sheet.getApplicationsSheetData();
  const row = data.rows.find((r: any) => r.id === y.app.id);
  assert.deepEqual(row.interview.slot, { startsAt: slot.startsAt.toISOString(), endsAt: slot.endsAt.toISOString() });
  assert.equal(row.interview.link, 'emailed');
  assert.ok(row.interview.linkSentAt);
  assert.equal(typeof row.openTimes, 'number');
  const z = await makeApplicant(49);
  assert.equal((await adminActions.updateApplicationProcessingFields(z.id, { interviewDate: new Date('2026-12-30') }, z.updatedAt)).success, true, 'without a booking the date stays editable');
});

test('applications screened before the links: listed for the owner; the applicant sees the date set by hand, not a promised link', async () => {
  const legacy = async (n: number, interviewDate: Date | null) => {
    const app = await makeApplicant(n);
    return db.application.update({ where: { id: app.id }, data: { stage: 'INTERVIEW', interviewDate } });
  };
  const past = await legacy(50, new Date(Date.now() - 3 * 86400_000));
  const future = await legacy(51, new Date(Date.now() + 5 * 86400_000));
  const none = await legacy(52, null);
  const linked = await screened(53);
  const ids = [past.id, future.id, none.id, linked.app.id];
  const rows = (await interviews.screenedWithoutLinks()).filter((row: any) => ids.includes(row.id));
  assert.deepEqual(rows.map((row: any) => `${row.id}:${row.dayOver}`).sort(), [`${past.id}:true`, `${future.id}:false`, `${none.id}:false`].sort());
  const info = await interviews.interviewInfoFor([past.id, none.id, linked.app.id]);
  assert.deepEqual(interviews.applicantInterviewView('SCREENED', info.get(past.id)), { chooseUrl: null, booked: null, manual: { date: past.interviewDate!.toISOString(), over: true } });
  const ahead = (await interviews.interviewInfoFor([future.id])).get(future.id);
  assert.deepEqual(interviews.applicantInterviewView('SCREENED', ahead).manual, { date: future.interviewDate!.toISOString(), over: false });
  assert.deepEqual(interviews.applicantInterviewView('SCREENED', info.get(none.id)), { chooseUrl: null, booked: null, manual: null });
  assert.equal(interviews.applicantInterviewView('SCREENED', info.get(linked.app.id)).chooseUrl, `/interview/open/${linked.app.id}`);
  // What scripts/interview-stage-check.ts --apply does with a past one.
  await workflow.changeApplicationStep(past.id, 'INTERVIEWED', { id: 'script', name: 'Interview stage check' }, past.updatedAt);
  assert.ok(!(await interviews.screenedWithoutLinks()).some((row: any) => row.id === past.id));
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
