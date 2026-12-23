'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const petSource = read('src/renderer/pet.js');
const settingsSource = read('src/renderer/settings.js');
const settingsHtml = read('src/renderer/settings.html');
const mainSource = read('src/main/main.js');
const { defaultConfig, defaultState } = require('../src/main/config');
const { evaluate, dataLines } = require('../src/main/call-quality');
const { quotaWindows, windowUnavailable } = require('../src/shared/usage');
const harnessKind = require('../src/shared/harness-kind');
const FORMAT_JS = read('src/shared/format.js');

function preloadFormat(sandbox) {
  vm.runInNewContext(FORMAT_JS, sandbox);
  if (sandbox.window) sandbox.window.PetFormat = sandbox.PetFormat;
  return sandbox;
}

function width(text) {
  let total = 0;
  for (const ch of String(text)) total += ch.codePointAt(0) >= 0x2e80 ? 1 : 0.5;
  return total;
}

function petContext(dataOverrides = {}, fixture = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const providers = fixture.providers || [{
    id: 'codex', type: 'codex', name: 'Codex', character: 'codex', enabled: true, warnPercent: 90,
  }];
  const snapshots = fixture.snapshots || {
    codex: {
      ok: true, at: Date.now(),
      windows: [{ key: 'primary', label: '5小时', usedPercent: 10, resetsAt: nowSec + 3600 }],
    },
  };
  const ids = providers.map((provider) => provider.id);
  const data = {
    config: { providers, refresh: { intervalSec: 300 } },
    snapshots,
    ledgers: {},
    quotaProviderIds: fixture.quotaProviderIds || ids,
    activeProviders: fixture.activeProviders || ids,
    quotaRoute: Object.prototype.hasOwnProperty.call(fixture, 'quotaRoute')
      ? fixture.quotaRoute : { tool: 'codex', mode: 'matched', id: 'codex', label: 'Codex' },
    providerFamilies: fixture.providerFamilies || { codex: 'harness' },
    providerFamilyById: fixture.providerFamilyById || { codex: 'harness' },
    currentModelLabel: '',
    activity: { active: 'codex', details: {} },
    ...dataOverrides,
  };
  const ctx = vm.createContext({
    data,
    character: fixture.character || 'codex',
    fmtMoney: (value, currency) => (currency === 'CNY' ? '¥' : '$') + Number(value).toFixed(2),
    fmtLeft: () => '1h',
    window: { PetUsage: require('../src/shared/usage') },
  });
  preloadFormat(ctx);
  vm.runInContext(petSource.slice(petSource.indexOf('  function quotaProviders('), petSource.indexOf('  function updatePortrait(')), ctx);
  vm.runInContext(petSource.slice(petSource.indexOf('  function amountStyle('), petSource.indexOf('  function randomLines(')), ctx);
  const pages = () => JSON.parse(vm.runInContext('JSON.stringify(buildPages())', ctx));
  return { ctx, pages };
}

const UI_BASE = {
  global: { cacheHitRate: 0.95, firstTokenP50Ms: 7500, cacheSamples: 40, firstTokenSamples: 40 },
  byApp: {}, byModel: {},
};

function uiLines(session, opts = {}) {
  const result = evaluate({ model: 'gpt-5', ...session }, UI_BASE);
  if (opts.costUsd !== undefined) result.metrics.costUsd = opts.costUsd;
  return dataLines(result, { appType: session.appType || 'codex', relay: opts.relay === true });
}

test('气泡信息页：在额度页之后，三行来自 dataLines 并保留标记颜色与 24 宽限制', () => {
  const lines = uiLines({
    appType: 'codex', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 95000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 5000, errorRate: 0,
  }, { relay: true, costUsd: 0.0123 });
  const { pages } = petContext({
    callQuality: { codex: { lines, relay: true, cacheHitRate: 0.95, firstTokenP50Ms: 5000 } },
    activeRelays: {},
  });
  const list = pages();
  assert.equal(list.length, 2, '额度页之后追加调用质量页');
  assert.equal(list[0].pid, 'codex');
  const page = list[1];
  assert.equal(page.pid, 'call-quality');
  assert.deepEqual(page.lines.map((line) => line.t), [
    'Codex 缓存命中 95%',
    '首字 5秒',
    '错误率 0% · 这轮 10 次 · 约 $0.0123',
  ]);
  assert.deepEqual(page.lines.map((line) => line.s), ['A', 'P', 'C']);
  for (const line of page.lines) assert.ok(width(line.t) <= 24, '每行不超过 24 汉字宽度：' + line.t);

  const flagged = uiLines({
    appType: 'codex', requests: 10, errors: 4,
    inputTokens: 100000, cacheReadTokens: 50000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 40000, errorRate: 0.4,
  });
  const flaggedPage = petContext({
    callQuality: { codex: { lines: flagged, relay: false } },
  }).pages().at(-1);
  assert.equal(flaggedPage.pid, 'call-quality');
  assert.ok(flaggedPage.lines.some((line) => line.c === '#e0433f'), '保留 dataLines 的警示色');
  for (const line of flaggedPage.lines) assert.ok(width(line.t) <= 24, line.t);
});

