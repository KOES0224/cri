/** Verified Google crawler detection (src/lib/googlebot.ts) with DNS stubbed: no network is used. */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { GOOGLE_CRAWLER_UA, clientIp, resetGoogleCrawlerCache, verifyGoogleCrawler, type CrawlerResolver } from '../src/lib/googlebot';

const GOOGLEBOT = 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const INSPECTION = 'Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)';
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** A fake DNS: reverse maps IP → host names, forward maps host → addresses. Counts every lookup. */
function fakeDns(reverse: Record<string, string[]>, forward: Record<string, string[]>) {
  const calls = { reverse: 0, lookup: 0 };
  const resolver: CrawlerResolver = {
    async reverse(ip) {
      calls.reverse++;
      if (!(ip in reverse)) throw Object.assign(new Error(`getHostByAddr ENOTFOUND ${ip}`), { code: 'ENOTFOUND' });
      return reverse[ip];
    },
    async lookup(host) {
      calls.lookup++;
      return (forward[host] ?? []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
  };
  return { calls, resolver };
}

beforeEach(() => resetGoogleCrawlerCache());

test('the user agent alone never passes', async () => {
  const { calls, resolver } = fakeDns({ '203.0.113.9': ['host.example.net'] }, { 'host.example.net': ['203.0.113.9'] });
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '203.0.113.9' }, { resolver }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: null }, { resolver }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: 'not-an-ip' }, { resolver }), false);
  // Unknown reverse record (a spoofed user agent from a random address).
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '198.51.100.20' }, { resolver }), false);
  assert.equal(calls.reverse, 2);
});

test('other user agents are not looked up at all, even from a Google address', async () => {
  const { calls, resolver } = fakeDns({ '66.249.66.1': ['crawl-66-249-66-1.googlebot.com'] }, { 'crawl-66-249-66-1.googlebot.com': ['66.249.66.1'] });
  for (const userAgent of [BROWSER, INSPECTION, 'Mozilla/5.0 (compatible; bingbot/2.0)', 'Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)', 'GPTBot/1.1', 'Mozilla/5.0 (compatible; GoogleOther)', '', null]) {
    assert.equal(await verifyGoogleCrawler({ userAgent, ip: '66.249.66.1' }, { resolver }), false);
  }
  assert.equal(calls.reverse, 0);
});

test('the Rich Results Test (Google-InspectionTool) sees the sign-up box, even from a verified Googlebot address', async () => {
  // Anyone can run the Rich Results Test on any page and read the HTML it fetched, so it must not unlock the text.
  const { resolver } = fakeDns({ '66.249.66.20': ['crawl-66-249-66-20.googlebot.com'] }, { 'crawl-66-249-66-20.googlebot.com': ['66.249.66.20'] });
  assert.equal(GOOGLE_CRAWLER_UA.test(INSPECTION), false);
  assert.equal(GOOGLE_CRAWLER_UA.test('Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Google-InspectionTool/1.0;)'), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: INSPECTION, ip: '66.249.66.20' }, { resolver }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.66.20' }, { resolver }), true);
});

