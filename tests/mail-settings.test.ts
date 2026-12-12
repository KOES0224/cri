import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ADMISSIONS_INBOX, TEST_EMAIL_SUBJECT, mailSettings, parseSender, senderNotes, testEmailText } from '../src/lib/mail-settings';

// parseSender decides two things: what the "Email sender" page says about AUTH_EMAIL_FROM, and which typed sender the
// admin test may hand to the mail service. So it accepts exactly one address on one line and nothing looser.

test('a bare address is a sender without a display name', () => {
  assert.deepEqual(parseSender('admissions@cri.kr'), { name: null, address: 'admissions@cri.kr', domain: 'cri.kr' });
  // Case is kept out of the comparison: the domain is what Resend verifies.
  assert.deepEqual(parseSender('Admissions@CRI.kr'), { name: null, address: 'admissions@cri.kr', domain: 'cri.kr' });
  assert.deepEqual(parseSender('no-reply@mail.criglobal.org'), { name: null, address: 'no-reply@mail.criglobal.org', domain: 'mail.criglobal.org' });
  assert.deepEqual(parseSender('<admissions@cri.kr>'), { name: null, address: 'admissions@cri.kr', domain: 'cri.kr' });
});

test('a name with an address gives the name, the address and the domain', () => {
  assert.deepEqual(parseSender('CRI Admissions <admissions@cri.kr>'), { name: 'CRI Admissions', address: 'admissions@cri.kr', domain: 'cri.kr' });
  assert.deepEqual(parseSender('CRI<admissions@criglobal.org>'), { name: 'CRI', address: 'admissions@criglobal.org', domain: 'criglobal.org' });
});

test('a quoted name loses its quotes', () => {
  assert.deepEqual(parseSender('"CRI Admissions" <admissions@cri.kr>'), { name: 'CRI Admissions', address: 'admissions@cri.kr', domain: 'cri.kr' });
  // Inside quotes a comma is part of the name; without them it would read as two senders.
  assert.equal(parseSender('"CRI, Admissions" <admissions@cri.kr>')?.name, 'CRI, Admissions');
  assert.equal(parseSender('CRI, Admissions <admissions@cri.kr>'), null);
  // Empty quotes are no name at all.
  assert.equal(parseSender('"" <admissions@cri.kr>')?.name, null);
});

test('a Korean name is accepted as typed', () => {
  assert.deepEqual(parseSender('CRI 입학팀 <admissions@cri.kr>'), { name: 'CRI 입학팀', address: 'admissions@cri.kr', domain: 'cri.kr' });
});

test('spaces around the value and around the name are dropped; spaces inside an address are refused', () => {
  assert.deepEqual(parseSender('   CRI Admissions   <admissions@cri.kr>  '), { name: 'CRI Admissions', address: 'admissions@cri.kr', domain: 'cri.kr' });
  assert.deepEqual(parseSender('  admissions@cri.kr '), { name: null, address: 'admissions@cri.kr', domain: 'cri.kr' });
  assert.equal(parseSender('admissions @cri.kr'), null);
  assert.equal(parseSender('admissions@ cri.kr'), null);
  // The brackets sit directly around the address, as the mail service expects.
  assert.equal(parseSender('CRI Admissions < admissions@cri.kr >'), null);
  assert.equal(parseSender(''), null);
  assert.equal(parseSender('   '), null);
  assert.equal(parseSender(null), null);
  assert.equal(parseSender(undefined), null);
});

test('line breaks and invisible characters are refused', () => {
  assert.equal(parseSender('CRI Admissions\n<admissions@cri.kr>'), null);
  assert.equal(parseSender('CRI Admissions <admissions@cri.kr>\r\nBcc: someone@example.test'), null);
  assert.equal(parseSender('CRI\tAdmissions <admissions@cri.kr>'), null);
  // A zero-width space, as copied along from a web page, and a right-to-left override.
  assert.equal(parseSender(`CRI${String.fromCharCode(0x200b)} Admissions <admissions@cri.kr>`), null);
  assert.equal(parseSender(`CRI ${String.fromCharCode(0x202e)}snoissimdA <admissions@cri.kr>`), null);
  assert.equal(parseSender(`admissions@cri.kr${String.fromCharCode(0)}`), null);
});

