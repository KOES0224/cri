import test from 'node:test';
import assert from 'node:assert/strict';

import { accessWithCookie, lateApplicationKey, lateApplicationKeyValid, lateApplicationPath, lateKeyInCookie, rememberLateKey } from '../src/lib/late-application';

process.env.NEXTAUTH_SECRET ||= 'test-secret-for-late-application';

test('each program has one fixed late key that only it accepts', () => {
  const key = lateApplicationKey('prog_a');
  assert.equal(key, lateApplicationKey('prog_a'));
  assert.notEqual(key, lateApplicationKey('prog_b'));
  assert.ok(lateApplicationKeyValid('prog_a', key));
  assert.ok(!lateApplicationKeyValid('prog_b', key));
  assert.ok(!lateApplicationKeyValid('prog_a', key.slice(1)));
  assert.ok(!lateApplicationKeyValid('prog_a', undefined));
  assert.equal(lateApplicationPath('prog_a'), `/apply/late/prog_a/${key}`);
});

test('the cookie remembers several programs and keeps only valid keys', () => {
  let cookie = rememberLateKey(undefined, 'prog_a', lateApplicationKey('prog_a'));
  cookie = rememberLateKey(cookie, 'prog_b', lateApplicationKey('prog_b'));
  cookie = rememberLateKey(cookie, 'prog_a', lateApplicationKey('prog_a'));
  assert.equal(cookie.split('~').length, 2);
  assert.ok(lateKeyInCookie(cookie, 'prog_a'));
  assert.ok(lateKeyInCookie(cookie, 'prog_b'));
  assert.ok(!lateKeyInCookie(cookie, 'prog_c'));
  assert.ok(!lateKeyInCookie(`prog_c.${lateApplicationKey('prog_a')}`, 'prog_c'));
  assert.ok(!lateKeyInCookie('garbage', 'prog_a'));
});

test('the link opens a closed program, never an ended one, and marks only late applications', () => {
  const now = new Date('2026-12-16T03:00:00Z');
  const base = { id: 'prog_w', category: 'Winter Online Research Program', isPublished: true, endDate: new Date('2026-12-30T00:00:00Z') };
  const cookie = rememberLateKey(undefined, 'prog_w', lateApplicationKey('prog_w'));
  assert.deepEqual(accessWithCookie({ ...base, status: 'OPEN' }, cookie, now), { open: true, late: false });
  assert.deepEqual(accessWithCookie({ ...base, status: 'CLOSED' }, cookie, now), { open: true, late: true });
  assert.deepEqual(accessWithCookie({ ...base, status: 'CLOSED', isPublished: false }, cookie, now), { open: true, late: true });
  assert.deepEqual(accessWithCookie({ ...base, status: 'CLOSED' }, undefined, now), { open: false, late: false });
  assert.deepEqual(accessWithCookie({ ...base, id: 'prog_x', status: 'CLOSED' }, cookie, now), { open: false, late: false });
  assert.deepEqual(accessWithCookie({ ...base, status: 'COMPLETED' }, cookie, now), { open: false, late: false });
  assert.deepEqual(accessWithCookie({ ...base, status: 'CLOSED', endDate: new Date('2026-12-10T00:00:00Z') }, cookie, now), { open: false, late: false });
});
