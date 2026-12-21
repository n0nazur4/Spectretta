'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { useHarnessPortrait } = require('../src/shared/portrait-gate');
const { createPortraitSessions, SAMPLE_MS, SETTLE_MS } = require('../src/main/portrait-sessions');

test('the threshold counts distinct, concrete models in one harness', () => {
  assert.equal(useHarnessPortrait(['a', 'b', 'c']), true);
  assert.equal(useHarnessPortrait(['A [thinking=high]', ' a ', 'B', 'auto', 'default', 'fast-model', 'gfmodel']), false);
  assert.equal(useHarnessPortrait(null), false);
});

test('one harness crosses independently and a brief drop or failure does not change its portrait', () => {
  const sessions = createPortraitSessions();
  let cursor = ['a', 'b', 'c'];
  const select = (harness, t) => sessions.choose(harness, 'local', () => {
    if (harness !== 'cursor') return ['d'];
    if (!cursor) throw new Error('temporary read failure');
    return cursor;
  }, 'model', harness, t);
  assert.equal(select('cursor', 0), 'model');
  assert.equal(select('zcode', 0), 'model');
  assert.equal(select('cursor', SAMPLE_MS), 'model');
  assert.equal(select('cursor', SETTLE_MS), 'cursor');
  assert.equal(select('zcode', SETTLE_MS), 'model');
  cursor = null;
  assert.equal(select('cursor', SETTLE_MS + SAMPLE_MS), 'cursor');
  cursor = ['a', 'b', 'c'];
  assert.equal(select('cursor', SETTLE_MS * 2), 'cursor');
  cursor = ['a', 'b'];
  const drop = SETTLE_MS * 2 + SAMPLE_MS;
  assert.equal(select('cursor', drop), 'cursor');
  assert.equal(select('cursor', drop + SAMPLE_MS), 'cursor');
  assert.equal(select('cursor', drop + SETTLE_MS), 'model');
});

test('a harness without a portrait holds its available model image and resets on source change', () => {
  const sessions = createPortraitSessions();
  const choose = (t, model, scope = 'local') => sessions.choose('cursor', scope, () => ['a', 'b', 'c'], model, null, t);
  assert.equal(choose(0, 'gemini'), 'gemini');
  assert.equal(choose(SAMPLE_MS, 'grok'), 'grok');
  assert.equal(choose(SETTLE_MS, 'claude'), 'grok');
  assert.equal(choose(SETTLE_MS + 1000, null), 'grok');
  assert.equal(choose(SETTLE_MS + 2000, null, 'other'), null);
});
