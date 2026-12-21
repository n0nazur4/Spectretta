'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createUpdater, scheduleUpdateChecks } = require('../src/main/updater');
const updateLifecycle = require('../src/main/update-lifecycle');
const { installBundledPm } = require('../src/main/components');
const { JsonStore, defaultState } = require('../src/main/config');

// electron-updater 的 autoUpdater 是 EventEmitter；假实例只记录调用、由测试手动发事件。
function fakeAutoUpdater() {
  const updater = new EventEmitter();
  updater.calls = [];
  updater.checkForUpdates = () => { updater.calls.push('check'); return Promise.resolve(); };
  updater.downloadUpdate = () => { updater.calls.push('download'); return Promise.resolve(); };
  updater.quitAndInstall = (...args) => { updater.calls.push(['install', ...args]); };
  return updater;
}

function makeUpdater({ packaged = true, version = '2.0.23' } = {}) {
  const autoUpdater = fakeAutoUpdater();
  const app = { isPackaged: packaged, getVersion: () => version };
  const logs = [];
  const updater = createUpdater({ autoUpdater, app, log: (...args) => logs.push(args.join(' ')) });
  return { autoUpdater, app, updater, logs };
}

test('dev build reports dev without touching autoUpdater', async () => {
  const { autoUpdater, updater } = makeUpdater({ packaged: false });
  const state = await updater.check();
  assert.equal(state.phase, 'dev');
  assert.equal(state.current, '2.0.23');
  assert.deepEqual(autoUpdater.calls, [], '开发版不联网检查');
  assert.equal(autoUpdater.autoDownload, false, '下载必须由用户显式触发');
  assert.equal(autoUpdater.autoInstallOnAppQuit, false, '普通退出不得自动安装已下载更新');
});

test('packaged update-available records latest and truncates notes', async () => {
  const { autoUpdater, updater } = makeUpdater();
  const checking = updater.check();
  assert.equal(updater.state().phase, 'checking');
  autoUpdater.emit('update-available', { version: '2.0.24', releaseNotes: 'x'.repeat(600) });
  await checking;
  const state = updater.state();
  assert.equal(state.phase, 'available');
  assert.equal(state.latest, '2.0.24');
  assert.equal(state.notes.length, 500, 'releaseNotes 最多保留 500 字');
  assert.deepEqual(autoUpdater.calls, ['check']);
});

test('release summaries use a complete compact line from plain text or formatted notes', () => {
  const { autoUpdater, updater } = makeUpdater();
  const summary = (releaseNotes) => {
    autoUpdater.emit('update-available', { version: '2.0.24', releaseNotes });
    return updater.state().summary;
  };
  assert.equal(summary('更新后可看摘要'), '更新后可看摘要');
  assert.equal(summary('## 更新说明\n- 这条更新说明太长了无法放入气泡\n- **修复通知**'), '修复通知');
  assert.equal(summary('<h2>更新</h2>\n<ul>\n<li><strong>更新</strong>&#21518;可看摘要</li>\n</ul>'), '更新后可看摘要');
  assert.equal(summary('1234567890123456'), '1234567890123456');
  assert.equal(summary('WWWWWWWWW'), '');
  assert.equal(summary('- 改善交接\n  还有较长的后续说明应保留完整'), '');
  assert.equal(summary('这条更新说明太长了无法放入气泡'), '');
  assert.equal(summary(''), '');
});

test('release summary is derived before settings notes are clipped', () => {
  const { autoUpdater, updater } = makeUpdater();
  const prefix = 'x'.repeat(494) + '\n\n- ';
  autoUpdater.emit('update-available', { version: '2.0.24', releaseNotes: prefix + '完整的内容太长无法在提醒气泡中显示' });
  assert.equal(updater.state().notes, prefix + '完整');
  assert.equal(updater.state().summary, '');
  autoUpdater.emit('update-available', {
    version: '2.0.24',
    releaseNotes: prefix + '完整的内容太长无法在提醒气泡中显示\n- 修复气泡',
  });
  assert.equal(updater.state().summary, '修复气泡');
});

