'use strict';

// node --test scripts/test-monitor-ui.js
// Saves real renderer captures under the isolated temporary fixture directory.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = process.env.SPECTRETTA_MONITOR_ARTIFACTS || path.join(os.tmpdir(), 'Spectretta-monitor-ui');
const hour = 3600000;
const end = Date.UTC(2026, 11, 23, 7, 30);
const names = ['Antigravity', 'Codex', 'Claude', 'Gemini', 'ZCode'];
const network = {
  updatedAt: end, proxy: { enabled: true, client: 'FlClash', address: '127.0.0.1:7890' },
  services: ['agy', 'codex', 'claude', 'gemini', 'zcode'].map((appType, i) => ({
    appType, label: names[i], host: appType + '.example', status: ['error','ok','warning','unknown','ok'][i],
    rule: 'AI / 国际服务', node: ['日本 · 东京 02','香港 · 01','新加坡 · 03',null,'美国 · 西部 01'][i],
    latencyMs: [null,85,380,null,96][i], checkedAt: i === 3 ? null : end - 50000, samples: i === 3 ? null : 12,
    lastProbeAt: i === 4 ? end - 2 * hour : null,
    successRate: i === 3 ? null : i === 0 ? 0.75 : 1,
    summary: i === 0 ? '连接超时，请检查当前节点。' : '基于最近一次检测。',
  })),
  events: [{ at: end - 60000, appType: 'agy', kind: 'timeout', label: '连接超时', count: 2, advice: '检查该服务的分流规则。' }],
  candidates: [{ appType: 'agy', node: '香港 · 备用', latencyMs: 92 }],
};
const quality = {
  detected: true, startMs: end - 24 * hour, endMs: end, bucketMs: hour,
  series: ['codex','claude'].map((appType, t) => ({
    appType, buckets: Array.from({ length: 24 }, (_, i) => ({
      startMs: end - (24 - i) * hour, endMs: end - (23 - i) * hour,
      requests: i === 9 || i === 10 ? 0 : (i * 7) % 16 + 1 + t,
      firstTokenP50Ms: 950 + ((i * 7) % 19) * 57, cacheHitRate: .56 + ((i * 7) % 19) / 58,
      totalTokens: 5000 + 914 * ((i * 11) % 15), totalCostUsd: .002 * ((i * 5) % 17),
      errorRate: i === 12 || i === 19 ? .06 : 0,
    })),
  })),
};

if (!process.versions.electron) {
  require('node:test')('monitor isolated Electron behavior and visual captures', { timeout: 90000 }, async () => {
    fs.mkdirSync(root, { recursive: true });
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const { execFile } = require('node:child_process');
    const result = await require('node:util').promisify(execFile)(require('electron'), [__filename], { env, windowsHide: true, timeout: 80000 });
    assert.match(result.stdout, /monitor-ui-complete/, 'Electron must finish every assertion before exiting');
  });
} else {
  run().then(() => require('electron').app.exit(0), (error) => {
    console.error(error);
    require('electron').app.exit(1);
  });
}

