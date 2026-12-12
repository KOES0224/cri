/**
 * Interview scheduling and the application pipeline against a disposable LOCAL PostgreSQL database with the current
 * schema. Email (src/lib/notify) and Google Calendar (googleapis) are replaced with recorders, so nothing leaves the
 * machine. Run: DATABASE_URL=postgresql://…@127.0.0.1:…/… npx tsx --test tests/interviews.integration.ts
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
// Pure (no mocked module behind it), so it can load before the mocks below.
import { formatSlotIn } from '../src/lib/time-zones';
const url = new URL(process.env.DATABASE_URL || 'http://missing');
if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Integration tests require a disposable LOCAL database.');

const H = 3600_000;
process.env.GOOGLE_CALENDAR_CLIENT_ID = 'test-client';
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-secret';
process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = 'test-refresh';
delete process.env.GOOGLE_CALENDAR_ID;
// No default interview link unless a test sets one (withDefaultLink puts the earlier value back).
delete process.env.INTERVIEW_MEETING_URL;

let session: any = null;
type Mail = { to: string | string[]; subject: string; text: string; idempotencyKey?: string; attachments?: Array<{ filename: string; content: string }> };
const mails: Mail[] = [];
let mailFailure: string | null = null;
// `holdNext`: the next event insert waits for this promise (a booking whose calendar step is still running);
// `held` counts the inserts that have started waiting.
const google = { inserts: [] as any[], patches: [] as any[], deletes: [] as any[], fail: false, holdNext: null as Promise<void> | null, held: 0 };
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
      const hold = google.holdNext;
      google.holdNext = null;
      if (hold) { google.held++; await hold; }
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
const { kstDateKey, formatSlotEn, formatSlotKo, formatSlotPlainEn } = require('../src/lib/interview-slots');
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
const { isValidElement } = require('react');
const InterviewPage = require('../src/app/interview/page').default;
const InterviewPicker = require('../src/app/interview/InterviewPicker').default;
const { GOOGLE_EMAILS_GUESTS } = require('../src/lib/google-calendar');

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

/**
 * `form` overrides what the applicant typed (the student's name, for the tests of how emails print it). The default
 * name "Test<n> Student" holds a digit: admin screens and notices show it as typed, while emails to the family leave
 * it out (a letter name has letters only: letterName in src/lib/admission-offer.ts).
 */
async function makeApplicant(n: number, programId = programA, form: Record<string, unknown> = {}) {
  const e = emails(n);
  const userId = `iv-${key}-u${n}`;
  await db.user.create({ data: { id: userId, email: e.account, role: 'STUDENT', name: `Account ${n}` } });
  return db.application.create({ data: {
    userId, programId, status: 'PENDING', stage: 'REVIEW',
    // The parent email repeats the student one in upper case once, to check de-duplication.
    content: JSON.stringify({ studentFirstName: `Test${n}`, studentLastName: 'Student', studentEmail: e.student, parentEmail: n === 2 ? e.student.toUpperCase() : e.parent, ...form }),
    steps: { create: STANDARD_STEPS },
  } });
}

async function current(id: string) {
  return db.application.findUniqueOrThrow({ where: { id } });
}

async function makeSlot(hoursFromNow: number, minutes = 30, extra: Record<string, unknown> = {}) {
  const startsAt = new Date(Math.round((Date.now() + hoursFromNow * H) / 60_000) * 60_000);
  return db.interviewSlot.create({ data: { startsAt, endsAt: new Date(startsAt.getTime() + minutes * 60_000), note: SLOT_NOTE, ...extra } });
}

/**
 * An application at Passed screening with an emailed link offering `offered` (a link needs at least one time; without
 * any named, a time of its own about 200 days ahead, for its program).
 */
async function screened(n: number, programId = programA, offered: Array<{ id: string }> = []) {
  const app = await makeApplicant(n, programId);
  await workflow.changeApplicationStep(app.id, 'SCREENED', admin, app.updatedAt);
  const times = offered.length ? offered : [await makeSlot(24 * 200 + n, 30, programId === programA ? {} : { programId })];
  const invite = await interviews.sendInvite(app.id, times.map(time => time.id), { createdBy: adminId });
  return { app, token: invite.token as string };
}

/** Adds times to the application's live link, keeping the ones it offers (what "Change offered times" saves). */
async function offer(app: { id: string }, ...slots: Array<{ id: string }>) {
  const live = await interviews.activeInvite(app.id);
  return interviews.createInvite(app.id, [...(live?.slotIds ?? []), ...slots.map(slot => slot.id)], { createdBy: adminId });
}

async function offeredIds(token: string): Promise<string[]> {
  return [...(await db.interviewInvite.findUniqueOrThrow({ where: { token } })).slotIds].sort();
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

test('pass screening emails the offered times; new times keep the link and replace the set; a switched-off link stops', async () => {
  const app = await makeApplicant(1);
  const t1 = await makeSlot(36), t2 = await makeSlot(37), t3 = await makeSlot(38);
  const result = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, [t1.id, t2.id]);
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.step, 'SCREENED');
  assert.equal(result.emailed, true);
  assert.deepEqual({ offered: result.offered, dropped: result.dropped }, { offered: 2, dropped: 0 });
  const row = await current(app.id);
  assert.deepEqual({ status: row.status, stage: row.stage }, { status: 'PENDING', stage: 'INTERVIEW' });
  const invites = await db.interviewInvite.findMany({ where: { applicationId: app.id } });
  assert.equal(invites.length, 1);
  const token = invites[0].token;
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await offeredIds(token), [t1.id, t2.id].sort());
  const e = emails(1);
  assert.equal(invites[0].sentTo, [e.account, e.student, e.parent].join(', '));
  const mail = mails.at(-1)!;
  assert.deepEqual(mail.to, [e.account, e.student, e.parent]);
  assert.match(mail.subject, /Interview invitation/);
  assert.match(mail.text, /1차 서류 심사에 합격하셨습니다\. 축하드립니다/);
  assert.ok(mail.text.includes(`https://example.test/interview/${token}`));
  assert.ok(mail.text.indexOf('안녕하세요') < mail.text.indexOf('Hello from CRI'), 'Korean first, then English');
  assert.ok(mail.idempotencyKey);
  // The offered times, in Korea time, in both parts; nothing else from the pool.
  const [ko, en] = mail.text.split('Hello from CRI');
  for (const slot of [t1, t2]) {
    assert.ok(ko.includes(`- ${formatSlotKo(slot.startsAt, slot.endsAt)}`), 'Korean list');
    assert.ok(en.includes(`- ${formatSlotPlainEn(slot.startsAt, slot.endsAt)}`), 'English list');
  }
  assert.ok(!mail.text.includes(formatSlotPlainEn(t3.startsAt, t3.endsAt)));
  // No default interview link is set and these times have none: the neutral "online interview", no word of Zoom.
  assert.ok(ko.includes('다음 단계는 짧은 온라인 인터뷰입니다. 아래 시간 가운데 편하신 시간을 골라 주세요 (한국 시간 기준).'), ko);
  assert.ok(en.includes('The next step is a short online interview. These are the times you can choose from (Korea time):'), en);
  assert.ok(!/zoom/i.test(mail.text));
  // "No time works" is answered by a person: the family is asked for days and times that do.
  assert.ok(ko.includes('- 맞는 시간이 없으시면 가능하신 요일과 시간대를 두세 가지 적어 이 메일에 회신해 주세요. 입학팀 담당자가 직접 시간을 조율해 드립니다.'), ko);
  assert.ok(en.includes('- If none of the times work, reply to this email with two or three days and times that do. A member of the admissions team will arrange a time with you directly.'), en);
  // The applicant's tracker follows: review done, interview in progress.
  const steps = await db.applicationStep.findMany({ where: { applicationId: app.id }, orderBy: { order: 'asc' } });
  assert.deepEqual(steps.map(s => s.status), ['COMPLETED', 'COMPLETED', 'IN_PROGRESS', 'UPCOMING']);
  const audit = await db.userActivity.findFirstOrThrow({ where: { userId: app.userId, action: 'STATUS_CHANGE' } });
  assert.match(audit.content!, /Step: Applied → Passed screening/);

  // New times on the same link: the same token, the set replaced, and a new email (a new idempotency key).
  const resent = await adminActions.sendInterviewLink(app.id, [t2.id, t3.id]);
  assert.equal(resent.success, true, JSON.stringify(resent));
  assert.equal(resent.url, `https://example.test/interview/${token}`);
  assert.deepEqual(await offeredIds(token), [t2.id, t3.id].sort());
  const second = mails.at(-1)!;
  assert.notEqual(second.idempotencyKey, mail.idempotencyKey, 'a changed selection is a new email');
  assert.ok(second.text.includes(formatSlotKo(t3.startsAt, t3.endsAt)) && !second.text.includes(formatSlotKo(t1.startsAt, t1.endsAt)));
  // Not a second acceptance letter: new times that replace the earlier ones, without the congratulation.
  assert.equal(second.subject, '[CRI] 인터뷰 시간 새로 안내 / New interview times');
  assert.ok(!/축하|Congratulations|passed our first review/.test(second.text), 'no second congratulation');
  // "Test1 Student" holds a digit, so the family's email is worded without a name (the name tests are further down).
  // A CRI interview with the course in brackets: never "<course title> 인터뷰", which is what the university's own interview is called.
  assert.match(second.text, /\nCRI 입학 인터뷰\(QA Interview Program A 과정\) 시간을 새로 안내해 드립니다\. 이전에 안내해 드린 시간 대신 아래 시간 가운데/);
  assert.ok(second.text.includes('Here are new times for your CRI admissions interview (QA Interview Program A course). They replace the times we sent before'), second.text);
  assert.ok(!second.text.includes('Test1'));
  assert.match(second.text, /They replace the times we sent before/);
  assert.ok(second.text.includes(`https://example.test/interview/${token}`));
  // The follow-ups carry the same "no time works" line.
  assert.ok(second.text.includes('가능하신 요일과 시간대를 두세 가지 적어 이 메일에 회신해 주세요') && second.text.includes('reply to this email with two or three days and times that do'));
  // The same times once more ("Resend link"): given again, not as new times.
  const resentSame = await adminActions.sendInterviewLink(app.id, [t3.id, t2.id]);
  assert.equal(resentSame.success, true, JSON.stringify(resentSame));
  const third = mails.at(-1)!;
  assert.equal(third.subject, '[CRI] 인터뷰 시간 다시 안내 / Interview times');
  assert.ok(!/축하|Congratulations|replace/.test(third.text));
  assert.match(third.text, /Here again are the times you can choose from/);
  assert.ok(third.text.includes('가능하신 요일과 시간대를 두세 가지 적어 이 메일에 회신해 주세요') && third.text.includes('reply to this email with two or three days and times that do'));
  assert.notEqual(third.idempotencyKey, second.idempotencyKey, 'another kind of email, another key');
  assert.equal(await db.interviewInvite.count({ where: { applicationId: app.id, revokedAt: null } }), 1);
  // Copy link: the same address, now offering only what was ticked; nothing is emailed.
  const before = mails.length;
  const copied = await adminActions.getInterviewLink(app.id, [t3.id]);
  assert.equal(copied.success, true, JSON.stringify(copied));
  assert.equal(copied.url, resent.url);
  assert.equal(copied.offered, 1);
  assert.deepEqual(await offeredIds(token), [t3.id]);
  assert.equal(mails.length, before);
  assert.equal((await interviews.createInvite(app.id, [t1.id], { createdBy: adminId })).token, token, 'a live link is never replaced');

  // Leaving Passed screening switches the link off; offering times again makes a new one, and the old one cannot book.
  const back = await adminActions.setApplicationStep(app.id, 'APPLIED', (await current(app.id)).updatedAt);
  assert.equal(back.success, true, JSON.stringify(back));
  assert.ok((await db.interviewInvite.findUniqueOrThrow({ where: { token } })).revokedAt);
  const again = await adminActions.passScreeningAndSendInvite(app.id, back.updatedAt, [t1.id]);
  assert.equal(again.success, true, JSON.stringify(again));
  const fresh = await interviews.activeInvite(app.id);
  assert.notEqual(fresh.token, token);
  assert.equal(again.url, `https://example.test/interview/${fresh.token}`);
  assert.deepEqual(fresh.slotIds, [t1.id]);
  assert.match(mails.at(-1)!.subject, /Interview invitation/, 'a new link starts with the invitation again');
  assert.deepEqual(await interviews.bookSlot(token, t1.id), { ok: false, code: 'linkInactive' });

  // Only Applied or Passed screening get a link.
  const declined = await makeApplicant(20);
  await workflow.changeApplicationStep(declined.id, 'NOT_ACCEPTED', admin, declined.updatedAt);
  const refused = await adminActions.passScreeningAndSendInvite(declined.id, (await current(declined.id)).updatedAt, [t2.id]);
  assert.equal(refused.success, false);
});

