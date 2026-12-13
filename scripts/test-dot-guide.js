'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
const html = read('src/renderer/settings.html');
const settings = read('src/renderer/settings.js');
const onboarding = read('src/renderer/onboarding.js');

function guide(...results) {
  const writes = [];
  const calls = [];
  const nodes = new Map();
  const $ = key => {
    if (!nodes.has(key)) {
      const tag = key === '#dot-pair code' ? html.match(/id="dot-pair".*<code>/)
        : key === '.dot-guide' ? html.match(/<section class="card dot-guide"[^>]*>/)
        : html.match(new RegExp('<[^>]+id="' + key.slice(1) + '"[^>]*>'));
      assert.ok(tag, key);
      nodes.set(key, { hidden: tag[0].includes(' hidden'), focus() { this.focused = true; } });
    }
    return nodes.get(key);
  };
  const sandbox = { navigator: { clipboard: { writeText: async text => writes.push(text) } } };
  vm.runInNewContext(onboarding, sandbox);
  const open = sandbox.PetOnboarding.dotGuide($, async name => {
    calls.push(name);
    const result = results.shift();
    if (result instanceof Error) throw result;
    return result;
  });
  return { $, calls, writes, open };
}

const available = { state: 'disabled', schlenkVersion: '9.8.7-local', enhanced: true, enabled: false };

test('首启原导入路由有独立入口、扫描反馈和启用前告知，升级不弹向导', () => {
  const { shouldOpen } = require('../src/renderer/onboarding');
  assert.equal(shouldOpen({ setupGuideSeen: true }), false);
  assert.equal(shouldOpen({ setupWizardDone: true }), false);
  assert.equal(shouldOpen({}, { setupNeeded: false }), false);
  assert.match(html, /data-tab="import"[^>]*>快速设置/);
  assert.match(html, /id="import-status"[^>]*>正在扫描/);
  assert.match(html, /id="dot-consent"[^>]*>[^<]+安装[^<]+受信任/);
  assert.match(html, /aria-describedby="dot-consent" hidden/);
  assert.match(settings, /'#guide-version'.+meta\.version/);
  assert.match(settings, /没有发现可导入的账号。<a href="#providers"/);
  assert.match(settings, /没有检测到 AI 工具。<a href="#tools"/);
  assert.match(read('build/installer.nsh'), /MUI_FINISHPAGE_TEXT .*自动导入.*Dot.*快速设置/);
});

test('查看、跳过和重新打开只读状态，显示实际版本', async () => {
  const { $, open, calls } = guide(available, available);
  assert.deepEqual(calls, []);
  await open();
  assert.equal($('#dot-version').textContent, 'Schlenk 9.8.7-local');
  assert.equal($('#dot-consent').hidden, false);
  assert.equal($('#dot-enable').hidden, false);
  $('#dot-skip').onclick();
  assert.equal($('.dot-guide').hidden, true);
  assert.equal($('#import-title').focused, true);
  await open();
  assert.equal($('.dot-guide').hidden, false);
  assert.deepEqual(calls, ['dot:status', 'dot:status']);
});

test('仅明确点击启用，等待期间拒绝重复操作，完成配对后可原样复制命令', async () => {
  const cli = "& 'C:/example path/app.exe' 'cli.mjs'";
  const paired = { ...available, enabled: true, cli };
  const { $, open, calls, writes } = guide(available, { ...paired, state: 'unpaired' },
    { ...paired, state: 'ready' }, { ...paired, state: 'offline' }, { ...paired, state: 'busy' });
  await open();
  const pending = $('#dot-enable').onclick();
  assert.equal($('#dot-enable').disabled, true);
  assert.equal($('#dot-refresh').disabled, true);
  await $('#dot-enable').onclick();
  await pending;
  assert.equal($('#dot-enable').hidden, true);
  assert.equal($('#dot-pair').hidden, false);
  await $('#dot-refresh').onclick();
  assert.equal($('#dot-pair').hidden, true);
  assert.equal($('#dot-copy').hidden, false);
  assert.deepEqual(writes, []);
  await $('#dot-copy').onclick();
  assert.deepEqual(writes, [cli]);
  await $('#dot-refresh').onclick();
  assert.equal($('#dot-pair').hidden, false);
  assert.match($('#dot-pair code').textContent, /已配对/);
  await $('#dot-refresh').onclick();
  assert.equal($('#dot-pair').hidden, true);
  assert.deepEqual(calls, ['dot:status', 'dot:enable', 'dot:status', 'dot:status', 'dot:status']);
});

test('缺失、校验错误、IPC 异常均可跳过或刷新，不暴露不可用操作', async () => {
  const { $, open, calls } = guide({ state: 'missing' }, { state: 'error', message: '完整性错误' }, new Error(), available);
  for (let i = 0; i < 3; i++) {
    await open();
    assert.equal($('#dot-enable').hidden, true);
    assert.equal($('#dot-copy').hidden, true);
    assert.equal($('#dot-skip').disabled, false);
    assert.equal($('#dot-refresh').disabled, false);
    await $('#dot-enable').onclick();
  }
  await $('#dot-refresh').onclick();
  assert.equal($('#dot-enable').hidden, false);
  assert.deepEqual(calls, Array(4).fill('dot:status'));
});
