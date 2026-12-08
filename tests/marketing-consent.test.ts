/** Advertising-consent rules (src/lib/marketing-consent.ts): pure functions only, no database or email. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MARKETING_NOTICE_VERSION,
  adConsentSummary,
  canSendAdvertising,
  consentAnniversary,
  consentEvent,
  maskEmail,
  nextStatus,
  reminderCycle,
  reminderDue,
  reminderWindowStart,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
  type ConsentSource,
} from '../src/lib/marketing-consent';
import { dictionaries } from '../src/i18n/config';

test('an unticked box only fills an empty slot; a grant or a withdrawal always applies', () => {
  for (const source of ['SIGNUP_FORM', 'ONBOARDING', 'DASHBOARD_PROMPT'] as ConsentSource[]) {
    assert.equal(consentEvent(true, source), 'GRANT');
    assert.equal(consentEvent(false, source), 'DECLINE');
  }
  for (const source of ['PROFILE', 'UNSUBSCRIBE_LINK', 'RESEND_UNSUBSCRIBE', 'RESEND_COMPLAINT', 'ADMIN'] as ConsentSource[]) {
    assert.equal(consentEvent(false, source), 'WITHDRAW');
  }
  assert.equal(nextStatus(null, 'DECLINE'), 'DECLINED');
  assert.equal(nextStatus(undefined, 'DECLINE'), 'DECLINED');
  assert.equal(nextStatus('GRANTED', 'DECLINE'), 'GRANTED', 'DECLINED never overrides GRANTED');
  assert.equal(nextStatus('WITHDRAWN', 'DECLINE'), 'WITHDRAWN');
  assert.equal(nextStatus('DECLINED', 'DECLINE'), 'DECLINED');
  assert.equal(nextStatus(null, 'GRANT'), 'GRANTED');
  assert.equal(nextStatus('DECLINED', 'GRANT'), 'GRANTED');
  assert.equal(nextStatus('WITHDRAWN', 'GRANT'), 'GRANTED', 'a fresh, explicit consent counts again');
  for (const current of [null, 'GRANTED', 'DECLINED', 'WITHDRAWN'] as const) assert.equal(nextStatus(current, 'WITHDRAW'), 'WITHDRAWN', 'withdrawal always wins');
});

test('advertising email needs both consents', () => {
  const row = (channel: string, status: string) => ({ channel, status });
  assert.equal(canSendAdvertising([row('MARKETING_USE', 'GRANTED'), row('EMAIL', 'GRANTED')]), true);
  assert.equal(canSendAdvertising([row('EMAIL', 'GRANTED')]), false);
  assert.equal(canSendAdvertising([row('MARKETING_USE', 'GRANTED')]), false);
  assert.equal(canSendAdvertising([row('MARKETING_USE', 'GRANTED'), row('EMAIL', 'WITHDRAWN')]), false);
  assert.equal(canSendAdvertising([row('MARKETING_USE', 'DECLINED'), row('EMAIL', 'GRANTED')]), false);
  assert.equal(canSendAdvertising([]), false);
  assert.equal(canSendAdvertising([row('MARKETING_USE', 'GRANTED'), row('EMAIL', 'GRANTED')], 'SMS'), false);
  assert.equal(canSendAdvertising([row('MARKETING_USE', 'GRANTED'), row('SMS', 'GRANTED')], 'SMS'), true);
});

test('admin summary of one address', () => {
  const at = (d: string) => new Date(d);
  assert.deepEqual(adConsentSummary([]), { state: 'NOT_ASKED', at: null });
  assert.deepEqual(adConsentSummary([
    { channel: 'MARKETING_USE', status: 'GRANTED', grantedAt: at('2026-12-08T01:00:00Z') },
    { channel: 'EMAIL', status: 'GRANTED', grantedAt: at('2026-12-09T01:00:00Z') },
  ]), { state: 'AGREED', at: at('2026-12-09T01:00:00Z') });
  assert.equal(adConsentSummary([{ channel: 'MARKETING_USE', status: 'GRANTED' }, { channel: 'EMAIL', status: 'WITHDRAWN', withdrawnAt: at('2027-01-10T00:00:00Z') }]).state, 'WITHDRAWN');
  assert.equal(adConsentSummary([{ channel: 'MARKETING_USE', status: 'DECLINED' }, { channel: 'EMAIL', status: 'GRANTED' }]).state, 'PARTIAL');
  assert.equal(adConsentSummary([{ channel: 'MARKETING_USE', status: 'DECLINED' }, { channel: 'EMAIL', status: 'DECLINED' }]).state, 'DECLINED');
});

test('2-year reminder: due once per cycle, counted from the original consent', () => {
  const grantedAt = new Date('2026-12-08T03:00:00Z');
  const due = (now: string, reminderAt: string | null = null, status = 'GRANTED') => reminderDue({ status, grantedAt, reminderAt: reminderAt ? new Date(reminderAt) : null }, new Date(now));
  assert.equal(consentAnniversary(grantedAt, 1).toISOString(), '2028-12-08T03:00:00.000Z');
  assert.equal(reminderCycle(grantedAt, new Date('2027-06-01T00:00:00Z')), 0);
  // The window opens 30 days before the anniversary (2028-11-08 03:00 UTC).
  assert.equal(due('2028-11-08T02:59:00Z'), false);
  assert.equal(due('2028-11-08T03:00:00Z'), true);
  assert.equal(reminderWindowStart(grantedAt, new Date('2028-11-20T00:00:00Z'))?.toISOString(), '2028-11-08T03:00:00.000Z');
  // Sent in this cycle: not again, even after the anniversary.
  assert.equal(due('2028-11-20T00:00:00Z', '2028-11-08T03:05:00Z'), false);
  assert.equal(due('2029-06-01T00:00:00Z', '2028-11-08T03:05:00Z'), false);
  // A missed window is still caught up within the same cycle.
  assert.equal(due('2029-03-01T00:00:00Z'), true);
  // Next cycle: the 4th anniversary of the ORIGINAL consent date, not of the last reminder.
  assert.equal(reminderCycle(grantedAt, new Date('2030-11-08T03:00:00Z')), 2);
  assert.equal(due('2030-11-07T00:00:00Z', '2028-11-08T03:05:00Z'), false);
  assert.equal(due('2030-11-08T03:00:00Z', '2028-11-08T03:05:00Z'), true);
  assert.equal(due('2030-12-01T00:00:00Z', '2030-11-08T04:00:00Z'), false);
  assert.equal(due('2032-11-08T03:00:00Z', '2030-11-08T04:00:00Z'), true);
  // Only while the consent holds.
  assert.equal(due('2028-11-20T00:00:00Z', null, 'WITHDRAWN'), false);
  assert.equal(due('2028-11-20T00:00:00Z', null, 'DECLINED'), false);
  assert.equal(reminderDue({ status: 'GRANTED', grantedAt: null, reminderAt: null }, new Date('2030-01-01')), false);
  // A consent given on 29 February still gets reminders.
  const leap = new Date('2028-02-29T00:00:00Z');
  assert.equal(reminderDue({ status: 'GRANTED', grantedAt: leap, reminderAt: null }, new Date('2030-02-15T00:00:00Z')), true);
});

test('unsubscribe token: opaque, tamper-proof, tied to the server secret', () => {
  const saved = process.env.NEXTAUTH_SECRET;
  try {
    process.env.NEXTAUTH_SECRET = 'unit-test-secret-0123456789abcdef';
    const token = signUnsubscribeToken(' Parent.Kim@Example.com ')!;
    assert.ok(token);
    assert.equal(verifyUnsubscribeToken(token), 'parent.kim@example.com');
    // The address cannot be read from the link (it ends up in analytics and server logs).
    assert.ok(!token.toLowerCase().includes('example'));
    assert.ok(!token.includes(Buffer.from('parent.kim@example.com').toString('base64url')));
    // Each link differs, each works.
    const again = signUnsubscribeToken('parent.kim@example.com')!;
    assert.notEqual(again, token);
    assert.equal(verifyUnsubscribeToken(again), 'parent.kim@example.com');
    // Altered or mixed tokens fail.
    const [sealed, mac] = token.split('.');
    const flip = (s: string, i: number) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
    assert.equal(verifyUnsubscribeToken(`${flip(sealed, 20)}.${mac}`), null);
    assert.equal(verifyUnsubscribeToken(`${sealed}.${flip(mac, 5)}`), null);
    const other = signUnsubscribeToken('someone.else@example.com')!;
    assert.equal(verifyUnsubscribeToken(`${sealed}.${other.split('.')[1]}`), null);
    for (const bad of ['', 'abc', 'a.b.c', `${sealed}.`, `.${mac}`, `${sealed}.${mac}.x`, 'x'.repeat(800), `${sealed}.${mac}=`]) assert.equal(verifyUnsubscribeToken(bad), null, bad.slice(0, 20));
    assert.equal(verifyUnsubscribeToken(undefined), null);
    // Another secret (another deployment) cannot read or forge it.
    process.env.NEXTAUTH_SECRET = 'a-different-secret-0123456789abcdef';
    assert.equal(verifyUnsubscribeToken(token), null);
    // Without a secret there are no links at all.
    delete process.env.NEXTAUTH_SECRET;
    assert.equal(signUnsubscribeToken('parent.kim@example.com'), null);
    assert.equal(verifyUnsubscribeToken(token), null);
    assert.equal(signUnsubscribeToken('not an email'), null);
  } finally {
    if (saved === undefined) delete process.env.NEXTAUTH_SECRET; else process.env.NEXTAUTH_SECRET = saved;
  }
});

test('masked address on the unsubscribe page', () => {
  assert.equal(maskEmail('parent.kim@example.com'), 'pa********@example.com');
  assert.equal(maskEmail('ab@example.com'), 'a***@example.com');
  assert.equal(maskEmail('a@example.com'), 'a***@example.com');
});

test('consent wording: separate, optional, plainly labelled, with the age clause for students', () => {
  assert.equal(MARKETING_NOTICE_VERSION, '2026-12');
  const ko = dictionaries.ko.member.consent, en = dictionaries.en.member.consent;
  assert.ok(ko.useLabel.startsWith('[선택]') && ko.useLabel.includes('홍보·마케팅 목적의 개인정보 수집·이용'));
  assert.ok(ko.emailLabel.startsWith('[선택]') && ko.emailLabel.includes('광고성 정보 수신 동의'));
  assert.ok(ko.useLabelStudent.startsWith('[선택] 만 14세 이상이며,'));
  assert.ok(ko.emailLabelStudent.startsWith('[선택] 만 14세 이상이며,') && ko.emailLabelStudent.includes('광고성 정보 수신'));
  assert.ok(en.useLabelStudent.includes('I am 14 or older') && en.emailLabelStudent.includes('I am 14 or older'));
  assert.ok(ko.retention.includes('동의 철회 또는 회원 탈퇴 시까지'));
  assert.ok(ko.refuse.includes('동의하지 않아도 회원가입과 모든 서비스를 이용할 수 있습니다'));
  // Never the vague labels KISA rejects.
  for (const text of [ko.useLabel, ko.emailLabel, ko.legend]) assert.ok(!/혜택\s*알림|마케팅 동의|정보제공 동의/.test(text), text);
});