test('气泡信息页：没有数据（或开关关闭未下发）就不加这一页', () => {
  assert.equal(petContext({ callQuality: {}, activeRelays: {} }).pages().length, 1);
  assert.equal(petContext({}).pages().length, 1);
  const empty = petContext({ callQuality: { codex: { lines: [] } } }).pages();
  assert.ok(empty.every((page) => page.pid !== 'call-quality'));
});

test('持续异常排在日常页和费用后，每次打开都追加，恢复后对应页消失', () => {
  const data = {
    callQuality: { codex: { lines: [{ t: '错误率 0% · 这轮 10 次 · 约 $0.0123', s: 'C' }] } },
    callQualityAlerts: [
      { appType: 'codex', kind: 'cache', value: 0.63, stale: false },
      { appType: 'claude', kind: 'first-token', value: 32320, stale: true },
    ],
  };
  const { ctx, pages } = petContext(data);
  const first = pages();
  assert.deepEqual(pages(), first);
  assert.deepEqual(first.map((page) => page.pid), [
    'codex', 'call-quality', 'call-quality-alert:codex:cache', 'call-quality-alert:claude:first-token',
  ]);
  assert.match(first[1].lines[0].t, /\$0\.0123/);
  assert.deepEqual(first[2].lines.map((line) => line.t), ['Codex · 调用质量异常', '缓存命中 63%', '查看24小时趋势']);
  assert.deepEqual(first[3].lines.map((line) => line.t), ['Claude · 调用质量异常', '首字 32.3秒', '待复测 · 查看趋势']);
  assert.equal(first[3].action, 'call-quality-trend');
  ctx.data.callQualityAlerts = [data.callQualityAlerts[1]];
  assert.deepEqual(pages(), [first[0], first[1], first[3]]);
  ctx.data.callQualityAlerts = [];
  assert.deepEqual(pages(), first.slice(0, 2));
});

test('气泡停留后连续翻页，悬停暂停，异常页可以打开趋势', () => {
  const start = petSource.indexOf('  function armBubbleTimer()');
  const end = petSource.indexOf('  function quotaResetText(');
  let timer;
  let delay;
  let hidden = 0;
  const rendered = [];
  const sent = [];
  const ctx = vm.createContext({
    bubbleTimer: null, gifTimer: null, readingBubble: false, noticeQueue: [], bubbleAction: null, handoffView: null,
    bubbleMode: 'info', pageIdx: 0, pages: [{}, {}, { action: 'call-quality-trend' }],
    data: { config: { appearance: { bubbleSeconds: 2 } } },
    window: { pet: { send: (...args) => sent.push(args) } },
    setTimeout: (fn, ms) => { timer = fn; delay = ms; return fn; },
    clearTimeout: () => { timer = null; },
    renderPage: () => rendered.push(ctx.pageIdx),
  });
  vm.runInContext(petSource.slice(start, end), ctx);
  ctx.hideBubble = () => { hidden++; };
  ctx.armBubbleTimer();
  assert.equal(delay, 2000);
  timer();
  assert.deepEqual(rendered, [1]);
  ctx.readingBubble = true;
  ctx.armBubbleTimer();
  assert.equal(timer, null);
  ctx.readingBubble = false;
  ctx.armBubbleTimer();
  timer();
  assert.deepEqual(rendered, [1, 2]);
  ctx.bubbleAction = 'call-quality-trend';
  ctx.bubbleClick();
  assert.deepEqual(sent, [['open-settings', 'notifications?view=call-quality-trend']]);
  assert.equal(hidden, 1);
  ctx.bubbleAction = 'network-health';
  ctx.bubbleClick();
  assert.deepEqual(sent[1], ['monitor:open-network']);
  assert.equal(hidden, 2);
});

