/**
 * Members-only reading: the lead-in cut on every real article body, and proof that a signed-out view of a gated
 * article carries nothing of the hidden part (the pages render exactly what articleView returns).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SHORT_PARAGRAPH_CHARS, articleView, leadIn, teaserSource } from '../src/lib/lead-in';
import { MEMBERS_ONLY_CATEGORIES, MEMBERS_ONLY_STORIES, isMembersOnlyPost, isMembersOnlyStory } from '../src/lib/members-only';
import { BLOG_CATEGORIES, blogCategoryFromSlug, blogCategorySlug } from '../src/lib/blog-categories';
import { GATE_ANCHOR, authHref, gateContent, isGateCallback, isInAppBrowser, safeCallbackUrl } from '../src/lib/auth-input';
import { articleJsonLd } from '../src/lib/structured-data';
import { summarize } from '../src/lib/seo';
import { dictionaries } from '../src/i18n/config';

type Body = { file: string; slug: string; body: string; excerpt?: string | null };
const dir = join(__dirname, '..', 'scripts', 'editorial');
const bodies: Body[] = [
  ...['posts.json', 'research-ideas-2026-11.json'].flatMap((file) =>
    (JSON.parse(readFileSync(join(dir, file), 'utf8')) as Array<{ slug: string; content: string; excerpt: string | null }>).map((p) => ({ file, slug: p.slug, body: p.content, excerpt: p.excerpt }))),
  ...(JSON.parse(readFileSync(join(dir, 'success-stories.json'), 'utf8')) as Array<{ slug: string; description: string }>).map((s) => ({ file: 'success-stories.json', slug: s.slug, body: s.description })),
];

/** Lines of the hidden part that carry text (headings are shown on purpose, as the "In the full article" list). */
function hiddenTextLines(rest: string) {
  return rest.split('\n').map((line) => line.trim()).filter((line) => line.length >= 20 && !line.startsWith('#'));
}

test('the real article bodies are all here', () => {
  assert.equal(bodies.length, 107);
  for (const { slug, body } of bodies) assert.ok(body && body.length > 200, slug);
});

test('leadIn: every real body gets a non-empty lead that ends at a block boundary, and long bodies keep a hidden part', () => {
  for (const { slug, body } of bodies) {
    const md = body.replace(/\r\n?/g, '\n');
    const { lead, rest } = leadIn(body);
    assert.ok(lead.trim().length > 0, `${slug}: empty lead`);
    assert.ok(md.startsWith(lead), `${slug}: lead is not a prefix`);
    // Block boundary: the lead re-parsed on its own is whole (nothing left over), and lead + blank lines + rest = body.
    assert.equal(leadIn(lead).rest, '', `${slug}: lead ends inside a block`);
    if (rest) assert.equal(md.slice(lead.length).replace(/^(?:[ \t]*\n)+/, ''), rest, `${slug}: lead and rest do not rebuild the body`);
    assert.ok(/^\n|^$/.test(md.slice(lead.length)), `${slug}: lead cut mid-line`);
    // About the first paragraph: never most of the article.
    assert.ok(lead.length <= 1500, `${slug}: lead is ${lead.length} characters`);
    if (md.length > 1000) assert.ok(rest.trim().length > 0, `${slug}: long body with nothing hidden`);
  }
});

test('locked view of every real body: only the lead and section titles, nothing of the hidden text', async () => {
  for (const { slug, body, excerpt } of bodies) {
    const { lead, rest } = leadIn(body);
    let asked = 0;
    const view = await articleView(body, true, async () => { asked++; return false; });
    assert.equal(asked, 1, slug);
    assert.equal(view.mode, 'locked', slug);
    if (view.mode !== 'locked') continue;
    // The locked view has no field that could carry the hidden part.
    assert.deepEqual(Object.keys(view).sort(), ['hiddenHeadings', 'lead', 'mode'], slug);
    assert.equal(view.lead, lead);
    const shown = [view.lead, ...view.hiddenHeadings].join('\n');
    for (const line of hiddenTextLines(rest)) assert.ok(!shown.includes(line), `${slug}: hidden line reaches a signed-out reader: ${line.slice(0, 60)}`);
    // Meta / OpenGraph / JSON-LD descriptions of a gated item come from the excerpt or the lead only.
    const description = summarize(excerpt || teaserSource(body, true));
    assert.equal(teaserSource(body, true), lead);
    for (const line of hiddenTextLines(rest)) assert.ok(!description.includes(line), `${slug}: description leaks`);
  }
});