test('an address without a usable domain is refused', () => {
  for (const value of ['admissions', 'admissions@', '@cri.kr', 'admissions@cri', 'admissions@.kr', 'admissions@cri.', 'admissions@cri..kr', 'admissions@-cri.kr', 'admissions@cri.kr.', 'admissions@cri.1', 'CRI Admissions <admissions>', 'CRI Admissions <>', 'CRI Admissions']) {
    assert.equal(parseSender(value), null, value);
  }
});

test('two addresses are refused, however they are written', () => {
  for (const value of [
    'admissions@cri.kr, support@cri.kr',
    'admissions@cri.kr; support@cri.kr',
    'admissions@cri.kr support@cri.kr',
    'admissions@cri.kr@cri.kr',
    'CRI <admissions@cri.kr>, Support <support@cri.kr>',
    'CRI <admissions@cri.kr> <support@cri.kr>',
    'admissions@cri.kr <support@cri.kr>',
    '"admissions@cri.kr" <support@cri.kr>',
    'CRI <admissions@cri.kr> support@cri.kr',
    'CRI <<admissions@cri.kr>>',
    'CRI "Admissions" Office <admissions@cri.kr>',
  ]) {
    assert.equal(parseSender(value), null, value);
  }
});

test('an over-long value is refused', () => {
  const local = 'a'.repeat(64);
  // 254 characters is the longest address taken, 320 the longest line.
  const longDomain = `${'d'.repeat(60)}.${'d'.repeat(60)}.${'d'.repeat(60)}.kr`;
  assert.equal(`${local}@${longDomain}`.length, 250);
  assert.ok(parseSender(`${local}@${longDomain}`));
  assert.equal(parseSender(`${local}aaaaa@${longDomain}`), null);
  assert.ok(parseSender(`${'N'.repeat(300)} <a@cri.kr>`));
  assert.equal(parseSender(`${'N'.repeat(310)} <a@cri.kr>`), null);
});

test('mailSettings: sending needs both the key and the sender', () => {
  assert.equal(mailSettings({}).configured, false);
  assert.equal(mailSettings({ RESEND_API_KEY: 're_x' }).configured, false);
  assert.equal(mailSettings({ AUTH_EMAIL_FROM: 'CRI <a@cri.kr>' }).configured, false);
  assert.equal(mailSettings({ RESEND_API_KEY: '   ', AUTH_EMAIL_FROM: 'CRI <a@cri.kr>' }).configured, false);
  assert.equal(mailSettings({ RESEND_API_KEY: 're_x', AUTH_EMAIL_FROM: '   ' }).configured, false);
  const both = mailSettings({ RESEND_API_KEY: 're_x', AUTH_EMAIL_FROM: 'CRI <a@cri.kr>' });
  assert.equal(both.configured, true);
  assert.equal(both.apiKeySet, true);
  // The key itself is never part of what is handed on.
  assert.doesNotMatch(JSON.stringify(both), /re_x/);
});

test('mailSettings: the reply inbox falls back to the built-in default', () => {
  assert.equal(DEFAULT_ADMISSIONS_INBOX, 'support@cri.kr');
  const unset = mailSettings({});
  assert.equal(unset.inbox, 'support@cri.kr');
  assert.equal(unset.inboxIsDefault, true);
  assert.equal(unset.inboxValid, true);
  const blank = mailSettings({ ADMISSIONS_NOTIFY_EMAIL: '  ' });
  assert.equal(blank.inbox, 'support@cri.kr');
  assert.equal(blank.inboxIsDefault, true);
  const set = mailSettings({ ADMISSIONS_NOTIFY_EMAIL: 'admissions@cri.kr' });
  assert.equal(set.inbox, 'admissions@cri.kr');
  assert.equal(set.inboxIsDefault, false);
  assert.equal(set.inboxValid, true);
  // A value that is not an address is shown as it is and flagged: notify.ts would drop it as recipient and Reply-To.
  const wrong = mailSettings({ ADMISSIONS_NOTIFY_EMAIL: 'admissions team' });
  assert.equal(wrong.inbox, 'admissions team');
  assert.equal(wrong.inboxValid, false);
});

