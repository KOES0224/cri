import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INQUIRY, RECEIVED, buildLeadHistory, emailKey, emailsToMatch, isRelatedInquiry, sameEmail } from '../src/lib/lead-history';

const at = (iso: string) => new Date(iso);
const note = (id: string, iso: string, content = id, action = 'NOTE_ADDED') => ({ id, action, adminName: 'Master', content, createdAt: at(iso) });

test('two addresses are the same only as trimmed, lower-cased text, never as a pattern', () => {
  assert.equal(emailKey('  Changmin.Test@Example.com '), 'changmin.test@example.com');
  assert.equal(sameEmail('Changmin.Test@Example.com', ' changmin.test@example.com'), true);
  // What the database's case-insensitive match accepts: "_" and "%" are wildcards there.
  assert.equal(sameEmail('kim_minji@example.com', 'kimxminji@example.com'), false);
  assert.equal(sameEmail('%@example.com', 'anyone@example.com'), false);
  for (const empty of [null, undefined, '', '   ']) {
    assert.equal(sameEmail(empty, empty), false, `an empty address ${JSON.stringify(empty)} matches nobody`);
    assert.equal(sameEmail(empty, 'a@example.com'), false);
  }
});

test('addresses sent to the database are lower-cased, non-empty, unique and free of the pattern escape character', () => {
  assert.deepEqual(emailsToMatch(' Mom@Example.com ', 'student@example.com'), ['mom@example.com', 'student@example.com']);
  assert.deepEqual(emailsToMatch('A@Example.com', 'a@example.com '), ['a@example.com'], 'the inquiry and the account share one address');
  assert.deepEqual(emailsToMatch(null, undefined, '', '   '), []);
  assert.deepEqual(emailsToMatch('kim_minji@example.com'), ['kim_minji@example.com'], 'wildcard characters are kept; matches are confirmed as text');
  // A backslash at the end makes PostgreSQL refuse the pattern; such a value is never looked up.
  assert.deepEqual(emailsToMatch('broken\\', 'a\\b@example.com', 'ok@example.com'), ['ok@example.com']);
  const [first] = emailsToMatch(null);
  assert.equal(first, undefined);
});

test('with a known account: its inquiries, plus unlinked ones from its address or the inquiry address', () => {
  const emails = ['mom@example.com', 'student@example.com'];
  assert.equal(isRelatedInquiry({ userId: 'U', email: 'whatever@example.com' }, 'U', emails), true, 'linked to the account');
  assert.equal(isRelatedInquiry({ userId: 'U', email: null }, 'U', emails), true, 'linked, no email');
  assert.equal(isRelatedInquiry({ userId: null, email: 'Student@Example.com' }, 'U', emails), true, 'unlinked, account address');
  assert.equal(isRelatedInquiry({ userId: null, email: 'mom@example.com' }, 'U', emails), true, 'unlinked, inquiry address');
  assert.equal(isRelatedInquiry({ userId: 'OTHER', email: 'student@example.com' }, 'U', emails), false, 'another account typed this address');
  assert.equal(isRelatedInquiry({ userId: null, email: 'stranger@example.com' }, 'U', emails), false);
  assert.equal(isRelatedInquiry({ userId: null, email: 'studentx@example.com' }, 'U', ['student_@example.com']), false, 'no wildcard');
  assert.equal(isRelatedInquiry({ userId: null, email: null }, 'U', emails), false);
});

test('without an account: every inquiry with the same address, and nothing for an inquiry without one', () => {
  assert.equal(isRelatedInquiry({ userId: null, email: 'agency@example.com' }, null, ['Agency@Example.com']), true);
  assert.equal(isRelatedInquiry({ userId: 'Q', email: 'agency@example.com' }, null, ['agency@example.com']), true, 'linked elsewhere, same address');
  assert.equal(isRelatedInquiry({ userId: null, email: 'other@example.com' }, null, ['agency@example.com']), false);
  assert.equal(isRelatedInquiry({ userId: null, email: null }, null, [null, undefined, '']), false);
  assert.equal(isRelatedInquiry({ userId: null, email: '' }, null, ['']), false);
});