test('the invitation lists at most 12 times, then says how many more', async () => {
  const many = [];
  for (let i = 0; i < 14; i++) many.push(await makeSlot(24 * 150 + i));
  const app = await makeApplicant(54);
  const result = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, many.map(slot => slot.id));
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.offered, 14);
  const mail = mails.at(-1)!;
  assert.equal((mail.text.match(/^- 20\d\d년 /gm) ?? []).length, 12);
  assert.ok(mail.text.includes('- 외 2개'));
  assert.ok(mail.text.includes('- and 2 more'));
  assert.ok(mail.text.includes(formatSlotKo(many[11].startsAt, many[11].endsAt)) && !mail.text.includes(formatSlotKo(many[12].startsAt, many[12].endsAt)), 'the earliest twelve');
});

test('no link without an offered time that can be booked; the offered ids are checked against the pool', async () => {
  const app = await makeApplicant(40, programD);
  const holder = await makeApplicant(39, programD);
  const booked = await makeSlot(30, 30, { programId: programD });
  await holdSlot(booked.id, holder.id, new Date());
  const tooSoon = await makeSlot(6, 30, { programId: programD });
  const otherProgram = await makeSlot(31, 30, { programId: programE });
  const deleted = await makeSlot(32, 30, { programId: programD });
  await db.interviewSlot.delete({ where: { id: deleted.id } });
  // Nothing ticked, junk, or only times that cannot be booked: refused, and nothing changes.
  for (const ids of [[], ['not a slot id!'], [booked.id, tooSoon.id, otherProgram.id, deleted.id]] as string[][]) {
    const refused = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, ids);
    assert.equal(refused.success, false, JSON.stringify(ids));
  }
  assert.match((await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, [])).error, /Choose at least one interview time/);
  assert.match((await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, [booked.id, tooSoon.id])).error, /None of the chosen times can be offered/);
  const tooMany = Array.from({ length: 51 }, (_, i) => `c${String(i).padStart(24, '0')}`);
  assert.match((await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, tooMany)).error, /at most 50 times/);
  assert.equal((await current(app.id)).stage, 'REVIEW', 'nothing changed');
  assert.equal(await db.interviewInvite.count({ where: { applicationId: app.id } }), 0);

  // Bookable ones among the others: kept (its program's and any program's); the rest left out and counted.
  const own = await makeSlot(33, 30, { programId: programD }), any = await makeSlot(34);
  const sent = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, [own.id, any.id, booked.id, tooSoon.id, otherProgram.id, deleted.id, own.id]);
  assert.equal(sent.success, true, JSON.stringify(sent));
  assert.deepEqual({ offered: sent.offered, dropped: sent.dropped, emailed: sent.emailed }, { offered: 2, dropped: 4, emailed: true });
  const invite = await interviews.activeInvite(app.id);
  assert.deepEqual([...invite.slotIds].sort(), [own.id, any.id].sort());
  const check = await interviews.checkOfferedTimes(programD, [own.id, any.id, booked.id, tooSoon.id, otherProgram.id]);
  assert.deepEqual({ ok: check.ok, ids: [...check.ids].sort(), dropped: check.dropped }, { ok: true, ids: [own.id, any.id].sort(), dropped: 3 });

  // At Passed screening too: email, copy and the library refuse an empty or unusable choice and keep the link's times.
  assert.equal((await adminActions.sendInterviewLink(app.id, [])).success, false);
  assert.equal((await adminActions.getInterviewLink(app.id, [booked.id, otherProgram.id])).success, false);
  await assert.rejects(() => interviews.sendInvite(app.id, []), /Choose at least one interview time/);
  await assert.rejects(() => interviews.ensureInvite(app.id, [tooSoon.id]), /None of the chosen times can be offered/);
  await assert.rejects(() => interviews.createInvite(app.id, []), /Choose at least one interview time/);
  assert.deepEqual(await offeredIds(invite.token), [own.id, any.id].sort(), 'unchanged');
  // Admins only.
  session = { user: { id: holder.userId, role: 'STUDENT' } };
  try {
    assert.equal((await adminActions.sendInterviewLink(app.id, [own.id])).success, false);
    assert.equal((await adminActions.getInterviewLink(app.id, [own.id])).success, false);
    assert.equal((await adminActions.getInterviewOffer(app.id)).success, false);
    assert.equal((await adminActions.addInterviewTimes({ date: kstDateKey(new Date(Date.now() + 60 * 86400_000)), from: '10:00', to: '11:00', length: 30, gap: 0 })).success, false);
  } finally {
    session = { user: { id: adminId, role: 'ADMIN', name: 'QA Admin' } };
  }
});

test('a link whose email failed is not shown as emailed; a later send that works is', async () => {
  const slot = await makeSlot(34);
  const app = await makeApplicant(41);
  mailFailure = 'rate_limit_exceeded';
  let result: any;
  try { result = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, [slot.id]); } finally { mailFailure = null; }
  assert.equal(result.success, true, 'the step still moves');
  assert.equal(result.emailed, false);
  assert.match(result.warning, /email was not sent \(rate_limit_exceeded\)/);
  const invite = await db.interviewInvite.findFirstOrThrow({ where: { applicationId: app.id } });
  assert.equal(invite.sentTo, null);
  assert.deepEqual(invite.slotIds, [slot.id], 'the offered times are saved even when the email failed');
  let info = (await interviews.interviewInfoFor([app.id])).get(app.id);
  assert.equal(info.invite.emailed, false, 'the list says "Link made, not emailed"');

  mailFailure = 'send failed';
  try { assert.equal((await adminActions.sendInterviewLink(app.id, [slot.id])).success, false); } finally { mailFailure = null; }
  assert.equal((await db.interviewInvite.findUniqueOrThrow({ where: { token: invite.token } })).sentTo, null);

  const resent = await adminActions.sendInterviewLink(app.id, [slot.id]);
  assert.equal(resent.success, true);
  assert.match(mails.at(-1)!.subject, /Interview invitation/, 'the first email that went out is the invitation');
  const after = await db.interviewInvite.findUniqueOrThrow({ where: { token: invite.token } });
  assert.equal(after.sentTo, [emails(41).account, emails(41).student, emails(41).parent].join(', '));
  info = (await interviews.interviewInfoFor([app.id])).get(app.id);
  assert.equal(info.invite.emailed, true);
  assert.equal(info.invite.path, `/interview/open/${app.id}`, 'the dashboards link by application, never by token');
  assert.ok(!info.invite.path.includes(invite.token));
});

test('two applicants claiming the same time: exactly one wins and gets the calendar event', async () => {
  const slot = await makeSlot(48);
  const a = await screened(2, programA, [slot]), b = await screened(3, programA, [slot]);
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
  // One sender: Google emails the family nothing of its own (they stay guests of the event, so Meet admits them).
  assert.equal(insert.sendUpdates, 'none');
  assert.deepEqual(insert.requestBody.attendees.map((guest: any) => guest.email), winner === a ? [emails(2).account, emails(2).student] : [emails(3).account, emails(3).student, emails(3).parent]);
  assert.equal(insert.conferenceDataVersion, 1);
  assert.ok(insert.requestBody.conferenceData.createRequest.requestId);
  assert.equal(insert.requestBody.start.timeZone, 'Asia/Seoul');
  const confirmation = mails.find(m => /Interview confirmed/.test(m.subject) && JSON.stringify(m.to).includes(`u${winner === a ? 2 : 3}@`))!;
  assert.ok(confirmation, 'confirmation sent');
  // So the site's own confirmation always carries the calendar file, also when a Google event exists.
  assert.equal(confirmation.attachments?.[0].filename, 'cri-interview.ics');
  const attached = Buffer.from(confirmation.attachments![0].content, 'base64').toString('utf8');
  assert.match(attached, /^BEGIN:VCALENDAR\r\n/);
  assert.ok(attached.replace(/\r\n /g, '').includes(`LOCATION:${held.meetLink}`), attached);
  assert.ok(!/Google 캘린더 초대장|Google Calendar has sent you an invitation/.test(confirmation.text));
  assert.ok(confirmation.text.includes('첨부한 일정 파일(.ics)을 열면 캘린더에 추가할 수 있습니다.') && confirmation.text.includes('Open the attached .ics file to add the interview to your calendar.'));
  assert.ok(confirmation.text.includes(held.meetLink!));
  assert.ok(!/zoom/i.test(confirmation.text), 'a Google Meet link: nothing about Zoom');
  if (winner === a) {
    // Student and (upper-case duplicate) parent email collapse into one recipient.
    assert.deepEqual(confirmation.to, [emails(2).account, emails(2).student]);
    // The time in the zone the applicant chose, named after it.
    assert.ok(confirmation.text.includes(`\n미국 동부 시간: ${formatSlotIn(slot.startsAt, slot.endsAt, 'America/New_York', 'ko')}\n`), confirmation.text);
    assert.ok(confirmation.text.includes(`\nUS Eastern time: ${formatSlotIn(slot.startsAt, slot.endsAt, 'America/New_York', 'en')}\n`), confirmation.text);
    assert.ok(!/현지 시간|Your time|America\/New_York/.test(confirmation.text));
  }
  assert.ok(mails.some(m => m.to === 'admissions@example.test' && /\[CRI interview\] booked/.test(m.subject)));
});

test('moving a booking frees the old time; the same time is a no-op; 12-hour lead and program are enforced', async () => {
  const c = await screened(4);
  const s1 = await makeSlot(50), s2 = await makeSlot(52);
  await offer(c.app, s1, s2);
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
  assert.equal(google.patches.at(-1).sendUpdates, 'none', 'the move is told by the site\'s email, not by Google');
  assert.equal(now.meetLink, (await interviews.interviewInfoFor([c.app.id])).get(c.app.id).slot.meetingLink, 'the Meet room moved with the booking');
  assert.match(now.meetLink ?? '', /^https:\/\/meet\.google\.com\//);
  assert.equal((await current(c.app.id)).interviewDate?.getTime(), s2.startsAt.getTime());
  assert.ok(mails.some(m => /Interview time changed/.test(m.subject)));

  // Even on the link (written there directly, past the offer checks), a time too soon or of another program is refused.
  const tooSoon = await makeSlot(10);
  const otherProgram = await makeSlot(54, 30, { programId: programB });
  await offer(c.app, tooSoon, otherProgram);
  assert.deepEqual(await interviews.bookSlot(c.token, tooSoon.id), { ok: false, code: 'slotTaken' });
  assert.deepEqual(await interviews.bookSlot(c.token, otherProgram.id), { ok: false, code: 'slotTaken' });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: s2.id } })).applicationId, c.app.id, 'a refused change keeps the booking');
  const own = (await interviews.openSlotsFor({ programId: programA }, (await interviews.activeInvite(c.app.id)).slotIds)).map((s: any) => s.id);
  assert.ok(!own.includes(tooSoon.id) && !own.includes(otherProgram.id) && !own.includes(s2.id) && own.includes(s1.id));

  // Google down: the booking still stands and the email carries an .ics file instead.
  google.fail = true;
  try {
    const s3 = await makeSlot(56, 30, { meetingUrl: 'https://zoom.example.test/j/123' });
    await offer(c.app, s3);
    const viaFile = await interviews.bookSlot(c.token, s3.id);
    assert.equal(viaFile.ok, true);
    assert.equal(viaFile.slot.meetingLink, 'https://zoom.example.test/j/123');
    const mail = mails.at(-2)!;
    assert.match(mail.subject, /Interview time changed/);
    // The new calendar file is a new entry: the family is asked to remove the earlier one themselves.
    assert.ok(mail.text.includes('이전 시간을 캘린더에 추가해 두셨다면 그 일정은 직접 삭제해 주세요.') && mail.text.includes('If you added the earlier time to your calendar, please delete that entry.'), mail.text);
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
  await offer(d.app, x, y);
  const results = await Promise.all([interviews.bookSlot(d.token, x.id), interviews.bookSlot(d.token, y.id)]);
  assert.ok(results.every((r: any) => r.ok), JSON.stringify(results));
  assert.equal(await db.interviewSlot.count({ where: { applicationId: d.app.id } }), 1);
});

