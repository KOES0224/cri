import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KOREA_TIME_ZONE, ZONE_OPTIONS, canonicalTimeZone, choiceFor, dateKeyIn, formatDayIn, formatRangeIn, formatSlotIn, formatSlotPlainIn, formatTimeIn, isKoreaTimeZone,
  isSupportedTimeZone, resolveZonedTime, sameClockAsKorea, timeIn, utcOffsetLabel, zoneChoices, zoneLabel, zoneName, zoneTag, zonedToUtc,
} from '../src/lib/time-zones';
import { buildSlots, formatSlotKo, kstToUtc } from '../src/lib/interview-slots';
import { inviteMailZone } from '../src/lib/interview-mail';

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const starts = (plan: Parameters<typeof buildSlots>[0], now: Date) => {
  const built = buildSlots(plan, now);
  assert.ok('slots' in built, JSON.stringify(built));
  return built.slots.map(slot => iso(slot.startsAt));
};

test('Korea time converts exactly as before, with or without the zone named', () => {
  for (const [date, time] of [['2026-12-16', '10:00'], ['2026-12-16', '08:30'], ['2027-07-01', '09:00'], ['2026-12-31', '23:59']]) {
    assert.equal(iso(zonedToUtc(date, time, 'Asia/Seoul')), iso(kstToUtc(date, time)), `${date} ${time}`);
  }
  assert.equal(iso(zonedToUtc('2026-12-16', '10:00', 'Asia/Seoul')), '2026-12-16T01:00:00.000Z');
  const now = new Date('2026-12-07T00:00:00Z');
  const plan = { date: '2026-12-16', from: '10:00', to: '12:00', length: 30, gap: 10 };
  assert.deepEqual(buildSlots(plan, now), buildSlots({ ...plan, timeZone: 'Asia/Seoul' }, now));
  assert.deepEqual(buildSlots(plan, now), buildSlots({ ...plan, timeZone: null }, now));
  assert.deepEqual(starts(plan, now), ['2026-12-16T01:00:00.000Z', '2026-12-16T01:40:00.000Z', '2026-12-16T02:20:00.000Z']);
});

test('invalid dates, times and zones are refused', () => {
  assert.deepEqual(resolveZonedTime('2026-02-30', '10:00', 'America/New_York'), { ok: false, error: 'date' });
  assert.deepEqual(resolveZonedTime('2026-13-01', '10:00', 'America/New_York'), { ok: false, error: 'date' });
  assert.deepEqual(resolveZonedTime('16/12/2026', '10:00', 'America/New_York'), { ok: false, error: 'date' });
  assert.deepEqual(resolveZonedTime('2026-12-16', '24:00', 'America/New_York'), { ok: false, error: 'time' });
  assert.deepEqual(resolveZonedTime('2026-12-16', '9:00', 'America/New_York'), { ok: false, error: 'time' });
  assert.deepEqual(resolveZonedTime('2026-12-16', '10:00', 'Mars/Olympus'), { ok: false, error: 'zone' });
  assert.equal(zonedToUtc('2026-02-29', '10:00', 'Asia/Seoul'), null, 'not a leap year');
  assert.equal(iso(zonedToUtc('2028-02-29', '10:00', 'Asia/Seoul')), '2028-02-29T01:00:00.000Z', 'a leap year');
  for (const good of ['Asia/Seoul', 'America/New_York', 'Europe/London', 'Asia/Kolkata', 'America/Sao_Paulo', 'UTC']) assert.equal(isSupportedTimeZone(good), true, good);
  for (const bad of ['', 'Not/AZone', 'a b', 'America/New_York; drop', 'x'.repeat(70), 42, null, undefined]) assert.equal(isSupportedTimeZone(bad), false, String(bad));
  const now = new Date('2026-12-07T00:00:00Z');
  assert.deepEqual(buildSlots({ date: '2026-12-16', from: '10:00', to: '12:00', length: 30, gap: 0, timeZone: 'Mars/Olympus' }, now), { error: 'zone' });
});

test('New York on an ordinary winter and summer day', () => {
  assert.equal(iso(zonedToUtc('2027-01-20', '09:00', 'America/New_York')), '2027-01-20T14:00:00.000Z', 'EST, UTC−5');
  assert.equal(iso(zonedToUtc('2027-07-20', '09:00', 'America/New_York')), '2027-07-20T13:00:00.000Z', 'EDT, UTC−4');
  assert.equal(iso(zonedToUtc('2027-01-20', '21:30', 'America/New_York')), '2027-01-21T02:30:00.000Z', 'the next UTC day');
  assert.equal(iso(zonedToUtc('2027-01-20', '09:00', 'America/Los_Angeles')), '2027-01-20T17:00:00.000Z');
  assert.equal(iso(zonedToUtc('2027-01-20', '09:00', 'America/Chicago')), '2027-01-20T15:00:00.000Z');
  assert.equal(iso(zonedToUtc('2027-01-20', '09:00', 'America/Denver')), '2027-01-20T16:00:00.000Z');
});

