import test from 'node:test';
import assert from 'node:assert/strict';
import { LETTER_NAME_MAX, SCHOLARSHIP_MAX, acceptanceLetter, acceptanceSubject, ambiguousKoreanName, courseLabel, joinName, letterName, oneLine, parseScholarship, replacesEarlier, scholarshipFromKey, scholarshipFromRow, scholarshipKey, scholarshipLabel, scholarshipParagraph, type AcceptanceLetterInput, type Scholarship } from '../src/lib/admission-offer';

const PORTAL = 'https://example.test/acceptance/app1';
const award: Scholarship = { kind: 'AWARD' };
const usd: Scholarship = { kind: 'AMOUNT', amount: 2000, currency: 'USD' };
const krw: Scholarship = { kind: 'AMOUNT', amount: 1500000, currency: 'KRW' };
const share: Scholarship = { kind: 'PERCENT', percent: 20 };
const full: Scholarship = { kind: 'PERCENT', percent: 100 };
const winter = { title: 'Oxford Psychology', programName: 'Winter Online Research Program' };
const base: AcceptanceLetterInput = { studentName: 'Minjun Kim', course: winter, scholarship: null, portalUrl: PORTAL };

/** Every way a letter could speak of a scholarship, in either language. */
const SCHOLARSHIP_WORDS = /장학|scholarship|award/i;
const halves = (text: string) => { const [ko, en] = text.split('\n\n──────────\n\n'); return { ko, en }; };

test('no scholarship: the letter does not mention scholarships at all', () => {
  for (const studentName of ['Minjun Kim', '김민준', '']) {
    const letter = acceptanceLetter({ ...base, studentName });
    assert.doesNotMatch(letter.text, SCHOLARSHIP_WORDS);
    assert.doesNotMatch(letter.subject, SCHOLARSHIP_WORDS);
    const { ko, en } = halves(letter.text);
    // Still a complete letter in both languages: the decision, what happens next, how to read it again, how to reply.
    assert.match(ko, /최종 합격하셨습니다\. 진심으로 축하드립니다\./);
    assert.match(ko, /다음 단계는 등록입니다\. 등록은 프로그램 계약서 작성과 수업료 납부로 완료되며, 등록을 마치시면 참가가 확정됩니다\./);
    assert.match(ko, /궁금하신 점이 있으시면 이 메일에 회신해 주세요\./);
    assert.match(en, /Congratulations\./);
    assert.match(en, /The next step is registration: signing the program contract and paying tuition\. Your place is confirmed once registration is complete\./);
    assert.match(en, /just reply to this email/);
    assert.equal(letter.text.split(PORTAL).length, 3, 'the portal link once per language');
    assert.ok(ko.startsWith('안녕하세요, CRI 입학팀입니다.') && en.startsWith('Hello from CRI Admissions.'), 'Korean first, then English');
    assert.doesNotMatch(letter.text, /수강료|undefined|null/, 'the site says 수업료, never 수강료');
  }
  assert.equal(scholarshipParagraph(null, 'Minjun Kim'), null);
  assert.equal(scholarshipParagraph(undefined, ''), null);
});