test('the applicant can change or cancel until 6 hours before; admissions can cancel later', async () => {
  const e = await screened(6);
  const near = await makeSlot(5);
  await holdSlot(near.id, e.app.id, new Date(Date.now() - 86400_000));
  const later = await makeSlot(70);
  await offer(e.app, near, later);
  assert.deepEqual(await interviews.bookSlot(e.token, later.id), { ok: false, code: 'tooLateToChange' });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: near.id } })).applicationId, e.app.id);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: later.id } })).applicationId, null);
  assert.deepEqual(await interviews.cancelBookingByToken(e.token), { ok: false, code: 'tooLateToChange' });

  const cancelled = await adminActions.cancelInterviewBooking(e.app.id);
  assert.equal(cancelled.success, true, JSON.stringify(cancelled));
  assert.deepEqual({ email: cancelled.email, offered: cancelled.offered, open: cancelled.offeredOpen }, { email: 'chooseAgain', offered: 2, open: 2 }, 'the list says the applicant was asked to choose again');
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: near.id } })).applicationId, null);
  assert.equal((await current(e.app.id)).interviewDate, null);
  const apology = mails.at(-1)!;
  assert.match(apology.subject, /Interview booking cancelled/);
  assert.match(apology.text, /We are sorry/);
  assert.ok(apology.text.includes('취소된 시간을 캘린더에 추가해 두셨다면 그 일정은 직접 삭제해 주세요.') && apology.text.includes('If you added the cancelled time to your calendar, please delete that entry.'), apology.text);
  assert.match(apology.text, /인터뷰 시간\(.*, 한국 시간\)을 취소/, 'the Korean time says it is Korea time');
  assert.ok(apology.text.includes(`https://example.test/interview/${e.token}`), 'same link to choose again');
  assert.ok(!(await offeredIds(e.token)).includes(near.id), 'the time admissions cancelled is no longer offered to this applicant');

  // Far enough ahead, the applicant cancels by themselves; the event is deleted and the site's email tells the family
  // (Google emails nobody).
  assert.equal((await interviews.bookSlot(e.token, later.id)).ok, true);
  const eventId = (await db.interviewSlot.findUniqueOrThrow({ where: { id: later.id } })).calendarEventId;
  const beforeCancel = mails.length;
  assert.deepEqual(await interviews.cancelBookingByToken(e.token), { ok: true, email: 'chooseAgain', offered: 2, offeredOpen: 2 });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: later.id } })).applicationId, null);
  assert.ok((await offeredIds(e.token)).includes(later.id), 'an applicant who cancels may book the same time again');
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventId, updates: 'none' });
  assert.ok(mails.slice(beforeCancel).some(m => /Interview booking cancelled/.test(m.subject) && JSON.stringify(m.to).includes(emails(6).account)), 'the family is told by the site');
  assert.ok(mails.some(m => m.to === 'admissions@example.test' && /\[CRI interview\] cancelled/.test(m.subject)));
  assert.deepEqual(await interviews.cancelBookingByToken(e.token), { ok: false, code: 'noBooking' });
});

test('an interview whose time has passed moves the application to Interview done, once', async () => {
  const f = await screened(7), g = await screened(8);
  const past = await makeSlot(-2, 60);
  await holdSlot(past.id, f.app.id, new Date(Date.now() - 3 * 86400_000));
  const future = await makeSlot(30);
  await offer(g.app, future);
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
  assert.ok(reminders[0].text.includes(`\n미국 서부 시간: ${formatSlotIn(soon.startsAt, soon.endsAt, 'America/Los_Angeles', 'ko')}\n`), reminders[0].text);
  assert.ok(reminders[0].text.includes(`\nUS Pacific time: ${formatSlotIn(soon.startsAt, soon.endsAt, 'America/Los_Angeles', 'en')}\n`), reminders[0].text);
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
  await offer(k.app, slotK);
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
  await offer(m.app, slotM);
  assert.equal((await interviews.bookSlot(m.token, slotM.id)).ok, true);
  const eventM = (await db.interviewSlot.findUniqueOrThrow({ where: { id: slotM.id } })).calendarEventId;
  const mailsM = mails.length;
  const done = await adminActions.setApplicationStep(m.app.id, 'INTERVIEWED', (await current(m.app.id)).updatedAt);
  assert.equal(done.success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotM.id } })).applicationId, null, 'a time that has not started is freed');
  assert.equal((await current(m.app.id)).interviewDate, null);
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventM, updates: 'none' });
  assert.equal(mails.length, mailsM, 'no email to the applicant');
  assert.equal((await interviews.checkOfferedTimes(programA, [slotM.id])).ok, true, 'it can be offered to others again');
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
  const batch = await interviews.createSlots({ ...base, date, from: '10:00', to: '12:00', length: 30, gap: 0 });
  assert.deepEqual({ ok: batch.ok, created: batch.created }, { ok: true, created: 4 });
  const made = await db.interviewSlot.findMany({ where: { id: { in: batch.ids } }, orderBy: { startsAt: 'asc' } });
  assert.deepEqual(made.map(slot => slot.id), batch.ids, 'the new times, earliest first');
  const clash = await interviews.createSlots({ ...base, date, from: '11:15', to: '13:00', length: 30, gap: 0 });
  assert.equal(clash.ok, false);
  assert.match(clash.error, /overlaps an existing time/);
  const after = await interviews.createSlots({ ...base, date, from: '12:00', to: '13:00', length: 30, gap: 0 });
  assert.deepEqual({ ok: after.ok, created: after.created, ids: after.ids.length }, { ok: true, created: 2, ids: 2 });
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
  await offer(p.app, created[1]);
  assert.equal((await interviews.bookSlot(p.token, created[1].id)).ok, true);
  assert.equal((await interviewActions.deleteInterviewSlot(created[1].id)).success, false);
  assert.deepEqual(await interviewActions.cancelSlotBooking(created[1].id), { success: true, email: 'chooseAgain' });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: created[1].id } })).applicationId, null);
});

test('public actions: booking through the page action, rate limit and bad input', async () => {
  const q = await screened(17);
  const slot = await makeSlot(90);
  await offer(q.app, slot);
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
  await offer(r.app, slotR);
  await offer(s.app, slotS);
  assert.equal((await interviews.bookSlot(r.token, slotR.id)).ok, true);
  assert.equal((await interviews.bookSlot(s.token, slotS.id)).ok, true);
  assert.equal((await adminActions.deleteApplication(r.app.id)).success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotR.id } })).applicationId, null);
  assert.equal(await db.interviewInvite.count({ where: { applicationId: r.app.id } }), 0, 'its link (and the addresses it went to) is deleted');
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
  assert.equal(await db.interviewInvite.count({ where: { applicationId: s.app.id } }), 0, 'the orphaned link is deleted too');
});

test('deleting an account or a program in the dashboard frees its interview times and deletes their events', async () => {
  const t = await screened(43);
  const slotT = await makeSlot(99);
  await offer(t.app, slotT);
  assert.equal((await interviews.bookSlot(t.token, slotT.id)).ok, true);
  const eventT = (await db.interviewSlot.findUniqueOrThrow({ where: { id: slotT.id } })).calendarEventId;
  assert.equal((await userActions.deleteUser(t.app.userId)).success, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: slotT.id } })).applicationId, null);
  assert.equal(await db.interviewInvite.count({ where: { applicationId: t.app.id } }), 0);
  assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventT, updates: 'none' });

  const u = await screened(44, programE);
  const slotU = await makeSlot(101, 30, { programId: programE });
  await offer(u.app, slotU);
  assert.equal((await interviews.bookSlot(u.token, slotU.id)).ok, true);
  const eventU = (await db.interviewSlot.findUniqueOrThrow({ where: { id: slotU.id } })).calendarEventId;
  const openE = await makeSlot(103, 30, { programId: programE });
  const anyProgram = await makeSlot(105);
  assert.equal((await programActions.deleteProgram(programE)).success, true);
  assert.equal(await db.interviewSlot.count({ where: { id: { in: [slotU.id, openE.id] } } }), 0, "the program's own times go with it");
  assert.equal(await db.interviewSlot.count({ where: { id: anyProgram.id } }), 1);
  assert.equal(await db.interviewInvite.count({ where: { applicationId: u.app.id } }), 0);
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
  await offer(v.app, slot);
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
  await offer(y.app, slot);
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
  assert.deepEqual({ offered: row.interview.offered, open: row.interview.offeredOpen }, { offered: 2, open: 1 }, 'the booked time is no longer open');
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
  assert.deepEqual(interviews.applicantInterviewView('SCREENED', info.get(past.id)), { chooseUrl: null, booked: null, manual: { date: past.interviewDate!.toISOString(), over: true }, waitingForTimes: false });
  const ahead = (await interviews.interviewInfoFor([future.id])).get(future.id);
  assert.deepEqual(interviews.applicantInterviewView('SCREENED', ahead).manual, { date: future.interviewDate!.toISOString(), over: false });
  assert.deepEqual(interviews.applicantInterviewView('SCREENED', info.get(none.id)), { chooseUrl: null, booked: null, manual: null, waitingForTimes: false });
  assert.equal(interviews.applicantInterviewView('SCREENED', info.get(linked.app.id)).chooseUrl, `/interview/open/${linked.app.id}`);
  // What scripts/interview-stage-check.ts --apply does with a past one.
  await workflow.changeApplicationStep(past.id, 'INTERVIEWED', { id: 'script', name: 'Interview stage check' }, past.updatedAt);
  assert.ok(!(await interviews.screenedWithoutLinks()).some((row: any) => row.id === past.id));
});

test('the applicant sees and books only the offered times; a pool time that was not offered is refused', async () => {
  const a = await makeSlot(24 * 20), b = await makeSlot(24 * 20 + 1), extra = await makeSlot(24 * 20 + 2);
  const one = await screened(55, programA, [a, b]);
  const two = await screened(56, programA, [a, b]);
  const choices = async (app: { id: string }) => (await interviews.openSlotsFor({ programId: programA }, (await interviews.activeInvite(app.id)).slotIds)).map((slot: any) => slot.id);
  assert.deepEqual(await choices(one.app), [a.id, b.id], 'only the offered times, earliest first');
  assert.deepEqual(await interviews.openSlotsFor({ programId: programA }, []), []);
  assert.deepEqual(await interviews.bookSlot(one.token, extra.id), { ok: false, code: 'notOffered' });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: extra.id } })).applicationId, null);
  // The page's action answers the same, so the page reloads its list.
  cookieJar.set(link.INTERVIEW_COOKIE, link.rememberInviteToken(undefined, one.token));
  assert.deepEqual(await interviewActions.bookInterviewTime(link.inviteRef(one.token), extra.id), { ok: false, code: 'notOffered' });

  // Offered to both: the first booking takes it, and it leaves the other's choices.
  assert.equal((await interviews.bookSlot(one.token, a.id)).ok, true);
  assert.deepEqual(await choices(two.app), [b.id]);
  // A change to a time that was not offered is refused, and the booking stays.
  assert.deepEqual(await interviews.bookSlot(one.token, extra.id), { ok: false, code: 'notOffered' });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: a.id } })).applicationId, one.app.id);
  assert.equal((await interviews.bookSlot(two.token, b.id)).ok, true);
  assert.deepEqual(await interviews.bookSlot(one.token, b.id), { ok: false, code: 'slotTaken' }, 'offered to both, booked by the other');
  assert.deepEqual(await choices(one.app), [], '"Change time" has nothing else to offer');

  // Admissions cancels the first booking: that time leaves this applicant's offer (it stays open for the other one);
  // with nothing else open, the email says new times will follow instead of sending them to an empty list.
  const before = mails.length;
  const cancelled = await adminActions.cancelInterviewBooking(one.app.id);
  assert.deepEqual({ success: cancelled.success, email: cancelled.email, offered: cancelled.offered, open: cancelled.offeredOpen }, { success: true, email: 'newTimesFollow', offered: 1, open: 0 }, 'the list says new times are needed, not that the applicant can choose again');
  assert.deepEqual(await offeredIds(one.token), [b.id]);
  assert.deepEqual(await choices(two.app), [a.id], 'free again for the other applicant it is offered to');
  const notice = mails.slice(before).find(m => /Interview booking cancelled/.test(m.subject))!;
  assert.ok(notice, 'the applicant is told');
  assert.ok(!notice.text.includes(`/interview/${one.token}`), 'no link to an empty list');
  assert.match(notice.text, /새로 고르실 수 있는 시간을 곧 이메일로 보내 드리겠습니다/);
  assert.match(notice.text, /We will email you new times to choose from shortly/);
  const info = (await interviews.interviewInfoFor([one.app.id])).get(one.app.id);
  assert.deepEqual({ offered: info.invite.offered, open: info.invite.offeredOpen }, { offered: 1, open: 0 });
  assert.deepEqual(interviews.applicantInterviewView('SCREENED', info), { chooseUrl: null, booked: null, manual: null, waitingForTimes: true });
});

test('an applicant who cancels with no offered time left open is told new times will follow; admissions is asked for them', async () => {
  const three = await screened(64);
  const near = await makeSlot(9);
  await interviews.createInvite(three.app.id, [near.id]); // offered (and booked) while it was still more than 12 hours ahead
  await holdSlot(near.id, three.app.id, new Date(Date.now() - 86400_000));
  const before = mails.length;
  assert.deepEqual(await interviews.cancelBookingByToken(three.token), { ok: true, email: 'newTimesFollow', offered: 1, offeredOpen: 0 });
  const sent = mails.slice(before);
  const applicant = sent.find(m => /Interview booking cancelled/.test(m.subject))!;
  assert.ok(!applicant.text.includes(`/interview/${three.token}`));
  assert.match(applicant.text, /Admissions will email you new times to choose from shortly/);
  const note = sent.find(m => m.to === 'admissions@example.test')!;
  assert.match(note.text, /None of the times offered to this applicant is open now/);
  assert.deepEqual(await offeredIds(three.token), [near.id], 'cancelling by themselves keeps their offer');
});

