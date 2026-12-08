/** Only relative same-site routes can be used after authentication. */
export function safeCallbackUrl(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020]/.test(value)) return '/dashboard';
  try {
    const url = new URL(value, 'https://criglobal.org');
    if (url.origin !== 'https://criglobal.org') return '/dashboard';
    return url.pathname + url.search + url.hash;
  } catch { return '/dashboard'; }
}

/**
 * The anchor where the hidden part of a members-only article starts. The sign-up box's links return to
 * `<article>#continue`, and only those links switch the auth pages to reading mode (see isGateCallback).
 */
export const GATE_ANCHOR = 'continue';

const GATE_RETURN = new RegExp(`^/(?:ko/)?(blog|success)/([^/?#]+)/?(?:\\?[^#]*)?#${GATE_ANCHOR}$`);

/**
 * True when sign-in or sign-up was opened from the members-only sign-up box (it returns to the article's #continue).
 * An ordinary sign-in from any page, the navbar's included, is not reading mode, even on an article.
 */
export function isGateCallback(callbackUrl: string): boolean {
  return GATE_RETURN.test(callbackUrl);
}

/**
 * The analytics `content` value for a sign-up that started in the members-only box ("blog:<slug>" / "success:<slug>"),
 * so sign-ups can be credited to it. Undefined for any other sign-up.
 */
export function gateContent(callbackUrl: string): string | undefined {
  const match = GATE_RETURN.exec(callbackUrl);
  if (!match) return undefined;
  let slug = match[2];
  try { slug = decodeURIComponent(slug); } catch {}
  return `${match[1]}:${slug.slice(0, 100)}`;
}

/** /auth/login (or another auth page) that comes back to `callbackUrl`; the plain path when that is the default. */
export function authHref(page: '/auth/login' | '/auth/register' | '/auth/recovery', callbackUrl: string): string {
  return callbackUrl && callbackUrl !== '/dashboard' ? `${page}?callbackUrl=${encodeURIComponent(callbackUrl)}` : page;
}

/** In-app browsers (Instagram, Facebook, KakaoTalk, Naver, LINE): Google refuses its sign-in inside them (403 disallowed_useragent). */
const IN_APP_BROWSER = /Instagram|FBAN|FBAV|KAKAOTALK|NAVER\(inapp|Line\//i;

export function isInAppBrowser(userAgent: string | null | undefined): boolean {
  return IN_APP_BROWSER.test(userAgent ?? '');
}