test('额度页标题中转后缀：第三方追加主机名，官方 / host 为空 / 无对应项不追加', () => {
  const third = petContext({ activeRelays: { codex: { host: 'relay.example', isOfficial: false } } }).pages();
  assert.match(third[0].lines[0].t, / · 中转 relay\.example$/);

  const official = petContext({ activeRelays: { codex: { host: 'api.openai.com', isOfficial: true } } }).pages();
  assert.doesNotMatch(official[0].lines[0].t, /中转|api\.openai\.com/);

  const noHost = petContext({ activeRelays: { codex: { host: null, isOfficial: false } } }).pages();
  assert.doesNotMatch(noHost[0].lines[0].t, /中转/);

  const otherTool = petContext({ activeRelays: { zcode: { host: 'zcode.relay.example', isOfficial: false } } }).pages();
  assert.doesNotMatch(otherTool[0].lines[0].t, /中转|zcode\.relay\.example/);

  const noField = petContext({}).pages();
  assert.doesNotMatch(noField[0].lines[0].t, /中转/);
});

test('中转标注只用确定信息：去掉 newapi/openai/character 猜测，保留 route.tool、quotaTool 与三个一一对应类型', () => {
  const relays = {
    codex: { host: 'codex.relay.example', isOfficial: false },
    zcode: { host: 'zcode.relay.example', isOfficial: false },
    claude: { host: 'claude.relay.example', isOfficial: false },
    agy: { host: 'agy.relay.example', isOfficial: false },
  };
  const { ctx } = petContext({ activeRelays: relays });
  const hostFor = (provider, route) => vm.runInContext(
    'relayHostFor(' + JSON.stringify(provider) + ', ' + JSON.stringify(route) + ')', ctx);

  assert.equal(hostFor({ id: 'n1', type: 'newapi', character: 'claude' }, null), '', 'newapi 不再猜 claude');
  assert.equal(hostFor({ id: 'o1', type: 'openai', character: 'codex' }, null), '', 'openai 不再猜 codex');
  assert.equal(hostFor({ id: 'c1', type: 'codex', character: 'codex' }, null), '', 'codex 类型不再猜 codex');
  assert.equal(hostFor({ id: 'g1', type: 'gemini', character: 'gemini' }, null), '', 'gemini 类型不再猜 gemini');
  assert.equal(hostFor({ id: 'x1', type: 'custom', character: 'claude' }, null), '', 'character 不再参与猜测');

  assert.equal(hostFor({ id: 'c1', type: 'codex' }, { mode: 'matched', id: 'c1', tool: 'codex' }), 'codex.relay.example');
  assert.equal(hostFor({ id: 'c1', type: 'codex' }, { mode: 'matched', id: 'other', tool: 'codex' }), '', '路由匹配到别的源不算');
  assert.equal(hostFor({ id: 'z1', type: 'custom', quotaTool: 'zcode' }, null), 'zcode.relay.example');
  assert.equal(hostFor({ id: 't1', type: 'zhipu' }, null), 'zcode.relay.example');
  assert.equal(hostFor({ id: 't2', type: 'zcode-plan' }, null), 'zcode.relay.example');
  assert.equal(hostFor({ id: 't3', type: 'claude-oauth' }, null), 'claude.relay.example');
  assert.equal(hostFor({ id: 't4', type: 'antigravity' }, null), 'agy.relay.example');
});