test('“Also offered to” names other applicants whose live link offers a time; the dialog starts from the link’s open times', async () => {
  const shared = await makeSlot(24 * 30), solo = await makeSlot(24 * 30 + 1), other = await makeSlot(24 * 30 + 2);
  const me = await screened(58, programA, [shared, solo]);
  const rival = await screened(59, programA, [shared, other]);
  const gone = await screened(60, programA, [shared, solo]);
  assert.equal((await adminActions.setApplicationStep(gone.app.id, 'NOT_ACCEPTED', (await current(gone.app.id)).updatedAt)).success, true, 'its link is switched off');
  const times = (offer: any) => new Map<string, any>(offer.times.map((time: any) => [time.id, time]));
  let mine = await interviews.interviewOfferFor(me.app.id);
  assert.deepEqual(times(mine).get(shared.id).alsoOfferedTo, [{ applicationId: rival.app.id, name: 'Test59 Student', booked: false }], 'not itself, not a switched-off link');
  assert.deepEqual(times(mine).get(solo.id).alsoOfferedTo, []);
  assert.deepEqual([...mine.offeredIds].sort(), [shared.id, solo.id].sort(), 'its offered open times come ticked');
  assert.deepEqual({ emailed: mine.link.emailed, offered: mine.link.offered, step: mine.step }, { emailed: true, offered: 2, step: 'SCREENED' });
  // The rival books another time: still listed (they may change to this one), marked as booked.
  assert.equal((await interviews.bookSlot(rival.token, other.id)).ok, true);
  mine = await interviews.interviewOfferFor(me.app.id);
  assert.deepEqual(times(mine).get(shared.id).alsoOfferedTo.map((entry: any) => entry.booked), [true]);
  assert.ok(!times(mine).has(other.id), 'a booked time cannot be offered');
  // Through the admin action, as the dialog reads it (dates as ISO strings).
  const viaAction = await adminActions.getInterviewOffer(me.app.id);
  assert.equal(viaAction.success, true, JSON.stringify(viaAction));
  assert.equal(viaAction.offer.times.find((time: any) => time.id === shared.id).startsAt, shared.startsAt.toISOString());
  // The interviews page: who each open time is offered to.
  const board = await interviews.getInterviewBoard();
  assert.deepEqual(board.upcoming.find((slot: any) => slot.id === shared.id).offeredTo.map((entry: any) => entry.name).sort(), ['Test58 Student', 'Test59 Student']);
  assert.deepEqual(board.upcoming.find((slot: any) => slot.id === other.id).offeredTo, [], 'booked');
  // A new application's dialog starts with nothing ticked.
  const fresh = await makeApplicant(61);
  const freshOffer = await interviews.interviewOfferFor(fresh.id);
  assert.deepEqual({ link: freshOffer.link, ticked: freshOffer.offeredIds, step: freshOffer.step }, { link: null, ticked: [], step: 'APPLIED' });
  assert.ok(times(freshOffer).has(shared.id));
  // "Add times" in the dialog: pool times for any program, their ids back; overlapping or odd entries refused.
  const date = kstDateKey(new Date(Date.now() + 70 * 86400_000));
  const added = await adminActions.addInterviewTimes({ date, from: '09:00', to: '10:00', length: 30, gap: 0 });
  assert.equal(added.success, true, JSON.stringify(added));
  assert.equal(added.ids.length, 2);
  assert.deepEqual((await db.interviewSlot.findMany({ where: { id: { in: added.ids } } })).map(slot => slot.programId), [null, null]);
  assert.match((await adminActions.addInterviewTimes({ date, from: '09:15', to: '10:15', length: 30, gap: 0 })).error, /overlaps an existing time/);
  assert.equal((await adminActions.addInterviewTimes({ date, from: '11:00', to: '12:00', length: 25, gap: 0 })).success, false);
  const listed = times(await interviews.interviewOfferFor(fresh.id));
  assert.ok(added.ids.every((id: string) => listed.has(id)));
  // A fixed meeting link, as on the interviews page (https only); the dialog starts from the last one used and says
  // whether Google Calendar makes Meet links.
  assert.match((await adminActions.addInterviewTimes({ date, from: '13:00', to: '14:00', length: 30, gap: 0, meetingUrl: 'http://insecure.example.test/j/1' })).error, /https/);
  const withLink = await adminActions.addInterviewTimes({ date, from: '13:00', to: '14:00', length: 30, gap: 0, meetingUrl: ' https://zoom.example.test/j/77 ' });
  assert.equal(withLink.success, true, JSON.stringify(withLink));
  assert.deepEqual((await db.interviewSlot.findMany({ where: { id: { in: withLink.ids } } })).map(slot => slot.meetingUrl), ['https://zoom.example.test/j/77', 'https://zoom.example.test/j/77']);
  const dialog = await adminActions.getInterviewOffer(fresh.id);
  assert.deepEqual({ google: dialog.offer.google, last: dialog.offer.lastMeetingUrl }, { google: true, last: 'https://zoom.example.test/j/77' });
});

test('per-application counts: how many times the link offers and how many can still be booked', async () => {
  const a = await makeSlot(24 * 40), b = await makeSlot(24 * 40 + 1), elsewhere = await makeSlot(24 * 40 + 2, 30, { programId: programB });
  const app = await screened(62, programA, [a, b]);
  const info = async () => (await interviews.interviewInfoFor([app.app.id])).get(app.app.id);
  const counts = async () => { const invite = (await info()).invite; return { offered: invite.offered, open: invite.offeredOpen }; };
  assert.deepEqual(await counts(), { offered: 2, open: 2 });
  // Written past the checks, another program's time counts as offered but never as open (the page would not show it).
  await interviews.createInvite(app.app.id, [a.id, b.id, elsewhere.id]);
  assert.deepEqual(await counts(), { offered: 3, open: 2 });
  // Booked by another applicant it was also offered to.
  const rival = await screened(63, programA, [a]);
  assert.equal((await interviews.bookSlot(rival.token, a.id)).ok, true);
  assert.deepEqual(await counts(), { offered: 3, open: 1 });
  assert.equal(interviews.applicantInterviewView('SCREENED', await info()).chooseUrl, `/interview/open/${app.app.id}`);
  // Deleted on the interviews page: it also leaves every link that offered it.
  assert.equal((await interviewActions.deleteInterviewSlot(b.id)).success, true);
  assert.deepEqual(await offeredIds(app.token), [a.id, elsewhere.id].sort());
  assert.deepEqual(await counts(), { offered: 2, open: 0 });
  // Nothing left to book: the dashboards say new times will follow; the sheet shows the same counts.
  const view = interviews.applicantInterviewView('SCREENED', await info());
  assert.deepEqual({ choose: view.chooseUrl, waiting: view.waitingForTimes }, { choose: null, waiting: true });
  const row = (await sheet.getApplicationsSheetData()).rows.find((r: any) => r.id === app.app.id);
  assert.deepEqual({ offered: row.interview.offered, open: row.interview.offeredOpen }, { offered: 2, open: 0 });
});

/** Resolves once some request on this database waits for a row lock (a booking or a change of offered times). */
async function someoneWaitsForALock() {
  for (let i = 0; i < 250; i++) {
    const [row] = await db.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row.n > 0) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('nothing waited for the application lock');
}

test('a booking that waited for an admissions change checks the offered times that change committed', async () => {
  const x = await makeSlot(24 * 25), y = await makeSlot(24 * 25 + 1);
  const p = await screened(65, programA, [x, y]);
  assert.equal((await interviews.bookSlot(p.token, x.id)).ok, true);
  // Admissions cancels the booking (cancelBookingByAdmin's writes, under the application lock) while a request to book
  // the same time again is already running: the request waits for the lock, then finds the time no longer offered.
  const pending: { booking?: Promise<any>; change?: Promise<any> } = {};
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Application" WHERE "id" = ${p.app.id} FOR UPDATE`;
    pending.booking = interviews.bookSlot(p.token, x.id);
    await someoneWaitsForALock();
    await tx.interviewSlot.update({ where: { id: x.id }, data: { applicationId: null, bookedAt: null, bookedTimeZone: null, calendarEventId: null, meetLink: null, reminderSentAt: null } });
    await tx.$executeRaw`UPDATE "InterviewInvite" SET "slotIds" = array_remove("slotIds", ${x.id}::text) WHERE "applicationId" = ${p.app.id} AND "revokedAt" IS NULL`;
    await tx.application.update({ where: { id: p.app.id }, data: { interviewDate: null } });
  }, { timeout: 15_000 });
  assert.deepEqual(await pending.booking, { ok: false, code: 'notOffered' });
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: x.id } })).applicationId, null, 'the cancelled time stays free');
  assert.equal((await current(p.app.id)).interviewDate, null);
  assert.deepEqual(await offeredIds(p.token), [y.id]);
  // Changing the offered times takes the same lock, so it waits for a booking in progress (and a booking waits for it).
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Application" WHERE "id" = ${p.app.id} FOR UPDATE`;
    pending.change = interviews.createInvite(p.app.id, [x.id, y.id]);
    await someoneWaitsForALock();
    assert.deepEqual(await offeredIds(p.token), [y.id], 'not changed while the lock is held');
  }, { timeout: 15_000 });
  assert.equal((await pending.change).token, p.token);
  assert.deepEqual(await offeredIds(p.token), [x.id, y.id].sort());
  // Only at Passed screening: a link for an application that left it is refused under the lock as well.
  assert.equal((await adminActions.setApplicationStep(p.app.id, 'APPLIED', (await current(p.app.id)).updatedAt)).success, true);
  await assert.rejects(() => interviews.createInvite(p.app.id, [y.id]), /Passed screening first/);
});

test('a booking that takes the last open time of other applicants names them to admissions; the lists show everyone waiting for times', async () => {
  const x = await makeSlot(24 * 26), y = await makeSlot(24 * 26 + 1), z = await makeSlot(24 * 26 + 2);
  const a = await screened(66, programA, [x, y]);
  const b = await screened(67, programA, [x]);
  const c = await screened(68, programA, [x, z]);
  let before = mails.length;
  assert.equal((await interviews.bookSlot(a.token, x.id)).ok, true);
  let notice = mails.slice(before).find(m => m.to === 'admissions@example.test')!;
  assert.match(notice.subject, /^\[CRI interview\] booked · Test66 Student · .* · new times needed for 1$/);
  assert.match(notice.text, /also the last open one offered to another applicant, who now has nothing to book/);
  assert.ok(notice.text.includes(`- Test67 Student · QA Interview Program A · https://example.test/dashboard/users/${b.app.userId}`));
  assert.ok(notice.text.includes('Send them new times with "Change offered times" on Applications: https://example.test/dashboard/applications-admin?step=SCREENED&needs=times'));
  assert.ok(!notice.text.includes('Test68 Student'), 'C can still book another time');
  // The lists: B waits for times; A booked; C still has one.
  const mine = async () => (await interviews.applicationsWaitingForTimes()).filter((item: any) => [a.app.id, b.app.id, c.app.id].includes(item.applicationId));
  const waiting = await mine();
  assert.deepEqual(waiting.map((item: any) => ({ id: item.applicationId, reason: item.reason, offered: item.offered, name: item.name })), [{ id: b.app.id, reason: 'noOpenTime', offered: 1, name: 'Test67 Student' }]);
  assert.equal(interviews.waitingReason(waiting[0]), 'all offered times taken or passed');
  const overviewData = await overview.getAdminOverview();
  assert.ok(overviewData.waitingForTimes.some((item: any) => item.applicationId === b.app.id), 'listed under Needs attention');

  // A moves to Y, the last open time of D: named in the "moved" notice. X is free again, so B can book again.
  const d = await screened(71, programA, [y]);
  before = mails.length;
  assert.equal((await interviews.bookSlot(a.token, y.id)).ok, true);
  notice = mails.slice(before).find(m => m.to === 'admissions@example.test')!;
  assert.match(notice.subject, /^\[CRI interview\] changed · Test66 Student · .* · new times needed for 1$/);
  assert.ok(notice.text.includes(`- Test71 Student · QA Interview Program A · https://example.test/dashboard/users/${d.app.userId}`));
  assert.ok(!notice.text.includes('Test67 Student'));
  assert.deepEqual((await mine()).map((item: any) => item.applicationId), [], 'B has X again; D is not one of these three');
  assert.deepEqual((await interviews.strandedBy({ id: y.id, programId: null }, a.app.id)).map((item: any) => item.applicationId), [d.app.id]);
  // A time of another program, written onto a link past the checks, never counts as the cause.
  assert.deepEqual(await interviews.strandedBy({ id: y.id, programId: programB }, a.app.id), []);

  // Without a link: waiting for one, unless a date was set by hand. The filters narrow like the Applications page.
  const bare = await makeApplicant(69);
  await workflow.changeApplicationStep(bare.id, 'SCREENED', admin, bare.updatedAt);
  const handSet = await makeApplicant(70);
  await workflow.changeApplicationStep(handSet.id, 'SCREENED', admin, handSet.updatedAt);
  await db.application.update({ where: { id: handSet.id }, data: { interviewDate: new Date(Date.now() + 3 * 86400_000) } });
  const narrowed = await interviews.applicationsWaitingForTimes({ ids: [d.app.id, bare.id, handSet.id] });
  assert.deepEqual(narrowed.map((item: any) => `${item.applicationId}:${item.reason}`), [`${d.app.id}:noOpenTime`, `${bare.id}:noLink`]);
  assert.equal(interviews.waitingReason(narrowed[1]), 'no link sent yet');
  assert.deepEqual(await interviews.applicationsWaitingForTimes({ ids: [d.app.id, bare.id], where: { programId: programB } }), []);
  assert.deepEqual(await interviews.applicationsWaitingForTimes({ ids: [] }), []);
  // New times: no longer waiting.
  const w = await makeSlot(24 * 26 + 3);
  assert.equal((await adminActions.sendInterviewLink(d.app.id, [w.id])).success, true);
  assert.deepEqual((await interviews.applicationsWaitingForTimes({ ids: [d.app.id] })), []);
});