test('mailSettings: values are trimmed and the sender is read into its parts', () => {
  const settings = mailSettings({ RESEND_API_KEY: 're_x', AUTH_EMAIL_FROM: '  CRI Admissions <Admissions@cri.kr>\n', ADMISSIONS_NOTIFY_EMAIL: ' admissions@cri.kr ' });
  assert.equal(settings.from, 'CRI Admissions <Admissions@cri.kr>');
  assert.equal(settings.fromPadded, true);
  assert.deepEqual(settings.sender, { name: 'CRI Admissions', address: 'admissions@cri.kr', domain: 'cri.kr' });
  assert.equal(settings.inbox, 'admissions@cri.kr');
  const exact = mailSettings({ AUTH_EMAIL_FROM: 'CRI Admissions <admissions@cri.kr>' });
  assert.equal(exact.fromPadded, false);
  const unset = mailSettings({});
  assert.equal(unset.from, null);
  assert.equal(unset.fromPadded, false);
  assert.equal(unset.sender, null);
  // Set, but not a sender: kept as typed for the page, with no parts.
  const odd = mailSettings({ AUTH_EMAIL_FROM: 'CRI Admissions' });
  assert.equal(odd.from, 'CRI Admissions');
  assert.equal(odd.sender, null);
});

test('senderNotes: nothing to say about a name with an address', () => {
  assert.deepEqual(senderNotes(mailSettings({ AUTH_EMAIL_FROM: 'CRI Admissions <admissions@cri.kr>' })), []);
});

test('senderNotes: not set, not readable, bare address and stray spaces are each named', () => {
  const unset = senderNotes(mailSettings({}));
  assert.equal(unset.length, 1);
  assert.equal(unset[0].level, 'problem');
  assert.match(unset[0].text, /AUTH_EMAIL_FROM is not set/);

  const unreadable = senderNotes(mailSettings({ AUTH_EMAIL_FROM: 'admissions@cri.kr, support@cri.kr' }));
  assert.equal(unreadable.length, 1);
  assert.equal(unreadable[0].level, 'problem');
  assert.match(unreadable[0].text, /not a sender this page can read/);

  const bare = senderNotes(mailSettings({ AUTH_EMAIL_FROM: 'support@criglobal.org' }));
  assert.equal(bare.length, 1);
  assert.equal(bare[0].level, 'warning');
  // It says what a family sees and what to write instead.
  assert.match(bare[0].text, /only "support" as the sender/);
  assert.match(bare[0].text, /CRI Admissions <support@criglobal\.org>/);

  const padded = senderNotes(mailSettings({ AUTH_EMAIL_FROM: 'CRI Admissions <admissions@cri.kr> ' }));
  assert.equal(padded.length, 1);
  assert.equal(padded[0].level, 'warning');
  assert.match(padded[0].text, /space or a line break/);
});

test('the test email: fixed subject, Korean first, names the site sender and the reply inbox', () => {
  assert.equal(TEST_EMAIL_SUBJECT, '[CRI] Test email from the site');
  const text = testEmailText({ siteSender: 'CRI Admissions <admissions@criglobal.org>', tried: false, replyTo: 'support@cri.kr' });
  const [ko, en] = text.split('──────────');
  assert.match(ko, /테스트 메일입니다/);
  assert.match(ko, /보낸 사람: CRI Admissions <admissions@criglobal\.org>/);
  assert.match(ko, /support@cri\.kr 메일함으로 갑니다/);
  assert.match(en, /Sender: CRI Admissions <admissions@criglobal\.org>/);
  assert.match(en, /A reply to this email goes to support@cri\.kr\./);
  assert.doesNotMatch(en, /[가-힣]/);
});

test('the test email for a tried sender prints no address of that sender, only where to find it', () => {
  const text = testEmailText({ siteSender: 'CRI Admissions <admissions@criglobal.org>', tried: true, replyTo: 'support@cri.kr' });
  assert.match(text, /Try another sender/);
  assert.match(text, /From line of this email/);
  assert.match(text, /The sender the site really uses has not changed\./);
  // The only address in the text is the reply inbox: neither the tried sender nor the site's own is printed.
  assert.deepEqual(Array.from(new Set(text.match(/[^\s<>]+@[a-z0-9.-]*[a-z0-9]/g))), ['support@cri.kr']);
});

test('the test email says so when there is no usable reply inbox', () => {
  const text = testEmailText({ siteSender: 'a@cri.kr', tried: false, replyTo: null });
  assert.match(text, /ADMISSIONS_NOTIFY_EMAIL\)가 올바른 이메일 주소가 아니어서/);
  assert.match(text, /is not a valid email address, so a reply to this email goes to the sender's address\./);
  assert.match(testEmailText({ siteSender: null, tried: false, replyTo: null }), /Sender: \(not set\)/);
});