test('中转标题后缀宽度不超过 24：超了先去掉 api./www.，还超就不追加', () => {
  const zhipuFixture = (name) => ({
    providers: [{ id: 'zhipu-x', type: 'zhipu', name, character: 'zcode', enabled: true, warnPercent: 90 }],
    snapshots: { 'zhipu-x': { ok: true, at: Date.now(), windows: [{ key: '5h', label: '5小时', usedPercent: 10, resetsAt: Math.floor(Date.now() / 1000) + 3600 }] } },
    quotaRoute: null,
    providerFamilies: { zhipu: 'harness' },
    providerFamilyById: { 'zhipu-x': 'harness' },
    character: 'zcode',
  });
  const relays = { zcode: { host: 'api.relay.example.com', isOfficial: false } };

  const baseTitle = petContext({ activeRelays: {} }, zhipuFixture('长'.repeat(4))).pages()[0].lines[0].t;
  assert.ok(width(baseTitle) <= 24, '基础标题本身不超过 24');
  const tooLongAfterShort = petContext({ activeRelays: relays }, zhipuFixture('长'.repeat(6))).pages()[0].lines[0].t;
  assert.equal(tooLongAfterShort, petContext({ activeRelays: {} }, zhipuFixture('长'.repeat(6))).pages()[0].lines[0].t,
    '去掉 api. 仍超过 24 时不追加');

  const stripped = petContext({ activeRelays: relays }, zhipuFixture('长'.repeat(4))).pages()[0].lines[0].t;
  assert.match(stripped, / · 中转 relay\.example\.com$/, '超宽时先去掉主机名开头的 api.');
  assert.doesNotMatch(stripped, /api\.relay/);
  assert.ok(width(stripped) <= 24, '追加后仍不超过 24：' + width(stripped) + ' ' + stripped);
  assert.notEqual(stripped, baseTitle);
});

test('设置开关默认值：只有 callQuality 开关（默认 false），不再有 callQualityDetail / callQualityOnlyFlagged / callQualityHistory', () => {
  const config = defaultConfig();
  assert.equal(config.notify.callQuality, false);
  assert.equal(Object.hasOwn(config.notify, 'callQualityOnlyFlagged'), false, 'callQualityOnlyFlagged 已移除');
  assert.equal(Object.hasOwn(config.notify, 'callQualityDetail'), false, 'callQualityDetail 已移除');
  assert.equal(Object.hasOwn(defaultState(), 'callQualityHistory'), false, 'callQualityHistory 已移除');
  assert.equal(config.notify.toast, false);
  assert.equal(config.notify.bubble, true);
  assert.equal(config.notify.alertMode, 'quiet');
  assert.equal(config.notify.quietHours, '');
  assert.match(settingsHtml, /title="读 CC Switch 的请求日志（只读）"><input type="checkbox" data-n="callQuality"> 调用质量：在气泡信息页直接显示缓存命中率、首字延迟和错误率，偏低、偏慢或偏高时弹出气泡/);
  assert.doesNotMatch(settingsHtml, /callQualityOnlyFlagged|callQualityDetail/);
  assert.match(settingsHtml, /id="call-quality-status"[^>]*>CC Switch · 可随时手动查看趋势，开启后显示气泡数据和异常提醒<\/p>/);
});

function pushDataSandbox(notify, callQualityWatch) {
  const helperStart = mainSource.indexOf('function toolBoundProviderAlive(');
  const helperEnd = mainSource.indexOf('\n}', mainSource.indexOf('function idleProvider(')) + 2;
  const helper = mainSource.slice(helperStart, helperEnd);
  const push = mainSource.slice(mainSource.indexOf('function pushData('), mainSource.indexOf('function panelPlace('));
  const sent = [];
  const cfg = { data: { refresh: { intervalSec: 300 }, agents: [], providers: [], notify } };
  const stateData = { snapshots: {}, ledgers: {}, notifications: [], maxBalanceSeen: {}, giftClaims: [] };
  const ctx = vm.createContext({
    menuCharacters: () => [],
    characterSelection: () => ({ character: 'grok' }),
    currentCharacter: null, currentLaunchTarget: null,
    launchCharacterFor: () => 'cursor', currentPortraitState: () => null,
    updateTrayMenu: () => {},
    state: { data: stateData, saveSoon() {} },
    publicConfig: () => cfg.data,
    config: cfg,
    enabledProviders: () => [],
    usageRate: { rates: () => ({}) },
    quotaRoutes: {}, quotaWindows, windowUnavailable,
    codexWorking: false,
    lastActivity: null,
    liveCapabilities: () => ({}),
    canUseModelApi: () => false,
    allCharacters: () => [{ id: 'grok', name: 'Grok', colors: {} }],
    characterImages: () => ({}),
    sendPet: (ch, payload) => sent.push(payload),
    sendSettings: () => {},
    sendPanel: () => {},
    winsnap: { available: () => false },
    refreshing: false,
    launcher: { resolve: () => ({ label: 'Codex' }) },
    launchCfg: () => ({}),
    whyCharacter: () => '',
    activeProviderIds: () => [],
    focusedQuotaRoute: () => null,
    providers: require('../src/main/providers'),
    harnessKind,
    AGENT_PRESETS: require('../src/main/config').AGENT_PRESETS,
    providerTool: require('../src/main/quota-route').providerTool,
    CHARACTERS: [{ id: 'grok', colors: {} }],
    callQualityWatch, lastCallQualityDisplayAllowed: false,
    callQualityDisplayAllowed: () => notify.callQuality && notify.bubble !== false && !notify.quietHours,
  });
  vm.runInContext(helper + '\n' + push, ctx);
  vm.runInContext('pushData()', ctx);
  return sent.at(-1);
}

