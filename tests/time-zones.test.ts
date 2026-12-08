import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KOREA_TIME_ZONE, ZONE_OPTIONS, canonicalTimeZone, choiceFor, clocksChangeOver, dateKeyIn, formatDayIn, formatRangeIn, formatSlotIn, formatSlotPlainIn, formatTimeIn, isKoreaTimeZone,
  isSupportedTimeZone, nextDateKey, resolveZonedTime, sameClockAsKorea, timeIn, tomorrowIn, utcOffsetLabel, zoneChoices, zoneLabel, zoneName, zoneShort, zoneTag, zonedToUtc,
} from '../src/lib/time-zones';
import { MAX_OVERNIGHT_WINDOW_MINUTES, buildSlots, formatSlotKo, kstToUtc, windowEnd } from '../src/lib/interview-slots';
import { inviteMailZone } from '../src/lib/interview-mail';
import { ADMIN_INTERVIEW_ZONE, APPLICANT_INTERVIEW_ZONE } from '../src/lib/time-zone-preference';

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
  // Zones outside the list get the runtime's own name, never an empty label or the raw id.
  assert.ok(zoneTag('Asia/Kathmandu', 'en').length > 0 && !zoneTag('Asia/Kathmandu', 'en').includes('/') && zoneLabel('Asia/Kathmandu', 'en', winter).endsWith('UTC+5:45)'), zoneLabel('Asia/Kathmandu', 'en', winter));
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

