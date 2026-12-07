/** Only relative same-site routes can be used after authentication. */
export function safeCallbackUrl(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000- ]/.test(value)) return '/dashboard';
  try {
    const url = new URL(value, 'https://criglobal.org');
    if (url.origin !== 'https://criglobal.org') return '/dashboard';
    return url.pathname + url.search + url.hash;
  } catch { return '/dashboard'; }
}

const ARTICLE = /^\/(?:ko\/)?(blog|success)\/([^/?#]+)/;

/** True when sign-in or sign-up returns to a blog post or student story (the members-only sign-up box sends people here). */
export function isArticleCallback(callbackUrl: string): boolean {
  return ARTICLE.test(callbackUrl);
}

/**
 * The analytics `content` value for a sign-up that started at an article ("blog:<slug>" / "success:<slug>"), so
 * sign-ups can be credited to the members-only box. Undefined for any other destination.
 */
export function articleContent(callbackUrl: string): string | undefined {
  const match = ARTICLE.exec(callbackUrl);
  if (!match) return undefined;
  let slug = match[2];
  try { slug = decodeURIComponent(slug); } catch {}
  return `${match[1]}:${slug.slice(0, 100)}`;
}

/** /auth/login (or another auth page) that comes back to `callbackUrl`; the plain path when that is the default. */
export function authHref(page: '/auth/login' | '/auth/register' | '/auth/recovery', callbackUrl: string): string {
  return callbackUrl && callbackUrl !== '/dashboard' ? `${page}?callbackUrl=${encodeURIComponent(callbackUrl)}` : page;
}
