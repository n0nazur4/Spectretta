'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const util = require('../src/main/providers/util');
const newapi = require('../src/main/providers/newapi');
const moonshot = require('../src/main/providers/moonshot');
const minimax = require('../src/main/providers/minimax');
const gemini = require('../src/main/providers/gemini');
const custom = require('../src/main/providers/custom');
const discovery = require('../src/main/provider-discovery');
const usageCodex = require('../src/main/usage-codex');
const usageRate = require('../src/main/usage-rate');
const quotaRoute = require('../src/main/quota-route');
const hosts = require('../src/main/quota-route-hosts');
const relay = require('../src/main/quota-route-relay');
const { diffSnapshots } = require('../src/main/notify');

test('shared normBase keeps every provider address rule', () => {
  assert.equal(newapi.normBase('https://relay.example/v1/'), 'https://relay.example');
  assert.equal(newapi.normBase('https://relay.example/'), 'https://relay.example');
  assert.equal(moonshot.normBase('https://api.moonshot.cn/v1/'), 'https://api.moonshot.cn');
  assert.equal(moonshot.normBase('https://api.moonshot.cn/anthropic'), 'https://api.moonshot.cn');
  assert.equal(moonshot.normBase('https://api.kimi.com/coding/v1'), 'https://api.kimi.com');
  assert.equal(moonshot.normBase('api.kimi.ai/v1'), 'https://api.kimi.ai');
  assert.equal(moonshot.normBase(''), 'https://api.moonshot.cn');
  assert.equal(minimax.normBase('https://www.minimax.cn/v1', 'https://www.minimax.cn'), 'https://www.minimax.cn');
  assert.equal(minimax.normBase('', 'https://api.minimax.cn'), 'https://api.minimax.cn');
  assert.equal(util.normBase('https://api.z.ai/api/paas/v4/', { fallback: 'https://api.z.ai', suffixes: [/\/api\/paas\/v4$/] }), 'https://api.z.ai');
  assert.equal(util.normBase('  ', { fallback: 'https://api.z.ai' }), 'https://api.z.ai');
});

test('shared .env parsing and pickPath serve providers and route readers', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-quota-domain-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const envFile = path.join(home, '.gemini', '.env');
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, [
    '# comment',
    'export GOOGLE_GEMINI_BASE_URL="https://relay.example"',
    "GEMINI_API_KEY='key-1'",
    'EMPTY = ',
  ].join('\n'));
  assert.deepEqual(util.parseEnv('A=1\n# B=2\nC="x y"\n'), { A: '1', C: 'x y' });
  assert.deepEqual(util.readEnvFile(path.join(home, 'missing.env')), {});
  assert.deepEqual(gemini.readEnvFile(envFile), {
    GOOGLE_GEMINI_BASE_URL: 'https://relay.example', GEMINI_API_KEY: 'key-1', EMPTY: '',
  });
  assert.equal(util.pickPath({ data: { wallet: [{ left: '8.5' }] } }, 'data.wallet.0.left'), '8.5');
  assert.equal(custom.pickPath({ a: { b: 2 } }, 'a.b'), 2);
  assert.equal(custom.parse({ usedPath: 'data.q.used', limitPath: 'data.q.total' }, { data: { q: { used: 30, total: 120 } } }).windows[0].usedPercent, 25);

  const agentFile = path.join(home, 'agent.json');
  fs.writeFileSync(agentFile, JSON.stringify({ current: { url: 'https://agent.example', key: 'k' } }));
  const routes = quotaRoute.readRoutes({
    providers: [],
    agents: [{ id: 'agent', quotaRoute: { file: agentFile, baseUrlPath: 'current.url', apiKeyPath: 'current.key' } }],
  }, { home, env: {} });
  assert.deepEqual(routes.agent, { baseUrl: 'https://agent.example', key: 'k' });
  assert.equal(routes.gemini.baseUrl, 'https://relay.example');
  assert.equal(routes.gemini.key, 'key-1');
});