test('the course is never named by its bare title: the sentence says it is a CRI program', () => {
  const { ko, en } = halves(acceptanceLetter(base).text);
  assert.ok(ko.includes('Minjun Kim 학생이 CRI Winter Online Research Program의 Oxford Psychology 과정에 최종 합격하셨습니다.'), ko);
  assert.ok(en.includes('We are pleased to let you know that Minjun Kim has been accepted to the Oxford Psychology course of the CRI Winter Online Research Program. Congratulations.'), en);
  for (const line of acceptanceLetter(base).text.split('\n')) if (line.includes('Oxford Psychology')) assert.match(line, /CRI/, line);
  // A kind the site does not know, or a typed course: the generic form, still with CRI.
  assert.deepEqual(courseLabel({ title: 'Harvard Biomedical Science Core', programName: null }), { ko: 'CRI 리서치 프로그램 ‘Harvard Biomedical Science Core’ 과정', en: 'the CRI research program “Harvard Biomedical Science Core”' });
  // A title that already carries the program name is not doubled.
  assert.deepEqual(courseLabel({ title: 'CRI Winter Online Research Program: Psychology', programName: 'Winter Online Research Program' }), { ko: 'CRI Winter Online Research Program: Psychology 과정', en: 'the CRI Winter Online Research Program: Psychology course' });
  assert.deepEqual(courseLabel({ title: 'MIT Business', programName: 'CRI Seoul Research Program' }), { ko: 'CRI Seoul Research Program의 MIT Business 과정', en: 'the MIT Business course of the CRI Seoul Research Program' });
  // Without a name the sentence still stands on its own.
  const anonymous = halves(acceptanceLetter({ ...base, studentName: '  ' }).text);
  assert.ok(anonymous.ko.includes('\nCRI Winter Online Research Program의 Oxford Psychology 과정에 최종 합격하셨습니다. 진심으로 축하드립니다.'));
  assert.ok(anonymous.en.includes('We are pleased to offer the student a place in the Oxford Psychology course of the CRI Winter Online Research Program. Congratulations.'));
});

test('with a scholarship: one paragraph per language names the award', () => {
  const plain = acceptanceLetter(base).text.split('\n');
  for (const [scholarship, ko, en] of [
    [award, '아울러 Minjun Kim 학생을 CRI 장학생으로 선발하였습니다. 장학금 내용은 등록 안내와 함께 알려 드리겠습니다.', 'Minjun Kim has also been selected for a CRI scholarship. We will send the details together with the registration information.'],
    [usd, '아울러 Minjun Kim 학생을 CRI 장학생으로 선발하였습니다. 장학금은 미화 2,000달러이며, 수업료에서 차감됩니다. 세부 조건은 프로그램 계약서에 따릅니다.', 'Minjun Kim has also been selected for a CRI scholarship of USD 2,000, which is deducted from the program tuition. The program contract sets out the terms.'],
    [krw, '아울러 Minjun Kim 학생을 CRI 장학생으로 선발하였습니다. 장학금은 1,500,000원이며, 수업료에서 차감됩니다. 세부 조건은 프로그램 계약서에 따릅니다.', 'Minjun Kim has also been selected for a CRI scholarship of KRW 1,500,000, which is deducted from the program tuition. The program contract sets out the terms.'],
    [share, '아울러 Minjun Kim 학생을 CRI 장학생으로 선발하였습니다. 장학금은 수업료의 20%이며, 납부하실 수업료에서 차감됩니다. 세부 조건은 프로그램 계약서에 따릅니다.', 'Minjun Kim has also been selected for a CRI scholarship of 20% of the program tuition, which is deducted from the tuition you pay. The program contract sets out the terms.'],
  ] as const) {
    const lines = acceptanceLetter({ ...base, scholarship }).text.split('\n');
    const added = lines.filter(line => !plain.includes(line));
    assert.deepEqual(added, [ko, en], 'exactly one added paragraph per language');
    // Each paragraph sits between blank lines, after the congratulation of its language; nothing else changed.
    for (const line of added) { const at = lines.indexOf(line); assert.equal(lines[at - 1], ''); assert.equal(lines[at + 1], ''); }
    assert.deepEqual(lines.filter(line => plain.includes(line)).filter(Boolean), plain.filter(Boolean));
    assert.doesNotMatch(acceptanceLetter({ ...base, scholarship }).subject, SCHOLARSHIP_WORDS, 'the subject never announces the scholarship');
  }
  // Full tuition: the next step no longer asks for a tuition payment.
  const { ko, en } = halves(acceptanceLetter({ ...base, scholarship: full }).text);
  assert.ok(ko.includes('아울러 Minjun Kim 학생을 CRI 장학생으로 선발하였습니다. 장학금은 수업료 전액입니다. 세부 조건은 프로그램 계약서에 따릅니다.'));
  assert.ok(ko.includes('등록은 프로그램 계약서 작성으로 완료되며'));
  assert.doesNotMatch(ko, /수업료 납부/);
  assert.ok(en.includes('Minjun Kim has also been selected for a full-tuition CRI scholarship. The program contract sets out the terms.'));
  assert.ok(en.includes('The next step is registration: signing the program contract. Your place is confirmed'));
  assert.doesNotMatch(en, /paying tuition/);
  // Without a name.
  const anonymous = scholarshipParagraph(usd, '')!;
  assert.ok(anonymous.ko.startsWith('아울러 지원하신 학생을 CRI 장학생으로 선발하였습니다.'));
  assert.ok(anonymous.en.startsWith('The student has also been selected for a CRI scholarship of USD 2,000'));
});