async function run() {
  const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron');
  fs.mkdirSync(root, { recursive: true });
  const profile = fs.mkdtempSync(path.join(root, 'profile-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', path.join(profile, 'session'));
  app.disableHardwareAcceleration();
  app.on('window-all-closed', () => {});
  const preload = path.resolve(__dirname, '../src/main/preload.js');
  await app.whenReady();
  nativeTheme.themeSource = 'light';
  let win = new BrowserWindow({ show: false, frame: false, transparent: true, width: 560, height: 600,
    webPreferences: { preload, contextIsolation: true, sandbox: false, offscreen: true } });
  const js = (source) => win.webContents.executeJavaScript(source);
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function until(check) {
    for (let i = 0; i < 200; i++) {
      if (await check()) return;
      await delay(25);
    }
    assert.fail('Timed out: ' + check);
  }
  const contains = (str) => js('document.body.innerText.includes(' + JSON.stringify(str) + ')');
  const click = (selector) => js('document.querySelector(' + JSON.stringify(selector) + ').click()');
  async function shot(name) {
    await js('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    let image;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { image = await win.webContents.capturePage(); break; }
      catch (error) { if (attempt === 2) throw error; await delay(150); }
    }
    assert(!image.isEmpty());
    fs.writeFileSync(path.join(root, name + '.png'), image.toPNG());
  }
  let release;
  let qualityResult = quality;
  let networkResult = network;
  let calls = 0;
  let closes = 0;
  const reads = [];
  ipcMain.on('monitor:close', () => { closes++; });
  ipcMain.handle('monitor:network', async (_, opts) => {
    reads.push(opts);
    if (opts.compare === 'cancel') assert.equal(opts.appType, null);
    if (opts.compare === 'cancel') networkResult = { ...networkResult, comparison: { ...networkResult.comparison, status: 'cancelled', finishedAt: Date.now() } };
    else if (opts.compare) networkResult = { ...networkResult, comparison: { status: 'running', mode: opts.compare, appType: opts.appType, startedAt: Date.now(), finishedAt: null, rows: [], message: '正在比较节点' } };
    if (opts.probe) await new Promise((resolve) => { release = resolve; });
    return networkResult;
  });
  ipcMain.handle('monitor:quality', () => {
    calls++;
    if (qualityResult === null) throw new Error('Fixture read failed');
    return qualityResult;
  });
  const mainSource = fs.readFileSync(path.resolve(__dirname, '../src/main/main.js'), 'utf8');
  const characters = require('node:vm').runInNewContext(mainSource.match(/const CHARACTERS = (\[[\s\S]*?\n\]);/)[1]);
  const palette = Object.fromEntries(characters.map(({ id, colors }) => [id, colors]));
  ipcMain.handle('monitor:palette', () => palette);
  const character = () => js('document.documentElement.dataset.character');
  const setMode = value => js(`document.querySelector('#color-mode').value = '${value}'; document.querySelector('#color-mode').dispatchEvent(new Event('change'))`);
  const page = path.resolve(__dirname, '../src/renderer/monitor.html');
  await win.loadFile(page, { query: { view: 'network' } });
  await until(() => contains('服务 TLS 成功率'));
  assert.deepEqual(reads, [{ probe: false, appType: null }]);
  assert.equal(await js("document.querySelector('.detail dl').lastElementChild.textContent"), '暂无记录');
  await until(async () => await character() === 'gemini');
  assert.equal(await js('window.pet'), undefined);
  assert.equal(await js("getComputedStyle(document.documentElement).getPropertyValue('--monitor-role-line').trim()"), palette.gemini[0]);
  const semantic = await js("getComputedStyle(document.querySelector('.tone.error')).color");
  await shot('network-light');
  await setMode('unified');
  assert.equal(await character(), 'unified');
  assert.equal(await js("getComputedStyle(document.querySelector('.tone.error')).color"), semantic);
  await click('[data-service="1"]');
  assert.equal(await character(), 'unified');
  await click('#tab-quality');
  await until(() => contains('分时趋势'));
  assert.equal(await character(), 'unified');
  await win.loadFile(page, { query: { view: 'network' } });
  await until(() => contains('服务路由'));
  assert.equal(await js("document.querySelector('#color-mode').value"), 'unified');
  await setMode('model');
  await until(async () => await character() === 'gemini');
  reads.length = 0;
  reads.push({ probe: false, appType: null });
  calls = 0;
  await click('[data-service="4"]');
  assert.equal(await js("document.querySelector('.detail dl').lastElementChild.textContent"), await js('monitorCharts.date.format(' + (end - 2 * hour) + ')'));
  await click('#probe');
  await until(() => !!release);
  await click('#probe');
  assert.deepEqual(reads.slice(1), [{ probe: true, appType: 'zcode' }]);
  await click('#tab-quality');
  await until(() => contains('分时趋势'));
  release();
  await until(() => contains('费用 · USD'));
  assert.equal(await js('document.querySelectorAll("figure").length'), 6);
  assert.equal(await js('document.querySelector(".trend").getAttribute("d").split("M").length - 1'), 2);
  assert.equal(await character(), 'codex');
  await shot('quality-light');
  await js("let s = document.querySelector('#tools'); s.value = 'claude'; s.dispatchEvent(new Event('change', {bubbles:true}));");
  assert.equal(await js("document.querySelector('#tools').value"), 'claude');
  assert.equal(await character(), 'claude');
  win.webContents.send('monitor:view', 'network');
  await until(() => contains('服务路由'));
  assert.equal(reads.length, 2);
  assert.equal(calls, 1);
  await click('#probe-all');
  await until(() => reads.length === 3);
  assert.deepEqual(reads[2], { probe: true, appType: null });
  release();
  await until(() => js('!document.querySelector("#probe").disabled'));
  await click('[data-service="1"]');
  assert.equal(await js("document.querySelector('.detail strong').textContent"), 'Codex');
  nativeTheme.themeSource = 'dark';
  await until(() => js("matchMedia('(prefers-color-scheme: dark)').matches"));
  assert.equal(await character(), 'codex');
  await shot('network-dark');
  win.setSize(350, 400);
  await until(() => js('innerWidth <= 350'));
  assert(await js('let p=document.querySelector("#page"); p.scrollWidth <= p.clientWidth && p.scrollHeight > p.clientHeight'));
  await js("document.querySelector('#tab-network').dispatchEvent(new KeyboardEvent('keydown', {key:'End',bubbles:true}))");
  await until(() => contains('分时趋势'));
  await shot('quality-narrow-dark');
  assert(await js('p.scrollWidth <= p.clientWidth && p.scrollHeight > p.clientHeight'));
  qualityResult = { detected: true, series: [] };
  await click('#refresh');
  await until(() => contains('最近 24 小时暂无调用'));
  qualityResult = { detected: false };
  await click('#refresh');
  await until(() => contains('未检测到 CC Switch 记录'));
  qualityResult = null;
  await click('#refresh');
  await until(() => contains('读取失败'));
  qualityResult = quality;
  await click('#refresh');
  await until(() => contains('分时趋势'));
  networkResult = { ...network, services: [{ ...network.services[0], label: '<img src=x onerror=alert(1)>' }] };
  await click('#tab-network');
  await click('#refresh');
  await until(() => contains('<img'));
  assert.equal(await js('document.querySelectorAll("img").length'), 0);
  networkResult = { ...network, comparison: null };
  await click('#refresh');
  await until(() => contains('快速对比'));
  const baseline = reads.length;
  await click('#compare-quick');
  await until(() => contains('进行中'));
  await click('#compare-quick');
  assert.equal(reads.filter(r => r.compare === 'quick').length, 1);
  assert.equal(reads[baseline].appType, 'agy');
  await click('#tab-quality');
  const paused = reads.length;
  await delay(1300);
  assert.equal(reads.length, paused);
  await click('#tab-network');
  await until(() => reads.length > paused);
  assert.equal(await character(), 'gemini');
  await setMode('unified');
  await delay(1100);
  assert.equal(await character(), 'unified');
  await setMode('model');
  assert.equal(await js('document.querySelector("#notice").textContent'), '');
  assert.equal(await js('document.querySelector("#compare-cancel").disabled'), false);
  await js("Object.defineProperty(document, 'hidden', {configurable:true, value:true}); document.dispatchEvent(new Event('visibilitychange'))");
  const hiddenReads = reads.length;
  const hiddenCharacter = await character();
  await delay(1300);
  assert.equal(reads.length, hiddenReads);
  assert.equal(await character(), hiddenCharacter);
  await js("Object.defineProperty(document, 'hidden', {configurable:true, value:false}); document.dispatchEvent(new Event('visibilitychange'))");
  await until(() => reads.length > hiddenReads);
  await click('#compare-cancel');
  await until(() => contains('已取消'));
  assert(!(await js('document.querySelector(".recommendations").innerText')).includes('按成功率'));
  await click('#compare-matrix');
  await until(() => contains('进行中'));
  assert.equal(reads.at(-1).appType, null);
  await shot('comparison-running');
  await click('#compare-cancel');
  await until(() => contains('已取消'));
  await js("let selector = document.querySelector('#compare-service'); selector.value = 'codex'; selector.dispatchEvent(new Event('change', {bubbles:true}));");
  assert.equal(await js("document.querySelector('.detail strong').textContent"), 'Codex');
  await click('#compare-deep');
  await until(() => contains('进行中'));
  assert.deepEqual(reads.at(-1), { compare: 'deep', appType: 'codex' });
  await click('#compare-cancel');
  await until(() => contains('已取消'));
  const result = (ok, total, latencyMs, stableSeconds = 0) => ({ ok, total, latencyMs, stableSeconds, reason: '<img src=x>' });
  networkResult = { ...network, comparison: { status: 'done', mode: 'quick', appType: null, startedAt: Date.now()-5000, finishedAt: Date.now(), message: '连通不等于生成', rows: [
    { node: '当前系统分流', results: { agy: result(4,4,1,120), codex: result(4,4,1,120) } },
    { node: '失败节点', results: { agy: result(0,2,1), codex: result(0,2,1) } },
    { node: '香港推荐', results: { agy: result(2,2,80,60), codex: result(1,2,40) } },
    { node: '东京推荐', results: { agy: result(2,2,20,30), codex: result(2,2,90) } },
  ] } };
  await win.loadFile(page, { query: { view: 'network' } });
  await until(() => contains('已完成'));
  const rec = await js('document.querySelector(".recommendations").innerText');
  assert(rec.includes('Antigravity · 香港推荐'));
  assert(rec.includes('Codex · 东京推荐'));
  assert(rec.includes('Claude · 暂无成功节点'));
  assert(!rec.includes('失败节点'));
  assert(!rec.includes('当前系统分流'));
  assert.equal(await js('document.querySelectorAll("img").length'), 0);
  assert(await js('document.querySelector(".compare-table td.warning").innerText.includes("部分成功")'));
  win.setSize(560,600);
  await shot('comparison-dark');
  nativeTheme.themeSource = 'light';
  await until(() => js("!matchMedia('(prefers-color-scheme: dark)').matches"));
  await shot('comparison-light');
  networkResult = { ...network, comparison: { status: 'done', mode: 'deep', appType: 'codex', startedAt: Date.now()-65000, finishedAt: Date.now(), rows: [
    { node: '短测全通但长测中断', results: { codex: { ...result(4,5,20,5), stableOk: false, reason: '连接中断' } } },
    { node: '尚未长测', results: { codex: result(4,4,10,63) } },
    { node: '长测完整通过', results: { codex: { ...result(5,5,100,63), stableOk: true } } },
  ] } };
  await click('#refresh');
  await until(() => contains('长测中断'));
  const deepRec = await js('document.querySelector(".recommendations").innerText');
  assert(deepRec.includes('Codex · 长测完整通过'));
  assert(!deepRec.includes('短测全通但长测中断'));
  assert(!deepRec.includes('尚未长测'));
  assert(await js('document.querySelector(".compare-table td.error").innerText.includes("长测中断 5 s")'));
  assert(await js('document.querySelector(".compare-table td.unknown").innerText.includes("未长测")'));
  assert(await js('document.querySelector(".compare-table td.ok").innerText.includes("长测通过 63 s")'));
  await shot('comparison-deep-light');
  nativeTheme.themeSource = 'dark';
  await until(() => js("matchMedia('(prefers-color-scheme: dark)').matches"));
  await shot('comparison-deep-dark');
  networkResult.comparison.rows.pop();
  await click('#refresh');
  await until(() => contains('暂无长测通过节点'));
  networkResult = { ...network, services: [], comparison: { status:'error',mode:'quick',appType:null,startedAt:Date.now(),finishedAt:Date.now(),rows:[],message:'未发现可用控制器或代理内核' } };
  await click('#refresh');
  await until(() => contains('未发现可用控制器'));
  assert(await js('document.querySelector("#compare-deep").disabled'));
  await win.loadFile(page, { query: { view: 'quality' } });
  await until(() => contains('分时趋势'));
  const lastRead = reads.length;
  await js("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))");
  await until(() => closes === 1);
  win.webContents.send('monitor:view', 'network');
  assert.equal(reads.length, lastRead);
  win.destroy();
  win = new BrowserWindow({ show: false, frame: false, width: 560, height: 600,
    webPreferences: { preload, contextIsolation: true, sandbox: false, offscreen: true } });
  await win.loadFile(page, { query: { view: 'quality' } });
  await until(() => contains('分时趋势'));
  await until(async () => await character() === 'codex');
  await shot('quality-dark');
  for (const [appType, expected] of [['mcode', 'minimax'], ['AGY', 'gemini'], ['unknown', 'unified']]) {
    qualityResult = { ...quality, series: [{ ...quality.series[0], appType }] };
    await click('#refresh');
    await until(() => js(`document.querySelector('#tools')?.value === '${appType}'`));
    assert.equal(await character(), expected);
  }
  await setMode('unified');
  win.destroy();
  win = new BrowserWindow({ show: false, frame: false, width: 350, height: 400,
    webPreferences: { preload, contextIsolation: true, sandbox: false, offscreen: true } });
  qualityResult = quality;
  await win.loadFile(page, { query: { view: 'quality' } });
  await until(() => contains('分时趋势'));
  assert.equal(await js("document.querySelector('#color-mode').value"), 'unified');
  assert.equal(await character(), 'unified');
  await shot('quality-unified-narrow-dark');
  await setMode('model');
  nativeTheme.themeSource = 'light';
  await until(() => js("!matchMedia('(prefers-color-scheme: dark)').matches"));
  await shot('quality-narrow-light');
  assert(await js('document.documentElement.scrollWidth <= innerWidth && document.querySelector("#page").scrollWidth <= document.querySelector("#page").clientWidth'));
  win.destroy();
  console.log('monitor-ui-complete');
}