test('an inquiry on its own shows its arrival, then its notes, oldest first', () => {
  const history = buildLeadHistory({ id: 'L1', createdAt: at('2026-11-20T03:00:00Z'), activities: [note('n2', '2026-11-22T00:00:00Z'), note('n1', '2026-11-21T00:00:00Z')] }, [], []);
  assert.deepEqual(history.map(item => [item.id, item.action, item.origin]), [['received-L1', RECEIVED, 'lead'], ['n1', 'NOTE_ADDED', 'lead'], ['n2', 'NOTE_ADDED', 'lead']]);
});

test('person-record notes and other inquiries are merged in by time and say where they come from', () => {
  const history = buildLeadHistory(
    { id: 'now', createdAt: at('2026-11-20T03:00:00Z'), activities: [note('mine', '2026-12-10T00:00:00Z')] },
    [note('p-old', '2025-11-18T05:00:00Z'), note('p-new', '2026-12-02T02:00:00Z')],
    [
      { id: 'old', name: 'Changmin Lee', notes: 'Summer question', createdAt: at('2025-11-10T03:00:00Z'), activities: [note('old-note', '2025-11-11T03:00:00Z'), note('old-status', '2025-11-11T03:01:00Z', 'Status updated from NEW to CONTACTED', 'STATUS_CHANGE')] },
      { id: 'later', name: 'Changmin L.', notes: null, createdAt: at('2026-12-05T00:00:00Z'), activities: [] },
    ],
  );
  assert.deepEqual(history.map(item => item.id), ['inquiry-old', 'old-note', 'old-status', 'p-old', 'received-now', 'p-new', 'inquiry-later', 'mine']);
  const byId = Object.fromEntries(history.map(item => [item.id, item]));
  assert.deepEqual(
    [byId['inquiry-old'].action, byId['inquiry-old'].origin, byId['inquiry-old'].otherLeadId, byId['inquiry-old'].otherLeadWhen, byId['inquiry-old'].adminName, byId['inquiry-old'].content],
    [INQUIRY, 'otherLead', 'old', 'earlier', 'Changmin Lee', 'Summer question'],
  );
  assert.deepEqual([byId['old-note'].origin, byId['old-note'].otherLeadId, byId['old-note'].otherLeadName, byId['old-note'].otherLeadWhen, byId['old-note'].adminName], ['otherLead', 'old', 'Changmin Lee', 'earlier', 'Master']);
  assert.deepEqual([byId['inquiry-later'].otherLeadWhen, byId['inquiry-later'].otherLeadName, byId['inquiry-later'].content], ['later', 'Changmin L.', null]);
  assert.deepEqual([byId['p-old'].origin, byId['p-old'].otherLeadId], ['person', undefined]);
  assert.deepEqual([byId['mine'].origin, byId['received-now'].origin], ['lead', 'lead']);
});

test('entries saved at the same instant keep each arrival ahead of its notes', () => {
  const same = '2026-12-01T00:00:00.000Z';
  const history = buildLeadHistory({ id: 'L', createdAt: at(same), activities: [note('created-note', same)] }, [], [{ id: 'O', name: 'Other', notes: null, createdAt: at(same), activities: [note('other-note', same)] }]);
  assert.deepEqual(history.map(item => item.id), ['received-L', 'created-note', 'inquiry-O', 'other-note']);
  assert.equal(history[2].otherLeadWhen, 'later', 'an inquiry from the same instant is not called earlier');
});

test('only the fields the timeline needs are passed on', () => {
  const row = { ...note('n', '2026-12-01T00:00:00Z'), leadId: 'L', userId: 'someone' };
  const [, item] = buildLeadHistory({ id: 'L', createdAt: at('2026-11-01T00:00:00Z'), activities: [row] }, [], []);
  assert.deepEqual(Object.keys(item).sort(), ['action', 'adminName', 'content', 'createdAt', 'id', 'origin']);
});
