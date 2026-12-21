'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const accounts = require('../src/main/cc-switch-accounts');
const adapter = require('../src/main/providers/antigravity-ccswitch');

const EMAIL = 'alice.secret@example.com';
const EMAIL2 = 'bob.other@example.org';
const SECRETS = [
  'sk-claude-secret-1234',
  'sk-gemini-secret-0987',
  'sk-pi-secret-abcdef',
  'oauth-access-token-should-not-leak',
  'oauth-refresh-token-should-not-leak',
  'codex-auth-key-should-not-leak',
  'AIzaPI-secret-key-should-not-leak',
];

function tempHome(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-ccs-accounts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.cc-switch'), { recursive: true });
  return root;
}

function writeJson(home, name, value) {
  fs.writeFileSync(path.join(home, '.cc-switch', name), JSON.stringify(value, null, 2));
}

function makeDb(home, rows) {
  const file = path.join(home, '.cc-switch', 'cc-switch.db');
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE providers (
      id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT,
      category TEXT, meta TEXT, is_current INTEGER, in_failover_queue INTEGER,
      limit_daily_usd REAL, limit_monthly_usd REAL
    )`);
    const insert = db.prepare(`INSERT INTO providers
      (id, app_type, name, settings_config, website_url, category, meta, is_current, in_failover_queue, limit_daily_usd, limit_monthly_usd)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    for (const row of rows) {
      insert.run(row.id, row.app_type, row.name, JSON.stringify(row.settings_config || {}), null,
        row.category || '', JSON.stringify(row.meta || {}), row.is_current ? 1 : 0, 0,
        row.limit_daily_usd ?? null, row.limit_monthly_usd ?? null);
    }
  } finally {
    db.close();
  }
}

function agyAccount(overrides = {}) {
  return {
    email: EMAIL,
    sub: 'sub-123',
    credential: {
      token: {
        access_token: 'oauth-access-token-should-not-leak',
        refresh_token: 'oauth-refresh-token-should-not-leak',
        id_token_email: EMAIL,
      },
    },
    authenticated_at: 1796841698,
    requires_reauth: false,
    last_quota: {
      tool: 'agy',
      credentialStatus: 'valid',
      credentialMessage: null,
      success: true,
      tiers: [
        { name: 'agy_gemini_five_hour', utilization: 25, resetsAt: '2026-12-18T12:00:00Z' },
        { name: 'agy_gemini_weekly', utilization: 60, resetsAt: '2026-12-24T16:00:00Z' },
        { name: 'agy_third_party_five_hour', utilization: 0, resetsAt: null },
        { name: 'agy_third_party_weekly', utilization: 100, resetsAt: null },
      ],
      extraUsage: { used: 1, limit: 10, note: EMAIL },
      error: null,
      queriedAt: 1797524739092,
    },
    ...overrides,
  };
}

function assertNoSecrets(payload) {
  const text = JSON.stringify(payload);
  assert.equal(text.includes(EMAIL), false, 'email must not appear');
  assert.equal(text.includes(EMAIL2), false, 'second email must not appear');
  for (const secret of SECRETS) {
    assert.equal(text.includes(secret), false, `secret must not appear: ${secret}`);
  }
  assert.equal(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/.test(text), false, 'no email-like text');
}

test('missing files return empty results without throwing', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-ccs-empty-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const snap = accounts.antigravitySnapshot(home, { now: 1797524739092 });
  assert.equal(snap.ok, false);
  assert.equal(snap.unconfigured, true);
  assert.deepEqual(snap.windows, []);
  assert.deepEqual(snap.accounts, []);
  assert.equal(snap.extra.reason, 'ccswitch-missing');
  assert.deepEqual(accounts.activeProviders(home), []);
  assert.deepEqual(accounts.allProviders(home), []);
  assert.deepEqual(accounts.liveState(home), { version: null, apps: {} });
});

test('malformed and locked files degrade to empty results', (t) => {
  const home = tempHome(t);
  fs.writeFileSync(path.join(home, '.cc-switch', 'agy_accounts.json'), '{not json');
  fs.writeFileSync(path.join(home, '.cc-switch', 'settings.json'), 'broken');
  fs.writeFileSync(path.join(home, '.cc-switch', 'live-state.json'), '[]');
  fs.writeFileSync(path.join(home, '.cc-switch', 'cc-switch.db'), 'not a sqlite database');
  assert.equal(accounts.antigravitySnapshot(home, { now: 1797524739092 }).ok, false);
  assert.equal(accounts.antigravitySnapshot(home, { now: 1797524739092 }).extra.reason, 'ccswitch-invalid');
  assert.deepEqual(accounts.activeProviders(home), []);
  assert.deepEqual(accounts.allProviders(home), []);
  assert.deepEqual(accounts.liveState(home), { version: null, apps: {} });
});

