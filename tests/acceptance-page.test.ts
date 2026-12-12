import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { LETTER_LINK_TEXT, acceptancePath, isApplicationId, letterLinkName, letterSentLine } from '../src/app/acceptance/letter-view';
import { APPLICANT_STEP_TEXT } from '../src/lib/application-pipeline';
import { LETTER_TAB_KEY, createLetterGate, leavesLetterAddress, letterDocument, mentionsLetterAddress } from '../src/lib/letter-privacy';

test('application ids: the shape /interview/open accepts, nothing else', () => {
  for (const id of ['cmb1x2y3z0000abcd1234efgh', 'a', 'A_b-9', 'x'.repeat(64)]) assert.equal(isApplicationId(id), true, id);
  for (const id of ['', 'x'.repeat(65), 'a/b', '../x', 'a b', 'a.b', 'a%2Fb', '김민준', 'a\nb', undefined, null, 7, ['a']]) assert.equal(isApplicationId(id), false, String(id));
  assert.equal(acceptancePath('app1'), '/acceptance/app1');
});

test('the sent line gives the Korean calendar day in both languages', () => {
  assert.equal(letterSentLine(new Date('2026-12-11T05:02:00Z')), '발송일 2026년 12월 11일 · Sent 11 December 2026');
  // 23:30 UTC on the 11th is 08:30 on the 12th in Seoul; 15:00 UTC on New Year's Eve is already 1 January there.
  assert.equal(letterSentLine(new Date('2026-12-11T23:30:00Z')), '발송일 2026년 12월 12일 · Sent 12 December 2026');
  assert.equal(letterSentLine(new Date('2026-12-31T15:00:00Z')), '발송일 2027년 1월 1일 · Sent 1 January 2027');
  assert.equal(letterSentLine(new Date('2027-03-04T14:59:59Z')), '발송일 2027년 3월 4일 · Sent 4 March 2027');
});

test('the link on the list: a fixed text, with the student named beside it the way the letter prints the name', () => {
  assert.equal(LETTER_LINK_TEXT, '합격 안내 보기 · View acceptance letter');
  assert.equal(letterLinkName({ studentFirstName: 'Minjun', studentLastName: 'Kim' }), 'Minjun Kim');
  assert.equal(letterLinkName({ studentFirstName: '민준', studentLastName: '김' }), '김민준');
  assert.equal(letterLinkName({ studentFirstName: ' Minjun ' }), 'Minjun');
  // No name in the form (or values that are not text): no name, never the account's.
  assert.equal(letterLinkName({}), '');
  assert.equal(letterLinkName({ studentFirstName: '', studentLastName: '  ' }), '');
  assert.equal(letterLinkName({ studentFirstName: 7, studentLastName: null }), '');
  // A "name" that carries a sentence, a link or a line break is left out, as in the letter.
  assert.equal(letterLinkName({ studentFirstName: 'Minjun', studentLastName: 'Kim https://example.test/pay' }), '');
  assert.equal(letterLinkName({ studentFirstName: 'x'.repeat(60), studentLastName: 'Kim' }), '');
  assert.doesNotMatch(letterLinkName({ studentFirstName: 'Minjun', studentLastName: 'Kim', scholarship: 'USD 2,000' }), /장학|scholarship|award|2,000/i);
});

test('accepted, registration pending: the applicant is not told that arrangements were already provided', () => {
  assert.equal(APPLICANT_STEP_TEXT.OFFERED.detail, 'You have been accepted. Admissions will send the registration details; your place is confirmed once registration is complete.');
  assert.doesNotMatch(APPLICANT_STEP_TEXT.OFFERED.detail, /provided|scholarship|award/i);
});

test('the advertising and analytics tags are told which addresses name the letter page', () => {
  // The letter page, and the sign-in, sign-up, reset and onboarding pages that carry its address as callbackUrl
  // (encoded once, or twice when the callback is itself inside another callback).
  for (const address of [
    '/acceptance/app1',
    'https://criglobal.org/acceptance/clx0abc123',
    '/auth/login?callbackUrl=%2Facceptance%2Fapp1',
    '/auth/register?callbackUrl=%2facceptance%2fapp1',
    '/onboarding?callbackUrl=%2Fonboarding%3FcallbackUrl%3D%252Facceptance%252Fapp1',
    'https://criglobal.org/auth/login?callbackUrl=/acceptance/app1',
  ]) assert.equal(mentionsLetterAddress(address), true, address);
  // Other pages, also ones whose words only resemble it.
  for (const address of ['/dashboard/applications', '/blog/acceptance-rates', '/research/program/oxford-psychology', '/auth/login?callbackUrl=%2Fdashboard%2Fapplications', '/acceptance', '', null, undefined]) {
    assert.equal(mentionsLetterAddress(address), false, String(address));
  }
  // On the server there is no document to keep the tags out of.
  assert.equal(letterDocument('/acceptance/app1'), false);
});