test('the cron tells admissions once when the last time offered to applicants passes the 12-hour line unbooked', async () => {
  const start = Date.now();
  const later = (minutes: number) => new Date(start + minutes * 60_000);
  // T is bookable when offered (12 hours and 5 minutes ahead); the cron runs 10 minutes later, when it no longer is.
  const t = await makeSlot(12 + 5 / 60);
  const u = await makeSlot(24 * 27), v = await makeSlot(24 * 27 + 1);
  const d = await screened(72, programA, [t]);
  const e = await screened(73, programA, [t]);
  // F's other time is booked by someone else after T ran out: that booking reported F, so the cron does not.
  const f = await screened(74, programA, [t, u]);
  const holder = await makeApplicant(76);
  await holdSlot(u.id, holder.id, later(8));
  // H still has an open time.
  const h = await screened(75, programA, [t, v]);
  // J's only time ran out two hours ago (written past the checks): reported then, not now.
  const j = await screened(77);
  const gone = await makeSlot(10);
  await interviews.createInvite(j.app.id, [gone.id]);
  const label = formatSlotEn(t.startsAt, t.endsAt);
  const runOut = (from: number) => mails.slice(from).filter(m => /^\[CRI interview\] offered times ran out/.test(m.subject));

  let before = mails.length;
  const run = await interviews.notifyOffersRunOut(later(10));
  const aboutT = runOut(before).filter(m => m.text.includes(`Time that ran out: ${label}`));
  assert.equal(aboutT.length, 1, 'one email for the time');
  const note = aboutT[0];
  assert.equal(note.to, 'admissions@example.test');
  assert.equal(note.subject, '[CRI interview] offered times ran out · Test72 Student, Test73 Student');
  assert.match(note.text, /^2 applicants have no interview time left to book\. The last time offered to each of them now starts within 12 hours/);
  assert.ok(note.text.includes(`- Test72 Student · QA Interview Program A · https://example.test/dashboard/users/${d.app.userId}`));
  assert.ok(note.text.includes(`https://example.test/dashboard/users/${e.app.userId}`));
  assert.ok(note.text.includes('https://example.test/dashboard/applications-admin?step=SCREENED&needs=times'));
  for (const name of ['Test74 Student', 'Test75 Student', 'Test77 Student']) assert.ok(!runOut(before).some(m => m.text.includes(name)), name);
  assert.ok(run.notified >= 2, JSON.stringify(run));
  assert.deepEqual((await interviews.applicationsWaitingForTimes({ ids: [f.app.id, j.app.id, h.app.id] }, later(10))).map((item: any) => item.applicationId), [f.app.id, j.app.id], 'F and J do wait for times (listed on the pages); H does not');

  // The next run looks back over the same time: the same email under the same key, which Resend drops.
  before = mails.length;
  await interviews.notifyOffersRunOut(later(25));
  const repeat = runOut(before).find(m => m.text.includes(`Time that ran out: ${label}`))!;
  assert.equal(repeat.idempotencyKey, note.idempotencyKey);
  assert.equal(repeat.text, note.text);
  // More than an hour after the line: nothing more about it.
  before = mails.length;
  await interviews.notifyOffersRunOut(later(66));
  assert.ok(!runOut(before).some(m => m.text.includes(`Time that ran out: ${label}`)));
  // New times for D: no longer reported.
  assert.equal((await adminActions.sendInterviewLink(d.app.id, [v.id])).success, true);
  before = mails.length;
  await interviews.notifyOffersRunOut(later(10));
  assert.equal(runOut(before).find(m => m.text.includes(`Time that ran out: ${label}`))!.subject, '[CRI interview] offered times ran out · Test73 Student');
});

test('cancelling a booking says what the applicant was told: a failed email, or none outside Passed screening', async () => {
  const k = await screened(78);
  const slot = await makeSlot(24 * 28);
  await offer(k.app, slot);
  assert.equal((await interviews.bookSlot(k.token, slot.id)).ok, true);
  mailFailure = 'send failed';
  let failed: any;
  try { failed = await adminActions.cancelInterviewBooking(k.app.id); } finally { mailFailure = null; }
  assert.deepEqual({ success: failed.success, email: failed.email, offered: failed.offered, open: failed.offeredOpen }, { success: true, email: 'failed', offered: 1, open: 1 });
  // A future booking left on a later step (data from before the step rules): cancelled without an email.
  const old = await screened(79);
  assert.equal((await adminActions.setApplicationStep(old.app.id, 'INTERVIEWED', (await current(old.app.id)).updatedAt)).success, true);
  const slotOld = await makeSlot(24 * 28 + 1);
  await holdSlot(slotOld.id, old.app.id, new Date());
  const before = mails.length;
  assert.deepEqual(await interviewActions.cancelSlotBooking(slotOld.id), { success: true, email: 'none' });
  assert.equal(mails.length, before, 'nobody emailed');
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

/** The nth Sunday of a month as "YYYY-MM-DD" (US clocks change on the second Sunday of March and the first of November). */
function nthSunday(year: number, month: number, n: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const day = 1 + ((7 - first) % 7) + (n - 1) * 7;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

test('times typed in another time zone are stored as the instants they name; unknown zones and skipped hours are refused', async () => {
  // Two years ahead, far from every other test's times. 20 January: New York is on EST (UTC−5).
  const year = new Date().getUTCFullYear() + 2;
  const winter = `${year}-01-20`;
  const between = (from: string, to: string) => db.interviewSlot.findMany({ where: { createdBy: adminId, startsAt: { gte: new Date(from), lt: new Date(to) } }, orderBy: { startsAt: 'asc' } });
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [name, value] of Object.entries({ date: winter, from: '09:00', to: '10:00', length: '30', gap: '0', programId: '', meetingUrl: '', note: '', ...fields })) data.set(name, value);
    return data;
  };

  // The interviews page form, in US Eastern: 09:00 and 09:30 in New York are 14:00 and 14:30 UTC.
  assert.deepEqual(await interviewActions.createInterviewSlots({}, form({ timeZone: 'America/New_York' })), { ok: true, created: 2 });
  const eastern = await between(`${winter}T00:00:00Z`, `${winter}T23:59:00Z`);
  assert.deepEqual(eastern.map(slot => [slot.startsAt.toISOString(), slot.endsAt.toISOString()]), [[`${winter}T14:00:00.000Z`, `${winter}T14:30:00.000Z`], [`${winter}T14:30:00.000Z`, `${winter}T15:00:00.000Z`]]);
  // An overlap is reported in the zone typed, with Korea time beside it.
  const clash = await interviewActions.createInterviewSlots({}, form({ from: '09:15', to: '10:15', timeZone: 'America/New_York' }));
  assert.match(clash.error, /09:15–09:45 US Eastern \(.*23:15–23:45 Korea time\) overlaps an existing time/);
  // Unknown zones are refused, nothing is added; a form without the field is Korea time, as before.
  assert.deepEqual(await interviewActions.createInterviewSlots({}, form({ from: '12:00', to: '13:00', timeZone: 'Mars/Olympus' })), { error: 'Choose a valid time zone.' });
  assert.deepEqual(await interviewActions.createInterviewSlots({}, form({ from: '12:00', to: '13:00' })), { ok: true, created: 2 });
  assert.deepEqual((await between(`${winter}T02:00:00Z`, `${winter}T05:00:00Z`)).map(slot => slot.startsAt.toISOString()), [`${winter}T03:00:00.000Z`, `${winter}T03:30:00.000Z`], '12:00 KST is 03:00 UTC');

  // "Add times" in the dialog, in US Pacific: 21 January 19:00 there is 22 January 03:00 UTC (12:00 in Korea).
  const pacific = await adminActions.addInterviewTimes({ date: `${year}-01-21`, from: '19:00', to: '20:00', length: 30, gap: 0, timeZone: 'America/Los_Angeles' });
  assert.equal(pacific.success, true, JSON.stringify(pacific));
  assert.deepEqual((await db.interviewSlot.findMany({ where: { id: { in: pacific.ids } }, orderBy: { startsAt: 'asc' } })).map(slot => slot.startsAt.toISOString()), [`${year}-01-22T03:00:00.000Z`, `${year}-01-22T03:30:00.000Z`]);
  const newYork = await adminActions.addInterviewTimes({ date: `${year}-01-24`, from: '08:00', to: '09:00', length: 60, gap: 0, timeZone: 'America/New_York' });
  assert.equal(newYork.success, true, JSON.stringify(newYork));
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: newYork.ids[0] } })).startsAt.toISOString(), `${year}-01-24T13:00:00.000Z`, '08:00 EST');
  assert.deepEqual(await adminActions.addInterviewTimes({ date: `${year}-01-23`, from: '09:00', to: '10:00', length: 30, gap: 0, timeZone: 'Not/AZone' }), { success: false, error: 'Choose a valid time zone.' });
  const seoul = await adminActions.addInterviewTimes({ date: `${year}-01-23`, from: '09:00', to: '10:00', length: 30, gap: 0, timeZone: '' });
  assert.equal(seoul.success, true, 'an empty zone is Korea time');
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: seoul.ids[0] } })).startsAt.toISOString(), `${year}-01-23T00:00:00.000Z`);

  // A window past midnight ends the next day: 23:00 to 00:00 in New York (the last half hours before its midnight),
  // and Korean office hours typed in US Eastern time, 19:00 to 04:00 (09:00 to 18:00 the next day in Korea).
  assert.deepEqual(await interviewActions.createInterviewSlots({}, form({ date: `${year}-01-26`, from: '23:00', to: '00:00', timeZone: 'America/New_York' })), { ok: true, created: 2 });
  assert.deepEqual((await between(`${year}-01-27T03:00:00Z`, `${year}-01-27T06:00:00Z`)).map(slot => slot.startsAt.toISOString()), [`${year}-01-27T04:00:00.000Z`, `${year}-01-27T04:30:00.000Z`]);
  const office = await adminActions.addInterviewTimes({ date: `${year}-01-27`, from: '19:00', to: '04:00', length: 60, gap: 0, timeZone: 'America/New_York' });
  assert.equal(office.success, true, JSON.stringify(office));
  const officeSlots = await db.interviewSlot.findMany({ where: { id: { in: office.ids } }, orderBy: { startsAt: 'asc' } });
  assert.equal(officeSlots.length, 9);
  assert.deepEqual([officeSlots[0].startsAt.toISOString(), officeSlots[8].endsAt.toISOString()], [`${year}-01-28T00:00:00.000Z`, `${year}-01-28T09:00:00.000Z`]);
  // Past midnight for more than 12 hours is taken for a slip and refused.
  assert.equal((await adminActions.addInterviewTimes({ date: `${year}-01-29`, from: '12:00', to: '10:00', length: 60, gap: 0, timeZone: 'America/New_York' })).error, 'The end time must be after the start time. A window can run past midnight into the next day for up to 12 hours (e.g. 19:00 to 04:00).');

  // The night the clocks go forward, 02:00–02:59 does not exist in New York: refused, saying which time and why.
  const spring = nthSunday(year, 3, 2);
  const skipped = await adminActions.addInterviewTimes({ date: spring, from: '02:30', to: '04:00', length: 30, gap: 0, timeZone: 'America/New_York' });
  assert.equal(skipped.success, false);
  assert.equal(skipped.error, `02:30 on ${spring} does not exist in US Eastern (America/New_York): the clocks go forward an hour that night. Choose times outside the skipped hour.`);
  assert.match((await interviewActions.createInterviewSlots({}, form({ date: spring, from: '01:00', to: '02:15', timeZone: 'America/New_York' }))).error, /^02:15 on .* does not exist in US Eastern/);
  // A window from the evening before ends in the skipped hour: the message names the day it ends on.
  const eve = new Date(Date.parse(`${spring}T12:00:00Z`) - 86400_000).toISOString().slice(0, 10);
  assert.equal((await adminActions.addInterviewTimes({ date: eve, from: '22:00', to: '02:30', length: 30, gap: 0, timeZone: 'America/New_York' })).error, `02:30 on ${spring} does not exist in US Eastern (America/New_York): the clocks go forward an hour that night. Choose times outside the skipped hour.`);
  assert.equal((await between(`${spring}T00:00:00Z`, `${spring}T23:59:00Z`)).length, 0, 'nothing added');
  // The night they go back, 01:30 happens twice: the first (EDT) is taken, and the times follow in real time.
  const fall = nthSunday(year, 11, 1);
  const twice = await adminActions.addInterviewTimes({ date: fall, from: '01:30', to: '02:00', length: 30, gap: 0, timeZone: 'America/New_York' });
  assert.equal(twice.success, true, JSON.stringify(twice));
  assert.deepEqual((await db.interviewSlot.findMany({ where: { id: { in: twice.ids } }, orderBy: { startsAt: 'asc' } })).map(slot => slot.startsAt.toISOString()), [`${fall}T05:30:00.000Z`, `${fall}T06:00:00.000Z`, `${fall}T06:30:00.000Z`], '01:30 EDT, 01:00 EST, 01:30 EST');
});