test('a later letter says whether it replaces or repeats the earlier one', () => {
  const sentAt = new Date('2026-12-11T05:02:00Z'); // 11 December, 14:02 in Korea
  const first = acceptanceLetter({ ...base, scholarship: usd });
  assert.equal(first.subject, '[CRI] Minjun Kim 학생 최종 합격 안내 / Acceptance letter');
  const corrected = acceptanceLetter({ ...base, scholarship: krw, replaces: { sentAt, changed: true } });
  assert.equal(corrected.subject, '[CRI] (수정) Minjun Kim 학생 최종 합격 안내 / Updated acceptance letter');
  let { ko, en } = halves(corrected.text);
  assert.deepEqual(ko.split('\n').slice(0, 4), ['안녕하세요, CRI 입학팀입니다.', '', '이 메일은 12월 11일에 보내 드린 합격 안내를 대신합니다.', '']);
  assert.deepEqual(en.split('\n').slice(0, 4), ['Hello from CRI Admissions.', '', 'This letter replaces the one we sent on 11 December.', '']);
  const again = acceptanceLetter({ ...base, scholarship: usd, replaces: { sentAt, changed: false } });
  assert.equal(again.subject, first.subject);
  ({ ko, en } = halves(again.text));
  assert.equal(ko.split('\n')[2], '12월 11일에 보내 드린 합격 안내를 다시 보내 드립니다.');
  assert.equal(en.split('\n')[2], 'Here again is the acceptance letter we sent on 11 December.');
  // The day is the Korean day: 15:30 UTC on the 11th is already the 12th in Korea.
  assert.match(acceptanceLetter({ ...base, replaces: { sentAt: '2026-12-11T15:30:00Z', changed: true } }).text, /12월 12일에 보내 드린[\s\S]*on 12 December\./);
  assert.equal(acceptanceSubject({ studentName: '', replaces: null }), '[CRI] 최종 합격 안내 / Acceptance letter');
});

