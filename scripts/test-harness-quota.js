'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { detectQuotaRoutes } = require('../src/main/quota-route');
const hostModel = require('../src/main/host-model');

test('ZCode resolves the current project and provider rule before matching a relay account', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-accounts-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.zcode');
  fs.mkdirSync(path.join(dir, 'cli/db'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'v2'));
  const db = new DatabaseSync(path.join(dir, 'cli/db/db.sqlite'));
  db.exec('create table session(id text, directory text, time_updated integer); create table message(session_id text, time_created integer, data text);');
  const project = path.resolve(home, 'first');
  const other = path.resolve(home, 'second');
  function add(id, cwd, providerId) {
    db.prepare('insert into session values(?,?,?)').run(id, cwd, 101);
    db.prepare('insert into message values(?,?,?)').run(id, 101, JSON.stringify({ role: 'assistant', providerId, modelId: 'gemini-3' }));
    hostModel.clearCache();
  }
  add('a', project, 'google');
  add('b', other, 'alt');
  db.close();
  const baseUrl = 'https://example.invalid/api';
  const providers = ['first', 'second'].map(id => ({ id, type: 'custom', adapter: 'ccswitch-usage', enabled: true, baseUrl, apiKey: id }));
  const rules = [{ providerId: 'alt', key: 'second' }, { providerId: 'google', key: 'first' }].map(({providerId, key}) => ({
    providerId, config: { api: { baseUrl }, access: { apiKey: key } },
  }));
  const save = () => fs.writeFileSync(path.join(dir, 'v2/provider_config.json'), JSON.stringify({ config: { providerConfigRules: { providerRules: rules } } }));
  save();
  const detect = projectRoot => detectQuotaRoutes({ providers }, { home, env: {}, projectRoot }).zcode;
  assert.deepEqual(detect(project), { mode: 'matched', id: 'first' });
  assert.deepEqual(detect(other), { mode: 'matched', id: 'second' });
  const inspect = require('../src/main/tool-registry').inspect;
  const report = inspect({ providers }, {}, { quotaRoutes: { zcode: detect(project) } });
  assert.deepEqual(report.tools.find(t => t.id === 'zcode').providers, [{ id: 'first', name: 'first', enabled: true }]);
  assert.equal(detect().mode, 'unmatched');
  assert.equal(detect(path.resolve(home, 'empty')).mode, 'unmatched');
  rules[1].config.access.apiKey = 'unknown';
  save();
  assert.equal(detect(project).mode, 'unmatched');
  rules.push(rules[1]);
  save();
  assert.equal(detect(project).mode, 'unmatched');
});

test('Pi and OpenCode follow session selections and decline concurrent accounts', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-accounts-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  function write(relative, value) {
    const file = path.join(home, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  }
  const baseUrl = 'https://relay.invalid/v1';
  const projects = [path.join(home, 'project-a'), path.join(home, 'project-b')];
  const ids = ['account-a', 'account-b'];
  const providers = ids.map(id => ({ id, type: 'custom', adapter: 'ccswitch-usage', apiKey: id, baseUrl, enabled: true }));
  write('.pi/agent/settings.json', { defaultProvider: ids[1] });
  write('.pi/agent/models.json', { providers: Object.fromEntries(ids.map(id => [id, { baseUrl, apiKey: id }])) });
  write('.config/opencode/opencode.json', { model: ids[1] + '/model', provider: Object.fromEntries(ids.map(id =>
    [id, { options: { baseURL: baseUrl, apiKey: id } }])) });
  const dbPath = path.join(home, 'opencode.db');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('create table session (id text, directory text, time_updated integer); create table message (session_id text, time_created integer, data text);');
    for (const [i, id] of ids.entries()) {
      write('.pi/agent/sessions/' + id + '/session.jsonl', [
        { type: 'session', cwd: projects[i] }, { type: 'message', message: { role: 'assistant', provider: id } },
      ].map(row => JSON.stringify(row)).join('\n'));
      db.prepare('insert into session values (?,?,?)').run(id, projects[i], 1000 + i);
      db.prepare('insert into message values (?,?,?)').run(id, 1000 + i, JSON.stringify({ role: 'assistant', providerID: id, modelID: 'same-model' }));
    }
  } finally { db.close(); }
  function routes(projectRoot) {
    return detectQuotaRoutes({ providers }, { home, env: { OPENCODE_DB: dbPath }, projectRoot });
  }
  for (const tool of ['pi', 'opencode']) {
    for (const [i, id] of ids.entries()) assert.deepEqual(routes(projects[i])[tool], { mode: 'matched', id });
    assert.deepEqual(routes()[tool], { mode: 'unmatched' });
    assert.deepEqual(routes(path.join(home, 'unknown'))[tool], { mode: 'unmatched' });
  }
});
