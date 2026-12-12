import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bookingLink, defaultMeeting, defaultMeetingState, effectiveMeetingLink, emptyLinkOutcome, interviewMedium, isGoogleMeetUrl, isZoomUrl, mediumNotice, meetingKind, meetingStatusLine, offerMedium,
} from '../src/lib/interview-meeting';
import { courseLabel } from '../src/lib/admission-offer';
import { dictionaries } from '../src/i18n/config';

/** Made-up links: never a real room. */
const ZOOM = 'https://example.zoom.us/j/000?pwd=test';
const MEET = 'https://meet.google.com/abc-defg-hij';
const OTHER = 'https://rooms.example.test/cri';

test('a Zoom link is an https address on zoom.us or one of its subdomains, nothing else', () => {
  for (const url of [ZOOM, 'https://zoom.us/j/123', 'https://us02web.zoom.us/j/123?pwd=x', 'https://ZOOM.US/j/1']) assert.equal(isZoomUrl(url), true, url);
  for (const url of [
    'http://zoom.us/j/123', // not https
    'https://zoom.us.example.test/j/123', 'https://notzoom.us/j/123', 'https://zoom.example.test/j/123', // other hosts that only look like it
    'https://example.test/?next=https://zoom.us/j/123', MEET, 'zoom.us/j/123', 'Join Zoom Meeting https://zoom.us/j/123', 'not a link', '', null, undefined,
  ]) assert.equal(isZoomUrl(url), false, String(url));
});

test('a Google Meet room is an https address on meet.google.com', () => {
  assert.equal(isGoogleMeetUrl(MEET), true);
  for (const url of [ZOOM, OTHER, 'http://meet.google.com/abc-defg-hij', 'https://meet.google.com.example.test/abc', 'meet.google.com/abc', '', null, undefined]) assert.equal(isGoogleMeetUrl(url), false, String(url));
});

test('the medium is "zoom" only when there is a link and every link is a Zoom link', () => {
  assert.equal(interviewMedium([ZOOM]), 'zoom');
  assert.equal(interviewMedium([ZOOM, 'https://us02web.zoom.us/j/9']), 'zoom');
  assert.equal(interviewMedium([]), 'online', 'nothing offered: nothing is promised');
  assert.equal(interviewMedium([ZOOM, null]), 'online', 'one time without a link');
  assert.equal(interviewMedium([ZOOM, MEET]), 'online');
  assert.equal(interviewMedium([undefined]), 'online');
});

test('the default link comes from INTERVIEW_MEETING_URL: any full https address; an unusable value is ignored and reported', () => {
  // Not set, or only spaces.
  assert.deepEqual(defaultMeeting({}), { url: null, zoom: false, problem: null });
  assert.deepEqual(defaultMeeting({ INTERVIEW_MEETING_URL: '   ' }), { url: null, zoom: false, problem: null });
  // A Zoom link (spaces around it are dropped) and another https link.
  assert.deepEqual(defaultMeeting({ INTERVIEW_MEETING_URL: ` ${ZOOM} ` }), { url: ZOOM, zoom: true, problem: null });
  assert.deepEqual(defaultMeeting({ INTERVIEW_MEETING_URL: OTHER }), { url: OTHER, zoom: false, problem: null });
  // http, text pasted with the link, garbage, far too long: ignored, with the reason for the admin screens.
  for (const bad of ['http://example.zoom.us/j/000', 'Join Zoom Meeting https://example.zoom.us/j/000', 'zoom', 'javascript:alert(1)', `https://example.zoom.us/${'a'.repeat(500)}`]) {
    const meeting = defaultMeeting({ INTERVIEW_MEETING_URL: bad });
    assert.deepEqual({ url: meeting.url, zoom: meeting.zoom }, { url: null, zoom: false }, bad.slice(0, 40));
    assert.match(meeting.problem ?? '', /^INTERVIEW_MEETING_URL .*so it is ignored/);
  }
  // Each kind of unusable value says what is wrong with it.
  assert.match(defaultMeeting({ INTERVIEW_MEETING_URL: 'zoom' }).problem ?? '', /is not a full https:\/\/ address, so it is ignored/);
  assert.match(defaultMeeting({ INTERVIEW_MEETING_URL: `${ZOOM} Passcode: 123456` }).problem ?? '', /holds more than a link \(there is a space in it\), so it is ignored/);
  // A Google Meet room cannot be the shared default: a stored Meet link is how a booking's own room is recognised.
  assert.deepEqual(defaultMeeting({ INTERVIEW_MEETING_URL: MEET }), { url: null, zoom: false, problem: 'INTERVIEW_MEETING_URL is a Google Meet link, which cannot be the shared default (a Meet room belongs to one booking), so it is ignored.' });
  // Without an argument it reads the process environment (and the earlier value is put back).
  const before = process.env.INTERVIEW_MEETING_URL;
  try {
    process.env.INTERVIEW_MEETING_URL = ZOOM;
    assert.equal(defaultMeeting().url, ZOOM);
    assert.equal(effectiveMeetingLink({}), ZOOM);
    delete process.env.INTERVIEW_MEETING_URL;
    assert.equal(defaultMeeting().url, null);
    assert.equal(effectiveMeetingLink({}), null);
  } finally {
    if (before === undefined) delete process.env.INTERVIEW_MEETING_URL; else process.env.INTERVIEW_MEETING_URL = before;
  }
});