test('spring forward (New York, 2027-03-14): the skipped hour does not exist', () => {
  for (const time of ['02:00', '02:30', '02:59']) assert.deepEqual(resolveZonedTime('2027-03-14', time, 'America/New_York'), { ok: false, error: 'nonexistent' }, time);
  assert.equal(zonedToUtc('2027-03-14', '02:30', 'America/New_York'), null);
  assert.equal(iso(zonedToUtc('2027-03-14', '01:59', 'America/New_York')), '2027-03-14T06:59:00.000Z', 'still EST');
  assert.equal(iso(zonedToUtc('2027-03-14', '03:00', 'America/New_York')), '2027-03-14T07:00:00.000Z', 'already EDT');
  const now = new Date('2027-01-01T00:00:00Z');
  const base = { date: '2027-03-14', length: 60, gap: 0, timeZone: 'America/New_York' };
  assert.deepEqual(buildSlots({ ...base, from: '02:30', to: '05:00' }, now), { error: 'nonexistent' });
  assert.deepEqual(buildSlots({ ...base, from: '00:00', to: '02:30' }, now), { error: 'nonexistent' }, 'the end too');
  // 01:00 EST to 04:00 EDT is two real hours: two interviews, at 01:00 and (an hour later) 03:00 on the clock.
  const across = buildSlots({ ...base, from: '01:00', to: '04:00' }, now);
  assert.ok('slots' in across);
  assert.deepEqual(across.slots.map(slot => iso(slot.startsAt)), ['2027-03-14T06:00:00.000Z', '2027-03-14T07:00:00.000Z']);
  assert.deepEqual(across.slots.map(slot => timeIn(slot.startsAt, 'America/New_York')), ['01:00', '03:00']);
});

test('fall back (New York, 2026-11-01): a time that happens twice is the first one', () => {
  assert.equal(iso(zonedToUtc('2026-11-01', '01:30', 'America/New_York')), '2026-11-01T05:30:00.000Z', '01:30 EDT, not 01:30 EST');
  assert.equal(iso(zonedToUtc('2026-11-01', '00:59', 'America/New_York')), '2026-11-01T04:59:00.000Z');
  assert.equal(iso(zonedToUtc('2026-11-01', '02:00', 'America/New_York')), '2026-11-01T07:00:00.000Z', 'EST');
  // 00:00 EDT to 03:00 EST is four real hours; the slots follow each other in real time (01:00 comes twice).
  const now = new Date('2026-10-01T00:00:00Z');
  const across = buildSlots({ date: '2026-11-01', from: '00:00', to: '03:00', length: 60, gap: 0, timeZone: 'America/New_York' }, now);
  assert.ok('slots' in across);
  assert.deepEqual(across.slots.map(slot => iso(slot.startsAt)), ['2026-11-01T04:00:00.000Z', '2026-11-01T05:00:00.000Z', '2026-11-01T06:00:00.000Z', '2026-11-01T07:00:00.000Z']);
  assert.deepEqual(across.slots.map(slot => timeIn(slot.startsAt, 'America/New_York')), ['00:00', '01:00', '01:00', '02:00']);
});

test('London (GMT and BST) and Sydney (AEST and AEDT, southern summer)', () => {
  assert.equal(iso(zonedToUtc('2027-01-12', '10:00', 'Europe/London')), '2027-01-12T10:00:00.000Z', 'GMT');
  assert.equal(iso(zonedToUtc('2027-07-12', '10:00', 'Europe/London')), '2027-07-12T09:00:00.000Z', 'BST');
  assert.deepEqual(resolveZonedTime('2027-03-28', '01:30', 'Europe/London'), { ok: false, error: 'nonexistent' });
  assert.equal(iso(zonedToUtc('2026-10-25', '01:30', 'Europe/London')), '2026-10-25T00:30:00.000Z', 'the BST one, first');
  assert.equal(iso(zonedToUtc('2027-01-15', '10:00', 'Australia/Sydney')), '2027-01-14T23:00:00.000Z', 'AEDT, UTC+11');
  assert.equal(iso(zonedToUtc('2027-07-15', '10:00', 'Australia/Sydney')), '2027-07-15T00:00:00.000Z', 'AEST, UTC+10');
  assert.deepEqual(resolveZonedTime('2026-10-04', '02:30', 'Australia/Sydney'), { ok: false, error: 'nonexistent' });
  assert.equal(iso(zonedToUtc('2027-04-04', '02:30', 'Australia/Sydney')), '2027-04-03T15:30:00.000Z', 'AEDT, first');
  assert.equal(iso(zonedToUtc('2027-01-15', '10:00', 'Asia/Kolkata')), '2027-01-15T04:30:00.000Z', 'half-hour offsets');
});