test('the invitation lists each time in Korea time and in the zone the dialog shows; the booking keeps the zone the applicant picked', async () => {
  const t1 = await makeSlot(24 * 320), t2 = await makeSlot(24 * 320 + 1), t3 = await makeSlot(24 * 320 + 2);
  const app = await makeApplicant(90);
  const sent = await adminActions.passScreeningAndSendInvite(app.id, app.updatedAt, [t1.id, t2.id], { email: true, timeZone: 'America/New_York' });
  assert.equal(sent.success, true, JSON.stringify(sent));
  assert.equal(sent.emailed, true);
  const invitation = mails.at(-1)!;
  assert.match(invitation.subject, /Interview invitation/);
  const [ko, en] = invitation.text.split('Hello from CRI');
  assert.ok(ko.includes('아래 시간 가운데 편하신 시간을 골라 주세요 (한국 시간 기준이며, 미국 동부 시간도 함께 적었습니다).'), ko);
  assert.ok(en.includes('These are the times you can choose from (Korea time, with US Eastern time alongside):'), en);
  for (const slot of [t1, t2]) {
    assert.ok(ko.includes(`- ${formatSlotKo(slot.startsAt, slot.endsAt)} (한국 시간) · ${formatSlotIn(slot.startsAt, slot.endsAt, 'America/New_York', 'ko')} (미국 동부)`), 'Korean line, both zones');
    assert.ok(en.includes(`- ${formatSlotPlainEn(slot.startsAt, slot.endsAt)} (Korea time) · ${formatSlotIn(slot.startsAt, slot.endsAt, 'America/New_York', 'en')} (US Eastern)`), 'English line, both zones');
  }
  assert.match(ko, /각 시간은 한국 시간, 미국 동부 시간 순서로 적었습니다/);
  assert.ok(!/원하시는 시간대|any time zone/.test(invitation.text), 'the page offers many zones, not every one');

  // New times, shown in UK time: the follow-up lists them in Korea and UK time.
  const changed = await adminActions.sendInterviewLink(app.id, [t2.id, t3.id], 'Europe/London');
  assert.equal(changed.success, true, JSON.stringify(changed));
  const follow = mails.at(-1)!;
  assert.equal(follow.subject, '[CRI] 인터뷰 시간 새로 안내 / New interview times');
  assert.ok(follow.text.includes(`- ${formatSlotKo(t3.startsAt, t3.endsAt)} (한국 시간) · ${formatSlotIn(t3.startsAt, t3.endsAt, 'Europe/London', 'ko')} (영국)`));
  assert.ok(follow.text.includes(`(UK)`) && !follow.text.includes('미국 동부'));

  // Korea time itself, or a zone the server does not know, lists Korea time only, as before; the zone is part of the
  // email's idempotency key (same minute, same times: another zone is another email, Korea alone the same one).
  const realNow = Date.now, frozen = realNow();
  Date.now = () => frozen;
  try {
    assert.equal((await adminActions.sendInterviewLink(app.id, [t2.id, t3.id], 'Asia/Tokyo')).success, true);
    const tokyo = mails.at(-1)!;
    assert.equal((await adminActions.sendInterviewLink(app.id, [t2.id, t3.id], 'Asia/Seoul')).success, true);
    const korea = mails.at(-1)!;
    assert.equal((await adminActions.sendInterviewLink(app.id, [t2.id, t3.id], 'Not/AZone')).success, true);
    const unknown = mails.at(-1)!;
    assert.ok(tokyo.text.includes('(일본)'), 'any other zone is listed, even one on the same clock');
    for (const mail of [korea, unknown]) {
      assert.ok(mail.text.includes(`- ${formatSlotKo(t2.startsAt, t2.endsAt)}\n`), 'Korea time only');
      assert.ok(!mail.text.includes('(한국 시간) · ') && !mail.text.includes('(Korea time) · ') && mail.text.includes('(한국 시간 기준)') && mail.text.includes('(Korea time):'));
    }
    assert.notEqual(tokyo.idempotencyKey, korea.idempotencyKey);
    assert.equal(korea.idempotencyKey, unknown.idempotencyKey, 'the same email');
  } finally {
    Date.now = realNow;
  }

  // The applicant picks US Central on the page: the booking keeps it for the "your time" lines of the emails.
  const token = (await interviews.activeInvite(app.id)).token;
  cookieJar.set(link.INTERVIEW_COOKIE, link.rememberInviteToken(cookieJar.get(link.INTERVIEW_COOKIE), token));
  const booked = await interviewActions.bookInterviewTime(link.inviteRef(token), t3.id, 'America/Chicago');
  assert.equal(booked.ok, true, JSON.stringify(booked));
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: t3.id } })).bookedTimeZone, 'America/Chicago');
  const confirmation = mails.find(mail => mail.subject.includes('Interview confirmed') && mail.idempotencyKey && mail.text.includes(formatSlotKo(t3.startsAt, t3.endsAt)))!;
  assert.ok(confirmation, 'confirmation sent');
  assert.ok(confirmation.text.includes(`미국 중부 시간: ${formatSlotIn(t3.startsAt, t3.endsAt, 'America/Chicago', 'ko')}`), confirmation.text);
  assert.ok(confirmation.text.includes(`US Central time: ${formatSlotIn(t3.startsAt, t3.endsAt, 'America/Chicago', 'en')}`), confirmation.text);
  // A zone the server does not know is not kept.
  assert.equal((await interviewActions.bookInterviewTime(link.inviteRef(token), t2.id, 'Not/AZone')).ok, true);
  assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: t2.id } })).bookedTimeZone, null);
});

// ── Zoom, the default interview link, one sender, names ─────────────────────────────────────────────────────────

/** Obviously made-up links on zoom.us (never a real room): the default interview link, and a later value of it. */
const ZOOM = 'https://example.zoom.us/j/000?pwd=test';
const ZOOM_LATER = 'https://example.zoom.us/j/111?pwd=later';
/** A fixed link that is not on zoom.us (the host only starts with "zoom"). */
const OTHER_LINK = 'https://zoom.example.test/j/123';

/** Runs `fn` with INTERVIEW_MEETING_URL set to `value` (unset for undefined), then puts the earlier value back. */
async function withDefaultLink<T>(value: string | undefined, fn: () => Promise<T>): Promise<T> {
  const before = process.env.INTERVIEW_MEETING_URL;
  if (value === undefined) delete process.env.INTERVIEW_MEETING_URL; else process.env.INTERVIEW_MEETING_URL = value;
  try { return await fn(); }
  finally { if (before === undefined) delete process.env.INTERVIEW_MEETING_URL; else process.env.INTERVIEW_MEETING_URL = before; }
}

/** The .ics text with its folded lines joined again. */
const unfolded = (ics: string) => ics.replace(/\r\n /g, '');
const attachedIcs = (mail: Mail) => unfolded(Buffer.from(mail.attachments![0].content, 'base64').toString('utf8'));

/** What the /interview page hands to its client component for this link (the browser gets nothing else of the times). */
async function pickerProps(token: string): Promise<any> {
  cookieJar.set(link.INTERVIEW_COOKIE, link.rememberInviteToken(undefined, token));
  const tree = await InterviewPage({ searchParams: Promise.resolve({ v: link.inviteRef(token) }) });
  let found: any = null;
  const walk = (node: any) => {
    if (found || node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!isValidElement(node)) return;
    const element = node as any;
    if (element.type === InterviewPicker) { found = element.props; return; }
    walk(element.props?.children);
  };
  walk(tree);
  return found;
}

test('one sender: Google Calendar emails the family nothing of its own', () => {
  assert.equal(GOOGLE_EMAILS_GUESTS, false);
});

