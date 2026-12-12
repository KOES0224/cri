import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_OFFERED_TIMES, MAX_SLOTS_PER_BATCH, MEETING_URL_ERROR, applicantCanChange, bookable, buildSlots, canRebookAfterCancel, checkMeetingUrl, findOverlap, formatInZone, formatKstDayEn, formatKstDayKo, formatKstRangeKo,
  formatSlotEn, formatSlotKo, formatSlotPlainEn, formatSlotShortKo, kstDateKey, kstTime, kstToUtc, overlaps, reminderDue, validTimeZone,
} from '../src/lib/interview-slots';
import { INVITE_MAIL_MAX_TIMES, offeredSetHash } from '../src/lib/interview-mail';
import { zoneName } from '../src/lib/time-zones';

const H = 3600_000;
const iso = (d: Date) => d.toISOString();

test('Korea time converts to UTC with a fixed +9 offset and rejects impossible dates', () => {
  assert.equal(iso(kstToUtc('2026-12-16', '10:00')!), '2026-12-16T01:00:00.000Z');
  assert.equal(iso(kstToUtc('2026-12-16', '08:30')!), '2026-12-15T23:30:00.000Z');
  // Summer and winter use the same offset (no daylight saving in Seoul).
  assert.equal(iso(kstToUtc('2027-07-01', '09:00')!), '2027-07-01T00:00:00.000Z');
  assert.equal(kstToUtc('2026-02-30', '10:00'), null);
  assert.equal(kstToUtc('2026-12-16', '24:00'), null);
  assert.equal(kstToUtc('2026-12-16', '9:00'), null);
  assert.equal(kstToUtc('16/12/2026', '10:00'), null);
  // The Korean calendar day, not the UTC one.
  assert.equal(kstDateKey(new Date('2026-12-16T15:30:00Z')), '2026-12-17');
  assert.equal(kstTime(new Date('2026-12-16T15:30:00Z')), '00:30');
});

test('slots are cut from the window by length and gap; the last one ends by the end time', () => {
  const now = new Date('2026-12-07T00:00:00Z');
  const plain = buildSlots({ date: '2026-12-16', from: '10:00', to: '12:00', length: 30, gap: 0 }, now);
  assert.ok('slots' in plain);
  assert.deepEqual(plain.slots.map(s => kstTime(s.startsAt)), ['10:00', '10:30', '11:00', '11:30']);
  assert.equal(kstTime(plain.slots[3].endsAt), '12:00');
  const gapped = buildSlots({ date: '2026-12-16', from: '10:00', to: '12:00', length: 30, gap: 10 }, now);
  assert.ok('slots' in gapped);
  assert.deepEqual(gapped.slots.map(s => `${kstTime(s.startsAt)}-${kstTime(s.endsAt)}`), ['10:00-10:30', '10:40-11:10', '11:20-11:50']);
  const late = buildSlots({ date: '2026-12-16', from: '23:00', to: '23:59', length: 45, gap: 0 }, now);
  assert.ok('slots' in late);
  assert.equal(iso(late.slots[0].startsAt), '2026-12-16T14:00:00.000Z');
  assert.deepEqual(buildSlots({ date: '2026-12-16', from: '12:00', to: '10:00', length: 30, gap: 0 }, now), { error: 'order' }, 'past midnight for 22 hours: a slip');
  assert.deepEqual(buildSlots({ date: '2026-12-16', from: '10:00', to: '10:00', length: 30, gap: 0 }, now), { error: 'order' }, 'no window');
  assert.deepEqual(buildSlots({ date: '2026-12-16', from: '10:00', to: '10:20', length: 30, gap: 0 }, now), { error: 'none' });
  assert.deepEqual(buildSlots({ date: '2026-12-16', from: '10:00', to: '12:00', length: 25, gap: 0 }, now), { error: 'length' });
  assert.deepEqual(buildSlots({ date: '2026-12-16', from: '10:00', to: '12:00', length: 30, gap: 7 }, now), { error: 'gap' });
  assert.deepEqual(buildSlots({ date: '2026-12-01', from: '10:00', to: '12:00', length: 30, gap: 0 }, now), { error: 'past' });
  assert.deepEqual(buildSlots({ date: '2026-13-01', from: '10:00', to: '12:00', length: 30, gap: 0 }, now), { error: 'date' });
  assert.deepEqual(buildSlots({ date: '2026-12-16', from: '10am', to: '12:00', length: 30, gap: 0 }, now), { error: 'time' });
  assert.deepEqual(buildSlots({ date: '2026-12-16', from: '00:00', to: '23:55', length: 15, gap: 0 }, now), { error: 'tooMany' });
  const most = buildSlots({ date: '2026-12-16', from: '00:00', to: '12:00', length: 15, gap: 0 }, now);
  assert.ok('slots' in most && most.slots.length === MAX_SLOTS_PER_BATCH);
});