/** A browser tab for the gate: its session storage, and documents loaded in it one after another. */
function tab(options: { storage?: 'none' | 'throws' } = {}) {
  const kept = new Map<string, string>();
  const storage = options.storage === 'none' ? null : {
    getItem: (key: string) => { if (options.storage === 'throws') throw new Error('refused'); return kept.get(key) ?? null; },
    setItem: (key: string, value: string) => { if (options.storage === 'throws') throw new Error('refused'); kept.set(key, value); },
  };
  /**
   * A page load: `at` is the address bar, which the returned `go` changes like a client-side navigation would;
   * `history` is what the browser lists as the tab's earlier addresses (none when it lists nothing).
   */
  const load = (at: string, referrer = '', history: string[] | 'throws' = []) => {
    const state = { at };
    const gate = createLetterGate({ address: () => state.at, referrer: () => referrer, storage, history: () => { if (history === 'throws') throw new Error('refused'); return history; } });
    return { tagsOff: (pathname?: string) => gate(pathname), go: (to: string) => { state.at = to; } };
  };
  return { load, kept };
}

test('a tab that has shown the letter loads no tags from then on; an ordinary visitor is never affected', () => {
  // An ordinary visitor: public pages, the dashboard, a sign-in that leads somewhere else.
  const ordinary = tab();
  const page = ordinary.load('/ko/research', 'https://www.google.com/');
  assert.equal(page.tagsOff('/ko/research'), false);
  page.go('/auth/login?callbackUrl=%2Fdashboard%2Fapplications');
  assert.equal(page.tagsOff('/auth/login'), false);
  page.go('/dashboard/applications');
  assert.equal(page.tagsOff('/dashboard/applications'), false);
  assert.equal(ordinary.kept.size, 0, 'nothing is stored for them');

  // The emailed link, signed in: the letter page itself, and the pages opened from it in the same document.
  const family = tab();
  const letter = family.load('/acceptance/app1', 'https://mail.example.test/');
  assert.equal(letter.tagsOff('/acceptance/app1'), true);
  letter.go('/dashboard/applications');
  assert.equal(letter.tagsOff('/dashboard/applications'), true, 'still off after moving on inside the same document');
  assert.equal(family.kept.get(LETTER_TAB_KEY), '1');
  // A reload of that list is a new document in the same tab: Back from it would step into the letter, so it stays off.
  assert.equal(family.load('/dashboard/applications', 'https://criglobal.org/dashboard/applications').tagsOff('/dashboard/applications'), true);
  // Another tab of the same browser is not affected.
  assert.equal(tab().load('/dashboard/applications').tagsOff('/dashboard/applications'), false);

  // The emailed link, signed out: the sign-in page carries the letter's address; after signing in the address changes
  // inside that document.
  const signedOut = tab();
  const signIn = signedOut.load('/auth/login?callbackUrl=%2Facceptance%2Fapp1');
  assert.equal(signIn.tagsOff('/auth/login'), true);
  signIn.go('/acceptance/app1');
  assert.equal(signIn.tagsOff('/acceptance/app1'), true);

  // A page opened straight from one of those names it as its referrer.
  assert.equal(tab().load('/ko', 'https://criglobal.org/auth/login?callbackUrl=%2Facceptance%2Fapp1').tagsOff('/ko'), true);
  // The route being rendered counts even before the address bar says so.
  assert.equal(tab().load('/dashboard/applications').tagsOff('/acceptance/app1'), true);

  // Session storage switched off, refusing, or emptied when the browser brought the tab back (a phone browser closed
  // in the background): the document is still kept clean, and a page loaded later is kept clean by the tab's own
  // history, when the browser lists it.
  for (const storage of ['none', 'throws'] as const) {
    const strict = tab({ storage });
    const doc = strict.load('/acceptance/app1');
    assert.equal(doc.tagsOff('/acceptance/app1'), true, storage);
    doc.go('/dashboard/applications');
    assert.equal(doc.tagsOff('/dashboard/applications'), true, storage);
    const restored = strict.load('/dashboard/applications', '', ['https://criglobal.org/dashboard/applications', 'https://criglobal.org/acceptance/app1', 'https://criglobal.org/dashboard/applications']);
    assert.equal(restored.tagsOff('/dashboard/applications'), true, `${storage}: the letter is in this tab's history`);
    // Neither the mark nor a history list: only the rule that links out of the letter are full page loads is left.
    assert.equal(strict.load('/dashboard/applications').tagsOff('/dashboard/applications'), false, storage);
    assert.equal(strict.load('/dashboard/applications', '', 'throws').tagsOff('/dashboard/applications'), false, storage);
  }
  // A history without a letter address changes nothing for an ordinary visitor.
  assert.equal(tab().load('/ko/research', '', ['https://criglobal.org/ko', 'https://criglobal.org/auth/login?callbackUrl=%2Fdashboard']).tagsOff('/ko/research'), false);
});