test('a placement in another course is said in so many words; an enrolled student is not told to register', () => {
  const placed = halves(acceptanceLetter({ ...base, course: { title: 'Oxford Education', programName: 'Winter Online Research Program' }, appliedTitle: 'Oxford Psychology' }).text);
  assert.ok(placed.ko.includes('Minjun Kim 학생이 CRI Winter Online Research Program의 Oxford Education 과정에 최종 합격하셨습니다. 진심으로 축하드립니다.\n지원하신 과정은 Oxford Psychology 과정이며, 입학 심사 결과 Oxford Education 과정으로 배정되었습니다.'), placed.ko);
  // Neither title stands alone in the sentence: each is called a course.
  assert.ok(placed.en.includes('The application was for the Oxford Psychology course; after review, admissions has placed the student in the Oxford Education course.'), placed.en);
  assert.doesNotMatch(acceptanceLetter({ ...base, appliedTitle: 'Oxford Psychology' }).text, /배정되었습니다|has placed/, 'the same course is not a placement');
  const registered = acceptanceLetter({ ...base, scholarship: usd, registered: true }).text;
  assert.doesNotMatch(registered, /다음 단계는 등록|next step is registration/);
  assert.match(registered, /최종 합격하셨습니다[\s\S]*장학금은 미화 2,000달러/);
  // A scholarship without a figure: after registration no registration notice is left to carry the details.
  assert.deepEqual(scholarshipParagraph(award, 'Minjun Kim', true), {
    ko: '아울러 Minjun Kim 학생을 CRI 장학생으로 선발하였습니다. 장학금 내용은 입학팀이 따로 알려 드리겠습니다.',
    en: 'Minjun Kim has also been selected for a CRI scholarship. Admissions will send the details separately.',
  });
  assert.doesNotMatch(acceptanceLetter({ ...base, scholarship: award, registered: true }).text, /등록 안내와 함께|registration information/);
  // A share of the tuition, after registration: the tuition is no longer something "you will pay".
  assert.deepEqual(scholarshipParagraph(share, 'Minjun Kim', true), {
    ko: '아울러 Minjun Kim 학생을 CRI 장학생으로 선발하였습니다. 장학금은 수업료의 20%이며, 수업료에서 차감됩니다. 세부 조건은 프로그램 계약서에 따릅니다.',
    en: 'Minjun Kim has also been selected for a CRI scholarship of 20% of the program tuition, which is deducted from the tuition. The program contract sets out the terms.',
  });
  assert.doesNotMatch(acceptanceLetter({ ...base, scholarship: share, registered: true }).text, /납부하실|the tuition you pay/);
  assert.match(acceptanceLetter({ ...base, scholarship: award }).text, /등록 안내와 함께[\s\S]*together with the registration information/);
});

test('a later letter replaces the earlier one when the scholarship or the course differs, else it repeats it', () => {
  const sent = { scholarship: scholarshipKey(usd), body: acceptanceLetter({ ...base, scholarship: usd }).text };
  assert.equal(replacesEarlier(sent, { scholarship: usd, course: winter }), false, 'the same letter again');
  assert.equal(replacesEarlier(sent, { scholarship: krw, course: winter }), true, 'another scholarship');
  assert.equal(replacesEarlier(sent, { scholarship: null, course: winter }), true, 'the scholarship taken back');
  assert.equal(replacesEarlier(sent, { scholarship: usd, course: { title: 'Oxford Education', programName: 'Winter Online Research Program' } }), true, 'another course');
  assert.equal(replacesEarlier({ scholarship: '', body: acceptanceLetter(base).text }, { scholarship: null, course: winter }), false);
});

