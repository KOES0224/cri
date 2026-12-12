import test from 'node:test';
import assert from 'node:assert/strict';
import { letterDocument } from '../src/lib/letter-privacy';

/**
 * letterDocument reads the real browser: this file stands in for ONE page load (the function keeps its answer for the
 * life of the page, so each kind of page load has its own test file). The rule itself is tested in
 * tests/acceptance-page.test.ts.
 */
test('an ordinary visitor: tags are allowed and nothing is stored', () => {
  const kept = new Map<string, string>();
  const globals = globalThis as unknown as { window?: unknown; document?: unknown };
  globals.window = { location: { pathname: '/ko/research', search: '?utm_source=instagram' }, sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } }, navigation: { entries: () => [{ url: 'https://criglobal.org/ko' }, { url: 'https://criglobal.org/ko/research?utm_source=instagram' }] } };
  globals.document = { referrer: 'https://www.instagram.com/' };
  try {
    assert.equal(letterDocument('/ko/research'), false);
    assert.equal(kept.size, 0);
  } finally { delete globals.window; delete globals.document; }
});