test('antigravitySnapshot maps CC Switch tiers to antigravity.js window shape without emails or secrets', (t) => {
  const home = tempHome(t);
  const now = Date.parse('2026-12-18T00:05:00Z');
  writeJson(home, 'agy_accounts.json', {
    version: 1,
    accounts: { [EMAIL]: agyAccount({ last_quota: { ...agyAccount().last_quota, queriedAt: now - 5 * 60 * 1000 } }) },
  });
  const snap = accounts.antigravitySnapshot(home, { now });
  assert.equal(snap.ok, true);
  assert.equal(snap.kind, 'window');
  assert.equal(snap.source, 'ccswitch');
  assert.match(snap.accountKey, /^[a-f0-9]{64}$/);
  assert.equal(snap.stale, false);
  assert.equal(snap.at, now - 5 * 60 * 1000);
  assert.equal(snap.extra.authenticatedAt, 1796841698);
  assert.equal(snap.extra.requiresReauth, false);
  assert.equal(snap.extra.credentialStatus, 'valid');
  assert.ok(Array.isArray(snap.accounts) && snap.accounts.length === 1);
  assert.deepEqual(snap.windows.map(w => [w.key, w.pool, w.period, w.windowMinutes, w.remainingPercent, w.usedPercent, w.exhausted]),
    [
      ['gemini-5h', 'gemini', '5h', 300, 75, 25, false],
      ['gemini-weekly', 'gemini', 'weekly', 10080, 40, 60, false],
      ['claude-gpt-5h', 'claude-gpt', '5h', 300, 100, 0, false],
      ['claude-gpt-weekly', 'claude-gpt', 'weekly', 10080, 0, 100, true],
    ]);
  assert.equal(snap.windows[0].resetsAt, Date.parse('2026-12-18T12:00:00Z') / 1000);
  assert.equal(snap.windows[2].resetsAt, null);
  assert.ok(snap.windows[0].resetInSeconds > 0);
  assert.match(snap.windows[0].label, /Gemini/);
  assertNoSecrets(snap);
  assert.equal(JSON.stringify(snap).includes('credential'), true); // key names are fine, values are not
});

test('antigravitySnapshot marks snapshots older than 2 hours stale and picks the freshest account', (t) => {
  const home = tempHome(t);
  const now = Date.parse('2026-12-18T02:00:00Z');
  const oldAccount = agyAccount({
    email: EMAIL,
    last_quota: { ...agyAccount().last_quota, queriedAt: now - 130 * 60 * 1000 },
  });
  const freshAccount = agyAccount({
    email: EMAIL2,
    last_quota: { ...agyAccount().last_quota, queriedAt: now - 2 * 60 * 1000, tiers: [
      { name: 'agy_gemini_weekly', utilization: 10, resetsAt: null },
    ] },
  });
  writeJson(home, 'agy_accounts.json', { accounts: { [EMAIL]: oldAccount, [EMAIL2]: freshAccount } });
  const snap = accounts.antigravitySnapshot(home, { now });
  assert.equal(snap.ok, true);
  assert.equal(snap.stale, false);
  assert.equal(snap.accounts.length, 2);
  assert.equal(snap.windows.length, 1);
  assert.equal(snap.windows[0].key, 'gemini-weekly');
  assert.notEqual(snap.accounts[0].accountId, snap.accounts[1].accountId);

  const stillFresh = accounts.antigravitySnapshot(home, { now: now + 117 * 60 * 1000 });
  assert.equal(stillFresh.stale, false);
  const later = now + 119 * 60 * 1000;
  const stale = accounts.antigravitySnapshot(home, { now: later });
  assert.equal(stale.stale, true);
  assertNoSecrets(snap);
  assertNoSecrets(stillFresh);
  assertNoSecrets(stale);
});