test('provider discovery shares ZCode rule reading and idempotent seeding', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-discovery-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, '.zcode', 'v2', 'provider_config.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ config: { providerConfigRules: { providerRules: [
    { providerId: 'Relay', templateId: 'relay-tpl', config: { access: { apiKey: ' rk ' } } },
    { providerId: 'Zhipu', config: { apiKey: 'zk' } },
  ] } } }));

  const rules = discovery.readZcodeRules({ home });
  assert.equal(rules.length, 2);
  assert.deepEqual(discovery.readZcodeRules({ home: path.join(home, 'missing') }), []);
  assert.equal(discovery.ruleApiKey(rules[0]), 'rk');
  assert.equal(discovery.ruleApiKey(rules[1]), 'zk');
  assert.deepEqual(discovery.ruleIds(rules[0]), ['relay', 'relay-tpl']);
  assert.equal(discovery.uniqueId([{ id: 'x' }, { id: 'x-2' }], 'x'), 'x-3');

  const holder = discovery.createOffIdsHolder();
  holder.set(['a', 'b']);
  assert.equal(holder.get().has('b'), true);

  const list = [{ id: 'x', type: 'demo', enabled: false, apiKey: '' }];
  let created = 0;
  const opts = {
    matches: (existing) => existing.type === 'demo',
    fill: null,
    create: (item, providers) => { created += 1; return { id: discovery.uniqueId(providers, 'demo'), type: 'demo', enabled: true, baseUrl: item.baseUrl, apiKey: item.apiKey.trim() }; },
  };
  assert.equal(discovery.seedDetected(list, [{ apiKey: ' k1 ', baseUrl: 'https://demo.example' }], new Set(['x']), opts), true);
  assert.equal(list[0].apiKey, 'k1');
  assert.equal(list[0].enabled, false, '墓碑里的源不启用');
  assert.equal(discovery.seedDetected(list, [{ apiKey: 'k2' }], new Set(), opts), false, '已有 Key 时完全不动');
  assert.equal(list.length, 1);
  assert.equal(discovery.seedDetected(list, [{ apiKey: 'k3', baseUrl: 'https://demo.example' }], new Set(), { ...opts, matches: () => false }), true);
  assert.equal(created, 1);
  assert.equal(list[1].id, 'demo');

  assert.equal(typeof moonshot.detectFromZcode, 'function');
  assert.equal(typeof moonshot.seedProvider, 'function');
  assert.equal(typeof moonshot.setOffIds, 'function');
  assert.equal(typeof minimax.detectFromZcode, 'function');
  assert.equal(typeof minimax.seedProvider, 'function');
  assert.equal(typeof minimax.setOffIds, 'function');
});

test('usage-rate re-exports the split Codex session helpers and still estimates rates', () => {
  assert.equal(usageRate.codexActivity, usageCodex.codexActivity);
  assert.equal(usageRate.codexTurnActive, usageCodex.codexTurnActive);
  assert.equal(usageRate.createCodexCompletionTracker, usageCodex.createCodexCompletionTracker);

  const provider = { id: 'p', type: 'zhipu', name: 'P' };
  const tracker = usageRate.createUsageRateTracker();
  const now = 1_800_000_000_000;
  const window = (usedPercent, at) => ({ ok: true, at, source: 'api', windows: [{ key: 'primary', label: '5小时', usedPercent, resetsAt: Math.floor((now + 3600e3) / 1000), windowMinutes: 300 }] });
  tracker.sample(provider, window(10, now - 600000), 60, now - 600000);
  tracker.sample(provider, window(20, now), 60, now);
  const rates = tracker.rates([provider], 60, now);
  assert.equal(rates.p.perHour, 60);
  assert.equal(rates.p.metricKey, 'primary');
});