test('overlap detection treats touching ends as free', () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 16, h, m));
  const a = { startsAt: at(1), endsAt: at(1, 30) };
  assert.equal(overlaps(a, { startsAt: at(1, 30), endsAt: at(2) }), false);
  assert.equal(overlaps(a, { startsAt: at(0, 30), endsAt: at(1) }), false);
  assert.equal(overlaps(a, { startsAt: at(1, 15), endsAt: at(1, 45) }), true);
  assert.equal(overlaps(a, { startsAt: at(0), endsAt: at(3) }), true);
  const existing = [{ id: 'x', startsAt: at(2), endsAt: at(2, 30) }];
  assert.equal(findOverlap([a], existing), null);
  assert.equal(findOverlap([a, { startsAt: at(2, 15), endsAt: at(2, 45) }], existing)?.existing.id, 'x');
});

test('Korea-time formatting for pages and emails', () => {
  const start = new Date('2026-12-16T01:00:00Z'), end = new Date('2026-12-16T01:30:00Z');
  assert.equal(formatSlotKo(start, end), '2026년 12월 16일 (수) 오전 10:00–10:30');
  assert.equal(formatSlotEn(start, end), 'Wed 16 Dec 2026, 10:00–10:30 (Korea time)');
  assert.equal(formatSlotPlainEn(start, end), 'Wed 16 Dec 2026, 10:00–10:30', 'for lists under a "Korea time" heading');
  assert.equal(formatSlotShortKo(start), '12월 16일 (수) 오전 10:00');
  assert.equal(formatKstDayKo(start), '12월 16일 (수)');
  assert.equal(formatKstDayEn(start), 'Wed 16 Dec');
  assert.equal(formatKstRangeKo(new Date('2026-12-16T02:45:00Z'), new Date('2026-12-16T03:15:00Z')), '오전 11:45–오후 12:15');
  assert.equal(formatKstRangeKo(new Date('2026-12-16T05:00:00Z'), new Date('2026-12-16T05:30:00Z')), '오후 2:00–2:30');
  assert.equal(formatKstRangeKo(new Date('2026-12-15T15:30:00Z'), new Date('2026-12-15T16:00:00Z')), '오전 12:30–1:00');
});

