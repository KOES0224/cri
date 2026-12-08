import { promises as dnsPromises } from "node:dns";
import { isIP } from "node:net";
import { headers } from "next/headers";

/**
 * Is this request from Google's own crawler? Then a members-only article is served as a member sees it, with the
 * hidden part marked by paywall structured data (Google's guidance for registration walls; not cloaking). Verified the
 * way Google documents it (https://developers.google.com/search/docs/crawling-indexing/verifying-googlebot): the user
 * agent names Googlebot AND the client IP reverse-resolves to *.googlebot.com AND that host resolves forward to the same
 * IP. The user agent alone never passes. Other crawlers (Bing, Naver, AI scrapers) get the lead-in like any signed-out
 * visitor.
 *
 * Only Googlebot, the crawler that indexes. Google-InspectionTool is left out although it crawls from the same
 * addresses: it runs the public Rich Results Test, where anyone can test any page and read the HTML it fetched. Hosts
 * under google.com are left out too: Google uses them for special-case crawlers and for fetchers that act for any user
 * (google-proxy-*). So Search Console's live test and the Rich Results Test show the sign-up box; "View crawled page"
 * in URL Inspection shows what Googlebot indexed.
 */
export const GOOGLE_CRAWLER_UA = /Googlebot/i;
const GOOGLE_HOSTS = [".googlebot.com"];
const VERDICT_MS = 6 * 3600_000;
/** A lookup that timed out or failed is retried sooner; it proved nothing either way. */
const ERROR_MS = 10 * 60_000;
const TIMEOUT_MS = 2000;
const MAX_ENTRIES = 5000;

export type CrawlerResolver = {
  reverse(ip: string): Promise<string[]>;
  lookup(hostname: string, options: { all: true }): Promise<Array<{ address: string; family: number }>>;
};

type Entry = { ok: boolean; until: number };
const verdicts = new Map<string, Entry>();

/** First client address as Vercel reports it (x-real-ip, else the first x-forwarded-for entry). */
export function clientIp(h: { get(name: string): string | null }): string | null {
  const candidates = [h.get("x-real-ip"), h.get("x-forwarded-for")?.split(",")[0]];
  for (const raw of candidates) {
    const ip = normalizeIp(raw ?? "");
    if (ip && isIP(ip)) return ip;
  }
  return null;
}

function normalizeIp(ip: string): string {
  const value = ip.trim().toLowerCase();
  return value.startsWith("::ffff:") && isIP(value.slice(7)) === 4 ? value.slice(7) : value;
}

async function lookupProvesGoogle(ip: string, resolver: CrawlerResolver): Promise<boolean> {
  const hosts = await resolver.reverse(ip);
  for (const raw of hosts) {
    const host = raw.toLowerCase().replace(/\.$/, "");
    if (!GOOGLE_HOSTS.some((suffix) => host.endsWith(suffix))) continue;
    const addresses = await resolver.lookup(host, { all: true });
    if (addresses.some((a) => normalizeIp(a.address) === ip)) return true;
  }
  return false;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The verdict for one request. Results are cached per IP for 6 hours (both answers), failed or slow lookups for
 * 10 minutes, so a crawl costs at most one DNS round trip per address.
 */
export async function verifyGoogleCrawler(
  request: { userAgent: string | null | undefined; ip: string | null | undefined },
  options: { resolver?: CrawlerResolver; now?: number; timeoutMs?: number } = {},
): Promise<boolean> {
  if (!request.userAgent || !GOOGLE_CRAWLER_UA.test(request.userAgent)) return false;
  const ip = normalizeIp(request.ip ?? "");
  if (!ip || !isIP(ip)) return false;
  const now = options.now ?? Date.now();
  const known = verdicts.get(ip);
  if (known && known.until > now) return known.ok;
  let entry: Entry;
  try {
    const ok = await withTimeout(lookupProvesGoogle(ip, options.resolver ?? dnsPromises), options.timeoutMs ?? TIMEOUT_MS);
    entry = { ok, until: now + VERDICT_MS };
  } catch {
    entry = { ok: false, until: now + ERROR_MS };
  }
  if (verdicts.size >= MAX_ENTRIES) verdicts.delete(verdicts.keys().next().value as string);
  verdicts.delete(ip);
  verdicts.set(ip, entry);
  return entry.ok;
}

/** For the current request (server components): reads the user agent and client IP from the request headers. */
export async function isVerifiedGoogleCrawler(): Promise<boolean> {
  try {
    const h = await headers();
    return await verifyGoogleCrawler({ userAgent: h.get("user-agent"), ip: clientIp(h) });
  } catch {
    return false;
  }
}

/** Tests only: forget cached verdicts. */
export function resetGoogleCrawlerCache() {
  verdicts.clear();
}