test('reverse and forward lookups must agree on a googlebot.com host', async () => {
  const { resolver } = fakeDns(
    {
      '66.249.66.1': ['crawl-66-249-66-1.googlebot.com.'],
      '35.247.243.240': ['geo-crawl-35-247-243-240.geo.googlebot.com'],
      '66.249.91.2': ['rate-limited-proxy-66-249-91-2.google.com'],
      '66.249.81.3': ['google-proxy-66-249-81-3.google.com'],
      '66.249.66.3': ['crawl-66-249-66-3.googlebot.com'],
      '203.0.113.4': ['crawl.googlebot.com.attacker.example'],
      '203.0.113.5': ['evilgooglebot.com'],
      '2001:4860:4801:10::1': ['crawl-2001-4860-4801-10--1.googlebot.com'],
    },
    {
      'crawl-66-249-66-1.googlebot.com': ['66.249.66.1'],
      'geo-crawl-35-247-243-240.geo.googlebot.com': ['35.247.243.240'],
      'rate-limited-proxy-66-249-91-2.google.com': ['66.249.91.2'],
      'google-proxy-66-249-81-3.google.com': ['66.249.81.3'],
      // Forward record points elsewhere: a forged PTR record.
      'crawl-66-249-66-3.googlebot.com': ['66.249.66.99'],
      'crawl.googlebot.com.attacker.example': ['203.0.113.4'],
      'evilgooglebot.com': ['203.0.113.5'],
      'crawl-2001-4860-4801-10--1.googlebot.com': ['2001:4860:4801:10::1'],
    },
  );
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.66.1' }, { resolver }), true);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '35.247.243.240' }, { resolver }), true);
  // google.com hosts: special-case crawlers and fetchers that act for any user (a spoofed user agent through a Google proxy).
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.91.2' }, { resolver }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.81.3' }, { resolver }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.66.3' }, { resolver }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '203.0.113.4' }, { resolver }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '203.0.113.5' }, { resolver }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '2001:4860:4801:10::1' }, { resolver }), true);
  // An IPv4-mapped IPv6 address is the same client.
  resetGoogleCrawlerCache();
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '::ffff:66.249.66.1' }, { resolver }), true);
});

test('verdicts are cached per IP for 6 hours, both answers; failed lookups only for 10 minutes', async () => {
  const now = Date.parse('2026-12-07T00:00:00Z');
  const { calls, resolver } = fakeDns({ '66.249.66.7': ['crawl-66-249-66-7.googlebot.com'], '203.0.113.8': ['host.example.net'] }, { 'crawl-66-249-66-7.googlebot.com': ['66.249.66.7'] });
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.66.7' }, { resolver, now }), true);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.66.7' }, { resolver, now: now + 5 * 3600_000 }), true);
  assert.equal(calls.reverse, 1);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.66.7' }, { resolver, now: now + 6 * 3600_000 + 1 }), true);
  assert.equal(calls.reverse, 2);

  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '203.0.113.8' }, { resolver, now }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '203.0.113.8' }, { resolver, now: now + 3600_000 }), false);
  assert.equal(calls.reverse, 3);

  // A lookup that fails (here: no reverse record at all throws) is retried after 10 minutes.
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '198.51.100.30' }, { resolver, now }), false);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '198.51.100.30' }, { resolver, now: now + 5 * 60_000 }), false);
  assert.equal(calls.reverse, 4);
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '198.51.100.30' }, { resolver, now: now + 11 * 60_000 }), false);
  assert.equal(calls.reverse, 5);
});

test('a slow DNS answer times out as "not verified"', async () => {
  const resolver: CrawlerResolver = { reverse: () => new Promise(() => {}), lookup: async () => [] };
  const started = Date.now();
  assert.equal(await verifyGoogleCrawler({ userAgent: GOOGLEBOT, ip: '66.249.66.50' }, { resolver, timeoutMs: 50 }), false);
  assert.ok(Date.now() - started < 1000);
});

test('client IP comes from x-real-ip, else the first x-forwarded-for entry', () => {
  assert.equal(clientIp(new Headers({ 'x-real-ip': '66.249.66.1', 'x-forwarded-for': '203.0.113.1, 10.0.0.1' })), '66.249.66.1');
  assert.equal(clientIp(new Headers({ 'x-forwarded-for': ' 203.0.113.1 , 10.0.0.1' })), '203.0.113.1');
  assert.equal(clientIp(new Headers({ 'x-real-ip': 'garbage', 'x-forwarded-for': '2001:db8::1' })), '2001:db8::1');
  assert.equal(clientIp(new Headers({ 'x-real-ip': '::ffff:192.0.2.1' })), '192.0.2.1');
  assert.equal(clientIp(new Headers()), null);
});