test('the visitor’s own time zone is checked and shown only when it differs', () => {
  assert.equal(validTimeZone('America/New_York'), true);
  assert.equal(validTimeZone('Asia/Seoul'), true);
  assert.equal(validTimeZone('Not/AZone'), false);
  assert.equal(validTimeZone('a b'), false);
  assert.equal(validTimeZone(''), false);
  assert.equal(validTimeZone(42), false);
  const start = new Date('2026-12-16T01:00:00Z'), end = new Date('2026-12-16T01:30:00Z');
  assert.equal(formatInZone(start, end, 'Asia/Seoul', 'en'), null);
  assert.equal(formatInZone(start, end, 'Asia/Tokyo', 'en'), null, 'same clock as Seoul');
  assert.equal(formatInZone(start, end, null, 'en'), null);
  // Named after the zone (the applicant may have picked a child's zone, so not "your time"), in the site's own words.
  assert.equal(formatInZone(start, end, 'America/New_York', 'ko'), '미국 동부 시간: 12월 15일 (화) 오후 8:00–8:30');
  assert.equal(formatInZone(start, end, 'America/New_York', 'en'), 'US Eastern time: Tue 15 Dec, 8:00–8:30 PM');
  assert.equal(formatInZone(start, end, 'Asia/Saigon', 'ko'), '베트남 시간: 12월 16일 (수) 오전 8:00–8:30', 'another name of a listed zone');
  assert.equal(formatInZone(start, end, 'ROK', 'en'), null, 'Korea under another name');
  assert.equal(formatInZone(start, end, 'Asia/Kathmandu', 'en'), `${zoneName('Asia/Kathmandu', 'en')}: Wed 16 Dec, 6:45–7:15 AM`, 'a zone not listed: the runtime’s name');
  assert.ok(!/Asia\/|America\//.test(formatInZone(start, end, 'Asia/Kathmandu', 'ko') ?? ''), 'no raw zone id');
});

test('booking rules: 12 hours ahead to book, 6 hours to change, one reminder a day ahead', () => {
  const now = new Date('2026-12-10T00:00:00Z');
  const at = (hours: number) => new Date(now.getTime() + hours * H);
  assert.equal(bookable(at(12), now), false);
  assert.equal(bookable(at(12.01), now), true);
  assert.equal(applicantCanChange(at(6), now), true);
  assert.equal(applicantCanChange(at(5.9), now), false);
  assert.equal(applicantCanChange(at(-1), now), false);
  // Due: starts within 24 h, more than 2 h away, booked more than 24 h before the start, not yet reminded.
  assert.equal(reminderDue({ startsAt: at(20), bookedAt: at(-48), reminderSentAt: null }, now), true);
  assert.equal(reminderDue({ startsAt: at(20), bookedAt: at(-48), reminderSentAt: now }, now), false);
  assert.equal(reminderDue({ startsAt: at(25), bookedAt: at(-48), reminderSentAt: null }, now), false);
  assert.equal(reminderDue({ startsAt: at(1.5), bookedAt: at(-48), reminderSentAt: null }, now), false);
  assert.equal(reminderDue({ startsAt: at(20), bookedAt: at(-3), reminderSentAt: null }, now), false, 'booked less than a day ahead');
  assert.equal(reminderDue({ startsAt: at(20), bookedAt: null, reminderSentAt: null }, now), false);
});

test('offered times: at most 50 per link; the invitation lists 12 and keys its email on the set, not its order', () => {
  assert.equal(MAX_OFFERED_TIMES, 50);
  assert.equal(INVITE_MAIL_MAX_TIMES, 12);
  assert.equal(offeredSetHash(['b1', 'a1', 'a1']), offeredSetHash(['a1', 'b1']), 'order and repeats do not matter');
  assert.notEqual(offeredSetHash(['a1', 'b1']), offeredSetHash(['a1']), 'another set is another email');
  assert.match(offeredSetHash(['a1']), /^[0-9a-f]{16}$/);
});

test('after cancelling, the applicant can book again only while an offered time stays open', () => {
  const now = new Date('2026-12-10T00:00:00Z');
  const booked = (hours: number) => ({ id: 'slot-booked', startsAt: new Date(now.getTime() + hours * H) });
  // Another offered time is open: always.
  assert.equal(canRebookAfterCancel({ otherOpenTimes: 1, booked: booked(9), offeredIds: ['slot-booked'], now }), true);
  // Nothing else open: only the cancelled time itself, while it is still offered and more than 12 hours ahead.
  assert.equal(canRebookAfterCancel({ otherOpenTimes: 0, booked: booked(30), offeredIds: ['slot-booked'], now }), true);
  assert.equal(canRebookAfterCancel({ otherOpenTimes: 0, booked: booked(9), offeredIds: ['slot-booked'], now }), false, 'between 12 and 6 hours before');
  assert.equal(canRebookAfterCancel({ otherOpenTimes: 0, booked: booked(12), offeredIds: ['slot-booked'], now }), false);
  assert.equal(canRebookAfterCancel({ otherOpenTimes: 0, booked: booked(30), offeredIds: ['another'], now }), false, 'no longer offered');
});

test('a fixed meeting link is optional and must be a full https address', () => {
  for (const empty of ['', '   ', undefined, null]) assert.deepEqual(checkMeetingUrl(empty), { ok: true, url: null });
  assert.deepEqual(checkMeetingUrl(' https://zoom.example.test/j/1 '), { ok: true, url: 'https://zoom.example.test/j/1' });
  for (const bad of ['http://zoom.example.test/j/1', 'zoom.example.test/j/1', 'javascript:alert(1)', `https://example.test/${'a'.repeat(500)}`, 42, 'https://zoom.example.test/j/1 (passcode 456)', 'https://zoom.example.test/j/1\nPasscode: 456']) {
    assert.deepEqual(checkMeetingUrl(bad), { ok: false, error: MEETING_URL_ERROR }, String(bad).slice(0, 40));
  }
});