test('calendar days and clocks of an instant in each zone, across midnight', () => {
  const at = new Date('2026-12-16T03:00:00Z');
  const seen = Object.fromEntries(['Asia/Seoul', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Australia/Sydney', 'Asia/Tokyo'].map(zone => [zone, `${dateKeyIn(at, zone)} ${timeIn(at, zone)}`]));
  assert.deepEqual(seen, {
    'Asia/Seoul': '2026-12-16 12:00',
    'America/New_York': '2026-12-15 22:00',
    'America/Los_Angeles': '2026-12-15 19:00',
    'Europe/London': '2026-12-16 03:00',
    'Australia/Sydney': '2026-12-16 14:00',
    'Asia/Tokyo': '2026-12-16 12:00',
  });
  const late = new Date('2026-12-16T15:30:00Z');
  assert.equal(`${dateKeyIn(late, 'Asia/Seoul')} ${timeIn(late, 'Asia/Seoul')}`, '2026-12-17 00:30', 'midnight is 00, not 24');
  assert.equal(`${dateKeyIn(late, 'America/New_York')} ${timeIn(late, 'America/New_York')}`, '2026-12-16 10:30');
  assert.equal(sameClockAsKorea(at, 'Asia/Tokyo'), true);
  assert.equal(sameClockAsKorea(at, 'America/New_York'), false);
});

test('a window typed in another zone becomes the expected instants', () => {
  const now = new Date('2026-12-07T00:00:00Z');
  // 09:00–11:00 in New York on 20 January is 23:00–01:00 the next day in Korea.
  assert.deepEqual(starts({ date: '2027-01-20', from: '09:00', to: '11:00', length: 30, gap: 0, timeZone: 'America/New_York' }, now), [
    '2027-01-20T14:00:00.000Z', '2027-01-20T14:30:00.000Z', '2027-01-20T15:00:00.000Z', '2027-01-20T15:30:00.000Z',
  ]);
  assert.deepEqual(starts({ date: '2027-01-15', from: '10:00', to: '11:00', length: 20, gap: 10, timeZone: 'Australia/Sydney' }, now), ['2027-01-14T23:00:00.000Z', '2027-01-14T23:30:00.000Z']);
  assert.deepEqual(starts({ date: '2027-07-12', from: '16:00', to: '17:00', length: 60, gap: 0, timeZone: 'Europe/London' }, now), ['2027-07-12T15:00:00.000Z']);
  // "Past" is judged on the instant: 6 December is over in Korea (it is 09:00 on the 7th there), but its evening in
  // Los Angeles is still ahead.
  assert.deepEqual(buildSlots({ date: '2026-12-06', from: '10:00', to: '11:00', length: 30, gap: 0 }, now), { error: 'past' });
  assert.deepEqual(buildSlots({ date: '2026-12-06', from: '15:00', to: '16:00', length: 30, gap: 0, timeZone: 'America/Los_Angeles' }, now), { error: 'past' }, '23:00Z on the 6th');
  assert.deepEqual(starts({ date: '2026-12-06', from: '17:00', to: '18:00', length: 30, gap: 0, timeZone: 'America/Los_Angeles' }, now), ['2026-12-07T01:00:00.000Z', '2026-12-07T01:30:00.000Z']);
});

test('formatting in a zone, for the applicant page and the emails', () => {
  const start = new Date('2026-12-16T01:00:00Z'), end = new Date('2026-12-16T01:30:00Z');
  assert.equal(formatSlotIn(start, end, 'America/New_York', 'ko'), '12월 15일 (화) 오후 8:00–8:30');
  assert.equal(formatSlotIn(start, end, 'America/New_York', 'en'), 'Tue 15 Dec, 8:00–8:30 PM');
  assert.equal(formatSlotIn(start, end, 'America/New_York', 'en', { year: true }), 'Tue 15 Dec 2026, 8:00–8:30 PM');
  assert.equal(formatSlotIn(start, end, 'Asia/Seoul', 'ko', { year: true }), formatSlotKo(start, end), 'Korea time reads as it always did');
  assert.equal(formatSlotPlainIn(start, end, 'America/New_York'), 'Tue 15 Dec 2026, 20:00–20:30');
  assert.equal(formatDayIn(start, 'America/Los_Angeles', 'en'), 'Tue 15 Dec');
  assert.equal(formatTimeIn(start, 'Asia/Seoul', 'ko'), '오전 10:00');
  assert.equal(formatTimeIn(start, 'America/New_York', 'en'), '8:00 PM');
  assert.equal(formatRangeIn(new Date('2026-12-16T02:45:00Z'), new Date('2026-12-16T03:15:00Z'), 'Asia/Seoul', 'en'), '11:45 AM–12:15 PM');
  assert.equal(formatRangeIn(new Date('2026-12-16T02:45:00Z'), new Date('2026-12-16T03:15:00Z'), 'Asia/Seoul', 'ko'), '오전 11:45–오후 12:15');
  assert.equal(formatRangeIn(new Date('2026-12-15T15:30:00Z'), new Date('2026-12-15T16:00:00Z'), 'Asia/Seoul', 'en'), '12:30–1:00 AM');
});

test('zone names: the listed ones, their abbreviation and offset on the day, and any other zone', () => {
  const winter = new Date('2027-01-15T12:00:00Z'), summer = new Date('2027-07-15T12:00:00Z');
  assert.equal(zoneLabel('America/New_York', 'en', winter), 'US Eastern (EST, UTC−5)');
  assert.equal(zoneLabel('America/New_York', 'en', summer), 'US Eastern (EDT, UTC−4)');
  assert.equal(zoneLabel('America/New_York', 'ko', winter), '미국 동부 (EST, UTC−5)');
  assert.equal(zoneLabel('Asia/Seoul', 'en', summer), 'Korea (KST, UTC+9)');
  assert.equal(zoneLabel('Asia/Seoul', 'ko', winter), '한국 시간 (KST, UTC+9)');
  assert.equal(zoneLabel('Europe/London', 'en', winter), 'UK (GMT, UTC+0)');
  assert.equal(zoneLabel('Europe/London', 'en', summer), 'UK (BST, UTC+1)');
  assert.equal(zoneLabel('Europe/Paris', 'en', summer), 'Central Europe (CEST, UTC+2)');
  assert.equal(zoneLabel('Australia/Sydney', 'en', winter), 'Australia Eastern (AEDT, UTC+11)', 'January is summer there');
  assert.equal(zoneLabel('Australia/Sydney', 'en', summer), 'Australia Eastern (AEST, UTC+10)');
  assert.equal(utcOffsetLabel('Asia/Kolkata', winter), 'UTC+5:30');
  assert.equal(zoneName('America/New_York', 'ko'), '미국 동부 시간');
  assert.equal(zoneName('Asia/Seoul', 'ko'), '한국 시간');
  assert.equal(zoneName('Asia/Seoul', 'en'), 'Korea time');
  assert.equal(zoneName('Europe/London', 'en'), 'UK time');
  // Zones outside the list get the runtime's own name, never an empty label.
  assert.ok(zoneTag('Asia/Kolkata', 'en').length > 0 && zoneLabel('Asia/Kolkata', 'en', winter).endsWith('UTC+5:30)'), zoneLabel('Asia/Kolkata', 'en', winter));
  assert.equal(zoneTag('Etc/GMT+5', 'en'), 'UTC−5', 'Etc/GMT+5 is five hours behind UTC');
  // Korea under its other names.
  assert.equal(isKoreaTimeZone('Asia/Seoul'), true);
  assert.equal(isKoreaTimeZone('ROK'), true);
  assert.equal(isKoreaTimeZone('Asia/Tokyo'), false);
  assert.equal(canonicalTimeZone('asia/seoul'), 'Asia/Seoul');
});

test('pickers offer the listed zones plus this device’s when it is missing; the invitation adds a zone only when it is not Korea’s', () => {
  assert.equal(ZONE_OPTIONS[0].id, KOREA_TIME_ZONE, 'Korea first');
  assert.ok(ZONE_OPTIONS.every(option => isSupportedTimeZone(option.id) && option.ko && option.en), 'every listed zone is real and named');
  const at = new Date('2027-01-15T12:00:00Z');
  const listed = zoneChoices('en', at).map(choice => choice.id);
  assert.deepEqual(listed, ZONE_OPTIONS.map(option => option.id));
  const withDevice = zoneChoices('en', at, ['America/Sao_Paulo', 'ROK', 'Not/AZone', 'America/New_York', null]);
  assert.deepEqual(withDevice.map(choice => choice.id), [...listed, 'America/Sao_Paulo'], 'only a zone the list lacks is added, once');
  assert.equal(choiceFor(withDevice, 'ROK'), 'Asia/Seoul', 'another name of a listed zone selects it');
  assert.equal(inviteMailZone('America/New_York'), 'America/New_York');
  assert.equal(inviteMailZone('Asia/Seoul'), null);
  assert.equal(inviteMailZone('ROK'), null);
  assert.equal(inviteMailZone('Not/AZone'), null);
  assert.equal(inviteMailZone(undefined), null);
});