test('a time’s link: its own fixed link, then the one stored for its booking, then the default', () => {
  assert.equal(effectiveMeetingLink({ meetingUrl: OTHER, meetLink: MEET }, ZOOM), OTHER);
  assert.equal(effectiveMeetingLink({ meetingUrl: null, meetLink: MEET }, ZOOM), MEET, 'a booking keeps the link it was given');
  assert.equal(effectiveMeetingLink({ meetingUrl: null, meetLink: null }, ZOOM), ZOOM);
  assert.equal(effectiveMeetingLink({ meetingUrl: '', meetLink: '' }, ZOOM), ZOOM);
  assert.equal(effectiveMeetingLink({}, null), null);
});

test('the link a booking gets: the time’s own, else the Meet room a moved booking already has, else the default', () => {
  assert.equal(bookingLink({ meetingUrl: OTHER }, { meetLink: MEET }, ZOOM), OTHER);
  assert.equal(bookingLink({ meetingUrl: null }, null, ZOOM), ZOOM);
  assert.equal(bookingLink({}, null, null), null, 'a Meet room if Google makes one, else nothing');
  // Moving a booking between times without a fixed link: the family keeps its Meet room, whatever the default is now.
  assert.equal(bookingLink({}, { meetingUrl: null, meetLink: MEET }, ZOOM), MEET);
  assert.equal(bookingLink({}, { meetingUrl: null, meetLink: MEET }, null), MEET);
  // A default stored with the booking is not carried along: a move reads the default of that day.
  assert.equal(bookingLink({}, { meetingUrl: null, meetLink: ZOOM }, 'https://example.zoom.us/j/111'), 'https://example.zoom.us/j/111');
  assert.equal(bookingLink({}, { meetingUrl: null, meetLink: ZOOM }, null), null);
  // A fixed link belongs to its time, not to the booking: it does not travel.
  assert.equal(bookingLink({}, { meetingUrl: OTHER, meetLink: null }, ZOOM), ZOOM);
  assert.equal(bookingLink({}, { meetingUrl: OTHER }, null), null);
});

test('what an invitation may say: Zoom only when every offered time and the booking already held are on Zoom', () => {
  assert.equal(offerMedium([{ meetingUrl: ZOOM }, { meetingUrl: null }], null, ZOOM), 'zoom', 'own Zoom link, and the default');
  assert.equal(offerMedium([{ meetingUrl: ZOOM }, { meetingUrl: null }], null, null), 'online', 'one time would get a Meet room or no link');
  assert.equal(offerMedium([{ meetingUrl: ZOOM }, { meetingUrl: OTHER }], null, ZOOM), 'online', 'a different fixed link');
  assert.equal(offerMedium([{}], null, OTHER), 'online', 'the default is not a Zoom link');
  assert.equal(offerMedium([], null, ZOOM), 'online', 'nothing offered');
  // The applicant already booked on Google Meet: that booking is not on Zoom, and it keeps its room when it moves.
  assert.equal(offerMedium([{}], { meetingUrl: null, meetLink: MEET }, ZOOM), 'online');
  assert.equal(offerMedium([{ meetingUrl: ZOOM }], { meetingUrl: null, meetLink: MEET }, ZOOM), 'online');
  assert.equal(offerMedium([{}], { meetingUrl: null, meetLink: ZOOM }, ZOOM), 'zoom');
  assert.equal(offerMedium([{}], { meetingUrl: ZOOM, meetLink: null }, ZOOM), 'zoom');
});