test('pushData 开关关闭时不带新字段、不读取 call quality watch', () => {
  let touched = 0;
  const watch = { detail: () => { touched += 1; return { callQuality: { codex: {} }, activeRelays: {}, detected: true }; } };
  for (const notify of [{ callQuality: false }, {}, { callQuality: false, callQualityDetail: true }]) {
    const payload = pushDataSandbox(notify, watch);
    assert.equal(Object.hasOwn(payload, 'callQuality'), false, JSON.stringify(notify));
    assert.equal(Object.hasOwn(payload, 'activeRelays'), false, JSON.stringify(notify));
    assert.equal(Object.hasOwn(payload, 'callQualityDetected'), false, JSON.stringify(notify));
    assert.equal(Object.hasOwn(payload, 'callQualityAlerts'), false, JSON.stringify(notify));
  }
  assert.equal(touched, 0, '关闭时 pushData 不取信息页/中转字段');
});

test('pushData 打开 callQuality 时下发 callQuality / activeRelays / detected', () => {
  const alerts = [{ appType: 'codex', kind: 'cache', value: 0.6, observedAt: 100000, stale: true }];
  const detail = {
    callQuality: { codex: { lines: [{ t: 'Codex 缓存命中 95%', s: 'A' }], relay: false } },
    activeRelays: { codex: { host: 'relay.example', isOfficial: false } },
    detected: true,
    callQualityAlerts: alerts,
  };
  const payload = pushDataSandbox({ callQuality: true }, { detail: () => detail });
  assert.deepEqual(payload.callQuality, detail.callQuality);
  assert.deepEqual(payload.activeRelays, detail.activeRelays);
  assert.equal(payload.callQualityDetected, true);
  assert.deepEqual(payload.callQualityAlerts, alerts);
  for (const notify of [{ bubble: false }, { quietHours: '23:00-08:00' }]) {
    const muted = pushDataSandbox({ callQuality: true, ...notify }, { detail: () => detail });
    assert.equal(Object.hasOwn(muted, 'callQualityAlerts'), false);
    assert.deepEqual(muted.callQuality, detail.callQuality);
  }
});

test('设置页状态行：打开时显示来源与指标，关闭时说明仍可手动读趋势', () => {
  const source = settingsSource.slice(settingsSource.indexOf('  function callQualityLabel('), settingsSource.indexOf('  const trendTime'));
  const el = { textContent: '' };
  const sandbox = {
    cfg: { notify: { callQuality: true } },
    data: {
      callQualityDetected: true,
      callQuality: { codex: { cacheHitRate: 0.62, firstTokenP50Ms: 7520, inferred: false } },
      activity: { active: 'codex' },
    },
    $: (selector) => { assert.equal(selector, '#call-quality-status'); return el; },
  };
  vm.runInNewContext(source + '\nrenderCallQualityStatus()', sandbox);
  assert.equal(el.textContent, '数据来源：CC Switch（已检测到） · 当前工具 Codex：缓存命中 62% · 首字中位数 7.5 秒');
  sandbox.data = { callQualityDetected: true, callQuality: { mcode: { cacheHitRate: 0.5, firstTokenP50Ms: 1000, inferred: true } } };
  vm.runInNewContext('renderCallQualityStatus()', sandbox);
  assert.match(el.textContent, /当前工具 MiniMax Code：缓存命中约 50% · 首字中位数 1 秒/);
  sandbox.data = { callQualityDetected: false };
  vm.runInNewContext('renderCallQualityStatus()', sandbox);
  assert.equal(el.textContent, '数据来源：CC Switch（未检测到）');
  sandbox.cfg = { notify: { callQuality: false } };
  sandbox.data = { callQualityDetected: false, callQuality: { codex: { cacheHitRate: 0.62, firstTokenP50Ms: 7520 } } };
  vm.runInNewContext('renderCallQualityStatus()', sandbox);
  assert.equal(el.textContent, 'CC Switch · 可随时手动查看趋势，开启后显示气泡数据和异常提醒');
  sandbox.cfg = { notify: { callQuality: true } };
  sandbox.data = {};
  vm.runInNewContext('renderCallQualityStatus()', sandbox);
  assert.equal(el.textContent, '数据来源：CC Switch（等待检测）');
});