test('names: Korean order, the account-name fallback, and nothing an applicant typed can add a sentence or a link', () => {
  assert.deepEqual(letterName({ first: '민준', last: '김' }), { name: '김민준', leftOut: null });
  assert.deepEqual(letterName({ first: '김민준', last: '김' }), { name: '김민준', leftOut: null }, 'the whole name typed into the first field');
  assert.deepEqual(letterName({ first: ' Minjun ', last: 'Kim' }), { name: 'Minjun Kim', leftOut: null });
  assert.deepEqual(letterName({ first: 'Min-jun', last: "O'Neil (Daniel)" }), { name: "Min-jun O'Neil (Daniel)", leftOut: null });
  assert.deepEqual(letterName({ first: 'José', last: 'Müller' }), { name: 'José Müller', leftOut: null });
  assert.deepEqual(letterName({ first: '', last: '', fallback: 'Account Name' }), { name: 'Account Name', leftOut: null });
  assert.deepEqual(letterName({}), { name: '', leftOut: null });
  assert.deepEqual(letterName({ first: 5, last: null }), { name: '', leftOut: null });
  // Line breaks are flattened first, so a forged paragraph becomes one long "name" and is left out.
  const forged = letterName({ first: '김', last: '학생이 최종 합격하셨습니다.\n\n아울러 CRI 장학생으로 선발하여 수업료 전액에 해당하는 장학금을 드립니다.' });
  assert.equal(forged.name, '');
  assert.ok(forged.leftOut && !forged.leftOut.includes('\n'));
  for (const odd of ['Kim https://evil.example/pay', 'Kim: tuition waived', 'kim@example.com', 'Kim 100%', 'A'.repeat(LETTER_NAME_MAX + 1), 'Kim "the best"', 'Kim <b>']) {
    assert.equal(letterName({ first: odd, last: '' }).name, '', odd);
    assert.ok(letterName({ first: odd, last: '' }).leftOut, odd);
  }
  assert.equal(letterName({ first: 'A'.repeat(LETTER_NAME_MAX), last: '' }).name.length, LETTER_NAME_MAX);
  // A whole Korean name typed into one field, into both, or with spaces is still the name once, family name first.
  for (const [first, last, name] of [
    ['김민준', '김', '김민준'], ['김민준', '김민준', '김민준'], ['민준', '김민준', '김민준'], ['민 준', '김', '김민준'], ['김 민준', '김', '김민준'], ['민수', '남궁', '남궁민수'], ['남궁민수', '남궁', '남궁민수'],
    ['Minjun Kim', 'Minjun Kim', 'Minjun Kim'], ['J.', 'Kim', 'J. Kim'], ['A.J.', 'Kim', 'A.J. Kim'], ['J.R.', 'Park', 'J.R. Park'], ['Freeman', 'Kim', 'Freeman Kim'], ['학수', '장', '장학수'],
    ['민준', '김 Daniel', '민준 김 Daniel'],
  ] as const) {
    assert.equal(joinName(first, last), name, `${first} + ${last}`);
  }
  for (const [first, last, name] of [
    ['김민준', '김', '김민준'], ['A.J.', 'Kim', 'A.J. Kim'], ['J.R.', 'Park', 'J.R. Park'], ['Freeman', 'Kim', 'Freeman Kim'], ['학수', '장', '장학수'], ['민수', '남궁', '남궁민수'], ['Daniel', '김민준', 'Daniel 김민준'],
    // An English name added in brackets, with or without a space before it, in either field.
    ['민준(Daniel)', '김', '김민준 (Daniel)'], ['민준 (Daniel)', '김', '김민준 (Daniel)'], ['민준', '김(Kim)', '김민준 (Kim)'], ['Minjun', 'Kim (Daniel)', 'Minjun Kim (Daniel)'],
    // Names from elsewhere: marks, particles, a suffix, another script.
    ['Nguyễn Thị', 'Minh Khai', 'Nguyễn Thị Minh Khai'], ['Robert', 'Downey Jr.', 'Robert Downey Jr.'], ['Mary-Jane', 'O’Connor', 'Mary-Jane O’Connor'], ['John F.', 'Kennedy', 'John F. Kennedy'], ['小明', '王', '小明 王'], ['Ali', 'Al-Sayed', 'Ali Al-Sayed'],
  ] as const) {
    assert.deepEqual(letterName({ first, last }), { name, leftOut: null }, `${first} + ${last}`);
  }
  // One pair is open: the family name plus one more syllable in the first field. "김민" + "김" is a whole name there (a
  // one-syllable given name), "서연" + "서" a given name that begins with the family syllable. The whole-name reading is
  // used, never a doubled family name, unless the account's own name is the doubled form; the other reading is reported.
  assert.deepEqual(ambiguousKoreanName('김민', '김'), { whole: '김민', doubled: '김김민' });
  assert.equal(ambiguousKoreanName('김민준', '김'), null);
  assert.equal(ambiguousKoreanName('민준', '김'), null);
  assert.equal(joinName('김민', '김'), '김민');
  assert.equal(joinName('이준', '이'), '이준');
  assert.equal(joinName('김민', '김', '김민'), '김민', 'the account name is what the form pre-filled');
  assert.equal(joinName('서연', '서'), '서연');
  assert.equal(joinName('서연', '서', '서서연'), '서서연');
  assert.equal(joinName('서연', '서', ' 서 서연 '), '서서연');
  assert.equal(joinName('서연', '서', '최은영'), '서연', 'a parent account says nothing about the student');
  assert.deepEqual(letterName({ first: '김민', last: '김' }), { name: '김민', leftOut: null, check: '김김민' });
  assert.deepEqual(letterName({ first: '서연', last: '서', accountName: '서서연' }), { name: '서서연', leftOut: null, check: '서연' });
  // With an English name in brackets the other reading keeps the brackets too.
  assert.deepEqual(letterName({ first: '김민 (Daniel)', last: '김' }), { name: '김민 (Daniel)', leftOut: null, check: '김김민 (Daniel)' });
  assert.deepEqual(letterName({ first: '서연 (Sarah)', last: '서', accountName: '서영수' }), { name: '서연 (Sarah)', leftOut: null, check: '서서연 (Sarah)' });
  // The two fields the other way round: a first field that can only be a family name, a second that cannot be one.
  // (The form pre-fills exactly this for an account whose name was typed "김 민준".)
  for (const [first, last, name] of [
    ['김', '민준', '김민준'], ['남궁', '민수', '남궁민수'], ['김', '김민준', '김민준'], ['김', '김민', '김민'], ['이', '서연', '이서연'],
    // ... and the pairs that look similar but are in the right order already.
    ['민', '남궁', '남궁민'], ['선우', '김', '김선우'], ['선우', '민수', '선우민수'], ['민', '김', '김민'], ['빛나라', '김', '김빛나라'],
  ] as const) assert.equal(joinName(first, last), name, `${first} + ${last}`);
  // The whole name in Latin letters in one field and a part of it in the other is printed once.
  for (const [first, last, name] of [
    ['Kim Minjun', 'Kim', 'Kim Minjun'], ['Minjun Kim', 'Kim', 'Minjun Kim'], ['Minjun', 'Minjun Kim', 'Minjun Kim'], ['Minjun Kim', 'minjun kim', 'Minjun Kim'], ['KIM MINJUN', 'KIM', 'KIM MINJUN'], ['Wang Xiaoming', 'Wang', 'Wang Xiaoming'],
    ['Minjun', 'Kim', 'Minjun Kim'], ['Min Jun', 'Kim', 'Min Jun Kim'],
  ] as const) assert.equal(joinName(first, last), name, `${first} + ${last}`);
  // A line break in a field (only a request made by hand can carry one) counts as a space.
  assert.equal(letterName({ first: 'Min\njun', last: 'Kim' }).name, 'Min jun Kim');
  // Names whose letters resemble a listed word are still names.
  for (const [first, last] of [['Ali', 'Hassan'], ['Lily', 'Bell'], ['Will', 'Fuller'], ['Paul', 'Aidan'], ['Maria', 'Costa'], ['Freya', 'Kim'], ['Winnie', 'Lee']] as const) {
    assert.equal(letterName({ first, last }).name, `${first} ${last}`);
  }
  // Short enough to pass as a name by length, but not the shape of one: left out.
  for (const [first, last] of [
    ['Kim is given a full ride', ''], // more than four words
    ['evil.example', 'Kim'], ['www evil', 'Kim'], ['bit.ly', 'Kim'], // a web address
    ['Minjun', 'Kim Scholarship'], ['Minjun Kim', 'tuition free'], ['Minjun', 'Kim accepted'], ['Minjun', 'Kim (full ride)'], ['Minjun (fully funded)', 'Kim'], ['Minjun (funded)', 'Kim'], ['Full ride. Jo', 'Kim'], ['Kim, full ride', ''],
    ['민준 전액 장학 확정', '김'], ['장학확정', '김'], ['학생', '장'], ['학금', '장'], ['민준 합격', '김'], ['수업료 면제', '김'],
    ['민준', '장학을 받음.'], ['김민준.', '학비 지원 확정.'], ['민준 (학비 지원)', '김'], ['민준, 학비 없음', '김'], ['학비 지원 대상.', '김민준'], ['전·액 장·학. 민준', '김'], ['풀 스칼라쉽. 민준', '김'],
    ['장학.', ''], ['장학-', ''], ['장학,', ''], ['장학A', ''], ['장학', ''], ['학비', '김'], ['장학을', ''],
    ['가나다라마', '김'], // a Korean word of more than four syllables is not a name
    ['민준', '김 전액 장학생'.normalize('NFD')], // Hangul pasted as separate jamo is folded first, then judged
    ['Ｓｃｈｏｌａｒｓｈｉｐ', 'Kim'], // full-width letters likewise
    // A listed word with one letter changed, an accent, a hyphen or an apostrophe is still that word.
    ['김민준', 'FULL SCHOLARSHlP'], ['김민준', 'Scholarshíp'], ['김민준', 'Schol-arship'], ['Tui-tion', 'Fr-ee'], ['TUlTlON', 'WAlVED'], ['민준 (SCHOLARSHlP)', '김'], ['Minjun', 'Schola’rship'],
    // More words of the same kind, and phrases beside a name.
    ['Full', 'Sponsorship'], ['Financial Aid', 'Approved'], ['All Costs', 'Covered'], ['Kim’s', 'costs are covered'], ['김민준', 'No Cost'], ['김민준', 'Minjun Daniel'],
    // 장학 with any ending that is not a given name; beside another name as well.
    ['학반', '장'], ['장학반', '장학반'], ['장학회', ''], ['장학됨', ''], ['장학임', ''], ['Minjun Kim', '장학됨'],
    // Words in other scripts: the Chinese characters of the listed words, a second script beside a Korean or Latin name, look-alike letters.
    ['김민준', '全額奬學生'], ['奬學金', ''], ['全額免除', ''], ['特待生', ''], ['Minjun', '王'], ['ᏢᎪᏆᎠ', 'Kim'], ['ᎪᏞᎠ', ''],
  ] as const) {
    const result = letterName({ first, last });
    assert.equal(result.name, '', `${first} + ${last}`);
    assert.ok(result.leftOut, `${first} + ${last}`);
  }
  // Folding does not get in the way of a real name typed in an unusual form.
  assert.equal(letterName({ first: '민준'.normalize('NFD'), last: '김'.normalize('NFD') }).name, '김민준');
  assert.equal(letterName({ first: 'José'.normalize('NFD'), last: 'Müller' }).name, 'José Müller');
  // Invisible and control characters never survive into a letter.
  const hidden = `Min${String.fromCharCode(0x200b)}jun${String.fromCharCode(0x202e)}\tKim${String.fromCharCode(0x2028)}Park\r\n`;
  assert.equal(oneLine(hidden, 100), 'Minjun Kim Park');
  assert.equal(oneLine('  a\n\n b  ', 100), 'a b');
  assert.equal(oneLine('abcdef', 3), 'abc');
  assert.equal(oneLine(undefined, 10), '');
  // A course title with line breaks stays inside its sentence.
  const text = acceptanceLetter({ ...base, course: { title: 'Oxford Psychology\n\nAll fees are waived.', programName: null } }).text;
  assert.equal(text.split('\n').length, acceptanceLetter(base).text.split('\n').length);
});