test('what a listed time will get, for the admin dialog', () => {
  const none = { fallback: null, google: false }, google = { fallback: null, google: true };
  assert.equal(meetingKind({ meetingUrl: ZOOM }, none), 'zoom');
  assert.equal(meetingKind({ meetingUrl: OTHER }, { fallback: ZOOM, google: true }), 'fixed');
  assert.equal(meetingKind({}, { fallback: ZOOM, google: true }), 'zoom', 'the default link, and no Meet room');
  assert.equal(meetingKind({}, { fallback: OTHER, google: true }), 'default');
  assert.equal(meetingKind({}, google), 'meet');
  assert.equal(meetingKind({}, none), 'none');
  assert.equal(meetingKind({}, { held: { meetLink: MEET }, fallback: ZOOM, google: true }), 'kept');
  assert.equal(meetingKind({}, { held: { meetLink: ZOOM }, fallback: null, google: true }), 'meet', 'a stored default does not travel');
  assert.equal(meetingKind({}, { held: { meetingUrl: OTHER }, fallback: ZOOM, google: true }), 'zoom', 'a fixed link does not travel');
});

test('the dialog’s line says what the email will say, and why it will not say Zoom', () => {
  const unset = { set: false, zoom: false, problem: null }, zoomSet = { set: true, zoom: true, problem: null };
  assert.equal(mediumNotice([], { defaultLink: unset }), null, 'nothing ticked');
  assert.deepEqual(mediumNotice(['zoom', 'zoom'], { defaultLink: zoomSet }), { zoom: true, text: 'This email will say: interview on Zoom.' });
  assert.deepEqual(mediumNotice(['zoom', 'fixed'], { defaultLink: zoomSet }), { zoom: false, text: 'This email will say “online interview”: 1 of the ticked times has no Zoom link (a different fixed link).' });
  assert.equal(mediumNotice(['meet', 'meet', 'zoom'], { defaultLink: unset })!.text, 'This email will say “online interview”: 2 of the ticked times have no Zoom link (no default Zoom link is set, so a booking gets a Google Meet room).');
  assert.equal(mediumNotice(['none'], { defaultLink: unset })!.text, 'This email will say “online interview”: 1 of the ticked times has no Zoom link (no default Zoom link is set, so a booking gets no link).');
  assert.equal(mediumNotice(['default'], { defaultLink: { set: true, zoom: false, problem: null } })!.text, 'This email will say “online interview”: 1 of the ticked times has no Zoom link (the default interview link is not a zoom.us link).');
  assert.equal(
    mediumNotice(['fixed', 'meet', 'meet', 'zoom'], { defaultLink: unset })!.text,
    'This email will say “online interview”: 3 of the ticked times have no Zoom link (1: a different fixed link; 2: no default Zoom link is set, so a booking gets a Google Meet room).',
  );
  assert.match(mediumNotice(['meet'], { defaultLink: { set: false, zoom: false, problem: 'INTERVIEW_MEETING_URL is not a full https:// address, so it is ignored.' } })!.text, /the default interview link cannot be used and is ignored \(the Interviews page says why\), so a booking gets a Google Meet room/);
  // The applicant's current booking counts too.
  assert.deepEqual(mediumNotice(['zoom'], { bookingNotZoom: true, defaultLink: zoomSet }), { zoom: false, text: 'This email will say “online interview”: the applicant’s current booking is not on Zoom.' });
  assert.equal(mediumNotice(['kept'], { bookingNotZoom: true, defaultLink: zoomSet })!.text, 'This email will say “online interview”: 1 of the ticked times has no Zoom link (the applicant’s current booking keeps its Google Meet room); the applicant’s current booking is not on Zoom.');
});