test('download progress then completion drive downloading/downloaded', async () => {
  const { autoUpdater, updater } = makeUpdater();
  const checking = updater.check();
  autoUpdater.emit('update-available', { version: '2.0.24' });
  await checking;
  const downloading = updater.download();
  autoUpdater.emit('download-progress', { percent: 50.4 });
  await downloading;
  let state = updater.state();
  assert.equal(state.phase, 'downloading');
  assert.equal(state.percent, 50);
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  state = updater.state();
  assert.equal(state.phase, 'downloaded');
  assert.equal(state.percent, 100);
  assert.deepEqual(autoUpdater.calls, ['check', 'download', ['install', true, true]]);
});

test('install only runs after downloaded and silently installs (静默安装)', async () => {
  const { autoUpdater, updater } = makeUpdater();
  const checking = updater.check();
  autoUpdater.emit('update-available', { version: '2.0.24' });
  await checking;
  updater.install();
  assert.equal(autoUpdater.calls.filter((call) => Array.isArray(call)).length, 0, '仅 available 时不能安装');
  const downloading = updater.download();
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  await downloading;
  updater.install();
  assert.deepEqual(autoUpdater.calls.filter((call) => Array.isArray(call)), [['install', true, true]], '静默安装：不弹 setup 向导，装完自动重启；重复安装请求不重入');
});

test('user download auto-installs once and a normal check never downloads', async () => {
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.checkForUpdates = async () => {
    autoUpdater.calls.push('check');
    autoUpdater.emit('update-available', { version: '2.0.24' });
  };
  await updater.check();
  assert.deepEqual(autoUpdater.calls, ['check'], '普通检查不自动下载');
  const downloading = updater.download();
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  await downloading;
  assert.deepEqual(autoUpdater.calls.filter((call) => Array.isArray(call)), [['install', true, true]], '用户发起的下载完成后只自动安装一次');
});

test('blocked auto-install stays downloaded and retries after the busy state clears', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let allow = false;
  const autoUpdater = fakeAutoUpdater();
  const updater = createUpdater({
    autoUpdater, app: { isPackaged: true, getVersion: () => '2.0.23' },
    canInstall: () => allow,
  });
  autoUpdater.emit('update-available', { version: '2.0.24' });
  const downloading = updater.download();
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  await downloading;
  assert.equal(updater.state().phase, 'downloaded');
  assert.equal(updater.state().blocked, 'busy');
  assert.equal(autoUpdater.calls.filter((call) => Array.isArray(call)).length, 0, '忙碌时不强装');
  allow = true;
  t.mock.timers.tick(2000);
  assert.deepEqual(autoUpdater.calls.find((call) => Array.isArray(call)), ['install', true, true]);
});

test('save failure stays downloaded and does not retry every two seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let saves = 0;
  const autoUpdater = fakeAutoUpdater();
  const updater = createUpdater({
    autoUpdater, app: { isPackaged: true, getVersion: () => '2.0.23' },
    canInstall: () => { saves += 1; return { ok: false, reason: 'save' }; },
  });
  autoUpdater.emit('update-available', { version: '2.0.24' });
  const downloading = updater.download();
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  await downloading;
  assert.equal(updater.state().phase, 'downloaded');
  assert.equal(updater.state().blocked, 'save');
  assert.equal(saves, 1, '一次安装尝试只保存一次');
  t.mock.timers.tick(10_000);
  assert.equal(saves, 1, '保存失败不得每两秒再写盘');
  assert.equal(autoUpdater.calls.filter((call) => Array.isArray(call)).length, 0);
});

test('download error clears intent so a late downloaded event cannot install', async () => {
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.emit('update-available', { version: '2.0.24' });
  autoUpdater.downloadUpdate = () => {
    autoUpdater.calls.push('download');
    return Promise.reject(new Error('offline'));
  };
  await updater.download();
  assert.equal(updater.state().phase, 'error');
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  assert.equal(updater.state().phase, 'error', '失败后的迟到完成事件不得改写成已下载');
  assert.equal(autoUpdater.calls.filter((call) => Array.isArray(call)).length, 0, '失败后的迟到完成事件不能安装');
  updater.install();
  assert.equal(autoUpdater.calls.filter((call) => Array.isArray(call)).length, 0);
});

