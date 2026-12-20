'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pm = require('../src/main/project-status');
const { installBundledPm } = require('../src/main/components');

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-pm-'));
  const resources = path.join(root, 'resources');
  const userData = path.join(root, 'profile');
  const source = path.join(resources, 'pm-cli');
  const target = path.join(userData, 'pm-cli');
  const old = { APPDATA: process.env.APPDATA, TEAM_PM_CLI: process.env.TEAM_PM_CLI };
  process.env.APPDATA = path.join(root, 'roaming');
  delete process.env.TEAM_PM_CLI;
  t.after(() => {
    pm.setCliPath('');
    pm.setBundledPm(null, userData);
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  function payload(version) {
    for (const name of ['bin/team.mjs', 'bin/schlenk.mjs', 'src/board.mjs', 'skill/pm-rules.json',
      'skill/scripts/team.mjs', 'adapters/codex/install.mjs', 'scripts/check.mjs', 'docs/guide.md', 'services/index.js']) {
      write(path.join(source, name), name + ' ' + version);
    }
    write(path.join(source, 'pm-cli.json'), JSON.stringify({
      schema: 1, source: 'schlenk', full: true, sha256: 'b'.repeat(64), version, appVersion: '1.0.0',
    }));
    write(path.join(source, 'package.json'), JSON.stringify({ name: 'schlenk', version }));
  }
  payload('0.5.1');
  const deploy = () => installBundledPm({ resources, userData });
  return { root, source, target, userData, deploy, payload };
}

test('full Schlenk deploys without global npm and repairs missing or damaged files at the same version', t => {
  const { deploy, userData, target } = fixture(t);
  const bundled = deploy();
  pm.setBundledPm(bundled, userData);
  assert.equal(pm.pmCliAvailable(), true);
  assert.deepEqual(pm.pmCliInfo(userData), {
    cliSource: 'bundled', cliVersion: '0.5.1', cliPath: path.join(target, 'bin', 'schlenk.mjs'),
  });
  const doc = path.join(target, 'docs/guide.md');
  const adapter = path.join(target, 'adapters/codex/install.mjs');
  fs.unlinkSync(doc);
  write(adapter, 'damaged');
  assert.deepEqual(deploy(), bundled);
  assert.equal(fs.readFileSync(doc, 'utf8'), 'docs/guide.md 0.5.1');
  assert.equal(fs.readFileSync(adapter, 'utf8'), 'adapters/codex/install.mjs 0.5.1');
  assert.deepEqual(fs.readdirSync(userData), ['pm-cli']);
});

test('older partial payload is replaced, newer installed release survives rollback and broken resources', t => {
  const { deploy, payload, target, source } = fixture(t);
  deploy();
  const meta = path.join(target, 'pm-cli.json');
  write(meta, JSON.stringify({ schema: 1, appVersion: '1.0.0', source: 'schlenk', version: '0.5.1' }));
  deploy();
  assert.equal(JSON.parse(fs.readFileSync(meta)).full, true);
  payload('0.10.0');
  assert.equal(deploy().version, '0.10.0');
  payload('0.5.1');
  assert.equal(deploy().version, '0.10.0');
  fs.unlinkSync(path.join(source, 'bin/schlenk.mjs'));
  assert.equal(deploy().version, '0.10.0');
  assert.equal(fs.readFileSync(path.join(target, 'bin/schlenk.mjs'), 'utf8'), 'bin/schlenk.mjs 0.10.0');
});

test('interrupted replacement restores the existing CLI and retries on next launch', t => {
  const { deploy, payload, target } = fixture(t);
  const old = deploy();
  payload('0.6.0');
  const rename = fs.renameSync;
  const lock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (from.startsWith(target + '.tmp-') && to === target) throw new Error('busy');
    return rename(from, to);
  });
  assert.deepEqual(deploy(), old);
  assert.equal(fs.readFileSync(old.cli, 'utf8'), 'bin/schlenk.mjs 0.5.1');
  lock.mock.restore();
  assert.equal(deploy().version, '0.6.0');
});

test('old managed paths return to auto selection while explicit paths override it', t => {
  const { deploy, userData, root } = fixture(t);
  const bundled = deploy();
  const env = path.join(root, 'env.mjs');
  const custom = path.join(root, 'custom.mjs');
  write(env, 'env');
  write(custom, 'custom');
  process.env.TEAM_PM_CLI = env;
  pm.setCliPath(bundled.cli);
  assert.equal(pm.setBundledPm(bundled, userData), '');
  assert.equal(pm.pmCliInfo(userData).cliSource, 'environment');
  assert.equal(pm.cliPath(), env);
  pm.setCliPath(custom);
  assert.equal(pm.setBundledPm(bundled, userData), custom);
  assert.equal(pm.pmCliInfo(userData).cliSource, 'custom');
  assert.equal(pm.cliPath(), custom);
  pm.setCliPath('');
  delete process.env.TEAM_PM_CLI;
  assert.equal(pm.cliPath(), bundled.cli);
});

test('global Schlenk wins ties for Dot and is never overwritten', { skip: process.platform !== 'win32' }, t => {
  const { deploy, userData } = fixture(t);
  const global = pm.globalSchlenkCli();
  const pkg = path.join(path.dirname(global), '..', 'package.json');
  const setVersion = version => write(pkg, JSON.stringify({ name: 'schlenk', version }));
  write(global, 'Dot enhanced');
  setVersion('0.4.0');
  const bundled = deploy();
  for (const previous of [pm.globalLegacyPmCli(), global]) {
    pm.setCliPath(previous);
    assert.equal(pm.setBundledPm(bundled, userData), '');
    assert.equal(pm.cliPath(), bundled.cli);
  }
  setVersion('0.5.1');
  assert.equal(pm.cliPath(), global);
  assert.equal(pm.pmCliInfo(userData).cliSource, 'global');
  setVersion('0.10.0');
  assert.equal(pm.cliPath(), global);
  assert.equal(fs.readFileSync(global, 'utf8'), 'Dot enhanced');
  fs.unlinkSync(global);
  assert.equal(pm.cliPath(), bundled.cli);
});