test('the Interviews page’s status line and what an empty link field uses', () => {
  const state = (value: string | undefined) => defaultMeetingState(defaultMeeting({ INTERVIEW_MEETING_URL: value }));
  assert.deepEqual(state(ZOOM), { set: true, zoom: true, problem: null }, 'the state never carries the link');
  assert.equal(meetingStatusLine(state(ZOOM), true), 'Interview meeting link: default Zoom link set');
  assert.equal(meetingStatusLine(state(OTHER), false), 'Interview meeting link: default link set, not a zoom.us link (emails say “online interview”)');
  assert.equal(meetingStatusLine(state(undefined), true), 'Interview meeting link: not set: bookings get a Google Meet room');
  assert.equal(meetingStatusLine(state(undefined), false), 'Interview meeting link: not set: bookings get no link');
  assert.equal(meetingStatusLine(state('zoom-room-123'), true), 'Interview meeting link: INTERVIEW_MEETING_URL is not a full https:// address, so it is ignored. Until it is corrected, bookings get a Google Meet room.');
  assert.equal(meetingStatusLine(state(`${ZOOM} Passcode: 123456`), false), 'Interview meeting link: INTERVIEW_MEETING_URL holds more than a link (there is a space in it), so it is ignored. Put only the https:// address there. Until it is corrected, bookings get no link.');
  assert.equal(meetingStatusLine(state(MEET), true), 'Interview meeting link: INTERVIEW_MEETING_URL is a Google Meet link, which cannot be the shared default (a Meet room belongs to one booking), so it is ignored. Until it is corrected, bookings get a Google Meet room.');
  assert.equal(emptyLinkOutcome(state(ZOOM), true), 'the default Zoom link');
  assert.equal(emptyLinkOutcome(state(OTHER), true), 'the default interview link');
  assert.equal(emptyLinkOutcome(state(undefined), true), 'a Google Meet room');
  assert.equal(emptyLinkOutcome(state(undefined), false), 'no link');
});

test('the interview page’s intro names Zoom only when told to', () => {
  const ko = dictionaries.ko.interview, en = dictionaries.en.interview;
  // The page passes the course with its CRI program (courseLabel), never the bare title.
  const course = courseLabel({ title: 'Oxford Psychology', programName: 'Winter Online Research Program' });
  assert.equal(ko.intro('민준', course.ko, true), '민준 학생, CRI Winter Online Research Program의 Oxford Psychology 과정 1차 서류 심사 합격을 축하드립니다. Zoom으로 짧은 온라인 인터뷰를 진행하려고 하니 편하신 시간을 골라 주세요.');
  assert.equal(ko.intro('민준', course.ko), '민준 학생, CRI Winter Online Research Program의 Oxford Psychology 과정 1차 서류 심사 합격을 축하드립니다. 짧은 온라인 인터뷰를 진행하려고 하니 편하신 시간을 골라 주세요.');
  assert.equal(en.intro('Minjun', course.en, true), 'Congratulations, Minjun: your application to the Oxford Psychology course of the CRI Winter Online Research Program has passed our first review. Please choose a time for a short online interview on Zoom.');
  assert.equal(en.intro('', course.en, false), 'Congratulations: your application to the Oxford Psychology course of the CRI Winter Online Research Program has passed our first review. Please choose a time for a short online interview.');
  assert.equal(ko.bookedIntro(course.ko), 'CRI Winter Online Research Program의 Oxford Psychology 과정 입학 인터뷰 일정입니다.');
  assert.equal(en.bookedIntro(course.en), 'Your admissions interview for the Oxford Psychology course of the CRI Winter Online Research Program.');
  assert.equal(ko.zoomName, 'Zoom에는 학생 이름으로 접속해 주세요.');
  assert.equal(en.zoomName, "Please join Zoom under the student's name.");
});