test('duplicate download requests share one in-flight fetch', async () => {
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.emit('update-available', { version: '2.0.24' });
  let downloads = 0;
  autoUpdater.downloadUpdate = () => { downloads += 1; autoUpdater.calls.push('download'); return Promise.resolve(); };
  await Promise.all([updater.download(), updater.download()]);
  assert.equal(downloads, 1);
});

test('downloaded event without a user download does not auto-install', () => {
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  assert.equal(updater.state().phase, 'downloaded');
  assert.equal(autoUpdater.calls.filter((call) => Array.isArray(call)).length, 0);
});

test('error event becomes a truncated error state and never throws', () => {
  const { autoUpdater, updater } = makeUpdater();
  assert.doesNotThrow(() => autoUpdater.emit('error', new Error('y'.repeat(400))));
  const state = updater.state();
  assert.equal(state.phase, 'error');
  assert.equal(state.error.length, 200, '错误文本最多保留 200 字');
  assert.deepEqual(autoUpdater.calls, []);
});

test('subscribe replays current state and can unsubscribe', () => {
  const { autoUpdater, updater } = makeUpdater();
  const seen = [];
  const off = updater.subscribe((state) => seen.push(state.phase));
  assert.deepEqual(seen, ['idle'], '订阅时立即回放当前状态');
  autoUpdater.emit('update-not-available');
  assert.deepEqual(seen, ['idle', 'not-available']);
  off();
  autoUpdater.emit('update-available', { version: '9.9.9' });
  assert.deepEqual(seen, ['idle', 'not-available'], '取消订阅后不再收到变化');
});

test('manual and scheduled checks share one in-flight request and can retry after error', async () => {
  const { autoUpdater, updater } = makeUpdater();
  let rejectCheck;
  autoUpdater.checkForUpdates = () => {
    autoUpdater.calls.push('check');
    return new Promise((resolve, reject) => { rejectCheck = reject; });
  };
  const first = updater.check();
  const second = updater.check();
  assert.equal(first, second);
  await Promise.resolve();
  assert.deepEqual(autoUpdater.calls, ['check']);
  rejectCheck(new Error('offline'));
  assert.equal((await first).error, 'offline');
  autoUpdater.checkForUpdates = async () => {
    autoUpdater.calls.push('check');
    autoUpdater.emit('update-not-available');
  };
  assert.equal((await updater.check()).phase, 'not-available');
  assert.deepEqual(autoUpdater.calls, ['check', 'check']);
});

test('checking does not discard download progress or a staged install', async () => {
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.checkForUpdates = async () => {
    autoUpdater.calls.push('check');
    autoUpdater.emit('update-available', { version: '2.0.24' });
  };
  await updater.check();
  await updater.download();
  autoUpdater.emit('download-progress', { percent: 42 });
  assert.deepEqual(await updater.check(), updater.state());
  assert.equal(updater.state().phase, 'downloading');
  assert.equal(updater.state().percent, 42);
  autoUpdater.emit('update-downloaded', { version: '2.0.24' });
  autoUpdater.emit('update-not-available');
  assert.equal((await updater.check()).phase, 'downloaded');
  assert.deepEqual(autoUpdater.calls, ['check', 'download', ['install', true, true]]);
});

test('scheduled checks start after 15 seconds and recur every 30 minutes until stopped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, autoUpdater, updater } = makeUpdater();
  const requests = [];
  const stop = scheduleUpdateChecks({ app, check: () => {
    const request = updater.check();
    requests.push(request);
    return request;
  } });
  t.mock.timers.tick(14_999);
  assert.equal(requests.length, 0);
  t.mock.timers.tick(1);
  assert.equal(requests.length, 1);
  await requests[0];
  t.mock.timers.tick(30 * 60_000 - 1);
  assert.equal(requests.length, 1);
  t.mock.timers.tick(1);
  assert.equal(requests.length, 2);
  await requests[1];
  stop();
  t.mock.timers.tick(60 * 60_000);
  assert.equal(requests.length, 2);
  assert.deepEqual(autoUpdater.calls, ['check', 'check']);
});