test('趋势六图按真实样本断线绘制，保留真实的零值', () => {
  const ctx = vm.createContext({});
  const start = settingsSource.indexOf('  const trendTime');
  const end = settingsSource.indexOf('  function renderTrendTool(');
  vm.runInContext(settingsSource.slice(start, end), ctx);
  const hour = 3600000;
  const from = Date.UTC(2026, 11, 22);
  ctx.from = from;
  ctx.to = from + 24 * hour;
  const samples = { cacheHitRate: 0.95, firstTokenP50Ms: 7500, errorRate: 0, requests: 3, totalTokens: 250000, totalCostUsd: 0 };
  const bucket = (i, metrics) => ({ startMs: from + i * hour, endMs: from + (i + 1) * hour, ...metrics });
  ctx.buckets = [bucket(0, samples), bucket(1, { requests: 0 }), bucket(2, samples), bucket(3, samples)];
  const charts = vm.runInContext('trendMetrics.map((metric) => trendChart(buckets, from, to, metric))', ctx);
  assert.equal(charts.length, 6);
  for (const chart of charts) {
    assert.equal((chart.match(/<circle /g) || []).length, 3);
    assert.match(chart, /class="quality-line" d="M[\d. ]+M[\d. ]+L[\d. ]+"/);
    assert.equal((chart.match(/class="quality-hour"/g) || []).length, 4);
    assert.match(chart, /<title>[^<]* · 无样本<\/title>/);
    assert.match(chart, /class="quality-latest">最近样本 /);
  }
  assert.match(charts[2], />0%<\/strong>/);
  assert.match(charts[5], />\$0<\/strong>/);
  ctx.buckets = [bucket(0, { requests: 3, firstTokenP50Ms: null })];
  assert.match(vm.runInContext('trendChart(buckets, from, to, trendMetrics[1])', ctx), /这段时间没有样本/);
});