test('antigravitySnapshot reports reauth and failed quotas without leaking account emails', (t) => {
  const home = tempHome(t);
  const now = Date.parse('2026-12-18T00:05:00Z');
  writeJson(home, 'agy_accounts.json', {
    accounts: { [EMAIL]: agyAccount({ requires_reauth: true }) },
  });
  const reauth = accounts.antigravitySnapshot(home, { now });
  assert.equal(reauth.ok, false);
  assert.equal(reauth.unconfigured, true);
  assert.equal(reauth.error, 'Antigravity 登录已失效，请在 CC Switch 里重新登录');
  assert.equal(reauth.error.includes('agy'), false);
  assert.deepEqual(reauth.windows, []);
  assert.match(reauth.accountKey, /^[a-f0-9]{64}$/);
  assertNoSecrets(reauth);

  writeJson(home, 'agy_accounts.json', {
    accounts: {
      [EMAIL]: agyAccount({
        last_quota: {
          ...agyAccount().last_quota,
          success: false,
          error: `token expired for ${EMAIL} Bearer oauth-access-token-should-not-leak`,
          queriedAt: now,
        },
      }),
    },
  });
  const failed = accounts.antigravitySnapshot(home, { now });
  assert.equal(failed.ok, false);
  assert.equal(failed.extra.reason, 'quota-failed');
  assert.equal(JSON.stringify(failed).includes('oauth-access-token-should-not-leak'), false);
  assertNoSecrets(failed);
});

test('activeProviders resolves settings pointers and current rows with hostnames only', (t) => {
  const home = tempHome(t);
  writeJson(home, 'settings.json', {
    currentProviderClaude: 'p-claude',
    currentProviderCodex: 'p-codex',
    currentProviderAgy: 'p-agy',
    currentProviderGemini: 'p-gemini',
  });
  makeDb(home, [
    {
      id: 'p-claude', app_type: 'claude', name: 'Relay Claude', category: '', is_current: true,
      settings_config: { env: { ANTHROPIC_BASE_URL: 'https://api.relay-claude.example/v1', ANTHROPIC_AUTH_TOKEN: 'sk-claude-secret-1234' } },
      meta: { usage_script: { enabled: true, language: 'javascript', code: 'code' } },
    },
    {
      id: 'p-codex', app_type: 'codex', name: 'Relay Codex', category: 'custom', is_current: true,
      settings_config: {
        config: 'model_provider = "relay"\n[model_providers.relay]\nbase_url = "https://codex.relay.example/v1"\n',
        auth: { OPENAI_API_KEY: 'codex-auth-key-should-not-leak' },
      },
      meta: { usage_script: { enabled: false } },
      limit_daily_usd: 5,
    },
    {
      id: 'p-gemini', app_type: 'gemini', name: 'Relay Gemini', category: 'custom', is_current: false,
      settings_config: { env: { GOOGLE_GEMINI_BASE_URL: 'https://gemini.relay.example/', GEMINI_API_KEY: 'sk-gemini-secret-0987' } },
    },
    {
      id: 'p-pi', app_type: 'pi', name: 'Relay Pi', category: 'custom', is_current: false,
      settings_config: { baseUrl: 'https://pi.relay.example/v1', apiKey: 'sk-pi-secret-abcdef' },
    },
    {
      id: 'p-opencode', app_type: 'opencode', name: 'Relay OpenCode', category: 'custom', is_current: false,
      settings_config: { settings: { baseURL: 'https://opencode.relay.example/v1' } },
      limit_monthly_usd: 20,
    },
    {
      id: 'p-agy', app_type: 'agy', name: 'Official', category: 'official', is_current: true,
      settings_config: { env: {}, config: {} },
    },
    {
      id: 'p-legacy', app_type: 'claude-desktop', name: 'Official Claude', category: 'official', is_current: true,
      settings_config: { env: { ANTHROPIC_BASE_URL: 'https://api.example-official.com' } },
    },
  ]);

  const active = accounts.activeProviders(home);
  assert.deepEqual(active.map(p => [p.appType, p.providerId, p.name, p.isOfficial, p.host]), [
    ['agy', 'p-agy', 'Official', true, null],
    ['claude', 'p-claude', 'Relay Claude', false, 'api.relay-claude.example'],
    ['claude-desktop', 'p-legacy', 'Official Claude', true, 'api.example-official.com'],
    ['codex', 'p-codex', 'Relay Codex', false, 'codex.relay.example'],
    ['gemini', 'p-gemini', 'Relay Gemini', false, 'gemini.relay.example'],
  ]);
  for (const entry of active) {
    assert.deepEqual(Object.keys(entry).sort(), ['appType', 'category', 'host', 'isOfficial', 'name', 'providerId']);
  }
  assertNoSecrets(active);

  const all = accounts.allProviders(home);
  assert.equal(all.length, 7);
  const byId = Object.fromEntries(all.map(p => [p.providerId, p]));
  assert.deepEqual(Object.keys(byId['p-claude']).sort(), [
    'appType', 'category', 'hasSpendLimit', 'hasUsageScript', 'host', 'isCurrent',
    'isOfficial', 'limitDailyUsd', 'limitMonthlyUsd', 'name', 'providerId',
  ]);
  assert.equal(byId['p-claude'].hasUsageScript, true);
  assert.equal(byId['p-claude'].hasSpendLimit, false);
  assert.equal(byId['p-codex'].hasUsageScript, false);
  assert.equal(byId['p-codex'].hasSpendLimit, true);
  assert.equal(byId['p-codex'].limitDailyUsd, 5);
  assert.equal(byId['p-codex'].limitMonthlyUsd, null);
  assert.equal(byId['p-codex'].host, 'codex.relay.example');
  assert.equal(byId['p-pi'].host, 'pi.relay.example');
  assert.equal(byId['p-opencode'].host, 'opencode.relay.example');
  assert.equal(byId['p-opencode'].hasSpendLimit, true);
  assert.equal(byId['p-opencode'].limitMonthlyUsd, 20);
  assert.equal(byId['p-agy'].isOfficial, true);
  assert.equal(byId['p-gemini'].isCurrent, false);
  assertNoSecrets(all);
});