test('quitting before the first check and development builds schedule no update requests', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const check = async () => { attempts++; };
  const stop = scheduleUpdateChecks({ app: { isPackaged: true }, check });
  scheduleUpdateChecks({ app: { isPackaged: false }, check });
  stop();
  t.mock.timers.tick(5 * 60 * 60_000);
  assert.equal(attempts, 0);
});

function mainUpdateFixture(state) {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const source = main.slice(main.indexOf('// ---------- 在线更新 ----------'), main.indexOf('function publicConfig()'));
  const autoUpdater = fakeAutoUpdater();
  const messages = [];
  const ctx = vm.createContext({
    createUpdater, state, require: () => ({ autoUpdater }),
    app: { isPackaged: true, getVersion: () => '2.0.28' },
    log: () => {}, sendSettings: (channel, update) => messages.push([channel, update]),
    quitting: false, handoffJob: null, charRailOverlay: { open: false },
    petBubbleState: { open: false }, pendingNotices: [], petReady: true,
    petWin: {
      isDestroyed: () => false, isVisible: () => true,
      webContents: {
        isLoadingMainFrame: () => false, isCrashed: () => false,
        send: (channel, payload) => messages.push([channel, payload]),
      },
    },
  });
  const updater = vm.runInContext(source + '\nupdaterController()', ctx);
  return {
    autoUpdater, ctx, updater,
    retry: () => vm.runInContext('showUpdateReminder()', ctx),
    bubbles: () => messages.filter(([channel]) => channel === 'cmd').map(([, payload]) => payload),
    lastSettingsState: () => messages.findLast(([channel]) => channel === 'update:state')?.[1],
  };
}

test('reminder waits for a visible, idle desktop and persists each dispatched version across restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-reminder-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const state = new JsonStore(file, defaultState);
  state.load();
  const first = mainUpdateFixture(state);
  const checkVersion = async (fixture, version, releaseNotes) => {
    fixture.autoUpdater.checkForUpdates = async () => fixture.autoUpdater.emit('update-available', { version, releaseNotes });
    await fixture.updater.check();
  };
  first.ctx.petWin.isVisible = () => false;
  await checkVersion(first, '2.0.29');
  assert.equal(first.lastSettingsState().latest, '2.0.29', '关于页仍收到检查结果');
  assert.equal(state.data.updateRemindedVersions, undefined);
  first.ctx.petWin.isVisible = () => true;
  first.ctx.handoffJob = { id: 1 };
  first.retry();
  first.ctx.handoffJob = null;
  first.ctx.petBubbleState = { open: true, mode: 'status' };
  first.retry();
  first.ctx.petBubbleState = { open: false };
  first.ctx.charRailOverlay.open = true;
  first.retry();
  assert.equal(first.bubbles().length, 0);
  assert.equal(state.data.updateRemindedVersions, undefined);
  first.ctx.charRailOverlay.open = false;
  first.retry();
  assert.deepEqual(Array.from(first.bubbles()[0].lines, (line) => line.t), ['发现新版本 2.0.29', '关于页更新']);
  await checkVersion(first, '2.0.29');
  assert.equal(first.bubbles().length, 1);

  const restartedState = new JsonStore(file, defaultState);
  restartedState.load();
  const restarted = mainUpdateFixture(restartedState);
  await checkVersion(restarted, '2.0.29');
  assert.equal(restarted.bubbles().length, 0);
  await checkVersion(restarted, '2.0.30', '<ul><li>更新后可看摘要</li></ul>');
  await checkVersion(restarted, '2.0.29');
  assert.equal(restarted.bubbles().length, 1);
  assert.equal(restarted.bubbles()[0].lines[1].t, '更新后可看摘要');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).updateRemindedVersions, ['2.0.29', '2.0.30']);
});

