'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL, fileURLToPath } = require('node:url');

const ROOT = path.join(__dirname, '..');
const RENDERER_DIR = path.join(ROOT, 'src', 'renderer');

function collectRendererChannels() {
  const channels = { send: new Set(), invoke: new Set(), on: new Set() };
  const unclassified = [];
  for (const file of fs.readdirSync(RENDERER_DIR).filter((name) => name.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(RENDERER_DIR, file), 'utf8');
    for (const match of source.matchAll(/window\.pet\.(send|invoke|on)\(\s*'([^']+)'/g)) {
      const rest = source.slice(match.index + match[0].length);
      if (/^\s*\+/.test(rest)) {
        const line = rest.split(/\r?\n/, 1)[0];
        for (const token of line.matchAll(/'([^']+)'/g)) channels[match[1]].add(match[2] + token[1]);
      } else {
        channels[match[1]].add(match[2]);
      }
    }
    for (const match of source.matchAll(/window\.pet\.(send|invoke)\(\s*(?!')[^\n)]*\?\s*'([^']+)'\s*:\s*'([^']+)'\s*\)/g)) {
      channels[match[1]].add(match[2]);
      channels[match[1]].add(match[3]);
    }
    for (const match of source.matchAll(/window\.pet\.(send|invoke|on)\(\s*(?!')/g)) {
      const lineEnd = source.indexOf('\n', match.index);
      const line = source.slice(match.index, lineEnd < 0 ? undefined : lineEnd).split(/\r?\n/, 1)[0];
      if (/\?\s*'[^']+'\s*:\s*'[^']+'/.test(line)) continue;
      if (/window\.pet\.invoke\(name, p\)/.test(line)) continue;
      unclassified.push(`${file}: ${line.trim()}`);
    }
  }
  assert.deepEqual(unclassified, [], '动态通道调用必须走字面量三目或已知透传封装，便于白名单核对');
  return channels;
}

function loadPetBridge(file, isMainFrame = true) {
  const preloadSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'preload.js'), 'utf8');
  const calls = { send: [], invoke: [], on: [], removed: [] };
  const exposed = {};
  const electron = {
    clipboard: { writeText() {} },
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      send: (ch, payload) => calls.send.push({ ch, payload }),
      invoke: async (ch, payload) => { calls.invoke.push({ ch, payload }); return null; },
      on: (ch) => calls.on.push(ch),
      removeListener: (ch) => calls.removed.push(ch),
    },
  };
  const context = {
    require: (id) => (id === 'electron' ? electron : require(id)),
    path,
    pathToFileURL,
    process: { isMainFrame: file ? isMainFrame : false, platform: process.platform },
    window: file ? { location: { href: pathToFileURL(path.join(ROOT, 'src', 'renderer', file)).href } } : {},
    __dirname: path.join(ROOT, 'src', 'main'),
    console,
  };
  vm.runInNewContext(preloadSource, context);
  return { ...exposed, calls };
}

test('renderer 的 pet.send / pet.invoke / pet.on 字面量全部在 preload 白名单内', async () => {
  const channels = collectRendererChannels();
  assert.ok(channels.send.size > 0 && channels.invoke.size > 0 && channels.on.size > 0, '应从 renderer 源码扫描到通道字面量');
  const { pet, calls } = loadPetBridge('settings.html');
  assert.equal(typeof pet.assetsDir, 'string');

  for (const ch of [...channels.send].sort()) {
    pet.send(ch, null);
    assert.equal(calls.send.at(-1).ch, ch, `pet.send 应放行 ${ch}`);
  }
  for (const ch of [...channels.invoke].sort()) {
    await pet.invoke(ch, null);
    assert.equal(calls.invoke.at(-1).ch, ch, `pet.invoke 应放行 ${ch}`);
  }
  for (const ch of [...channels.on].sort()) {
    const off = pet.on(ch, () => {});
    assert.equal(calls.on.at(-1), ch, `pet.on 应放行事件 ${ch}`);
    assert.equal(typeof off, 'function');
    off();
    assert.equal(calls.removed.at(-1), ch, '退订应移除同一个监听');
  }

  const sendCount = calls.send.length;
  const invokeCount = calls.invoke.length;
  const onCount = calls.on.length;
  assert.throws(() => pet.send('not:allowed'), /未放行/, '未列入白名单的 send 通道应被拒绝');
  assert.throws(() => pet.invoke('not:allowed'), /未放行/, '未列入白名单的 invoke 通道应被拒绝');
  assert.throws(() => pet.on('not:allowed', () => {}), /未放行/, '未列入白名单的 on 事件应被拒绝');
  assert.equal(calls.send.length, sendCount, '被拒绝的 send 不得转发到 ipcRenderer');
  assert.equal(calls.invoke.length, invokeCount, '被拒绝的 invoke 不得转发到 ipcRenderer');
  assert.equal(calls.on.length, onCount, '被拒绝的 on 不得注册到 ipcRenderer');
});

test('publicConfig 的输出不含任何明文密钥，且保留是否已配置的布尔值', () => {
  const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  const blockStart = mainSource.indexOf('// ---------- 渲染层安全边界：配置脱敏与发送方校验 ----------');
  const blockEnd = mainSource.indexOf("ipcMain.handle('provider:test'", blockStart);
  assert.ok(blockStart >= 0 && blockEnd > blockStart, '能找到主进程脱敏辅助块');
  const publicStart = mainSource.indexOf('function publicConfig()');
  assert.ok(publicStart >= 0, '能找到 publicConfig');
  const publicEnd = mainSource.indexOf('\n', publicStart);
  const block = mainSource.slice(blockStart, blockEnd);
  const publicConfigSource = mainSource.slice(publicStart, publicEnd);

  const secrets = ['sk-provider-api', 'tok-access', 'cookie-value', 'quips-secret'];
  const config = {
    data: {
      appearance: { scale: 1.25 },
      providers: [
        { id: 'relay', type: 'newapi', name: '中转站', apiKey: secrets[0], accessToken: secrets[1], cookie: secrets[2], enabled: true },
        { id: 'plain', type: 'zhipu', name: 'Plain', apiKey: '', enabled: false },
      ],
      quips: { apiKey: secrets[3], baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
    },
  };
  const context = {
    config,
    process: { platform: process.platform },
    path,
    ROOT,
    URL,
    fileURLToPath,
  };
  vm.runInNewContext(`${block}\n${publicConfigSource}\nglobalThis.__publicConfig = publicConfig;\nglobalThis.__restoreMaskedConfig = restoreMaskedConfig;`, context);
  const output = context.__publicConfig();
  const serialized = JSON.stringify(output);
  for (const secret of secrets) assert.ok(!serialized.includes(secret), `publicConfig 输出不得包含明文密钥 ${secret}`);

  const relay = output.providers.find((p) => p.id === 'relay');
  const plain = output.providers.find((p) => p.id === 'plain');
  assert.equal(relay.hasApiKey, true);
  assert.equal(relay.hasAccessToken, true);
  assert.equal(relay.hasCookie, true);
  assert.equal(plain.hasApiKey, false);
  assert.equal(plain.apiKey, '');
  assert.ok(relay.apiKey && relay.apiKey !== secrets[0], '已配置密钥以非空掩码替代，渲染层真值判断仍成立');
  assert.ok(relay.cookie && relay.cookie !== secrets[2], 'cookie 掩码保持非空，portrait-state 的真值判断不变');
  assert.equal(output.quips.hasApiKey, true);
  assert.ok(output.quips.apiKey && output.quips.apiKey !== secrets[3]);
  assert.equal(config.data.providers[0].apiKey, secrets[0], '脱敏不能改动主进程内存中的真实配置');
  assert.equal(config.data.quips.apiKey, secrets[3]);

  const restored = context.__restoreMaskedConfig({ providers: output.providers, quips: output.quips }, config.data);
  const restoredRelay = restored.providers.find((p) => p.id === 'relay');
  assert.equal(restoredRelay.apiKey, secrets[0], '掩码回写时还原已保存的 apiKey');
  assert.equal(restoredRelay.accessToken, secrets[1], '掩码回写时还原已保存的 accessToken');
  assert.equal(restoredRelay.cookie, secrets[2], '掩码回写时还原已保存的 cookie');
  assert.equal('hasApiKey' in restoredRelay, false, '掩码布尔字段不进入待保存配置');
  assert.equal(restored.quips.apiKey, secrets[3], '掩码回写时还原 quips.apiKey');
  const cleared = context.__restoreMaskedConfig({ providers: [{ id: 'relay', apiKey: '' }], quips: { apiKey: '' } }, config.data);
  assert.equal(cleared.providers[0].apiKey, '', '显式清空密钥仍然生效');
  assert.equal(cleared.quips.apiKey, '', '显式清空台词密钥仍然生效');
});


test('调用质量趋势桥只允许设置主框架调用且不透传参数', async () => {
  for (const bridge of [loadPetBridge('pet.html'), loadPetBridge('settings.html', false)]) {
    assert.throws(() => bridge.pet.invoke('call-quality:trend'), /仅设置窗口/);
    assert.deepEqual(bridge.calls.invoke, []);
  }
  const { pet, calls } = loadPetBridge('settings.html');
  await pet.invoke('call-quality:trend', { home: 'selection from renderer' });
  assert.deepEqual(calls.invoke, [{ ch: 'call-quality:trend', payload: undefined }]);
});

test('主进程趋势读取独立于开关并仅允许设置窗口的主框架', () => {
  const mainSource = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8');
  const marker = "ipcMain.handle('call-quality:trend'";
  const start = mainSource.indexOf(marker);
  assert.ok(start >= 0);
  const end = mainSource.indexOf('\n});', start) + '\n});'.length;
  assert.ok(end > start);
  const webContents = { mainFrame: {} };
  const fixture = { detected: false, series: [] };
  let registered;
  let readCount = 0;
  vm.runInNewContext(mainSource.slice(start, end), {
    ipcMain: { handle(channel, callback) { registered = callback; } },
    settingsWin: { webContents, isDestroyed: () => false },
    isTrustedIpcSender: (event) => event.trusted,
    readCallQualityTrend() { readCount += 1; return fixture; },
  });
  assert.throws(() => registered({ sender: {}, trusted: true }), /仅设置窗口/);
  assert.throws(() => registered({ sender: webContents, trusted: false }), /仅设置窗口/);
  assert.throws(() => registered({ sender: webContents, senderFrame: {}, trusted: true }), /仅设置窗口/);
  assert.equal(readCount, 0);
  assert.equal(registered({ sender: webContents, senderFrame: webContents.mainFrame, trusted: true }), fixture);
  assert.equal(readCount, 1);
});

test('监测 preload 只给监测主帧，气泡打开 IPC 接受桥传递的空参数并拒绝其它载荷', async () => {
  const bridge = loadPetBridge('monitor.html');
  assert.equal(bridge.pet, undefined);
  assert.equal(bridge.charRail, undefined);
  assert.deepEqual(Object.keys(bridge.monitor).sort(), ['close', 'network', 'onView', 'palette', 'quality']);
  await bridge.monitor.network({ probe: true, appType: 'agy' });
  await bridge.monitor.quality(); bridge.monitor.close();
  await bridge.monitor.palette({ ignored: true });
  assert.deepEqual(bridge.calls.invoke[2], { ch: 'monitor:palette', payload: undefined });
  assert.equal(bridge.calls.invoke[0].ch, 'monitor:network');
  assert.equal(bridge.calls.invoke[1].ch, 'monitor:quality');
  assert.equal(bridge.calls.send[0].ch, 'monitor:close');
  assert.throws(() => bridge.monitor.onView(null));
  bridge.monitor.onView(() => {})();
  assert.deepEqual(bridge.calls.removed, ['monitor:view']);
  for (const file of ['pet.html', 'settings.html', 'monitor.html.copy']) assert.equal(loadPetBridge(file).monitor, undefined);
  assert.equal(loadPetBridge('monitor.html', false).monitor, undefined);
  const source = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  const start = source.indexOf("ipcMain.on('monitor:open-network'");
  const end = source.indexOf('\n});', start) + 4;
  let callback, opened = 0;
  const sender = { mainFrame: {} };
  vm.runInNewContext(source.slice(start, end), {
    ipcMain: { on(ch, fn) { callback = fn; } }, petWin: { isDestroyed: () => false, webContents: sender },
    isTrustedIpcSender: event => event.trusted, monitorWindow: { open(view) { assert.equal(view, 'network'); opened++; } },
  });
  const event = { sender, senderFrame: sender.mainFrame, trusted: true };
  callback(event, undefined); assert.equal(opened, 1);
  callback(event, {}); callback(event, undefined, undefined);
  callback({ ...event, senderFrame: {} }); callback({ ...event, trusted: false });
  assert.equal(opened, 1);
});
