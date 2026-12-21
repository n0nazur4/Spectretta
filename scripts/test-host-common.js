'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const {
  oneLine, asObject, readSlice, qoderHumanUser,
  openReadonlyDb, withReadonlyDb, harnessBase, observedFields,
} = require('../src/main/host-common');
const { createScanPool } = require('../src/main/scan-pool');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-host-common-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('oneLine collapses whitespace and truncates by code point', () => {
  assert.equal(oneLine('  a\t b\n c  ', 20), 'a b c');
  assert.equal(oneLine(null, 5), '');
  assert.equal(oneLine('', 5), '');
  assert.equal(oneLine('abcdef', 4), 'abc…');
  assert.equal(oneLine('abc', 3), 'abc');
  // 代理对按 1 个字算，不会被截成半个字符。
  assert.equal(oneLine('😀😀😀', 2), '😀…');
  assert.equal(oneLine('中文标题', 3), '中文…');
});

test('asObject only accepts plain objects', () => {
  const value = { a: 1 };
  assert.equal(asObject(value), value);
  assert.equal(asObject([]), null);
  assert.equal(asObject(null), null);
  assert.equal(asObject(undefined), null);
  assert.equal(asObject('text'), null);
  assert.equal(asObject(3), null);
});

test('readSlice bounds reads and never throws on bad input', t => {
  const dir = tempDir(t);
  const file = path.join(dir, 'sample.txt');
  fs.writeFileSync(file, '0123456789');
  assert.equal(readSlice(file, 2, 4), '2345');
  assert.equal(readSlice(file, -5, 3), '012');
  assert.equal(readSlice(file, 100, 3), '');
  assert.equal(readSlice(file, 0, 0), '');
  assert.equal(readSlice(file, 0, -1), '');
  assert.equal(readSlice(path.join(dir, 'missing.txt'), 0, 4), '');
});

test('qoderHumanUser keeps real user text and rejects tool results', () => {
  assert.equal(qoderHumanUser({ type: 'assistant', message: { content: 'hi' } }), false);
  assert.equal(qoderHumanUser({ type: 'user', isSidechain: true, message: { content: 'hi' } }), false);
  assert.equal(qoderHumanUser({ type: 'user', toolUseResult: {}, message: { content: 'hi' } }), false);
  assert.equal(qoderHumanUser({ type: 'user', message: { content: '   ' } }), false);
  assert.equal(qoderHumanUser({ type: 'user', message: { content: 'hello' } }), true);
  assert.equal(qoderHumanUser({ type: 'user', message: {} }), true);
  assert.equal(qoderHumanUser({ type: 'user', message: { content: [] } }), true);
  assert.equal(qoderHumanUser({
    type: 'user',
    message: { content: [{ type: 'tool_result', content: 'x' }, { type: 'text', text: 'question' }] },
  }), true);
  assert.equal(qoderHumanUser({
    type: 'user',
    message: { content: [{ type: 'tool_result', content: 'x' }] },
  }), false);
});

test('withReadonlyDb opens sqlite read-only and degrades to fallback', t => {
  const dir = tempDir(t);
  const dbPath = path.join(dir, 'fixture.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('create table items(name text); insert into items values (\'alpha\');');
  } finally { db.close(); }

  assert.equal(withReadonlyDb(dbPath, (q) => q.prepare('select name from items').get().name), 'alpha');
  assert.equal(withReadonlyDb(dbPath, () => 'value'), 'value');
  assert.equal(withReadonlyDb(path.join(dir, 'missing.sqlite'), () => 'never', { fallback: 'missing' }), 'missing');
  assert.equal(withReadonlyDb('', () => 'never', { fallback: 'empty' }), 'empty');
  assert.equal(withReadonlyDb(dbPath, () => { throw new Error('boom'); }, { fallback: 'failed' }), 'failed');
  const broken = path.join(dir, 'broken.sqlite');
  fs.writeFileSync(broken, 'not a database');
  assert.equal(withReadonlyDb(broken, (q) => q.prepare('select * from items').get(), { fallback: 'broken' }), 'broken');
  assert.throws(() => openReadonlyDb(path.join(dir, 'missing.sqlite')));
});