test('member view rebuilds the whole body; ungated or short bodies are never cut and never ask for the session', async () => {
  for (const { slug, body } of bodies) {
    const view = await articleView(body, true, async () => true);
    assert.equal(view.mode, 'member', slug);
    if (view.mode === 'member') assert.equal(`${view.lead}\n\n${view.rest}`.replace(/\n{3,}/g, '\n\n').trim(), body.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), slug);
  }
  let asked = 0;
  const canRead = async () => { asked++; return false; };
  assert.deepEqual(await articleView(bodies[0].body, false, canRead), { mode: 'open', body: bodies[0].body });
  assert.deepEqual(await articleView('Only one paragraph here.', true, canRead), { mode: 'open', body: 'Only one paragraph here.' });
  assert.deepEqual(await articleView(null, true, canRead), { mode: 'open', body: '' });
  assert.equal(asked, 0);
});

test('leadIn edge cases', () => {
  const long = (word: string) => `${word} ${'x'.repeat(SHORT_PARAGRAPH_CHARS)}.`;
  // Heading first, then the paragraph; the hidden headings are listed.
  let cut = leadIn(`# Title\n\n${long('Opening')}\n\n## Methods\n\nHidden text\n\n### Data *sources*\n\nMore hidden`);
  assert.equal(cut.lead, `# Title\n\n${long('Opening')}`);
  assert.equal(cut.rest, '## Methods\n\nHidden text\n\n### Data *sources*\n\nMore hidden');
  assert.deepEqual(cut.hiddenHeadings, ['Methods', 'Data sources']);
  // Picture first (an image-only paragraph is not text).
  cut = leadIn(`![Cover](/editorial/cover.jpg "Caption")\n\n${long('Opening')}\n\nHidden paragraph`);
  assert.equal(cut.lead, `![Cover](/editorial/cover.jpg "Caption")\n\n${long('Opening')}`);
  assert.equal(cut.rest, 'Hidden paragraph');
  // At most two opening blocks: a third non-paragraph block stops the lead.
  cut = leadIn(`# A\n\n![x](/x.png)\n\n> A quote\n\n${long('Para')}`);
  assert.equal(cut.lead, '# A\n\n![x](/x.png)');
  assert.equal(cut.rest, `> A quote\n\n${long('Para')}`);
  // CRLF bodies are cut the same way and lose the carriage returns.
  cut = leadIn(`${long('One')}\r\n\r\nTwo is hidden\r\n`);
  assert.equal(cut.lead, long('One'));
  assert.equal(cut.rest, 'Two is hidden\n');
  // A short first paragraph takes the next paragraph along, but stops at a heading.
  cut = leadIn('Short opening.\n\nSecond paragraph.\n\nThird is hidden.');
  assert.equal(cut.lead, 'Short opening.\n\nSecond paragraph.');
  assert.equal(cut.rest, 'Third is hidden.');
  cut = leadIn('Short opening.\n\n## Heading\n\nHidden.');
  assert.equal(cut.lead, 'Short opening.');
  assert.deepEqual(cut.hiddenHeadings, ['Heading']);
  // No paragraph at the top: nothing is shown, everything is held back.
  cut = leadIn('- first item\n- second item\n\n## Later\n\ntext');
  assert.equal(cut.lead, '');
  assert.equal(cut.rest, '- first item\n- second item\n\n## Later\n\ntext');
  // Nothing after the lead: nothing to gate.
  assert.deepEqual(leadIn('Just one paragraph.'), { lead: 'Just one paragraph.', rest: '', hiddenHeadings: [] });
  assert.deepEqual(leadIn('Just one.\n\n   \n'), { lead: 'Just one.', rest: '', hiddenHeadings: [] });
  assert.deepEqual(leadIn(''), { lead: '', rest: '', hiddenHeadings: [] });
  assert.deepEqual(leadIn(undefined), { lead: '', rest: '', hiddenHeadings: [] });
  // The indentation of the first hidden line survives (it can be code).
  assert.equal(leadIn(`${long('Para')}\n\n    code line\n`).rest, '    code line\n');
});