test('parseScholarship: none, complete awards, and refusals', () => {
  assert.deepEqual(parseScholarship(null), { ok: true, scholarship: null });
  assert.deepEqual(parseScholarship(undefined), { ok: true, scholarship: null });
  assert.deepEqual(parseScholarship({ kind: 'NONE' }), { ok: true, scholarship: null });
  assert.deepEqual(parseScholarship({ kind: 'AWARD', amount: 'ignored' }), { ok: true, scholarship: award });
  assert.deepEqual(parseScholarship({ kind: 'AMOUNT', amount: '2,000', currency: 'USD' }), { ok: true, scholarship: usd });
  assert.deepEqual(parseScholarship({ kind: 'AMOUNT', amount: 1500000, currency: 'KRW' }), { ok: true, scholarship: krw });
  assert.deepEqual(parseScholarship({ kind: 'PERCENT', percent: ' 20 ' }), { ok: true, scholarship: share });
  assert.deepEqual(parseScholarship({ kind: 'PERCENT', percent: 100 }), { ok: true, scholarship: full });
  // A half-filled or odd award is refused, never read as "no scholarship".
  for (const bad of [
    {}, [], 'USD 2000', 5,
    { kind: 'AMOUNT' }, { kind: 'AMOUNT', amount: '', currency: 'USD' }, { kind: 'AMOUNT', amount: 0, currency: 'USD' }, { kind: 'AMOUNT', amount: -5, currency: 'USD' },
    { kind: 'AMOUNT', amount: 2000.5, currency: 'USD' }, { kind: 'AMOUNT', amount: '2e3', currency: 'USD' }, { kind: 'AMOUNT', amount: 2000 }, { kind: 'AMOUNT', amount: 2000, currency: 'EUR' },
    { kind: 'AMOUNT', amount: SCHOLARSHIP_MAX.USD + 1, currency: 'USD' }, { kind: 'AMOUNT', amount: SCHOLARSHIP_MAX.KRW + 1, currency: 'KRW' },
    { kind: 'PERCENT' }, { kind: 'PERCENT', percent: 0 }, { kind: 'PERCENT', percent: 101 }, { kind: 'PERCENT', percent: '12.5' }, { kind: 'OTHER', amount: 1 },
  ]) {
    const parsed = parseScholarship(bad);
    assert.equal(parsed.ok, false, JSON.stringify(bad));
    assert.ok(!parsed.ok && parsed.error.length > 10);
  }
  assert.equal(parseScholarship({ kind: 'AMOUNT', amount: SCHOLARSHIP_MAX.USD, currency: 'USD' }).ok, true);
});