test('harnessBase keeps identity fields and observedFields fills unknown defaults', () => {
  assert.deepEqual(harnessBase({ host: 'cursor', label: 'Cursor', model: 'cursor-auto' }), {
    host: 'cursor', label: 'Cursor', model: 'cursor-auto',
    harness: 'cursor', harnessLabel: 'Cursor', harnessModel: 'cursor-auto',
  });
  assert.deepEqual(harnessBase({ host: 'dsh', harnessLabel: 'DSH', harnessModel: 'm1' }), {
    host: 'dsh', harness: 'dsh', harnessLabel: 'DSH', harnessModel: 'm1',
  });
  assert.deepEqual(observedFields(), {
    observedModel: '', observedModelLabel: '未知', observedModelSource: '',
    observedCharacter: '', observedAt: '',
  });
  assert.deepEqual(observedFields({ model: 'claude', label: 'Claude', source: 'cursor-db', character: 'claude', at: 't' }), {
    observedModel: 'claude', observedModelLabel: 'Claude', observedModelSource: 'cursor-db',
    observedCharacter: 'claude', observedAt: 't',
  });
});

test('scan pool decodes responses and uses fallback on availability failures', async () => {
  const worker = new EventEmitter();
  worker.kill = () => {};
  worker.postMessage = (message) => queueMicrotask(() => worker.emit('message', {
    id: message.id, ok: true, value: [{ id: 'a' }],
  }));
  const pool = createScanPool({ fork: () => worker, timeoutMs: 200 });
  assert.deepEqual(await pool.request({ op: 'list' }, { fallback: [] }), [{ id: 'a' }]);
  assert.equal(pool.active, true);
  pool.close();

  const unavailable = createScanPool({ fork: () => null, timeoutMs: 50 });
  assert.deepEqual(await unavailable.request({ op: 'list' }, { fallback: ['fallback'] }), ['fallback']);
  const noFork = createScanPool({ fork: null, timeoutMs: 50 });
  assert.equal(await noFork.request({ op: 'list' }, { fallback: null }), null);
});

test('scan pool maps failureValues to timeout, postMessage and worker exit', async () => {
  const failing = createScanPool({
    fork: () => { throw new Error('spawn failed'); },
    timeoutMs: 50,
    failureValues: () => ({ fail: 'fail', timeout: 'timeout', postError: 'post', unavailable: 'unavailable' }),
  });
  assert.equal(await failing.request({ op: 'op' }), 'unavailable');

  const throwing = new EventEmitter();
  throwing.kill = () => {};
  throwing.postMessage = () => { throw new Error('closed'); };
  const post = createScanPool({
    fork: () => throwing,
    timeoutMs: 500,
    failureValues: () => ({ fail: 'fail', timeout: 'timeout', postError: 'post', unavailable: 'unavailable' }),
  });
  assert.equal(await post.request({ op: 'op' }), 'post');
  post.close();

  const stuck = new EventEmitter();
  let killed = 0;
  stuck.kill = () => { killed++; };
  stuck.postMessage = () => {};
  const timed = createScanPool({
    fork: () => stuck,
    timeoutMs: 20,
    failureValues: () => ({ fail: 'fail', timeout: 'timeout', postError: 'post', unavailable: 'unavailable' }),
  });
  assert.equal(await timed.request({ op: 'op' }), 'timeout');
  assert.equal(killed, 1);
  assert.equal(timed.active, false);

  const exiting = new EventEmitter();
  exiting.kill = () => {};
  exiting.postMessage = () => {};
  const exited = createScanPool({
    fork: () => exiting,
    timeoutMs: 500,
    failureValues: () => ({ fail: 'fail', timeout: 'timeout', postError: 'post', unavailable: 'unavailable' }),
  });
  const pending = exited.request({ op: 'op' });
  exiting.emit('exit', 1);
  assert.equal(await pending, 'fail');
  assert.equal(exited.active, false);
});