test('主进程投递：正常轮次不弹不进消息中心；被标记轮次 8 秒并记消息中心；免打扰/交接卡片只记不弹', () => {
  const slice = mainSource.slice(mainSource.indexOf('let callQualityWatch = null;'), mainSource.indexOf('function ensureCallQualityWatch('));
  const normal = { appType: 'codex', alerts: [] };
  const flagged = { appType: 'codex', alerts: [{ kind: 'cache-hit-low', sessionRate: 0.6 }], observedAt: 100000 };
  const makeReporter = () => {
    const sent = [];
    const notifications = [];
    const timers = [];
    let clock = 100000;
    const sandbox = {
      notifyEngine: { inQuietHours: () => sandbox.quiet },
      quiet: false,
      config: { data: { notify: { quietHours: '', callQuality: true } } },
      handoffJob: null, lastHandoffJob: null,
      pushNotification: (ev, providerId, options) => {
        const n = { read: false, kind: ev.kind, title: ev.title, body: ev.body };
        notifications.push({ ev, providerId, options, n });
        return n;
      },
      sendPet: (ch, payload) => sent.push({ ch, payload }),
      state: { data: {}, saveSoon() {} }, sendSettings() {}, updateTrayMenu() {},
      Date: { now: () => clock },
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    };
    Object.assign(sandbox, require('../src/main/call-quality'), { QUALITY_APPS: require('../src/main/cc-switch-metrics').QUALITY_APPS });
    vm.createContext(sandbox);
    vm.runInContext(slice, sandbox);
    const report = vm.runInContext('callQualityReport', sandbox);
    return { sandbox, report, sent, notifications, timers };
  };

  const reporter = makeReporter();
  reporter.report(normal);
  assert.equal(reporter.sent.length, 0, '正常轮次不弹气泡（数据只在信息页显示）');
  assert.equal(reporter.notifications.length, 0, '正常轮次不进消息中心');
  assert.equal(reporter.timers.length, 0);
  reporter.report(flagged);
  assert.equal(reporter.notifications.length, 1, '被标记轮次记进消息中心');
  assert.equal(reporter.notifications[0].ev.kind, 'quality');
  assert.equal(reporter.notifications[0].providerId, null);
  assert.match(reporter.notifications[0].ev.eventKey, /codex/);
  assert.match(reporter.notifications[0].ev.eventKey, /cache-hit-low/);
  assert.equal(reporter.notifications[0].options.silent, true);
  assert.equal(reporter.notifications[0].ev.body, 'Codex 缓存命中 60% · 偏低');
  assert.equal(reporter.sent.length, 1);
  assert.equal(reporter.sent[0].payload.seconds, 8);
  assert.equal(reporter.sent[0].payload.restoreInfo, true);
  assert.equal(reporter.sent[0].payload.action, 'call-quality-trend');
  assert.equal(reporter.notifications[0].n.read, true);

  // 免打扰时段：正常不弹不记，标记轮次只记消息中心。
  const quiet = makeReporter();
  quiet.sandbox.quiet = true;
  quiet.report(normal);
  assert.equal(quiet.notifications.length, 0);
  assert.equal(quiet.sent.length, 0);
  quiet.report(flagged);
  assert.equal(quiet.notifications.length, 1);
  assert.equal(quiet.sent.length, 0, '免打扰不弹气泡');
  assert.equal(quiet.notifications[0].n.read, false);

  // 交接卡片展开：规则相同。
  const handoff = makeReporter();
  handoff.sandbox.handoffJob = { id: 1 };
  handoff.report(normal);
  assert.equal(handoff.notifications.length, 0);
  assert.equal(handoff.sent.length, 0);
  handoff.report(flagged);
  assert.equal(handoff.notifications.length, 1);
  assert.equal(handoff.sent.length, 0, '交接卡片展开只进消息中心');

  // callQuality 关闭时没有投递。
  const off = makeReporter();
  off.sandbox.config.data.notify.callQuality = false;
  off.report(flagged);
  assert.equal(off.notifications.length, 0);
  assert.equal(off.sent.length, 0);

  // 同一拍多个工具同时被标记：后一个气泡排队，消息中心记录不受影响；正常轮次不占队列。
  const queued = makeReporter();
  queued.report(flagged);
  assert.equal(queued.sent.length, 1);
  assert.equal(queued.timers.length, 0);
  queued.report({ ...normal, appType: 'dsh' });
  assert.equal(queued.sent.length, 1, '正常轮次不弹也不占队列');
  assert.equal(queued.timers.length, 0);
  queued.report({ appType: 'dsh', alerts: [{ kind: 'error-rate-high', errorRate: 0.24 }] });
  assert.equal(queued.notifications.length, 2, '排队不影响消息中心立即记录');
  assert.equal(queued.sent.length, 1, '第二个被标记气泡要等前一个结束');
  assert.equal(queued.timers.length, 1);
  assert.equal(queued.timers[0].ms, 8000 + 800, '每个气泡占 8 秒 + 0.8 秒间隔');
  queued.report({ appType: 'zcode', alerts: [{ kind: 'first-token-slow', sessionP50Ms: 32000 }] });
  assert.equal(queued.notifications.length, 3);
  assert.equal(queued.timers.length, 2);
  assert.equal(queued.timers[1].ms, 8000 + 800 + 8000 + 800);
  queued.timers[0].fn();
  assert.equal(queued.sent.length, 2);
  assert.equal(queued.sent[1].payload.seconds, 8);
  queued.timers[1].fn();
  assert.equal(queued.sent.length, 3);
  assert.equal(queued.sent[2].payload.seconds, 8);
});