test('keys, rows and labels round-trip', () => {
  for (const scholarship of [award, usd, krw, share, full]) assert.deepEqual(scholarshipFromKey(scholarshipKey(scholarship)), scholarship);
  assert.deepEqual([scholarshipKey(null), scholarshipKey(award), scholarshipKey(usd), scholarshipKey(share)], ['', 'AWARD', 'AMOUNT:2000:USD', 'PERCENT:20']);
  for (const key of ['', null, undefined, 'AMOUNT:2000', 'AMOUNT:x:USD', 'PERCENT:20:USD', 'PERCENT:0', 'PERCENT', 'AWARD:1', 'AMOUNT:2000:USD:extra', 'NONE']) assert.equal(scholarshipFromKey(key), null, String(key));
  assert.deepEqual(scholarshipFromRow({ scholarshipKind: 'AMOUNT', scholarshipAmount: 2000, scholarshipCurrency: 'USD', scholarshipPercent: null }), usd);
  assert.deepEqual(scholarshipFromRow({ scholarshipKind: 'PERCENT', scholarshipAmount: null, scholarshipCurrency: null, scholarshipPercent: 20 }), share);
  assert.deepEqual(scholarshipFromRow({ scholarshipKind: 'AWARD', scholarshipAmount: null, scholarshipCurrency: null, scholarshipPercent: null }), award);
  assert.equal(scholarshipFromRow({ scholarshipKind: null, scholarshipAmount: 2000, scholarshipCurrency: 'USD', scholarshipPercent: null }), null);
  assert.equal(scholarshipFromRow({ scholarshipKind: 'AMOUNT', scholarshipAmount: null, scholarshipCurrency: 'USD', scholarshipPercent: null }), null);
  assert.equal(scholarshipFromRow(null), null);
  assert.deepEqual([award, usd, krw, share, full, null].map(scholarshipLabel), ['Awarded (no figure)', 'USD 2,000', 'KRW 1,500,000', '20% of tuition', 'Full tuition', '']);
});