test('a window past midnight ends the next day, for up to 12 hours on the clock', () => {
  const now = new Date('2026-12-07T00:00:00Z');
  const eastern = { length: 30, gap: 0, timeZone: 'America/New_York' };
  // 23:00 to 00:00 in New York: the last half hours before its midnight (13:00–14:00 on the 21st in Korea).
  assert.deepEqual(starts({ date: '2027-01-20', from: '23:00', to: '00:00', ...eastern }, now), ['2027-01-21T04:00:00.000Z', '2027-01-21T04:30:00.000Z']);
  // Korean office hours typed in US Eastern time: 19:00 to 04:00 EST is 09:00 to 18:00 KST the next day.
  const office = buildSlots({ date: '2027-01-20', from: '19:00', to: '04:00', ...eastern, length: 60 }, now);
  assert.ok('slots' in office);
  assert.deepEqual(office.slots.map(slot => timeIn(slot.startsAt, 'Asia/Seoul')), ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00']);
  assert.equal(iso(office.slots[8].endsAt), '2027-01-21T09:00:00.000Z', '04:00 EST on the 21st');
  // The same in US Pacific (16:00 to 01:00 PST), and in Korea time itself.
  assert.deepEqual(starts({ date: '2027-01-20', from: '16:00', to: '01:00', length: 60, gap: 0, timeZone: 'America/Los_Angeles' }, now).at(-1), '2027-01-21T08:00:00.000Z');
  assert.deepEqual(starts({ date: '2026-12-16', from: '23:00', to: '01:00', length: 60, gap: 0 }, now), ['2026-12-16T14:00:00.000Z', '2026-12-16T15:00:00.000Z']);
  // Up to 12 hours; a longer window is far more likely a slip (12:00 to 10:00), and the same start and end make none.
  assert.equal(MAX_OVERNIGHT_WINDOW_MINUTES, 720);
  assert.ok('slots' in buildSlots({ date: '2027-01-20', from: '20:00', to: '08:00', ...eastern, length: 60 }, now), 'exactly 12 hours');
  assert.deepEqual(buildSlots({ date: '2027-01-20', from: '20:00', to: '08:05', ...eastern, length: 60 }, now), { error: 'order' });
  assert.deepEqual(buildSlots({ date: '2027-01-20', from: '12:00', to: '10:00', ...eastern }, now), { error: 'order' });
  assert.deepEqual(buildSlots({ date: '2027-01-20', from: '10:00', to: '10:00', ...eastern }, now), { error: 'order' });
  assert.deepEqual(windowEnd({ date: '2026-12-31', from: '19:00', to: '04:00' }), { date: '2027-01-01', nextDay: true });
  assert.deepEqual(windowEnd({ date: '2027-01-20', from: '10:00', to: '12:00' }), { date: '2027-01-20', nextDay: false });
  assert.equal(windowEnd({ date: '2027-01-20', from: '12:00', to: '10:00' }), null);
  assert.equal(windowEnd({ date: 'soon', from: '19:00', to: '04:00' }), null);
  // Across the night the clocks go forward: 22:00 EST to 04:00 EDT is five real hours; 02:30 that night does not exist.
  const spring = buildSlots({ date: '2027-03-13', from: '22:00', to: '04:00', ...eastern, length: 60 }, now);
  assert.ok('slots' in spring);
  assert.deepEqual(spring.slots.map(slot => timeIn(slot.startsAt, 'America/New_York')), ['22:00', '23:00', '00:00', '01:00', '03:00']);
  assert.deepEqual(buildSlots({ date: '2027-03-13', from: '22:00', to: '02:30', ...eastern }, now), { error: 'nonexistent' });
});

test('the forms start on tomorrow in the chosen zone, not tomorrow in Korea', () => {
  // 14:00 on 8 December in New York is already 04:00 on the 9th in Korea.
  const now = new Date('2026-12-08T19:00:00Z');
  assert.equal(tomorrowIn('America/New_York', now), '2026-12-09');
  assert.equal(tomorrowIn('Europe/London', now), '2026-12-09');
  assert.equal(tomorrowIn('Asia/Seoul', now), '2026-12-10');
  assert.equal(tomorrowIn('America/Los_Angeles', new Date('2026-12-31T23:30:00Z')), '2027-01-01', '15:30 on New Year’s Eve there');
  // 23:30 on the evening before the clocks go forward (a 23-hour day follows): still the next calendar day.
  assert.equal(tomorrowIn('America/New_York', new Date('2027-03-14T04:30:00Z')), '2027-03-14');
  assert.equal(nextDateKey('2028-02-28'), '2028-02-29');
  assert.equal(nextDateKey('2026-12-31'), '2027-01-01');
  assert.equal(nextDateKey('31/12/2026'), null);
});

test('zone names over a list of times give both clocks when they change in between', () => {
  const mar12 = new Date('2027-03-12T15:00:00Z'), mar16 = new Date('2027-03-16T14:00:00Z');
  assert.equal(zoneLabel('America/New_York', 'en', [mar12]), 'US Eastern (EST, UTC−5)');
  assert.equal(zoneLabel('America/New_York', 'en', [mar12, mar16]), 'US Eastern (EST/EDT, UTC−5/−4)');
  assert.equal(zoneLabel('America/New_York', 'ko', [mar16, mar12]), '미국 동부 (EDT/EST, UTC−4/−5)', 'in the order they occur');
  assert.equal(zoneLabel('Asia/Seoul', 'en', [mar12, mar16]), 'Korea (KST, UTC+9)');
  assert.equal(zoneLabel('Europe/London', 'en', [new Date('2027-03-27T12:00:00Z'), new Date('2027-03-29T12:00:00Z')]), 'UK (GMT/BST, UTC+0/+1)');
  assert.equal(zoneLabel('Australia/Sydney', 'en', [new Date('2027-04-03T00:00:00Z'), new Date('2027-04-05T00:00:00Z')]), 'Australia Eastern (AEDT/AEST, UTC+11/+10)');
  assert.ok(zoneLabel('America/New_York', 'en', []).startsWith('US Eastern ('), 'no times: labelled for now');
  assert.equal(clocksChangeOver('America/New_York', [mar12, mar16]), true);
  assert.equal(clocksChangeOver('America/New_York', [mar16, new Date('2027-07-01T00:00:00Z')]), false);
  assert.equal(clocksChangeOver('Asia/Seoul', [mar12, mar16]), false);
  assert.equal(zoneShort('America/New_York', [mar12]), 'EST');
  assert.equal(zoneShort('America/New_York', [mar12, mar16]), 'EST/EDT');
  assert.equal(zoneShort('Asia/Taipei', mar12), 'UTC+8', 'a listed zone without an abbreviation of its own');
  // The picker labels each zone over the times on the screen: the UK has not changed yet on 16 March.
  const labels = Object.fromEntries(zoneChoices('en', [mar12, mar16]).map(choice => [choice.id, choice.label]));
  assert.equal(labels['America/New_York'], 'US Eastern (EST/EDT, UTC−5/−4)');
  assert.equal(labels['Europe/London'], 'UK (GMT, UTC+0)');
  assert.equal(labels['Asia/Seoul'], 'Korea (KST, UTC+9)');
});

test('the list offers the zones Korean families abroad often need, under any of their names', () => {
  const at = new Date('2027-01-15T00:00:00Z');
  const listed = zoneChoices('en', at).map(choice => choice.id);
  for (const [id, en, ko] of [['Asia/Ho_Chi_Minh', 'Vietnam', '베트남'], ['Asia/Bangkok', 'Thailand', '태국'], ['Asia/Jakarta', 'Indonesia (Jakarta)', '인도네시아 (자카르타)'], ['Asia/Kolkata', 'India', '인도'], ['Asia/Dubai', 'UAE', '아랍에미리트'], ['Pacific/Auckland', 'New Zealand', '뉴질랜드'], ['Asia/Manila', 'Philippines', '필리핀'], ['Asia/Taipei', 'Taiwan', '대만']]) {
    assert.ok(listed.includes(id), id);
    assert.equal(zoneTag(id, 'en'), en);
    assert.equal(zoneTag(id, 'ko'), ko);
  }
  assert.equal(zoneLabel('Asia/Ho_Chi_Minh', 'ko', at), '베트남 (ICT, UTC+7)');
  assert.equal(zoneLabel('Pacific/Auckland', 'en', at), 'New Zealand (NZDT, UTC+13)');
  assert.equal(zoneLabel('Pacific/Auckland', 'en', new Date('2027-07-15T00:00:00Z')), 'New Zealand (NZST, UTC+12)');
  assert.equal(zoneLabel('Asia/Taipei', 'en', at), 'Taiwan (UTC+8)');
  // Devices name some of them differently (Vietnam as Asia/Saigon, India as Asia/Calcutta): no second entry.
  assert.equal(zoneTag('Asia/Saigon', 'en'), 'Vietnam');
  assert.equal(zoneTag('Asia/Calcutta', 'ko'), '인도');
  assert.deepEqual(zoneChoices('en', at, ['Asia/Saigon', 'Asia/Calcutta']).map(choice => choice.id), listed);
  assert.equal(new Set(listed.map(id => canonicalTimeZone(id))).size, listed.length, 'no zone listed twice');
});

test('admissions’ zone is kept only for the browser tab; the applicant’s is remembered', () => {
  assert.deepEqual(ADMIN_INTERVIEW_ZONE, { key: 'cri-admin-interview-tz', storage: 'session' });
  assert.deepEqual(APPLICANT_INTERVIEW_ZONE, { key: 'cri-interview-tz', storage: 'local' });
});