test('a link out of a page that names the letter is a full page load; every other link is left alone', () => {
  // From the letter, and from the sign-in page that carries its address, to an ordinary page.
  assert.equal(leavesLetterAddress('/acceptance/app1', '/dashboard/applications'), true);
  assert.equal(leavesLetterAddress('/acceptance/app1', '/ko'), true);
  assert.equal(leavesLetterAddress('/auth/login?callbackUrl=%2Facceptance%2Fapp1', '/ko/research'), true);
  // Between two addresses that both name it: sign-in to sign-up with the same callback, sign-in to the letter.
  assert.equal(leavesLetterAddress('/auth/login?callbackUrl=%2Facceptance%2Fapp1', '/auth/register?callbackUrl=%2Facceptance%2Fapp1'), false);
  assert.equal(leavesLetterAddress('/auth/login?callbackUrl=%2Facceptance%2Fapp1', '/acceptance/app1'), false);
  assert.equal(leavesLetterAddress('/acceptance/app1', '/acceptance/app1'), false);
  // Everywhere else on the site nothing changes.
  assert.equal(leavesLetterAddress('/dashboard/applications', '/ko'), false);
  assert.equal(leavesLetterAddress('/dashboard/applications', '/acceptance/app1'), false, 'the way in is the plain link itself');
  assert.equal(leavesLetterAddress('/ko/research', '/ko/research/program/oxford-psychology'), false);
});

/** Every source file under src (the site's code), as [path, text]. */
function sources(dir = new URL('../src', import.meta.url).pathname): Array<[string, string]> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [[path, readFileSync(path, 'utf8')] as [string, string]] : [];
  });
}

test('the places the rule depends on still follow it', () => {
  const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  // The link to the letter is a plain <a> (a full page load), never a client-side <Link>, and its text has no name in it.
  const list = source('src/app/dashboard/applications/page.tsx');
  assert.ok(list.includes('<a href={acceptancePath(app.id)}'), 'plain link');
  assert.ok(list.includes('>{LETTER_LINK_TEXT}</a>'), 'the link text is the fixed text only');
  // Nowhere in the site does a client-side link or a router call lead to the letter page.
  const letterTarget = String.raw`(?:acceptancePath\(|\/acceptance\/)`;
  const clientLink = new RegExp(String.raw`<Link\b[^>]{0,400}` + letterTarget), routerCall = new RegExp(String.raw`router\.(?:push|replace|prefetch)\([^)]{0,200}` + letterTarget);
  for (const [path, text] of sources()) {
    assert.ok(!clientLink.test(text), `${path}: a client-side <Link> to the letter page`);
    assert.ok(!routerCall.test(text), `${path}: a router call to the letter page`);
  }
  // Both tags ask the gate before they load anything, and the container is rendered only when the answer allows it.
  const pixel = source('src/components/MetaPixel.tsx');
  assert.ok(pixel.indexOf('if (letterDocument(pathname)) return;') > 0 && pixel.indexOf('if (letterDocument(pathname)) return;') < pixel.indexOf('loadPixel();'), 'the pixel asks first');
  const container = source('src/components/GoogleTagManager.tsx');
  assert.ok(container.includes('useEffect(() => setEnabled(gtmEnabled() && !letterDocument()), []);'), 'the container asks first');
  assert.ok(container.includes('return enabled ? <NextGoogleTagManager gtmId={GTM_ID} /> : null;'), 'and is rendered only then');
  // The guard that turns links out of a letter page into full page loads is mounted for the whole site.
  assert.ok(source('src/components/Analytics.tsx').includes('<LetterExitGuard />'));
  assert.ok(source('src/components/LetterExitGuard.tsx').includes('leavesLetterAddress(window.location.pathname + window.location.search, to.pathname + to.search)'));
});
