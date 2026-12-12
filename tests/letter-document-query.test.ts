import test from 'node:test';
import assert from 'node:assert/strict';
import { LETTER_TAB_KEY, letterDocument } from '../src/lib/letter-privacy';

/**
 * letterDocument reads the real browser: this file stands in for ONE page load (the function keeps its answer for the
 * life of the page, so each kind of page load has its own test file). The rule itself is tested in
 * tests/acceptance-page.test.ts.
 */
test('a sign-in page that carries the address of the letter in its query: tags off, and the tab is marked', () => {
  const kept = new Map<string, string>();
  const globals = globalThis as unknown as { window?: unknown; document?: unknown };
  globals.window = { location: { pathname: '/auth/login', search: '?callbackUrl=%2Facceptance%2Fapp1' }, sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } } };
  globals.document = { referrer: '' };
  try {
    assert.equal(letterDocument('/auth/login'), true);
    assert.equal(kept.get(LETTER_TAB_KEY), '1');
    // It stays off when the address changes inside the page.
    (globals.window as { location: { pathname: string; search: string } }).location = { pathname: '/ko', search: '' };
    assert.equal(letterDocument('/ko'), true);
  } finally { delete globals.window; delete globals.document; }
});
