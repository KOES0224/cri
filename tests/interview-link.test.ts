import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { INTERVIEW_COOKIE, MAX_REMEMBERED_INVITES, interviewCookieOptions, interviewPagePath, inviteRef, pickInviteToken, readInviteTokens, rememberInviteToken, validInviteRef, validInviteToken } from '../src/lib/interview-link';

const token = () => randomBytes(32).toString('base64url');

test('the page reference is short, stable, and does not contain the token', () => {
  const t = token();
  assert.equal(validInviteToken(t), true);
  const ref = inviteRef(t);
  assert.equal(ref, inviteRef(t));
  assert.equal(validInviteRef(ref), true);
  assert.equal(ref.length, 12);
  assert.ok(!t.includes(ref) && !ref.includes(t.slice(0, 8)));
  assert.notEqual(inviteRef(token()), ref);
  assert.equal(interviewPagePath(t), `/interview?v=${ref}`);
  assert.ok(!interviewPagePath(t).includes(t));
  assert.equal(validInviteRef('short'), false);
  assert.equal(validInviteRef('has space 12'), false);
});

test('the cookie keeps the most recent links first, at most five, without duplicates or junk', () => {
  const [a, b, c] = [token(), token(), token()];
  let cookie = rememberInviteToken(undefined, a);
  assert.deepEqual(readInviteTokens(cookie), [a]);
  cookie = rememberInviteToken(cookie, b);
  assert.deepEqual(readInviteTokens(cookie), [b, a]);
  cookie = rememberInviteToken(cookie, a);
  assert.deepEqual(readInviteTokens(cookie), [a, b], 'opening a link again moves it to the front');
  assert.deepEqual(readInviteTokens(`${c}.not-a-token.${c}`), [c]);
  assert.deepEqual(readInviteTokens(''), []);
  for (let i = 0; i < 7; i++) cookie = rememberInviteToken(cookie, token());
  assert.equal(readInviteTokens(cookie).length, MAX_REMEMBERED_INVITES);
  assert.ok(cookie.length < 400);
});

test('a page reference picks its own link; no reference means the most recent one', () => {
  const [a, b] = [token(), token()];
  const tokens = readInviteTokens(rememberInviteToken(rememberInviteToken(undefined, a), b));
  assert.equal(pickInviteToken(tokens, inviteRef(a)), a);
  assert.equal(pickInviteToken(tokens, inviteRef(b)), b);
  assert.equal(pickInviteToken(tokens, null), b);
  assert.equal(pickInviteToken(tokens, ''), b);
  assert.equal(pickInviteToken(tokens, inviteRef(token())), null, 'a link this browser never opened');
  assert.equal(pickInviteToken(tokens, '../../etc'), null);
  assert.equal(pickInviteToken([], null), null);
});

test('the cookie is httpOnly, limited to the interview pages and lax', () => {
  const options = interviewCookieOptions();
  assert.equal(INTERVIEW_COOKIE, 'cri_interview');
  assert.equal(options.httpOnly, true);
  assert.equal(options.path, '/interview');
  assert.equal(options.sameSite, 'lax');
  assert.ok(options.maxAge >= 30 * 86400);
});
