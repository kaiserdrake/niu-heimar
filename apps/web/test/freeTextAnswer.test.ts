import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeFreeTextAnswer } from '../src/lib/freeTextAnswer.js';

test('free-text answers are trimmed to one line and empty ones are refused', () => {
  assert.equal(normalizeFreeTextAnswer('  use B\nthen C\r\n'), 'use B then C');
  assert.equal(normalizeFreeTextAnswer(' \n '), null);
  assert.equal(normalizeFreeTextAnswer('x'.repeat(5000))?.length, 4000);
});