test('downloaded version bubbles once, survives restart, and re-arms for a new version', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-ready-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const state = new JsonStore(file, defaultState);
  state.load();
  const first = mainUpdateFixture(state);
  first.autoUpdater.emit('update-downloaded', { version: '2.0.29' });
  assert.equal(first.bubbles().length, 1);
  assert.deepEqual(Array.from(first.bubbles()[0].lines, (line) => line.t), ['新版本 2.0.29 已下载', '即将自动安装重启']);
  first.autoUpdater.emit('update-downloaded', { version: '2.0.29' });
  assert.equal(first.bubbles().length, 1, '同版本只弹一次');
  assert.equal(state.data.updateRemindedVersions, undefined, '已下载去重与发现新版本去重分离');

  const restartedState = new JsonStore(file, defaultState);
  restartedState.load();
  const restarted = mainUpdateFixture(restartedState);
  restarted.autoUpdater.emit('update-downloaded', { version: '2.0.29' });
  assert.equal(restarted.bubbles().length, 0, '重启后同版本仍不重复');
  restarted.autoUpdater.emit('update-downloaded', { version: '2.0.30' });
  assert.equal(restarted.bubbles().length, 1, '新版本可再弹');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).updateReadyNotified, ['2.0.29', '2.0.30']);
});

test('resume triggers one update check and never throws', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-resume-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = new JsonStore(path.join(dir, 'state.json'), defaultState);
  state.load();
  const fixture = mainUpdateFixture(state);
  let checks = 0;
  const runResume = () => vm.runInContext('checkUpdatesOnResume()', fixture.ctx);
  fixture.updater.check = () => { checks++; return Promise.resolve(fixture.updater.state()); };
  runResume();
  assert.equal(checks, 1, '恢复后补查一次');
  fixture.updater.check = () => { checks++; throw new Error('resume check boom'); };
  assert.doesNotThrow(runResume, 'check 抛错只记日志不向上抛');
  assert.equal(checks, 2);
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(main, /powerMonitor\.on\('resume', checkUpdatesOnResume\)/, '主进程在 resume 时接入补查');
});

function pmFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toolperch-update-pm-'));
  const resources = path.join(dir, 'resources');
  const userData = path.join(dir, 'userData');
  const payload = path.join(resources, 'pm-cli');
  fs.mkdirSync(path.join(payload, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(payload, 'skill', 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(payload, 'src'), { recursive: true });
  fs.writeFileSync(path.join(payload, 'bin', 'team.mjs'), '#!/usr/bin/env node\nconsole.log("pm cli 0.4.0");\n');
  fs.writeFileSync(path.join(payload, 'bin', 'schlenk.mjs'), '#!/usr/bin/env node\nconsole.log("schlenk 0.4.0");\n');
  fs.writeFileSync(path.join(payload, 'skill', 'pm-rules.json'), '{}');
  fs.writeFileSync(path.join(payload, 'skill', 'scripts', 'team.mjs'), '// skill\n');
  fs.writeFileSync(path.join(payload, 'src', 'board.mjs'), '// board\n');
  fs.writeFileSync(path.join(payload, 'pm-cli.json'), JSON.stringify({
    schema: 1, appVersion: '2.0.41', source: 'schlenk', version: '0.4.0'
  }));
  return { dir, resources, userData, payload };
}

test('bundled PM CLI redeploys on version change and is kept when equal', (t) => {
  const { dir, resources, userData, payload } = pmFixture();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = installBundledPm({ resources, userData });
  assert.equal(first.version, '0.4.0', '首次部署返回内置版本');
  assert.equal(first.cli, path.join(userData, 'pm-cli', 'bin', 'schlenk.mjs'));
  const target = path.join(userData, 'pm-cli');
  const targetCli = path.join(target, 'bin', 'schlenk.mjs');

  // 同版本：已有目标（含用户改动）不重写。
  fs.writeFileSync(targetCli, 'keep this custom content');
  const same = installBundledPm({ resources, userData });
  assert.equal(same.version, '0.4.0');
  assert.equal(fs.readFileSync(targetCli, 'utf8'), 'keep this custom content', '同版本沿用已有目录');

  // 内置版本升级：覆盖重装到新版本。
  fs.writeFileSync(path.join(payload, 'pm-cli.json'), JSON.stringify({
    schema: 1, appVersion: '2.0.41', source: 'schlenk', version: '0.5.0'
  }));
  fs.writeFileSync(path.join(payload, 'bin', 'schlenk.mjs'), '#!/usr/bin/env node\nconsole.log("schlenk 0.5.0");\n');
  const upgraded = installBundledPm({ resources, userData });
  assert.equal(upgraded.version, '0.5.0', '版本变化后覆盖为内置版本');
  assert.equal(fs.readFileSync(targetCli, 'utf8'), '#!/usr/bin/env node\nconsole.log("schlenk 0.5.0");\n');
  assert.deepEqual(fs.readdirSync(userData).sort(), ['pm-cli'], '无 pm-cli.tmp-* 临时残留');
});

// 关于页源码级回归：版本信息始终可见、状态文案带当前/最新版本、手动安装包入口指向发布页。
test('about page shows current/latest versions and a manual release entry', () => {
  const repoRoot = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(repoRoot, 'src/renderer/settings.html'), 'utf8');
  const js = fs.readFileSync(path.join(repoRoot, 'src/renderer/settings.js'), 'utf8');
  assert.match(html, /id="update-versions"/, '版本信息行常显');
  assert.match(html, /当前版本 — · 最新版本 —/, '未拿到状态时显示占位');
  assert.match(js, /当前版本 ' \+ current \+ ' · 最新版本 ' \+ latest/, '拿到状态后填当前/最新版本');
  assert.match(js, /正在检查更新…（当前 /, 'checking 文案带当前版本');
  assert.match(js, /已是最新版本（/, 'not-available 文案带当前版本');
  assert.match(js, /发现新版本 ' \+ \(latest \|\| ''\) \+ \(current \? '（当前 '/, 'available 文案带最新与当前版本');
  assert.match(js, /正在下载 ' \+ \(latest \? latest \+ '… ' : ''\)/, 'downloading 文案带最新版本');
  assert.match(js, /已下载，正在自动安装重启/, 'downloaded 文案带最新版本');
  assert.match(js, /已下载，空闲后自动安装重启/, '忙碌时保持自动安装语义');
  assert.match(html, /重试安装/, '仅自动安装受阻时保留重试入口');
  assert.match(html, /id="update-manual"/, '手动安装包入口存在');
  assert.match(html, /打开发布页（手动安装包）/, '入口文案');
  assert.match(js, /https:\/\/github\.com\/n0nazur4\/Spectretta\/releases\/latest/, '入口指向发布页');
});

// T-131：关于页打开即显示最近检查状态与时间——状态机新增 checkedAt（epoch ms）。
test('state starts with checkedAt 0 and subscribe replays it', () => {
  const { updater } = makeUpdater();
  assert.equal(updater.state().checkedAt, 0, '尚未检查时 checkedAt 为 0');
  const seen = [];
  updater.subscribe((state) => seen.push(state.checkedAt));
  assert.deepEqual(seen, [0], '订阅回放也要带上 checkedAt');
});

test('check() stamps a finite epoch ms checkedAt and advances it on the next check', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  // 模拟时钟默认从 epoch 0 起；先拨到真实时间量级，确保断言的是「正的时间戳」而非测试夹具。
  t.mock.timers.setTime(1_700_000_000_000);
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.checkForUpdates = async () => autoUpdater.emit('update-not-available');
  const first = await updater.check();
  assert.equal(first.phase, 'not-available');
  assert.ok(Number.isFinite(first.checkedAt) && first.checkedAt > 0, '检查完成后 checkedAt 是正有限时间戳');
  t.mock.timers.tick(60_000);
  const second = await updater.check();
  assert.ok(second.checkedAt > first.checkedAt, '再次检查后 checkedAt 更新');
});

test('failed check still stamps checkedAt', async () => {
  const { autoUpdater, updater } = makeUpdater();
  autoUpdater.checkForUpdates = () => Promise.reject(new Error('offline'));
  const state = await updater.check();
  assert.equal(state.phase, 'error');
  assert.ok(Number.isFinite(state.checkedAt) && state.checkedAt > 0, '失败检查也记录 checkedAt');
});

test('quit-for-update and restart intents stay bound to the same install and data dir', () => {
  const exe = path.join('C:\\Program Files\\Spectretta', 'Spectretta.exe');
  const dataA = path.join('D:\\tmp', 'pet-a');
  const dataB = path.join('D:\\tmp', 'pet-b');
  const userData = path.join('D:\\tmp', 'default-profile');
  const isolated = updateLifecycle.parseLaunchIntent([exe, '--quit-for-update', '--data-dir=' + dataA]);
  assert.equal(isolated.quitForUpdate, true);
  assert.equal(updateLifecycle.sameInstanceConfig(isolated.dataDir, dataA), true);
  const isolatedLock = updateLifecycle.buildLockData({ action: 'quit-for-update', execPath: exe, userData: dataA, nonce: 'iso' });
  assert.equal(updateLifecycle.requestMatchesInstance({
    commandLine: [exe, '--quit-for-update', '--data-dir=' + dataA],
    additionalData: isolatedLock,
    execPath: exe,
    userData: dataB,
    dataDir: dataB,
  }), false, '隔离配置不能误伤另一实例');
  const defaultLock = updateLifecycle.buildLockData({ action: 'quit-for-update', execPath: exe, userData, nonce: 'def' });
  assert.equal(updateLifecycle.requestMatchesInstance({
    commandLine: [exe, '--quit-for-update'],
    additionalData: defaultLock,
    execPath: exe,
    userData,
    dataDir: '',
  }), true);
  assert.equal(updateLifecycle.requestMatchesInstance({
    commandLine: [exe, '--quit-for-update'],
    execPath: exe,
    userData,
    dataDir: '',
  }), false, '控制请求必须带单实例身份');
  assert.equal(updateLifecycle.requestMatchesInstance({
    commandLine: [path.join('D:\\Other', 'Spectretta.exe'), '--quit-for-update'],
    additionalData: updateLifecycle.buildLockData({
      action: 'quit-for-update', execPath: path.join('D:\\Other', 'Spectretta.exe'), userData, nonce: 'other',
    }),
    execPath: exe,
    userData,
    dataDir: '',
  }), false, '必须校验当前程序路径');
  assert.equal(updateLifecycle.validateControlArgv([exe, '--quit-for-update', '--restart']).reason, 'dual-control');
  assert.equal(updateLifecycle.validateControlArgv([exe, '--quit-for-update', '--data-dir']).ok, false);
  assert.deepEqual(updateLifecycle.relaunchArgs([exe, '--data-dir=' + dataA, '--restart', '--quit-for-update']), ['--data-dir=' + dataA]);
});

test('primary quit/restart decisions refuse busy identities and do not loop', () => {
  const exe = process.execPath;
  const userData = path.join(os.tmpdir(), 'spectretta-lock-user');
  const lock = updateLifecycle.buildLockData({ action: 'quit-for-update', execPath: exe, userData, nonce: 'q' });
  const base = { commandLine: [exe, '--quit-for-update'], additionalData: lock, execPath: exe, userData, dataDir: '' };
  assert.equal(updateLifecycle.decidePrimaryRequest({ ...base, busy: true }).action, 'refuse');
  assert.equal(updateLifecycle.decidePrimaryRequest({ ...base, quitting: true }).action, 'noop');
  assert.equal(updateLifecycle.decidePrimaryRequest({ ...base }).action, 'quit');
  assert.equal(updateLifecycle.decidePrimaryRequest({
    commandLine: [exe, '--restart'],
    additionalData: updateLifecycle.buildLockData({ action: 'restart', execPath: exe, userData, nonce: 'r' }),
    execPath: exe, userData, restarting: true,
  }).action, 'noop');
  assert.equal(updateLifecycle.decidePrimaryRequest({
    commandLine: [exe], execPath: exe,
  }).action, 'focus', '普通二次启动保持原行为');
});

test('quit helper waits for the primary lock instead of scanning process command lines', async () => {
  let held = true;
  let attempts = 0;
  const pending = updateLifecycle.waitForPrimaryLockRelease({
    tryAcquire: () => { attempts += 1; return !held; },
    timeoutMs: 400,
    pollMs: 20,
  });
  held = false;
  const result = await pending;
  assert.equal(result.ok, true);
  assert.ok(attempts >= 1);
  const timedOut = await updateLifecycle.waitForPrimaryLockRelease({
    tryAcquire: () => false,
    timeoutMs: 60,
    pollMs: 20,
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.reason, 'timeout');
});

test('main startup short-circuits idle quit-for-update before config load', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const lifecycle = fs.readFileSync(path.join(__dirname, '../src/main/update-lifecycle.js'), 'utf8');
  const updater = fs.readFileSync(path.join(__dirname, '../src/main/updater.js'), 'utf8');
  assert.match(main, /if \(process\.argv\.includes\('--quit-for-update'\)\) \{[\s\S]*?return;/);
  assert.ok(main.indexOf("includes('--quit-for-update')") < main.indexOf('config.load()'), '无实例退出不得读配置');
  assert.match(main, /decidePrimaryRequest/);
  assert.match(main, /requestSingleInstanceLock\(startupLockData\)/);
  assert.match(main, /persistOnce\(\)/);
  const handle = main.slice(main.indexOf('function handleSecondInstance'), main.indexOf('function updaterController'));
  assert.ok(handle.indexOf('decidePrimaryRequest') < handle.indexOf('persistOnce()'), '先校验再保存');
  assert.match(main, /app\.on\('will-quit'/);
  assert.match(main, /relaunchArgs\(process\.argv\)/);
  assert.match(updater, /autoInstallOnAppQuit = false/);
  assert.match(lifecycle, /log\('quit-for-update', 'idle'\)/);
  assert.doesNotMatch(lifecycle, /listWindowsProcesses|Get-CimInstance|Win32_Process/);
  assert.doesNotMatch(lifecycle, /config\.json|state\.json/);
  assert.doesNotMatch(main, /源码扫描锚点/);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/main/preload.js'), 'utf8'), /reportDirty/);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/renderer/settings.js'), 'utf8'), /window\.updates\.reportDirty/);
});

test('control nonce gate ignores retries of the same request and allows a new one', () => {
  let now = 1_000;
  const gate = updateLifecycle.createControlNonceGate({ ttlMs: 50, now: () => now });
  assert.equal(gate.duplicate('n1'), false);
  assert.equal(gate.duplicate('n1'), true);
  assert.equal(gate.duplicate('n2'), false);
  now = 1_060;
  assert.equal(gate.duplicate('n1'), false, '超时后的新请求可以重新评估');
});

test('settings dirty reports use a dedicated boolean channel and do not close the window', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = main.indexOf("ipcMain.on('update:dirty'");
  const end = main.indexOf("ipcMain.on('launch'", start);
  assert.ok(start >= 0 && end > start, '找不到 update:dirty 处理');
  let settingsDirty = false;
  let installed = 0;
  const settingsWin = { isDestroyed: () => false, webContents: { id: 'settings' } };
  let handler = null;
  const ctx = vm.createContext({
    settingsWin,
    settingsDirty,
    updater: { state: () => ({ phase: 'downloaded' }), install: () => { installed += 1; } },
    fromSettingsWindow: (e) => e && e.sender === settingsWin.webContents,
    ipcMain: { on: (ch, fn) => { if (ch === 'update:dirty') handler = fn; } },
  });
  vm.runInContext(main.slice(start, end), ctx);
  handler({ sender: settingsWin.webContents }, true);
  assert.equal(ctx.settingsDirty, true);
  handler({ sender: { id: 'other' } }, false);
  assert.equal(ctx.settingsDirty, true, '非设置窗口不得改脏态');
  handler({ sender: settingsWin.webContents }, 'nope');
  assert.equal(ctx.settingsDirty, true, '非布尔值忽略');
  handler({ sender: settingsWin.webContents }, false);
  assert.equal(ctx.settingsDirty, false);
  assert.equal(installed, 1, '清除脏态后应继续受阻安装');
});

test('close-confirm stays a single sender-checked close handler', () => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = main.indexOf("ipcMain.on('settings:close-confirm', (e) => {");
  const end = main.indexOf("ipcMain.on('open-agent-map'", start);
  const closed = [];
  const settingsWin = {
    __closeAllowed: false,
    isDestroyed: () => false,
    webContents: { id: 'settings' },
    close: () => closed.push('close'),
  };
  let handler = null;
  vm.runInContext(main.slice(start, end), vm.createContext({
    settingsWin,
    ipcMain: { on: (ch, fn) => { if (ch === 'settings:close-confirm') handler = fn; } },
  }));
  handler({ sender: settingsWin.webContents }, { dirty: true });
  assert.equal(settingsWin.__closeAllowed, true, '关窗确认不承担脏态上报');
  assert.deepEqual(closed, ['close']);
});