test('members-only rules and the category', () => {
  assert.deepEqual([...MEMBERS_ONLY_CATEGORIES], ['Research Ideas']);
  for (const category of MEMBERS_ONLY_CATEGORIES) assert.ok((BLOG_CATEGORIES as readonly string[]).includes(category));
  assert.equal(BLOG_CATEGORIES.indexOf('Research Ideas'), BLOG_CATEGORIES.indexOf('Research & Writing') + 1);
  assert.equal(isMembersOnlyPost({ category: 'Research Ideas' }), true);
  assert.equal(isMembersOnlyPost({ category: 'Research & Writing' }), false);
  assert.equal(isMembersOnlyPost({ category: null }), false);
  assert.equal(isMembersOnlyPost(null), false);
  assert.equal(isMembersOnlyStory({ description: 'A story' }), MEMBERS_ONLY_STORIES);
  assert.equal(isMembersOnlyStory({ description: null }), false);
  assert.equal(isMembersOnlyStory({ description: '  ' }), false);
  assert.equal(dictionaries.en.blog.categories['Research Ideas'], 'Research Ideas');
  assert.equal(dictionaries.ko.blog.categories['Research Ideas'], '논문 아이디어');
  assert.equal(blogCategorySlug('Research Ideas'), 'research-ideas');
  assert.equal(blogCategorySlug('Programs & Faculty'), 'programs-faculty');
  assert.equal(blogCategoryFromSlug('research-ideas', BLOG_CATEGORIES), 'Research Ideas');
  assert.equal(blogCategoryFromSlug('RESEARCH-IDEAS', BLOG_CATEGORIES), 'Research Ideas');
  assert.equal(blogCategoryFromSlug('nope', BLOG_CATEGORIES), null);
  assert.equal(blogCategoryFromSlug(undefined, BLOG_CATEGORIES), null);
});

test('paywall structured data marks the hidden part and never carries the body', () => {
  const base = { path: '/blog/x', headline: 'X', description: 'Lead only', published: '2026-12-01', modified: '2026-12-02' };
  const gated = articleJsonLd({ ...base, membersOnly: true });
  assert.equal(gated.isAccessibleForFree, false);
  assert.deepEqual(gated.hasPart, { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.members-only' });
  assert.equal('articleBody' in gated, false);
  const open = articleJsonLd(base);
  assert.equal('isAccessibleForFree' in open, false);
  assert.equal('hasPart' in open, false);
});

test('sign-up round trip back to the article; reading mode only from the members-only box', () => {
  assert.equal(GATE_ANCHOR, 'continue');
  assert.equal(safeCallbackUrl('/ko/blog/my-post#continue'), '/ko/blog/my-post#continue');
  assert.equal(safeCallbackUrl('/a b'), '/dashboard');
  // The box's links return to #continue; that, and only that, is reading mode and credits the sign-up to the article.
  assert.equal(isGateCallback('/ko/blog/my-post#continue'), true);
  assert.equal(isGateCallback('/success/a-story#continue'), true);
  assert.equal(isGateCallback('/blog/my-post?utm_source=ig#continue'), true);
  // The navbar's "Sign in" on an article returns there without the anchor: an ordinary sign-in.
  assert.equal(isGateCallback('/blog/winter-online-research-program-2026'), false);
  assert.equal(isGateCallback('/success/a-story'), false);
  assert.equal(isGateCallback('/blog/my-post#elsewhere'), false);
  assert.equal(isGateCallback('/blog#continue'), false);
  assert.equal(isGateCallback('/research/program/x#continue'), false);
  assert.equal(isGateCallback('/apply/start?programId=x'), false);
  assert.equal(gateContent('/blog/my-post#continue'), 'blog:my-post');
  assert.equal(gateContent('/ko/success/a-story?x=1#continue'), 'success:a-story');
  assert.equal(gateContent('/ko/success/a-story?x=1'), undefined);
  assert.equal(gateContent('/dashboard'), undefined);
  assert.equal(authHref('/auth/login', '/ko/blog/x#continue'), '/auth/login?callbackUrl=%2Fko%2Fblog%2Fx%23continue');
  assert.equal(authHref('/auth/recovery', '/dashboard'), '/auth/recovery');
  // Switching between log-in, sign-up and recovery keeps the anchor, so reading mode survives the round trip.
  const back = new URLSearchParams(authHref('/auth/register', '/ko/blog/x#continue').split('?')[1]).get('callbackUrl');
  assert.equal(isGateCallback(safeCallbackUrl(back)), true);
});

test('in-app browsers, where Google refuses its sign-in, are recognised', () => {
  for (const ua of [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0.0.0 (iPhone14,5; iOS 17_0; ko_KR)',
    'Mozilla/5.0 (Linux; Android 14; SM-S918N Build/UP1A) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/450.0.0.0;]',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.4.5',
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 NAVER(inapp; search; 2000; 12.0.0)',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.0.0',
  ]) assert.equal(isInAppBrowser(ua), true, ua);
  for (const ua of [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 SamsungBrowser/24.0',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    '',
  ]) assert.equal(isInAppBrowser(ua), false, ua);
  assert.equal(isInAppBrowser(null), false);
});