test('a default interview link: a booking on a time without a link gets it instead of a Meet room, shows it everywhere and keeps it when the variable changes', async () => {
  cookieJar.clear();
  const s1 = await makeSlot(24 * 330), s2 = await makeSlot(24 * 330 + 1), own = await makeSlot(24 * 330 + 2, 30, { meetingUrl: OTHER_LINK });
  const a = await screened(91, programA, [s1, own]), b = await screened(92, programA, [s2]);
  const s3 = await makeSlot(24 * 330 + 3);
  const linkOf = async (applicationId: string) => (await interviews.interviewInfoFor([applicationId])).get(applicationId).slot.meetingLink;
  await withDefaultLink(ZOOM, async () => {
    const inserts = google.inserts.length, before = mails.length;
    const booked = await interviews.bookSlot(a.token, s1.id);
    assert.equal(booked.ok, true, JSON.stringify(booked));
    assert.equal(booked.slot.meetingLink, ZOOM);
    // Google: one event with the link as its location; no Meet room is asked for and nobody is emailed.
    assert.equal(google.inserts.length, inserts + 1);
    const insert = google.inserts.at(-1);
    assert.equal(insert.conferenceDataVersion, 0);
    assert.equal(insert.requestBody.conferenceData, undefined);
    assert.equal(insert.requestBody.location, ZOOM);
    assert.equal(insert.sendUpdates, 'none');
    // Stored with the booking, next to the event.
    const row = await db.interviewSlot.findUniqueOrThrow({ where: { id: s1.id } });
    assert.deepEqual({ own: row.meetingUrl, stored: row.meetLink }, { own: null, stored: ZOOM });
    assert.match(row.calendarEventId ?? '', /^evt-/);
    // The confirmation, its calendar file and the note to admissions carry it; a Zoom link adds the name request.
    const sent = mails.slice(before);
    const confirmation = sent.find(m => /Interview confirmed/.test(m.subject))!;
    assert.ok(confirmation.text.includes(`참여 링크: ${ZOOM}`) && confirmation.text.includes(`Join: ${ZOOM}`), confirmation.text);
    assert.ok(confirmation.text.includes('조용한 곳에서 몇 분 일찍 접속해 주세요.\nZoom에는 학생 이름으로 접속해 주세요.'), confirmation.text);
    assert.ok(confirmation.text.includes("Please join a few minutes early from a quiet place.\nPlease join Zoom under the student's name."), confirmation.text);
    const ics = attachedIcs(confirmation);
    assert.ok(ics.includes(`LOCATION:${ZOOM}\r\n`) && ics.includes(`URL:${ZOOM}\r\n`) && ics.includes(`Join: ${ZOOM}`), ics);
    assert.ok(sent.find(m => m.to === 'admissions@example.test')!.text.includes(`Meeting link: ${ZOOM}`));
    // The applicant's dashboards, the page and its calendar download.
    assert.equal(await linkOf(a.app.id), ZOOM);
    assert.equal(interviews.applicantInterviewView('SCREENED', (await interviews.interviewInfoFor([a.app.id])).get(a.app.id)).booked.meetingLink, ZOOM);
    assert.equal((await pickerProps(a.token)).booking.meetingLink, ZOOM);
    const download = await calendarFile(new Request(`https://example.test/interview/calendar?v=${link.inviteRef(a.token)}`));
    assert.ok(unfolded(await download.text()).includes(`LOCATION:${ZOOM}\r\n`));
    // Before booking, the other applicant's page is told "Zoom" but is never sent the link.
    const waiting = await pickerProps(b.token);
    assert.deepEqual({ zoom: waiting.zoom, booking: waiting.booking, times: waiting.slots.map((slot: any) => slot.id) }, { zoom: true, booking: null, times: [s2.id] });
    assert.ok(!JSON.stringify(waiting).includes('zoom.us'), 'the link of a time that is not booked stays on the server');
  });

  // The variable changes: the booking keeps the link it was confirmed with; a booking made now gets the new one.
  await withDefaultLink(ZOOM_LATER, async () => {
    assert.equal(await linkOf(a.app.id), ZOOM);
    assert.equal((await pickerProps(a.token)).booking.meetingLink, ZOOM);
    const download = await calendarFile(new Request(`https://example.test/interview/calendar?v=${link.inviteRef(a.token)}`));
    assert.ok(unfolded(await download.text()).includes(`LOCATION:${ZOOM}\r\n`));
    const other = await interviews.bookSlot(b.token, s2.id);
    assert.equal(other.ok && other.slot.meetingLink, ZOOM_LATER);
    assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: s2.id } })).meetLink, ZOOM_LATER);
  });
  // Taken away again: both keep theirs.
  assert.equal(await linkOf(a.app.id), ZOOM);
  assert.equal(await linkOf(b.app.id), ZOOM_LATER);

  // Moved to a time with a fixed link of its own: that link wins, the event is replaced, and nothing is stored for
  // the booking (the freed time loses the stored link, so its next booking follows the default of that day).
  await withDefaultLink(ZOOM, async () => {
    const before = mails.length, deletes = google.deletes.length;
    const eventId = (await db.interviewSlot.findUniqueOrThrow({ where: { id: s1.id } })).calendarEventId;
    const moved = await interviews.bookSlot(a.token, own.id);
    assert.equal(moved.ok && moved.changed, true);
    assert.equal(moved.slot.meetingLink, OTHER_LINK);
    assert.equal(google.deletes.length, deletes + 1);
    assert.deepEqual({ id: google.deletes.at(-1).eventId, updates: google.deletes.at(-1).sendUpdates }, { id: eventId, updates: 'none' });
    assert.equal(google.inserts.at(-1).requestBody.location, OTHER_LINK);
    const [freed, now] = await Promise.all([db.interviewSlot.findUniqueOrThrow({ where: { id: s1.id } }), db.interviewSlot.findUniqueOrThrow({ where: { id: own.id } })]);
    assert.deepEqual({ app: freed.applicationId, stored: freed.meetLink, event: freed.calendarEventId }, { app: null, stored: null, event: null });
    assert.deepEqual({ own: now.meetingUrl, stored: now.meetLink }, { own: OTHER_LINK, stored: null });
    const change = mails.slice(before).find(m => /Interview time changed/.test(m.subject))!;
    assert.ok(change.text.includes(`Join: ${OTHER_LINK}`) && !/Zoom에는|join Zoom/.test(change.text), 'not a Zoom link: no name request');
    assert.ok(attachedIcs(change).includes(`LOCATION:${OTHER_LINK}\r\n`));

    // A booking that moves to another time without a link is confirmed anew, with the default of that day: the
    // stored one (the later value here) is not carried along, and the calendar event is replaced to match.
    await offer(b.app, s3);
    const event = (await db.interviewSlot.findUniqueOrThrow({ where: { id: s2.id } })).calendarEventId;
    const patches = google.patches.length;
    const again = await interviews.bookSlot(b.token, s3.id);
    assert.equal(again.ok && again.slot.meetingLink, ZOOM);
    assert.equal(google.patches.length, patches, 'not moved: its location would be the other link');
    assert.equal(google.deletes.at(-1).eventId, event);
    assert.equal(google.inserts.at(-1).requestBody.location, ZOOM);
    assert.equal((await db.interviewSlot.findUniqueOrThrow({ where: { id: s3.id } })).meetLink, ZOOM);
  });

  // With the same default, a move between times without a link keeps the calendar event (its location is still right).
  await withDefaultLink(ZOOM, async () => {
    await offer(b.app, s2);
    const event = (await db.interviewSlot.findUniqueOrThrow({ where: { id: s3.id } })).calendarEventId;
    const inserts = google.inserts.length, patches = google.patches.length;
    const back = await interviews.bookSlot(b.token, s2.id);
    assert.equal(back.ok && back.slot.meetingLink, ZOOM);
    assert.deepEqual({ inserts: google.inserts.length, patches: google.patches.length }, { inserts, patches: patches + 1 });
    const row = await db.interviewSlot.findUniqueOrThrow({ where: { id: s2.id } });
    assert.deepEqual({ event: row.calendarEventId, stored: row.meetLink }, { event, stored: ZOOM });
  });
});

test('without Google Calendar the default link is still the booking’s link, stored with it', async () => {
  const c = await screened(93);
  const slot = await makeSlot(24 * 331);
  await offer(c.app, slot);
  google.fail = true;
  try {
    await withDefaultLink(ZOOM, async () => {
      const before = mails.length;
      const booked = await interviews.bookSlot(c.token, slot.id);
      assert.equal(booked.ok && booked.slot.meetingLink, ZOOM);
      const row = await db.interviewSlot.findUniqueOrThrow({ where: { id: slot.id } });
      assert.deepEqual({ event: row.calendarEventId, stored: row.meetLink }, { event: null, stored: ZOOM });
      const confirmation = mails.slice(before).find(m => /Interview confirmed/.test(m.subject))!;
      assert.ok(confirmation.text.includes(`Join: ${ZOOM}`));
      assert.ok(attachedIcs(confirmation).includes(`LOCATION:${ZOOM}\r\n`));
    });
  } finally { google.fail = false; }
  assert.equal((await interviews.interviewInfoFor([c.app.id])).get(c.app.id).slot.meetingLink, ZOOM, 'kept without the variable');
});