test('split quota route modules keep all original exports and routing behavior', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-route-split-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const write = (relative, value) => {
    const file = path.join(home, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  write('.claude/settings.json', { env: { ANTHROPIC_BASE_URL: 'https://relay.example/v1', ANTHROPIC_AUTH_TOKEN: 'shared-key' } });
  const providers = [{ id: 'relay', type: 'newapi', name: 'Relay', enabled: true, baseUrl: 'https://relay.example', apiKey: 'shared-key' }];
  const routes = quotaRoute.detectQuotaRoutes({ providers }, { home, env: {} });
  assert.deepEqual(routes.claude, { mode: 'matched', id: 'relay' });
  assert.equal(quotaRoute.zcodeVendor('moonshot-kimi'), 'kimi');
  assert.equal(relay.zcodeVendorForUrl('https://api.deepseek.com/v1'), 'deepseek');
  assert.equal(hosts.urlFor('https://user:pass@x.example'), null);
  assert.equal(quotaRoute.RELAY_TYPES, relay.RELAY_TYPES);
  assert.deepEqual(Object.keys(quotaRoute.NATIVE_TYPES), ['claude', 'codex', 'gemini', 'zcode', 'qoder', 'antigravity']);
  for (const name of ['detectQuotaRoutes', 'effectiveQuotaProviders', 'providerTool', 'pruneDisabledState', 'quotaSourceIdentity', 'previousQuotaSnapshot', 'readQoder', 'readRoutes', 'urlFor', 'zcodeVendor']) {
    assert.equal(typeof quotaRoute[name], 'function', `${name} 保持导出`);
  }
  assert.equal(typeof relay.matchRoute, 'function');
  assert.equal(typeof hosts.readGemini, 'function');
});

test('split notify diffSnapshots keeps event order, conditions and window units', (t) => {
  const now = 1_797_500_000;
  t.mock.method(Date, 'now', () => now * 1000);
  const provider = { id: 'p', name: '套餐', type: 'zhipu', warnPercent: 90, lowBalance: 5 };
  const cfg = { resets: true, gifts: true, lowBalance: true };
  const upcoming = diffSnapshots(null, { ok: true, windows: [{ key: 'week', label: '周', usedPercent: 10, resetsAt: now + 100 }] }, provider, cfg);
  assert.equal(upcoming.length, 1);
  assert.equal(upcoming[0].kind, 'reset');
  assert.match(upcoming[0].title, /即将重置/);

  for (const [label, unit] of [['Token 额度', 'token'], ['积分额度', '积分'], ['周', '额度']]) {
    const prev = { ok: true, at: now * 1000 - 1000, windows: [{ key: 'w', label, usedPercent: 10, total: 100, resetsAt: now + 1000 }] };
    const next = { ok: true, at: now * 1000, windows: [{ key: 'w', label, usedPercent: 10, total: 200, resetsAt: now + 1000 }] };
    const ev = diffSnapshots(prev, next, provider, { gifts: true });
    assert.equal(ev.length, 1);
    assert.equal(ev[0].kind, 'gift');
    assert.equal(ev[0].claim.unit, unit);
  }

  const balance = diffSnapshots(
    { ok: true, at: 1, balance: 10, currency: 'USD', granted: 0 },
    { ok: true, at: 2, balance: 4, currency: 'USD', granted: 0 },
    provider, cfg);
  assert.equal(balance.length, 1);
  assert.equal(balance[0].kind, 'low');
  assert.equal(diffSnapshots(null, { ok: true, windows: [], stale: true }, provider, cfg).length, 0);
});

const { planQuotaReminder } = require('../src/main/quota-reminder');
const digestTime = new Date(2026, 11, 19, 12).getTime();
const digestCfg = { resets: true, quietHours: '' };

function digestSample(id, windows = [{ key: 'week', usedPercent: 30 }], patch = {}, providerPatch = {}) {
  return { provider: { id, name: id, enabled: true, ...providerPatch }, snapshot: { ok: true, windows, ...patch } };
}

test('quota digest covers trusted ordinary headroom and rejects blocked or ambiguous packages', () => {
  const samples = [
    digestSample('ZCode', [{ key: 'week', usedPercent: 30 }, { key: 'primary', label: '3小时 MCP', usedPercent: 100 }], {}, { type: 'zhipu' }),
    digestSample('69.9', [{ usedPercent: 30.1 }]),
    digestSample('limiting window', [{ usedPercent: 0 }, { usedPercent: 50 }]),
    digestSample('blocked', [{ usedPercent: 0 }, { usedPercent: 100 }]),
    digestSample('unknown window', [{ usedPercent: 0 }, {}]),
    digestSample('unavailable window', [{ usedPercent: 0, isAvailable: false }]),
    digestSample('expired window', [{ usedPercent: 0, resetsAt: digestTime / 1000 }]),
    digestSample('estimated', [{ usedPercent: 0, estimated: true }]),
    digestSample('bad percentage', [{ usedPercent: -10 }]),
    digestSample('balance-only', [], { balance: 100, fraction: 1 }),
    digestSample('stale', undefined, { stale: true }),
    digestSample('unavailable', undefined, { extra: { isAvailable: false } }),
    digestSample('disabled', undefined, {}, { enabled: false }),
    digestSample('official MCP', undefined, {}, { type: 'zcode-plan' }),
    digestSample('MCP only', [{ key: 'mcp', usedPercent: 0 }]),
  ];
  const result = planQuotaReminder(samples, digestCfg, null, digestTime);
  assert.equal(result.event.body, 'ZCode 剩余 70%');
});

test('quota digest observes local day, restart state, silent hours, switches and fair rotation', () => {
  const samples = ['A', 'B', 'C', 'D', 'E'].map(id => digestSample(id));
  assert.equal(planQuotaReminder(samples, { resets: false }, null, digestTime), null);
  assert.equal(planQuotaReminder(samples, { ...digestCfg, quietHours: '10:00-13:00' }, null, digestTime), null);
  const first = planQuotaReminder(samples, digestCfg, null, digestTime);
  assert.match(first.event.body, /^A.*B.*C/);
  const saved = JSON.parse(JSON.stringify(first.next));
  assert.equal(planQuotaReminder(samples, digestCfg, saved, digestTime + 1000), null);
  const tomorrow = new Date(2026, 11, 20, 0).getTime();
  const second = planQuotaReminder(samples, digestCfg, saved, tomorrow);
  assert.match(second.event.body, /^D.*E.*A/);
  assert.notEqual(first.event.eventKey, second.event.eventKey);
  const focused = planQuotaReminder(samples.map(sample => ({
    ...sample, preferred: sample.provider.id === 'E',
  })), digestCfg, null, digestTime);
  assert.match(focused.event.body, /^E.*A.*B/);
});

test('quota digest defers to the existing strict two-hour reset rule', () => {
  const sample = (id, seconds, usedPercent = 30) => digestSample(id, [{
    key: 'week', label: '周', usedPercent, resetsAt: digestTime / 1000 + seconds,
  }]);
  const imminent = sample('soon', 7199);
  const boundary = sample('boundary', 7200);
  const { upcomingResetEvents } = require('../src/main/notify');
  const events = ({ provider, snapshot }) => upcomingResetEvents(provider, snapshot, digestCfg, digestTime);
  assert.equal(events(imminent).length, 1);
  assert.equal(events(boundary).length, 0);
  assert.equal(events(sample('left exactly 50%', 7100, 50)).length, 0);
  assert.equal(events(sample('left exceeds 50%', 7100, 49.9)).length, 1);
  const result = planQuotaReminder([imminent, boundary], digestCfg, null, digestTime);
  assert.equal(result.event.body, 'boundary 剩余 70%');
});

test('quota digest requires real AI focus and a current sample, and waits only while still focused', () => {
  const vm = require('node:vm');
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const click = main.slice(main.indexOf('let quotaFocus = null;'), main.indexOf('// 每秒看前台窗口'));
  const refresh = main.slice(main.indexOf('async function refreshAll('), main.indexOf('function scheduleRefresh('));
  assert.doesNotMatch(refresh, /planQuotaReminder|checkQuotaFocus/);
  assert.match(main, /checkQuotaFocus\(previousForeground, foreground\)/);
  const phone = { tool: 'codex', hwnd: '1', pid: 10 };
  const browser = { ...phone, quotaBrowser: true };
  const unrelated = { hwnd: '2', pid: 20 };
  const verified = digestSample('Codex');
  const messages = [];
  const writes = [];
  const state = {
    data: { snapshots: { Codex: verified.snapshot } },
    save() { writes.push(JSON.parse(JSON.stringify(this.data.quotaPlenty))); },
  };
  const notify = { ...digestCfg, alertMode: 'quiet', bubble: true, quietHours: '00:00-23:59' };
  const checks = new Map();
  const sandbox = {
    config: { data: { notify, refresh: {}, appearance: {} } }, state,
    enabledProviders: () => [verified.provider],
    quotaRoutes: {}, providerTool: () => 'codex', quotaIntervalSec: () => 300,
    portraitQuotaChecks: checks, claudeCredentialRevision: () => null, idleProvider: () => false,
    petReady: true, petWin: { isDestroyed: () => false, isVisible: () => true },
    notifyEngine: require('../src/main/notify'),
    alertPolicy: require('../src/main/alert-policy'),
    quotaReminder: require('../src/main/quota-reminder'),
    pushNotification: (ev, id, options) => { messages.push({ ev, id, options }); return ev; },
    sendPet: (channel, notification) => messages.push({ channel, notification }),
  };
  const check = vm.runInNewContext(click + '\ncheckQuotaFocus', sandbox);
  check(unrelated, phone, digestTime);
  assert.equal(writes.length, 0);
  notify.quietHours = '';
  check(phone, phone, digestTime + 1000);
  check(phone, browser, digestTime + 2000);
  check(browser, phone, digestTime + 3000);
  check(phone, unrelated, digestTime + 4000);
  checks.set('Codex', {
    source: JSON.stringify(verified.provider), snapshot: verified.snapshot,
    at: digestTime + 4500, credentialRevision: null,
  });
  check(unrelated, unrelated, digestTime + 5000);
  assert.equal(messages.length, 0);
  check(unrelated, phone, digestTime + 6000);
  check(phone, phone, digestTime + 7000);
  check(phone, unrelated, digestTime + 8000);
  check(unrelated, phone, digestTime + 9000);
  assert.equal(writes.length, 1);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].id, null);
  assert.equal(messages[0].options.silent, true);
  assert.equal(messages[0].ev.body, 'Codex 剩余 70%');
  assert.equal(messages[1].channel, 'notify');
  assert.equal(messages[1].notification, messages[0].ev);
});
