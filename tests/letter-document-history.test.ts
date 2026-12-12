import test from 'node:test';
import assert from 'node:assert/strict';
import { LETTER_TAB_KEY, letterDocument } from '../src/lib/letter-privacy';

/**
 * letterDocument reads the real browser: this file stands in for ONE page load (the function keeps its answer for the
 * life of the page, so each kind of page load has its own test file). The rule itself is tested in
 * tests/acceptance-page.test.ts.
 */
test('a tab brought back without its mark, with the letter in its history: tags off', () => {
  const kept = new Map<string, string>();
  const globals = globalThis as unknown as { window?: unknown; document?: unknown };
  globals.window = { location: { pathname: '/dashboard/applications', search: '' }, sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } }, navigation: { entries: () => [{ url: 'https://criglobal.org/acceptance/app1' }, { url: 'https://criglobal.org/dashboard/applications' }] } };
  globals.document = { referrer: '' };
  try {
    assert.equal(letterDocument('/dashboard/applications'), true);
    assert.equal(kept.get(LETTER_TAB_KEY), '1', 'the mark is written again');
  } finally { delete globals.window; delete globals.document; }
});
