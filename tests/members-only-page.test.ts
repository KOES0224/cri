/**
 * The real article pages (src/app/blog/[slug]/page.tsx, src/app/success/[slug]/page.tsx) run on the real bodies in
 * scripts/editorial with data, session and crawler check stubbed. Everything a page hands on for rendering (text
 * children, props of every component including client components, JSON-LD data) and its metadata is collected and
 * searched for the hidden part. Server components render only from these props, so text absent here cannot reach the
 * HTML or the RSC payload.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let locale: 'en' | 'ko' = 'en';
let userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Instagram 300.0.0';
let viewer: { id: string } | null = null;
let crawler = false;
let crawlerChecks = 0;
require.cache[require.resolve('next/headers')] = { exports: {
  headers: async () => new Headers({ 'x-cri-locale': locale, 'user-agent': userAgent }),
  cookies: async () => ({ get: () => undefined }),
} } as any;
require.cache[require.resolve('next/cache')] = { exports: { unstable_cache: (fn: any) => fn, revalidateTag: () => {}, revalidatePath: () => {} } } as any;

const editorial = (file: string) => JSON.parse(readFileSync(join(__dirname, '..', 'scripts', 'editorial', file), 'utf8'));
const when = new Date('2026-11-16T00:00:00Z');
// The 15 research-idea posts as they will be once moved into the members-only category.
const posts = (editorial('research-ideas-2026-11.json') as any[]).map((p, i) => ({ id: `idea-${i}`, eventDate: null, createdAt: when, updatedAt: when, ...p, category: 'Research Ideas', publishedAt: new Date(p.publishedAt) }));
const stories = (editorial('success-stories.json') as any[]).map((s, i) => ({ id: `story-${i}`, slug: s.slug, name: s.name, university: s.university, major: s.major, projectTitle: s.projectTitle, description: s.description, imageUrl: s.imageUrl, externalLink: s.externalLink, createdAt: when, updatedAt: when }));
require.cache[require.resolve('../src/lib/public-data')] = { exports: {
  getPost: async (slug: string) => posts.find((p) => p.slug === slug) ?? null,
  getPublishedPostCards: async () => posts.map(({ content, ...card }) => card),
  getSuccessStory: async (slug: string) => stories.find((s) => s.slug === slug) ?? null,
  getSuccessStoryCards: async () => stories.map(({ description, externalLink, ...card }) => card),
} } as any;
require.cache[require.resolve('../src/lib/viewer')] = { exports: { getViewer: async () => viewer } } as any;
require.cache[require.resolve('../src/lib/googlebot')] = { exports: { isVerifiedGoogleCrawler: async () => { crawlerChecks++; return crawler; } } } as any;

const { isValidElement } = require('react');
const blogPage = require('../src/app/blog/[slug]/page');
const storyPage = require('../src/app/success/[slug]/page');
const MarkdownRenderer = require('../src/components/MarkdownRenderer').default;
const MembersOnlyGate = require('../src/components/MembersOnlyGate').default;
const { GateGoogleButton, GateTracker } = require('../src/components/MembersOnlyGateClient');
const { leadIn } = require('../src/lib/lead-in');

type Found = { strings: string[]; elements: Array<{ type: unknown; props: any }> };
/** Every string reachable from a React element tree (children and props of every element) or a plain object. */
function walk(node: unknown, found: Found = { strings: [], elements: [] }, seen = new Set<unknown>()): Found {
  if (node === null || node === undefined || typeof node === 'boolean' || typeof node === 'function' || typeof node === 'symbol') return found;
  if (typeof node === 'string' || typeof node === 'number') { found.strings.push(String(node)); return found; }
  if (node instanceof Date) { found.strings.push(node.toISOString()); return found; }
  if (seen.has(node)) return found;
  seen.add(node);
  if (Array.isArray(node)) { for (const item of node) walk(item, found, seen); return found; }
  if (isValidElement(node)) { const el = node as any; found.elements.push({ type: el.type, props: el.props }); walk(el.props, found, seen); return found; }
  if (typeof node === 'object') for (const value of Object.values(node as object)) walk(value, found, seen);
  return found;
}

const hiddenLines = (body: string) => leadIn(body).rest.split('\n').map((l: string) => l.trim()).filter((l: string) => l.length >= 20 && !l.startsWith('#'));
function assertNoneOf(lines: string[], strings: string[], label: string) {
  const all = strings.join('\n');
  for (const line of lines) assert.ok(!all.includes(line), `${label}: hidden text reaches the page: ${line.slice(0, 70)}`);
}
const ofType = (found: Found, type: unknown) => found.elements.filter((e) => e.type === type);
const params = (slug: string) => ({ params: Promise.resolve({ slug }) });

test('both article pages are rendered per request (never one cached copy for everyone)', () => {
  for (const page of [blogPage, storyPage]) {
    assert.equal(page.dynamic, 'force-dynamic');
    assert.equal(page.revalidate, undefined);
    assert.equal(page.generateStaticParams, undefined);
  }
});

