'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pmCommon = require('../src/main/pm-common');
const hostCommon = require('../src/main/host-common');
const pmPrompts = require('../src/main/pm-prompts');
const projectStatus = require('../src/main/project-status');
const teamRadar = require('../src/main/team-radar');
const { buildModuleTree } = require('../src/main/module-tree');
const { buildTeamboard } = require('../src/main/module-status');

test('oneLineUtf16 collapses whitespace and truncates by UTF-16 units', () => {
  assert.equal(pmCommon.oneLineUtf16('  a\t b\n c  ', 20), 'a b c');
  assert.equal(pmCommon.oneLineUtf16(null, 5), '');
  assert.equal(pmCommon.oneLineUtf16('', 5), '');
  assert.equal(pmCommon.oneLineUtf16('abcdef', 4), 'abc…');
  assert.equal(pmCommon.oneLineUtf16('abc', 3), 'abc');
  // team-radar / module-tree 原口径：按 UTF-16 码元切，代理对会被劈开；
  // host-common.oneLine 按码点切，不劈开 emoji。
  const split = pmCommon.oneLineUtf16('😀😀😀', 2);
  assert.equal(split.length, 2);
  assert.equal(split.endsWith('…'), true);
  assert.equal(hostCommon.oneLine('😀😀😀', 2), '😀…');
  assert.notEqual(split, hostCommon.oneLine('😀😀😀', 2));
});

test('hostCharacter maps known hosts and leaves cursor/unknown empty', () => {
  assert.equal(pmCommon.hostCharacter('codex'), 'codex');
  assert.equal(pmCommon.hostCharacter('zcode'), 'zcode');
  assert.equal(pmCommon.hostCharacter('dsh'), 'deepseek');
  assert.equal(pmCommon.hostCharacter('antigravity'), 'gemini');
  assert.equal(pmCommon.hostCharacter('cursor'), '');
  assert.equal(pmCommon.hostCharacter('nope'), '');
  assert.equal(Object.isFrozen(pmCommon.HOST_CHARACTER), true);
});

test('itemKey joins source and id', () => {
  assert.equal(pmCommon.itemKey({ source: 'pm', id: 'T-337' }), 'pm:T-337');
  assert.equal(pmCommon.itemKey({ source: 'legacy', id: 'T-1' }), 'legacy:T-1');
  assert.equal(pmCommon.itemKey({}), 'undefined:undefined');
});

test('isoOf normalizes timestamps and empties invalid values', () => {
  assert.equal(pmCommon.isoOf(0), '1970-01-01T00:00:00.000Z');
  assert.equal(pmCommon.isoOf(1000), '1970-01-01T00:00:01.000Z');
  assert.equal(pmCommon.isoOf('2026-12-17T16:48:04.470Z'), '2026-12-17T16:48:04.470Z');
  assert.equal(pmCommon.isoOf(null), '');
  assert.equal(pmCommon.isoOf(undefined), '');
  assert.equal(pmCommon.isoOf(''), '');
  assert.equal(pmCommon.isoOf('not-a-date'), '');
});

test('consumers keep their oneLine semantics after dedupe', () => {
  // pm-prompts 的导出仍保持按码点截断（本地副本，组件清单未含 host-common）。
  assert.equal(pmPrompts.oneLine('😀😀😀', 2), '😀…');
  // module-tree 走 UTF-16 口径：41 个 emoji 的 UTF-16 长度是 82，会被截成 80。
  const tree = buildModuleTree({ modules: [{ id: 'm', title: '😀'.repeat(41) }] });
  assert.equal(tree.modules[0].title.length, 80);
  assert.equal(tree.modules[0].title.endsWith('…'), true);
});

test('preserved differences: module-status oneLine strips ANSI and sanitizeRun differs', () => {
  const board = buildTeamboard({
    modules: [{ id: 'm', title: 'M', status: 'doing' }],
    workers: [{
      title: 'W', stage: 'working', host: 'codex',
      run: { running: 'yes', lastAction: 'x'.repeat(200) },
    }],
    hosts: [{ host: 'codex', label: '\u001b[31mZcode\u001b[0m', state: 'ok' }],
  });
  // module-status 的 oneLine 剥 ANSI；module-tree 的共用 oneLine 不剥。
  assert.equal(board.hosts[0].label, 'Zcode');
  const tree = buildModuleTree({ modules: [{ id: 'm', title: '\u001b[31m红\u001b[0m' }] });
  assert.equal(tree.modules[0].title, '\u001b[31m红\u001b[0m');
  // module-status 的 sanitizeRun：!!raw.running；lastAction 上限 120（team-radar 是 160 且只认 === true）。
  assert.equal(board.workers[0].run.running, true);
  assert.equal(board.workers[0].run.lastAction.length, 120);
  assert.equal(board.workers[0].run.lastAction.endsWith('…'), true);
});

test('preserved differences: wantedKey and buildHosts stay distinct', () => {
  // project-status.wantedKey 只接受字符串，非字符串返回空串（team-radar 用 String 强转 + path.resolve）。
  assert.equal(projectStatus.wantedKey(42), '');
  assert.equal(projectStatus.wantedKey(null), '');
  assert.equal(projectStatus.wantedKey('   '), '');
  let expected;
  try { expected = fs.realpathSync.native(process.cwd()).toLowerCase(); }
  catch { expected = path.resolve(process.cwd()).toLowerCase(); }
  assert.equal(projectStatus.wantedKey(process.cwd()), expected);

  // 两个 buildHosts 输出形状不同：project-status 给 {id,...}，team-radar 给 {host, harness, ...}。
  const pmHosts = projectStatus.buildHosts({ hosts: { codex: { label: 'Codex', provider: 'openai' } } });
  assert.equal(pmHosts[0].id, 'codex');
  assert.equal(pmHosts[0].provider, 'openai');
  assert.equal('host' in pmHosts[0], false);
  const radarHosts = teamRadar.buildHosts({ hosts: [{ host: 'codex', label: 'Codex', state: 'ok', headroom: 0.5 }] }, null);
  assert.equal(radarHosts[0].host, 'codex');
  assert.equal(radarHosts[0].harness, 'codex');
  assert.equal(radarHosts[0].percent, 50);
  assert.equal('id' in radarHosts[0], false);
});
