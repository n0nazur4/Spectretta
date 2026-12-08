'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createProvider, STALE_MS } = require('../src/main/providers/antigravity');
const { TYPE_META, impls } = require('../src/main/providers');

const account = 'a'.repeat(64);
const provider = { id: 'antigravity', type: 'antigravity', name: 'Antigravity' };
const observed = Date.UTC(2026, 11, 8, 11, 10);
// Visible UI Automation text from Desktop 2.38.0, Settings > Models.
function panel() {
  return { accountKey: account, pools: {
    'Gemini Models': ['Weekly Limit Remaining', 'You have used some of your weekly limit, it will fully refresh in 6 days, 4 hours.', '30%',
      'Five Hour Limit Remaining', 'You have used some of your 5-hour limit, it will fully refresh in 4 hours, 43 minutes.', '92%'],
    'Claude and GPT models': ['Weekly Limit Remaining', 'You have used some of your weekly limit, it will fully refresh in 6 days, 15 hours.', '63%',
      'Five Hour Limit Remaining', '100%'],
  } };
}

test('official model pools and independent windows retain percentages, unit and observed resets', async () => {
  assert.equal(TYPE_META.antigravity.family, 'harness');
  assert.equal(typeof impls.antigravity.fetchSnapshot, 'function');
  const snapshot = await createProvider(panel, () => observed)(provider);
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.at, observed);
  assert.equal(snapshot.kind, 'window');
  assert.equal(snapshot.accountKey, account);
  assert.deepEqual(snapshot.windows.map(w => [w.key, w.pool, w.period, w.windowMinutes, w.remainingPercent, w.usedPercent, w.resetsAt]), [
    ['gemini-weekly', 'gemini', 'weekly', 10080, 30, 70, observed / 1000 + 6 * 86400 + 4 * 3600],
    ['gemini-5h', 'gemini', '5h', 300, 92, 8, observed / 1000 + 4 * 3600 + 43 * 60],
    ['claude-gpt-weekly', 'claude-gpt', 'weekly', 10080, 63, 37, observed / 1000 + 6 * 86400 + 15 * 3600],
    ['claude-gpt-5h', 'claude-gpt', '5h', 300, 100, 0, null],
  ]);
  assert.equal(snapshot.fraction, null);
});

test('invalid percentages, missing labels, foreign pools and unknown resets stay unknown', async () => {
  const data = { accountKey: account, pools: { 'Gemini Models': ['99%', 'Weekly Limit Remaining', '120%', 'Five Hour Limit Remaining', 'resets later', '1%'],
    'Unsupported': ['Weekly Limit Remaining', '25%'], 'Claude and GPT models': ['Weekly Limit Remaining', '0%'] } };
  const s = await createProvider(() => data)(provider);
  assert.deepEqual(s.windows.map(w => [w.key, w.exhausted, w.resetsAt]), [['gemini-5h', true, null], ['claude-gpt-weekly', true, null]]);
});

test('shared reads are coalesced and unchanged or ticking UI cannot renew an old observation', async () => {
  let calls = 0, now = observed;
  const data = panel();
  const fetch = createProvider(() => { calls++; return data; }, () => now);
  const [first, other] = await Promise.all([fetch(provider), fetch({ ...provider, id: 'other' })]);
  assert.equal(calls, 1);
  assert.equal(other.providerId, 'other');
  now += 15000;
  assert.equal((await fetch(provider)).at, observed);
  assert.equal(calls, 1);
  now = observed + STALE_MS;
  data.pools['Gemini Models'][4] = 'It will refresh in 4 hours, 33 minutes.';
  const stale = await fetch(provider);
  assert.equal(stale.stale, true);
  assert.equal(stale.at, observed);
  assert.equal(stale.windows[1].resetsAt, first.windows[1].resetsAt);
  assert.equal(calls, 2);
  now += 60000;
  data.pools['Gemini Models'][2] = '20%';
  const changed = await fetch(provider);
  assert.equal(changed.at, now);
  assert.equal(changed.stale, false);
});

test('closed panel, changed account, missing identity and read errors have distinct results', async () => {
  let now = observed, data = panel();
  const fetch = createProvider(() => { if (data instanceof Error) throw data; return data; }, () => now);
  const prior = await fetch(provider);
  assert.equal(prior.accountKey, account);
  for (const [response, reason, discard] of [
    [null, 'panel-closed', false],
    [{ accountKey: account, pools: {} }, 'models-closed', false],
    [{ reason: 'account-unverified' }, 'account-unverified', true],
    [new Error('internal diagnostics'), 'read-failed', false],
  ]) {
    now += 60000; data = response;
    const s = await fetch(provider);
    assert.equal(s.ok, false);
    assert.equal(s.extra.reason, reason);
    assert.equal(s.discardPrevious, discard);
    assert.deepEqual(s.windows, []);
    assert.doesNotMatch(s.error, /internal diagnostics/);
  }
  now += 60000;
  data = { ...panel(), accountKey: 'b'.repeat(64) };
  assert.equal((await fetch(provider)).at, now);
});

test('restarting the app preserves the timestamp of unchanged quotas for the verified account', async () => {
  const first = await createProvider(panel, () => observed)(provider);
  const later = observed + 3600000;
  const old = JSON.parse(JSON.stringify(first));
  const restarted = await createProvider(panel, () => later)(provider, { previousSnapshot: old });
  assert.equal(restarted.at, observed);
  assert.equal(restarted.stale, true);
  assert.deepEqual(restarted.windows, first.windows);
  const switched = await createProvider(panel, () => later)(provider, { previousSnapshot: { ...old, accountKey: 'c'.repeat(64) } });
  assert.equal(switched.at, later);
});

test('the Node reader resolves the Windows PowerShell signature cmdlet from the system module directory', {
  skip: process.platform !== 'win32',
}, async t => {
  const path = require('node:path');
  const { runSystemPowerShell } = require('../src/main/providers/antigravity');
  const inherited = process.env.PSModulePath;
  t.after(() => {
    if (inherited === undefined) delete process.env.PSModulePath;
    else process.env.PSModulePath = inherited;
  });
  const coreModules = path.join(process.env.ProgramFiles, 'PowerShell', '7', 'Modules');
  process.env.PSModulePath = coreModules;
  const output = await runSystemPowerShell([
    "$ErrorActionPreference = 'Stop'",
    '$env:PSModulePath',
    "(Get-AuthenticodeSignature -LiteralPath ([IO.Path]::Combine($PSHOME, 'powershell.exe'))).Status.ToString()",
  ].join('\n'));
  const [modules, status] = output.split(/\r?\n/);
  const systemModules = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules');
  assert.ok(modules.toLowerCase().split(';').includes(systemModules.toLowerCase()));
  assert.ok(!modules.toLowerCase().includes(coreModules.toLowerCase()));
  assert.ok(status, 'the system signature command returned a result');
  assert.equal(process.env.PSModulePath, coreModules, 'the parent process environment stays intact');
});