test('signed out: a members-only post gives the page only its lead-in, a sign-up box and paywall markup', async () => {
  viewer = null; crawler = false; locale = 'en';
  for (const post of posts) {
    crawlerChecks = 0;
    const tree = walk(await blogPage.default(params(post.slug)));
    const meta = walk(await blogPage.generateMetadata(params(post.slug)));
    const lines = hiddenLines(post.content);
    assert.ok(lines.length > 5, post.slug);
    assertNoneOf(lines, tree.strings, post.slug);
    assertNoneOf(lines, meta.strings, `${post.slug} metadata`);
    assert.deepEqual(ofType(tree, MarkdownRenderer).map((e) => e.props.content), [leadIn(post.content).lead]);
    assert.equal(crawlerChecks, 1, 'the crawler check runs only for signed-out readers of gated text');
    const [gate] = ofType(tree, MembersOnlyGate);
    assert.deepEqual(Object.keys(gate.props).sort(), ['headings', 'kind', 'locale', 'minutes', 'returnTo', 'slug']);
    assert.equal(gate.props.returnTo, `/blog/${post.slug}#continue`);
    assert.ok(!tree.elements.some((e) => e.props?.className?.includes?.('members-only')), 'no hidden block');
    const jsonLd = tree.elements.find((e) => e.props?.data)!.props.data[0];
    assert.equal(jsonLd.isAccessibleForFree, false);
    assert.equal(jsonLd.hasPart.cssSelector, '.members-only');
    // The box itself (rendered too): its client parts get a label and a return path, nothing else.
    const box = walk(await MembersOnlyGate(gate.props));
    assertNoneOf(lines, box.strings, `${post.slug} box`);
    assert.deepEqual(ofType(box, GateTracker).map((e) => e.props), [{ content: `blog:${post.slug}` }]);
    assert.equal(ofType(box, GateGoogleButton).length, 0, 'no Google button inside the Instagram browser');
    // The lead-in is what everyone may read: nothing in the box is laid over it (no fade, no absolute overlay).
    const classes = box.elements.map((e) => String(e.props?.className ?? ''));
    assert.ok(!classes.some((c) => /(^|\s)(absolute|-top-\S+|-mt-\S+)(\s|$)/.test(c)), `${post.slug}: something in the box covers the lead-in`);
  }
});

test('the sign-up box: Google outside in-app browsers, Korean return path on /ko pages', async () => {
  viewer = null; crawler = false; locale = 'ko';
  userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const post = posts[0];
  const [gate] = ofType(walk(await blogPage.default(params(post.slug))), MembersOnlyGate);
  assert.equal(gate.props.returnTo, `/ko/blog/${post.slug}#continue`);
  const box = walk(await MembersOnlyGate(gate.props));
  assert.deepEqual(ofType(box, GateGoogleButton).map((e) => e.props.callbackUrl), [`/onboarding?callbackUrl=${encodeURIComponent(`/ko/blog/${post.slug}#continue`)}`]);
  const hrefs = box.elements.map((e) => e.props?.href).filter(Boolean);
  assert.ok(hrefs.includes(`/auth/register?callbackUrl=${encodeURIComponent(`/ko/blog/${post.slug}#continue`)}`));
  assert.ok(hrefs.includes(`/auth/login?callbackUrl=${encodeURIComponent(`/ko/blog/${post.slug}#continue`)}`));
  assert.ok(box.strings.includes('무료 회원가입하고 이어서 읽기'));
  locale = 'en';
});

test('members and verified Google crawlers get the whole post, the hidden part inside .members-only', async () => {
  for (const [who, setup] of [['member', () => { viewer = { id: 'user-1' }; crawler = false; }], ['crawler', () => { viewer = null; crawler = true; }]] as const) {
    setup();
    const post = posts[1];
    const tree = walk(await blogPage.default(params(post.slug)));
    const { lead, rest } = leadIn(post.content);
    assert.deepEqual(ofType(tree, MarkdownRenderer).map((e) => e.props.content), [lead, rest], who);
    const block = tree.elements.find((e) => e.props?.id === 'continue')!;
    assert.ok(block.props.className.split(' ').includes('members-only'), who);
    assert.equal(ofType(tree, MembersOnlyGate).length, 0, who);
  }
  viewer = null; crawler = false;
});

test('signed out: student stories show the lead-in only and no link to the full Korean original', async () => {
  viewer = null; crawler = false;
  for (const story of stories) {
    const tree = walk(await storyPage.default(params(story.slug)));
    const meta = walk(await storyPage.generateMetadata(params(story.slug)));
    assertNoneOf(hiddenLines(story.description), tree.strings, story.slug);
    assertNoneOf(hiddenLines(story.description), meta.strings, `${story.slug} metadata`);
    assert.ok(!tree.strings.some((s) => s.includes('blog.naver.com')), `${story.slug}: Naver original linked while locked`);
    assert.deepEqual(ofType(tree, MarkdownRenderer).map((e) => e.props.content), [leadIn(story.description).lead]);
    assert.equal(ofType(tree, MembersOnlyGate).length, 1);
  }
  viewer = { id: 'user-1' };
  const linked = stories.find((s) => s.externalLink?.includes('blog.naver.com'))!;
  const tree = walk(await storyPage.default(params(linked.slug)));
  assert.ok(tree.strings.some((s) => s.includes('blog.naver.com')), 'members get the Naver original');
  assert.equal(tree.elements.find((e) => e.props?.data)!.props.data[0].isBasedOn, linked.externalLink);
  viewer = null;
});
