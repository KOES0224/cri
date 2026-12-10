/** Run only against a disposable local PostgreSQL database with the current schema. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
const url = new URL(process.env.DATABASE_URL || 'http://missing');
if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Inquiry history tests require a disposable LOCAL database.');
let session: any = null;
require.cache[require.resolve('next-auth')] = { exports: { getServerSession: async () => session } } as any;
require.cache[require.resolve('next/cache')] = { exports: { revalidatePath: () => {} } } as any;
const { prisma: db } = require('../src/lib/prisma') as { prisma: PrismaClient };
const { getLeadDetails, addLeadNote, manuallyLinkLeadToUser, createLead, scheduleNotification, deleteNotification } = require('../src/app/actions/crm');
const { getUserDetails } = require('../src/app/actions/users');

// "_" is a one-character wildcard in the database's case-insensitive match: p_<k>@ also finds px<k>@.
const k = randomUUID().replace(/-/g, '').slice(0, 12);
const adminId = `admin-${k}`, personId = `person-${k}`, lookalikeId = `lookalike-${k}`;
const personEmail = `p_${k}@example.test`, lookalikeEmail = `px${k}@example.test`, momEmail = `mom_${k}@example.test`;
const at = (iso: string) => new Date(iso);
const ids = (history: any[]) => history.map(item => item.id);

test('an inquiry shows the same person\'s record and other inquiries, and nobody else\'s', async () => {
  await db.user.createMany({ data: [
    { id: adminId, email: `${adminId}@example.test`, role: 'ADMIN', name: 'QA Admin' },
    { id: personId, email: personEmail, role: 'STUDENT', name: 'Returning Person', password: 'synthetic-hash', createdAt: at('2025-11-15T00:00:00Z') },
    { id: lookalikeId, email: lookalikeEmail, role: 'STUDENT', name: 'Lookalike Person' },
  ] });
  try {
    session = { user: { id: adminId, role: 'ADMIN', name: 'QA Admin' } };
    const personNote = await db.userActivity.create({ data: { userId: personId, adminName: 'QA Admin', action: 'NOTE_ADDED', content: 'Called about summer. Did not pay.', createdAt: at('2025-11-18T00:00:00Z') } });
    const lookalikeNote = await db.userActivity.create({ data: { userId: lookalikeId, adminName: 'QA Admin', action: 'NOTE_ADDED', content: 'Someone else entirely.', createdAt: at('2025-11-19T00:00:00Z') } });
    const personReminder = await db.notification.create({ data: { userId: personId, adminName: 'QA Admin', message: 'Call back', dueDate: at('2030-01-02T00:00:00Z') } });
    // Sent a year ago without signing in, address typed in another case.
    const old = await db.lead.create({ data: { name: 'Returning Person', email: `P_${k}@Example.test`, notes: 'Summer question', createdAt: at('2025-11-10T00:00:00Z') } });
    const oldNote = await db.leadActivity.create({ data: { leadId: old.id, adminName: 'QA Admin', action: 'NOTE_ADDED', content: 'Replied.', createdAt: at('2025-11-11T00:00:00Z') } });
    const oldReminder = await db.notification.create({ data: { leadId: old.id, adminName: 'QA Admin', message: 'Old inquiry reminder', dueDate: at('2030-01-01T00:00:00Z') } });
    // Sent now while signed in, with a parent's address typed into the form.
    const now = await db.lead.create({ data: { name: 'returning person', email: momEmail, userId: personId, notes: 'Winter question', createdAt: at('2026-11-20T00:00:00Z') } });
    // The parent wrote again without signing in.
    const mom = await db.lead.create({ data: { name: 'Mom', email: momEmail, notes: 'Any news?', createdAt: at('2026-12-01T00:00:00Z') } });
    // Another account typed this person's address; and an inquiry from the look-alike address.
    const foreign = await db.lead.create({ data: { name: 'Foreign', email: personEmail, userId: lookalikeId, notes: 'Linked to another account', createdAt: at('2026-10-01T00:00:00Z') } });
    const lookalike = await db.lead.create({ data: { name: 'Lookalike', email: lookalikeEmail, notes: 'Look-alike address', createdAt: at('2026-10-02T00:00:00Z') } });

    // The linked inquiry: person record, the old inquiry (account address), the parent's inquiry (typed address).
    const linked = await getLeadDetails(now.id);
    assert.equal(linked.user.id, personId); assert.equal(linked.matchedUser, null); assert.equal(linked.otherLeadCount, 2);
    assert.deepEqual(ids(linked.history), [`inquiry-${old.id}`, oldNote.id, personNote.id, `received-${now.id}`, `inquiry-${mom.id}`]);
    const byId = Object.fromEntries(linked.history.map((item: any) => [item.id, item]));
    assert.deepEqual([byId[`inquiry-${old.id}`].origin, byId[`inquiry-${old.id}`].otherLeadWhen, byId[`inquiry-${old.id}`].content], ['otherLead', 'earlier', 'Summer question']);
    assert.deepEqual([byId[oldNote.id].origin, byId[oldNote.id].otherLeadId, byId[oldNote.id].otherLeadName], ['otherLead', old.id, 'Returning Person']);
    assert.deepEqual([byId[personNote.id].origin, byId[`inquiry-${mom.id}`].otherLeadWhen], ['person', 'later']);
    assert.deepEqual(linked.notifications.map((item: any) => [item.id, item.otherLeadName]), [[oldReminder.id, 'Returning Person'], [personReminder.id, null]]);
    assert.equal('password' in linked.user, false);

    // The old, unlinked inquiry finds the account by its exact address, never the look-alike one.
    const unlinked = await getLeadDetails(old.id);
    assert.equal(unlinked.user, null); assert.equal(unlinked.matchedUser.id, personId);
    assert.deepEqual(ids(unlinked.history), [`received-${old.id}`, oldNote.id, personNote.id, `inquiry-${now.id}`]);
    assert.equal(unlinked.history.some((item: any) => item.id === lookalikeNote.id || item.otherLeadId === lookalike.id || item.otherLeadId === foreign.id), false);

    // The look-alike address has its own account and inquiries.
    const other = await getLeadDetails(lookalike.id);
    assert.equal(other.matchedUser.id, lookalikeId);
    assert.deepEqual(ids(other.history), [lookalikeNote.id, `inquiry-${foreign.id}`, `received-${lookalike.id}`]);

    // An inquiry without an account sees every inquiry from the same address, and nothing else.
    const parent = await getLeadDetails(mom.id);
    assert.equal(parent.user, null); assert.equal(parent.matchedUser, null);
    assert.deepEqual(ids(parent.history), [`inquiry-${now.id}`, `received-${mom.id}`]);

    // The person record lists the linked inquiry and the one found by the exact address.
    const person = await getUserDetails(personId);
    assert.deepEqual(person.leads.map((lead: any) => lead.id).sort(), [now.id, old.id].sort());
    assert.deepEqual(person.notifications.map((item: any) => item.id), [oldReminder.id, personReminder.id]);
    assert.equal('password' in person, false);

    // A note and a reminder written on the old inquiry show on the linked inquiry and on the person record.
    assert.equal((await addLeadNote(old.id, 'Posted from the old inquiry')).success, true);
    assert.equal((await scheduleNotification(old.id, 'Posted reminder', at('2030-02-01T00:00:00Z'))).success, true);
    const after = await getLeadDetails(now.id);
    const posted = after.history.find((item: any) => item.content === 'Posted from the old inquiry');
    assert.deepEqual([posted.origin, posted.otherLeadId, posted.otherLeadWhen, posted.adminName], ['otherLead', old.id, 'earlier', 'QA Admin']);
    const postedReminder = after.notifications.find((item: any) => item.message === 'Posted reminder');
    assert.equal(postedReminder.otherLeadName, 'Returning Person');
    const personAfter = await getUserDetails(personId);
    assert.ok(personAfter.leads.find((lead: any) => lead.id === old.id).activities.some((item: any) => item.content === 'Posted from the old inquiry'));
    assert.ok(personAfter.notifications.some((item: any) => item.id === postedReminder.id));
    // A reminder kept on the person record can be removed from the inquiry page.
    assert.equal((await deleteNotification(personReminder.id)).success, true);
    assert.equal((await getUserDetails(personId)).notifications.some((item: any) => item.id === personReminder.id), false);

    // Linking by a typed address picks the exact account; duplicates are exact as well.
    assert.equal((await manuallyLinkLeadToUser(old.id, `P_${k}@EXAMPLE.test`)).success, true);
    assert.equal((await db.lead.findUniqueOrThrow({ where: { id: old.id } })).userId, personId);
    const duplicate = await createLead('Duplicate', lookalikeEmail.toUpperCase());
    assert.equal(duplicate.success, false); assert.equal(duplicate.existingLeadId, lookalike.id);
    await db.lead.create({ data: { name: 'Q lookalike', email: `qx${k}@example.test` } });
    const fresh = await createLead('Fresh', `q_${k}@example.test`);
    assert.equal(fresh.success, true, 'an address that only matches as a pattern is not a duplicate');
  } finally {
    await db.lead.deleteMany({ where: { email: { endsWith: `${k}@example.test`, mode: 'insensitive' } } });
    await db.user.deleteMany({ where: { id: { in: [adminId, personId, lookalikeId] } } });
    await db.$disconnect();
  }
});
