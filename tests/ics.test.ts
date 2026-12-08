import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIcs, escapeIcsText, foldIcsLine, icsDate } from '../src/lib/ics';

const event = {
  uid: 'interview-slot1-1765000000000@criglobal.org',
  start: new Date('2026-12-16T01:00:00Z'),
  end: new Date('2026-12-16T01:30:00Z'),
  stamp: new Date('2026-12-07T06:05:04.321Z'),
  summary: 'CRI admissions interview',
  description: 'CRI admissions interview · Oxford Psychology\nJoin: https://meet.google.com/abc-defg-hij',
  location: 'https://meet.google.com/abc-defg-hij',
  url: 'https://meet.google.com/abc-defg-hij',
};

/** Physical lines back to logical lines (RFC 5545 §3.1). */
const unfold = (ics: string) => ics.replace(/\r\n /g, '');

test('one VEVENT with UTC times, METHOD:PUBLISH and CRLF line endings', () => {
  const ics = buildIcs(event);
  assert.ok(ics.endsWith('\r\n'));
  assert.equal(/[^\r]\n/.test(ics), false, 'no bare LF');
  const lines = unfold(ics).split('\r\n').filter(Boolean);
  assert.deepEqual(lines.slice(0, 6), ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRI//Admissions interview//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT']);
  assert.ok(lines.includes('UID:interview-slot1-1765000000000@criglobal.org'));
  assert.ok(lines.includes('DTSTAMP:20261207T060504Z'));
  assert.ok(lines.includes('DTSTART:20261216T010000Z'));
  assert.ok(lines.includes('DTEND:20261216T013000Z'));
  assert.ok(lines.includes('SUMMARY:CRI admissions interview'));
  assert.ok(lines.includes('DESCRIPTION:CRI admissions interview · Oxford Psychology\\nJoin: https://meet.google.com/abc-defg-hij'));
  assert.ok(lines.includes('LOCATION:https://meet.google.com/abc-defg-hij'));
  assert.ok(lines.includes('URL:https://meet.google.com/abc-defg-hij'));
  assert.deepEqual(lines.slice(-2), ['END:VEVENT', 'END:VCALENDAR']);
  assert.equal(icsDate(new Date('2026-01-02T03:04:05.999Z')), '20260102T030405Z');
});

test('TEXT values escape backslash, semicolon, comma and newlines', () => {
  assert.equal(escapeIcsText('a, b; c\\d\nline2\r\nline3\rline4'), 'a\\, b\\; c\\\\d\\nline2\\nline3\\nline4');
  const ics = buildIcs({ ...event, summary: 'Interview; room 1, Seoul', description: null, location: null, url: null });
  const lines = unfold(ics).split('\r\n');
  assert.ok(lines.includes('SUMMARY:Interview\\; room 1\\, Seoul'));
  assert.equal(lines.some(line => line.startsWith('DESCRIPTION') || line.startsWith('LOCATION') || line.startsWith('URL')), false);
});

test('long lines fold at 75 octets without splitting a UTF-8 character', () => {
  const korean = '인터뷰 일정 안내: 조용한 곳에서 몇 분 일찍 접속해 주세요. '.repeat(6);
  const ics = buildIcs({ ...event, description: korean });
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `${Buffer.byteLength(line, 'utf8')} octets: ${line}`);
  const description = unfold(ics).split('\r\n').find(line => line.startsWith('DESCRIPTION:'));
  assert.equal(description, `DESCRIPTION:${escapeIcsText(korean)}`);
  // ASCII folds at exactly 75 octets; continuation lines start with one space.
  const folded = foldIcsLine(`X:${'a'.repeat(200)}`).split('\r\n');
  assert.equal(folded[0].length, 75);
  assert.ok(folded.slice(1).every(line => line.startsWith(' ') && line.length <= 75));
  assert.equal(folded.map((line, i) => (i ? line.slice(1) : line)).join(''), `X:${'a'.repeat(200)}`);
  assert.equal(foldIcsLine('SHORT:line'), 'SHORT:line');
});