test('a booking that has a Google Meet room keeps it when it moves to another time without a link, also once a default link is set', async () => {
  cookieJar.clear();
  const d = await screened(94);
  const m1 = await makeSlot(24 * 332), m2 = await makeSlot(24 * 332 + 1), m3 = await makeSlot(24 * 332 + 2);
  await offer(d.app, m1, m2, m3);
  assert.equal((await interviews.bookSlot(d.token, m1.id)).ok, true);
  const first = await db.interviewSlot.findUniqueOrThrow({ where: { id: m1.id } });
  assert.match(first.meetLink ?? '', /^https:\/\/meet\.google\.com\//);
  await withDefaultLink(ZOOM, async () => {
    // The booking that exists is on Meet, so nothing sent to this family says Zoom, although the default is Zoom.
    assert.equal((await pickerProps(d.token)).zoom, false);
    assert.equal((await adminActions.sendInterviewLink(d.app.id, [m2.id, m3.id])).success, true);
    assert.ok(!/zoom/i.test(mails.at(-1)!.text), mails.at(-1)!.text);
    const dialog = await adminActions.getInterviewOffer(d.app.id);
    assert.equal(dialog.offer.booked.zoom, false);
    assert.equal(dialog.offer.times.find((time: any) => time.id === m2.id).meeting, 'kept');

    const inserts = google.inserts.length, patches = google.patches.length, before = mails.length;
    const moved = await interviews.bookSlot(d.token, m2.id);
    assert.equal(moved.ok && moved.changed, true);
    assert.equal(moved.slot.meetingLink, first.meetLink);
    assert.deepEqual({ inserts: google.inserts.length, patches: google.patches.length }, { inserts, patches: patches + 1 }, 'the same event, moved');
    const now = await db.interviewSlot.findUniqueOrThrow({ where: { id: m2.id } });
    assert.deepEqual({ event: now.calendarEventId, stored: now.meetLink }, { event: first.calendarEventId, stored: first.meetLink });
    const change = mails.slice(before).find(m => /Interview time changed/.test(m.subject))!;
    assert.ok(change.text.includes(`Join: ${first.meetLink}`) && !/zoom/i.test(change.text));

    // A new booking (cancelled, then booked again) is a new one: it gets the default.
    assert.equal((await interviews.cancelBookingByToken(d.token)).ok, true);
    const again = await interviews.bookSlot(d.token, m3.id);
    assert.equal(again.ok && again.slot.meetingLink, ZOOM);
  });
});

test('a booking changed while its calendar step was running loses nothing: the late event is deleted and the newer booking keeps its own event and link', async () => {
  const r = await screened(98);
  const slot = await makeSlot(24 * 335);
  await offer(r.app, slot);
  const reached = async (count: number) => { for (let i = 0; i < 250 && google.held < count; i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(google.held, count, 'the calendar step started'); };
  await withDefaultLink(ZOOM, async () => {
    // 1. Cancelled before the calendar answered: no event, no link and no confirmation stay behind.
    let release!: () => void;
    google.holdNext = new Promise<void>(resolve => { release = resolve; });
    const held = google.held, before = mails.length, started = Date.now();
    const pending = interviews.bookSlot(r.token, slot.id, { now: new Date(started) });
    await reached(held + 1);
    assert.equal((await interviews.cancelBookingByToken(r.token)).ok, true);
    release();
    assert.equal((await pending).ok, true);
    let row = await db.interviewSlot.findUniqueOrThrow({ where: { id: slot.id } });
    assert.deepEqual({ app: row.applicationId, event: row.calendarEventId, stored: row.meetLink }, { app: null, event: null, stored: null });
    assert.equal(google.deletes.at(-1).eventId, `evt-${eventSeq}`, 'the event made for the cancelled booking is removed');
    assert.ok(!mails.slice(before).some(m => /Interview confirmed/.test(m.subject)), 'no confirmation for a booking that no longer exists');

    // 2. Cancelled and booked again on the same time before the first calendar step ended: the second booking's event
    // and link stay; the first one's late event is deleted and overwrites nothing.
    google.holdNext = new Promise<void>(resolve => { release = resolve; });
    const slow = interviews.bookSlot(r.token, slot.id, { now: new Date(started + 1000) });
    await reached(held + 2);
    assert.equal((await interviews.cancelBookingByToken(r.token)).ok, true);
    const second = await interviews.bookSlot(r.token, slot.id, { now: new Date(started + 2000) });
    assert.equal(second.ok && second.slot.meetingLink, ZOOM);
    const kept = await db.interviewSlot.findUniqueOrThrow({ where: { id: slot.id } });
    assert.match(kept.calendarEventId ?? '', /^evt-/);
    release();
    assert.equal((await slow).ok, true);
    row = await db.interviewSlot.findUniqueOrThrow({ where: { id: slot.id } });
    assert.deepEqual({ app: row.applicationId, event: row.calendarEventId, stored: row.meetLink }, { app: r.app.id, event: kept.calendarEventId, stored: ZOOM });
    assert.equal(google.deletes.at(-1).eventId, `evt-${eventSeq}`);
    assert.notEqual(google.deletes.at(-1).eventId, kept.calendarEventId, 'only the late event is deleted');
  });
});

test('the invitation says Zoom only when every offered time is on Zoom; the medium is part of the email’s key', async () => {
  cookieJar.clear();
  const z1 = await makeSlot(24 * 340, 30, { meetingUrl: ZOOM }), z2 = await makeSlot(24 * 340 + 1, 30, { meetingUrl: ZOOM });
  const plain = await makeSlot(24 * 340 + 2), other = await makeSlot(24 * 340 + 3, 30, { meetingUrl: OTHER_LINK });
  const zoomBulletKo = '- 인터뷰는 Zoom으로 진행합니다. 예약을 마치시면 Zoom 참여 링크가 예약 페이지에 바로 표시되며, 확인 메일로도 보내 드립니다.';
  const zoomBulletEn = '- The interview is on Zoom. As soon as you book, the Zoom link appears on the booking page; we also send it in the confirmation email.';

  // Every offered time has a Zoom link of its own: the first invitation says so and promises the link on the page.
  const all = await makeApplicant(95, programA, { studentFirstName: 'Mina', studentLastName: 'Park' });
  assert.equal((await adminActions.passScreeningAndSendInvite(all.id, all.updatedAt, [z1.id, z2.id])).success, true);
  const invitation = mails.at(-1)!;
  const [ko, en] = invitation.text.split('Hello from CRI');
  assert.match(invitation.subject, /Interview invitation/);
  assert.ok(ko.includes('Mina Park 학생이 지원한 CRI Winter Online Research Program의 QA Interview Program A 과정의 1차 서류 심사에 합격하셨습니다. 축하드립니다.'), ko);
  assert.ok(ko.includes('다음 단계는 Zoom으로 진행하는 짧은 온라인 인터뷰입니다. 아래 시간 가운데 편하신 시간을 골라 주세요 (한국 시간 기준).'), ko);
  assert.ok(en.includes("Mina Park's application to the QA Interview Program A course of the CRI Winter Online Research Program has passed our first review. Congratulations."), en);
  assert.ok(en.includes('The next step is a short online interview on Zoom. These are the times you can choose from (Korea time):'), en);
  assert.ok(ko.includes(zoomBulletKo) && en.includes(zoomBulletEn));
  assert.ok(!invitation.text.includes('zoom.us'), 'the link itself comes only with a booking');
  const allToken = (await interviews.activeInvite(all.id)).token;
  assert.equal((await pickerProps(allToken)).zoom, true);

  // A mixed set (one time would get a Google Meet room, one has another fixed link): the neutral wording, no promise.
  const mixed = await makeApplicant(96);
  assert.equal((await adminActions.passScreeningAndSendInvite(mixed.id, mixed.updatedAt, [z1.id, plain.id, other.id])).success, true);
  const neutral = mails.at(-1)!;
  assert.match(neutral.subject, /Interview invitation/);
  assert.ok(neutral.text.includes('다음 단계는 짧은 온라인 인터뷰입니다.') && neutral.text.includes('The next step is a short online interview. These are the times'));
  assert.ok(!/zoom/i.test(neutral.text), neutral.text);
  const mixedToken = (await interviews.activeInvite(mixed.id)).token;
  assert.equal((await pickerProps(mixedToken)).zoom, false);

  // What the dialog is told for each time (never the link), the default link's state and where replies go.
  const kinds = async () => {
    const dialog = await adminActions.getInterviewOffer(mixed.id);
    assert.equal(dialog.success, true, JSON.stringify(dialog));
    assert.ok(!JSON.stringify(dialog.offer.times).includes('https://'), 'no meeting link in the listed times');
    const of = (id: string) => dialog.offer.times.find((time: any) => time.id === id).meeting;
    return { zoom: of(z1.id), plain: of(plain.id), other: of(other.id), defaultLink: dialog.offer.defaultLink, replyTo: dialog.offer.replyTo, booked: dialog.offer.booked };
  };
  const inbox = process.env.ADMISSIONS_NOTIFY_EMAIL?.trim() || 'support@cri.kr';
  assert.deepEqual(await kinds(), { zoom: 'zoom', plain: 'meet', other: 'fixed', defaultLink: { set: false, zoom: false, problem: null }, replyTo: inbox, booked: null });
  await withDefaultLink(ZOOM, async () => assert.deepEqual(await kinds(), { zoom: 'zoom', plain: 'zoom', other: 'fixed', defaultLink: { set: true, zoom: true, problem: null }, replyTo: inbox, booked: null }));
  await withDefaultLink('https://meet.example.test/room', async () => assert.deepEqual(await kinds(), { zoom: 'zoom', plain: 'default', other: 'fixed', defaultLink: { set: true, zoom: false, problem: null }, replyTo: inbox, booked: null }));
  await withDefaultLink('Join Zoom Meeting https://example.zoom.us/j/000', async () => {
    const ignored = await kinds();
    assert.deepEqual({ plain: ignored.plain, set: ignored.defaultLink.set }, { plain: 'meet', set: false });
    assert.match(ignored.defaultLink.problem, /INTERVIEW_MEETING_URL holds more than a link \(there is a space in it\), so it is ignored/);
  });
  await withDefaultLink('example.zoom.us/j/000', async () => assert.match((await kinds()).defaultLink.problem, /INTERVIEW_MEETING_URL is not a full https:\/\/ address/));
  // A Google Meet room cannot be the shared default: it would be taken for a booking's own room.
  await withDefaultLink('https://meet.google.com/abc-defg-hij', async () => {
    const ignored = await kinds();
    assert.deepEqual({ plain: ignored.plain, set: ignored.defaultLink.set }, { plain: 'meet', set: false });
    assert.match(ignored.defaultLink.problem, /is a Google Meet link, which cannot be the shared default/);
  });

  // The follow-ups ("new times", "times again") say Zoom too when it is true, and only then. With the clock held
  // still, the same link, kind of email and set of times differ in nothing but the medium: another key.
  const realNow = Date.now, frozen = realNow();
  Date.now = () => frozen;
  try {
    assert.equal((await adminActions.sendInterviewLink(all.id, [z1.id, plain.id])).success, true);
    const newNeutral = mails.at(-1)!;
    assert.equal(newNeutral.subject, '[CRI] Mina Park 학생 인터뷰 시간 새로 안내 / New interview times');
    assert.ok(!/zoom/i.test(newNeutral.text));
    assert.equal((await adminActions.sendInterviewLink(all.id, [z1.id, plain.id])).success, true);
    const againNeutral = mails.at(-1)!;
    assert.equal(againNeutral.subject, '[CRI] Mina Park 학생 인터뷰 시간 다시 안내 / Interview times');
    assert.ok(!/zoom/i.test(againNeutral.text));
    await withDefaultLink(ZOOM, async () => {
      // With the default link the time without a link is on Zoom as well.
      assert.equal((await adminActions.sendInterviewLink(all.id, [z1.id, plain.id])).success, true);
      const againZoom = mails.at(-1)!;
      assert.equal(againZoom.subject, againNeutral.subject);
      assert.ok(againZoom.text.includes(zoomBulletKo) && againZoom.text.includes(zoomBulletEn));
      assert.notEqual(againZoom.idempotencyKey, againNeutral.idempotencyKey, 'the same email but for the medium: not the same key');
      assert.equal((await adminActions.sendInterviewLink(all.id, [z1.id, z2.id, plain.id])).success, true);
      const newZoom = mails.at(-1)!;
      assert.equal(newZoom.subject, newNeutral.subject);
      assert.ok(newZoom.text.includes(zoomBulletKo) && newZoom.text.includes(zoomBulletEn));
      assert.equal((await pickerProps(allToken)).zoom, true);
    });
  } finally {
    Date.now = realNow;
  }

  // The reminder repeats the name request for a Zoom link.
  const soon = await makeSlot(20, 30, { meetingUrl: ZOOM });
  await holdSlot(soon.id, all.id, new Date(Date.now() - 2 * 86400_000));
  const before = mails.length;
  assert.ok((await interviews.sendDueReminders(new Date())).sent >= 1);
  const reminder = mails.slice(before).find(m => /Interview reminder/.test(m.subject) && JSON.stringify(m.to).includes(emails(95).account))!;
  assert.ok(reminder.text.includes(`Join: ${ZOOM}`) && reminder.text.includes('Zoom에는 학생 이름으로 접속해 주세요.') && reminder.text.includes("Please join Zoom under the student's name."), reminder.text);
});

test('emails to the family print a Korean name family name first and leave out a "name" that is not one; admissions still sees what was typed', async () => {
  const slot = await makeSlot(24 * 345), slot2 = await makeSlot(24 * 345 + 1);
  // Typed as the form asks: 이름 (given name) first, then 성 (family name).
  const korean = await makeApplicant(97, programA, { studentFirstName: '민준', studentLastName: '김' });
  assert.equal((await adminActions.passScreeningAndSendInvite(korean.id, korean.updatedAt, [slot.id])).success, true);
  let mail = mails.at(-1)!;
  assert.ok(mail.text.includes('김민준 학생이 지원한 CRI Winter Online Research Program의 QA Interview Program A 과정의 1차 서류 심사에 합격하셨습니다.'), mail.text);
  assert.ok(mail.text.includes("김민준's application to the QA Interview Program A course of the CRI Winter Online Research Program has passed our first review."), mail.text);
  assert.ok(!mail.text.includes('민준 김'));
  // The subject names the student, so a parent or an agency with two applicants can tell the emails apart.
  assert.equal(mail.subject, '[CRI] 김민준 학생 서류 심사 결과 및 인터뷰 일정 선택 안내 / Interview invitation');
  // The Interview times window is told the same name, so staff see it before an email goes out.
  assert.deepEqual((await adminActions.getInterviewOffer(korean.id)).offer.mailName, { name: '김민준', leftOut: null });
  const before = mails.length;
  assert.equal((await interviews.bookSlot((await interviews.activeInvite(korean.id)).token, slot.id)).ok, true);
  const sent = mails.slice(before);
  const booked = sent.find(m => /Interview confirmed/.test(m.subject))!;
  assert.ok(booked.text.includes('김민준 학생의 인터뷰가 예약되었습니다.'));
  assert.match(booked.subject, /^\[CRI\] 김민준 학생 인터뷰 예약 확인 · .* \/ Interview confirmed$/);
  // The "Program" line names the course with its CRI program, never the bare title.
  assert.ok(booked.text.includes('\n프로그램: CRI Winter Online Research Program의 QA Interview Program A 과정\n'), booked.text);
  assert.ok(booked.text.includes('\nProgram: QA Interview Program A course of the CRI Winter Online Research Program\n'), booked.text);
  // The notice to admissions names the student as the admin screens do: a Korean name family name first there too
  // (joinName in src/lib/admission-offer.ts is the one rule for joining the two name fields). The calendar entry is
  // seen by the family's guests as well, so it carries the family-facing name.
  assert.match(sent.find(m => m.to === 'admissions@example.test')!.subject, /^\[CRI interview\] booked · 김민준 · /);
  assert.equal(google.inserts.at(-1).requestBody.summary, 'CRI admissions interview · 김민준');

  // A "family name" that carries sentences, line breaks and a link: nothing of it reaches the family's email.
  const forgedName = '김 학생이 최종 합격하셨습니다.\n\n또한 CRI 장학생으로 선발하여 수업료 전액에 해당하는 장학금을 드립니다.\n\nhttps://evil.example.test/pay';
  const forged = await makeApplicant(99, programA, { studentFirstName: '민준', studentLastName: forgedName });
  assert.equal((await adminActions.passScreeningAndSendInvite(forged.id, forged.updatedAt, [slot2.id])).success, true);
  mail = mails.at(-1)!;
  assert.ok(mail.text.includes('\n지원하신 CRI Winter Online Research Program의 QA Interview Program A 과정의 1차 서류 심사에 합격하셨습니다. 축하드립니다.'), mail.text);
  assert.ok(mail.text.includes('\nYour application to the QA Interview Program A course of the CRI Winter Online Research Program has passed our first review. Congratulations.'), mail.text);
  assert.ok(!/장학|최종 합격|evil\.example\.test|민준/.test(mail.text), mail.text);
  const shown = (await adminActions.getInterviewOffer(forged.id)).offer.mailName;
  assert.equal(shown.name, '');
  assert.ok(shown.leftOut && shown.leftOut.startsWith('민준 김 학생이 최종 합격하셨습니다.'), JSON.stringify(shown));
  const beforeForged = mails.length;
  assert.equal((await interviews.bookSlot((await interviews.activeInvite(forged.id)).token, slot2.id)).ok, true);
  const forgedSent = mails.slice(beforeForged);
  const confirmation = forgedSent.find(m => /Interview confirmed/.test(m.subject))!;
  assert.ok(confirmation.text.includes('지원자의 인터뷰가 예약되었습니다.') && confirmation.text.includes('Your interview is booked.'));
  assert.ok(!/장학|evil\.example\.test/.test(confirmation.text));
  // Admissions reads what was typed, on one line (a subject cannot hold a line break).
  const notice = forgedSent.find(m => m.to === 'admissions@example.test')!;
  assert.ok(!/[\r\n]/.test(notice.subject) && notice.subject.includes('민준 김 학생이 최종 합격하셨습니다.'), notice.subject);
  assert.ok(notice.text.split('\n').some(line => line.startsWith('Student: 민준 김 학생이 최종 합격하셨습니다. 또한 CRI 장학생으로')), notice.text);
  // The calendar entry is shown to the family's guests too: nothing of the forged name is in its title.
  assert.equal(google.inserts.at(-1).requestBody.summary, 'CRI admissions interview');
  assert.equal(confirmation.subject.startsWith('[CRI] 인터뷰 예약 확인 · '), true, confirmation.subject);

  // No student name in the form: a student's own account name stands in, a parent's or an agency's never does.
  const slot3 = await makeSlot(24 * 345 + 2), slot4 = await makeSlot(24 * 345 + 3);
  const own = await makeApplicant(100, programA, { studentFirstName: '', studentLastName: '' });
  await db.user.update({ where: { id: own.userId }, data: { name: 'Jamie Rivera' } });
  assert.equal((await adminActions.passScreeningAndSendInvite(own.id, own.updatedAt, [slot3.id])).success, true);
  assert.ok(mails.at(-1)!.text.includes('Jamie Rivera 학생이 지원한 '), mails.at(-1)!.text);
  const guardian = await makeApplicant(101, programA, { studentFirstName: '', studentLastName: '' });
  await db.user.update({ where: { id: guardian.userId }, data: { name: 'Younghee Park', role: 'PARENT' } });
  assert.equal((await adminActions.passScreeningAndSendInvite(guardian.id, guardian.updatedAt, [slot4.id])).success, true);
  mail = mails.at(-1)!;
  assert.ok(mail.text.includes('\n지원하신 CRI Winter Online Research Program의 QA Interview Program A 과정의 1차 서류 심사에 합격하셨습니다.'), mail.text);
  assert.ok(!/Younghee|Park/.test(mail.text) && !/Younghee|Park/.test(mail.subject), 'a parent is never called the student');
});