test('activeProviders tolerates a dangling pointer and missing settings file', (t) => {
  const home = tempHome(t);
  writeJson(home, 'settings.json', { currentProviderClaude: 'ghost-provider' });
  assert.deepEqual(accounts.activeProviders(home), [
    { appType: 'claude', providerId: 'ghost-provider', name: null, category: null, isOfficial: false, host: null },
  ]);
  fs.rmSync(path.join(home, '.cc-switch', 'settings.json'));
  assert.deepEqual(accounts.activeProviders(home), []);
});

test('liveState returns each app mode, proxy route and stack enablement', (t) => {
  const home = tempHome(t);
  writeJson(home, 'live-state.json', {
    version: 1,
    apps: {
      agy: { mode: 'direct' },
      codex: { mode: 'proxy', proxy_route: 'codex-official', stack: { enabled: true, keys: { a: 'secret-id' } } },
      claude: { mode: 'direct', stack: { enabled: false } },
      broken: 'not-an-object',
    },
  });
  const state = accounts.liveState(home);
  assert.equal(state.version, 1);
  assert.deepEqual(state.apps, {
    agy: { mode: 'direct', proxyRoute: null, stackEnabled: false },
    codex: { mode: 'proxy', proxyRoute: 'codex-official', stackEnabled: true },
    claude: { mode: 'direct', proxyRoute: null, stackEnabled: false },
  });
});

test('antigravity-ccswitch adapter serves the CC Switch snapshot without CLI or network', async (t) => {
  const home = tempHome(t);
  const now = Date.parse('2026-12-18T00:05:00Z');
  writeJson(home, 'agy_accounts.json', {
    accounts: { [EMAIL]: agyAccount({ last_quota: { ...agyAccount().last_quota, queriedAt: now - 60 * 1000 } }) },
  });
  const provider = { id: 'provider-1', type: 'antigravity-ccswitch', name: 'Antigravity (CC Switch)' };
  const fetchSnapshot = adapter.createProvider({ clock: () => now });
  const snap = await fetchSnapshot(provider, { home });
  assert.equal(snap.providerId, 'provider-1');
  assert.equal(snap.type, 'antigravity-ccswitch');
  assert.equal(snap.name, 'Antigravity (CC Switch)');
  assert.equal(snap.kind, 'window');
  assert.equal(snap.source, 'ccswitch');
  assert.equal(snap.ok, true);
  assert.equal(snap.stale, false);
  assert.equal(snap.windows.length, 4);
  assert.equal(snap.windows[0].remainingPercent, 75);
  assert.equal(snap.windows[0].usedPercent, 25);
  assertNoSecrets(snap);

  const stale = await adapter.createProvider({ clock: () => now + 121 * 60 * 1000 })(provider, { home });
  assert.equal(stale.ok, true);
  assert.equal(stale.stale, true);

  const missing = await fetchSnapshot(provider, { home: path.join(home, 'no-such-home') });
  assert.equal(missing.ok, false);
  assert.equal(missing.unconfigured, true);
  assert.deepEqual(missing.windows, []);
  assert.equal(missing.providerId, 'provider-1');
  assertNoSecrets(missing);
});