test('气泡信息页位置：有当前工具时紧跟其页之后，无当前工具跟在首个账号后，无账号页排第一', () => {
  const lines = uiLines({
    appType: 'codex', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 95000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 5000, errorRate: 0,
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const providers = [
    { id: 'codex', type: 'codex', name: 'Codex', character: 'codex', enabled: true, warnPercent: 90 },
    { id: 'zcode', type: 'zhipu', name: 'ZCode', character: 'zcode', enabled: true, warnPercent: 90 },
  ];
  const snapshots = {
    codex: { ok: true, at: Date.now(), windows: [{ key: 'primary', label: '5小时', usedPercent: 10, resetsAt: nowSec + 3600 }] },
    zcode: { ok: true, at: Date.now(), windows: [{ key: '5h', label: '5小时', usedPercent: 20, resetsAt: nowSec + 3600 }] },
  };
  const fixture = {
    providers, snapshots,
    quotaRoute: { tool: 'codex', mode: 'matched', id: 'codex', label: 'Codex' },
    providerFamilies: { codex: 'harness', zhipu: 'harness' },
    providerFamilyById: { codex: 'harness', zcode: 'harness' },
    character: 'codex',
  };
  const withCurrent = petContext({ callQuality: { codex: { lines } }, activeRelays: {} }, fixture).pages();
  assert.deepEqual(withCurrent.map((page) => page.pid), ['codex', 'call-quality', 'zcode'],
    '调用数据页紧跟在当前工具那组页之后，其余顺序不变');

  const noCurrent = petContext({ callQuality: { codex: { lines } }, activeRelays: {} }, { ...fixture, quotaRoute: null }).pages();
  assert.deepEqual(noCurrent.map((page) => page.pid), ['codex', 'call-quality', 'zcode'],
    '没有 currentId 时跟在第一个出了页的账号之后');

  const empty = petContext({ callQuality: { codex: { lines } }, activeRelays: {} }, {
    providers: [], snapshots: {}, quotaProviderIds: [], activeProviders: [],
    quotaRoute: null, providerFamilies: {}, providerFamilyById: {}, character: 'codex',
  }).pages();
  assert.equal(empty.length, 1, '一个账号页都没有时它是唯一（第一）页');
  assert.equal(empty[0].pid, 'call-quality');
});

test('Antigravity（读 CC Switch）只在 CC Switch 有 Agy 账号时进入添加账号下拉', () => {
  const providers = require('../src/main/providers');
  assert.equal(providers.TYPE_META['antigravity-ccswitch'].label, 'Antigravity（读 CC Switch）');
  assert.equal(providers.TYPE_META['antigravity-ccswitch'].family, 'harness');
  assert.equal(typeof providers.impls['antigravity-ccswitch'].fetchSnapshot, 'function');
  const seeded = defaultConfig().providers.find((p) => p.type === 'antigravity-ccswitch');
  assert.equal(seeded, undefined, '不自动替用户新增账号');

  const helper = mainSource.slice(mainSource.indexOf('function providerTypesForSettings('), mainSource.indexOf("ipcMain.handle('meta'"));
  // 用参数显式注入，避免碰本机 ~/.cc-switch。
  const runWith = (accountsModule) => {
    const ctx = vm.createContext({ providers, os: { homedir: () => 'C:/fixture-home' } });
    vm.runInContext(helper, ctx);
    ctx.accountsModule = accountsModule;
    return vm.runInContext('providerTypesForSettings(accountsModule)', ctx);
  };
  const empty = runWith({ antigravitySnapshot: () => ({ accounts: [] }) });
  assert.equal(Object.hasOwn(empty, 'antigravity-ccswitch'), false, '没有账号时下拉不出现');
  assert.ok(empty.codex, '其它类型照常保留');
  const present = runWith({ antigravitySnapshot: () => ({ accounts: [{ accountId: 'a' }] }) });
  assert.equal(present['antigravity-ccswitch'].label, 'Antigravity（读 CC Switch）');
  const failed = runWith({ antigravitySnapshot: () => { throw new Error('locked'); } });
  assert.equal(Object.hasOwn(failed, 'antigravity-ccswitch'), false, '读取失败时保守隐藏');

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const optionsSource = settingsSource.slice(settingsSource.indexOf('  const FAMILY_GROUPS'), settingsSource.indexOf('  function providerCard('));
  const renderOptions = (types) => {
    const ctx = vm.createContext({ meta: { types }, esc });
    preloadFormat(ctx);
    vm.runInContext(optionsSource, ctx);
    return vm.runInContext('providerTypeOptions()', ctx);
  };
  assert.match(renderOptions(present), /<option value="antigravity-ccswitch">Antigravity（读 CC Switch）<\/option>/);
  assert.doesNotMatch(renderOptions(empty), /antigravity-ccswitch/);
});
