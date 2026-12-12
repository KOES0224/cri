import test from 'node:test';
import assert from 'node:assert/strict';
import { LETTER_TAB_KEY, letterDocument } from '../src/lib/letter-privacy';

/**
 * letterDocument reads the real browser: this file stands in for ONE page load (the function keeps its answer for the
 * life of the page, so each kind of page load has its own test file). The rule itself is tested in
 * tests/acceptance-page.test.ts.
 */
test('a page opened straight from the letter (its referrer names it): tags off', () => {
  const kept = new Map<string, string>();
  const globals = globalThis as unknown as { window?: unknown; document?: unknown };
  globals.window = { location: { pathname: '/ko', search: '' }, sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } } };
  globals.document = { referrer: 'https://criglobal.org/acceptance/app1' };
  try {
    assert.equal(letterDocument('/ko'), true);
    assert.equal(kept.get(LETTER_TAB_KEY), '1');
  } finally { delete globals.window; delete globals.document; }
});
