'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const { dotSetup } = require('../src/main/dot-setup');

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dot's fixture-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bundle = path.join(tmp, 'resources', 'pm-dot');
  const codex = path.join(tmp, 'codex');
  const skill = path.join(codex, 'skills', 'dot');
  const trust = path.join(codex, 'dot-pm-roots.json');
  const db = path.join(tmp, 'tasks.sqlite');
  const options = { bundle, env: { CODEX_HOME: codex, DOT_QUEUE_DIR: tmp } };
  const files = {};
  const add = (name, body) => {
    write(path.join(bundle, name), body);
    files[name] = createHash('sha256').update(body).digest('hex');
  };
  add('package.json', JSON.stringify({ name: 'schlenk', version: '0.5.1' }));
  add('bin/team.mjs', 'console.log(JSON.stringify([process.env.ELECTRON_RUN_AS_NODE, ...process.argv.slice(2)]))');
  add('src/ticket-dispatch.mjs', 'import "./dot-dispatch.mjs"');
  add('src/dot-dispatch.mjs', '// pm-new');
  add('dot-skill/SKILL.md', 'Dot');
  for (const name of ['dot', 'queue', 'pm', 'activity', 'delivery']) {
    add('dot-skill/scripts/' + name + '.cjs', "throw Error('must never execute')");
  }
  write(path.join(bundle, 'manifest.json'), JSON.stringify({ schemaVersion: 1, version: '0.5.1', files }));
  return { tmp, bundle, codex, skill, trust, db, options };
}

test('status is read-only, enable preserves existing roots and is idempotent', t => {
  const { tmp, bundle, codex, skill, trust, db, options } = fixture(t);
  assert.equal(dotSetup({ ...options, bundle: path.join(tmp, 'missing') }, true).state, 'missing');
  assert.equal(dotSetup(options).state, 'disabled');
  assert.equal(fs.existsSync(codex), false);
  const previous = path.join(tmp, 'legacy');
  write(trust, JSON.stringify([previous]));
  const state = dotSetup(options, true);
  assert.equal(state.state, 'unpaired');
  assert.equal(state.enabled, true);
  assert.equal(state.schlenkVersion, '0.5.1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(skill, 'spectretta.json'))).execPath, process.execPath);
  const root = fs.realpathSync(bundle);
  assert.deepEqual(JSON.parse(fs.readFileSync(trust)), [root, previous]);
  write(path.join(skill, 'SKILL.md'), 'personal');
  assert.deepEqual(dotSetup(options, true), state);
  assert.deepEqual(dotSetup(options), state);
  assert.equal(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'), 'personal');
  assert.deepEqual(JSON.parse(fs.readFileSync(trust)), [root, previous]);
  assert.equal(fs.existsSync(db), false);
});

test('a quick exit resumes discovery without reopening the guide or re-enabling PM', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  const start = source.indexOf('app.whenReady()');
  const code = source.slice(start, source.indexOf('syncConfiguredUsage();', start)) + '\n}); });';
  const opens = [];
  let imports = 0;
  const data = { setupWizardDone: false, components: { pm: false } };
  function boot(finish) {
    const noop = () => {};
    vm.runInNewContext(code, {
      app: { whenReady: () => ({ then: fn => fn() }) }, config: { data, save: noop },
      updateScreenAreas: noop, syncQuotaRoutes: noop, pruneDisabledNotifications: noop,
      refreshComponentStatus: noop, createTray: noop, createPetWindow: noop, checkActivity: noop,
      syncCharRail: noop, updateComponentServices: noop, projectStatus: { pmCliAvailable: () => true },
      openSettings: tab => opens.push(tab), agents: () => [], AGENT_PRESETS: [],
      launcher: { discover: () => ({ then: fn => { if (finish) fn(); } }) },
      autoImportOnFirstRun: enabled => { if (enabled) { imports++; data.setupWizardDone = true; } },
    });
  }
  boot(false);
  assert.deepEqual(opens, ['import']);
  assert.ok(data.firstRunDone && data.setupGuideSeen && !data.setupWizardDone && data.components.pm);
  data.components.pm = false;
  boot(true);
  assert.equal(imports, 1);
  assert.equal(data.components.pm, false);
  boot(true);
  assert.equal(imports, 1);
  assert.deepEqual(opens, ['import']);
});

test('only the settings document in the settings window main frame can invoke Dot IPC', () => {
  const ROOT = path.resolve(__dirname, '..');
  const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
  const section = main.slice(main.indexOf('const fromSettingsWindow ='), main.indexOf("ipcMain.handle('update:state'"));
  const url = pathToFileURL(path.join(ROOT, 'src/renderer/settings.html')).href + '#import';
  const senderFrame = { url }, sender = { mainFrame: senderFrame };
  const handlers = new Map();
  vm.runInNewContext(section, {
    ROOT, path, pathToFileURL, ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    settingsWin: { webContents: sender, isDestroyed: () => false }, homeDir: () => '',
    app: { isPackaged: false }, projectStatus: { cliPath: () => '', globalSchlenkCli: () => '' },
    dotSetup: (_, enable) => enable, bundledSkillManager: () => ({ isDisabled: () => false, isShared: () => false }),
  });
  for (const name of ['dot:enable', 'dot:status']) {
    const invoke = handlers.get(name);
    assert.throws(() => invoke({ sender: { mainFrame: senderFrame }, senderFrame }), /仅设置窗口/);
    assert.throws(() => invoke({ sender, senderFrame: { url } }), /仅设置窗口/);
    senderFrame.url = 'https://example.invalid/settings.html';
    assert.throws(() => invoke({ sender, senderFrame }), /仅设置窗口/);
    senderFrame.url = url;
    assert.equal(invoke({ sender, senderFrame }, { enable: true }), name === 'dot:enable');
  }
});

test('PowerShell command handles spaces and apostrophes without a node command in PATH',
  { skip: process.platform !== 'win32' }, t => {
    const { options } = fixture(t);
    const { cli } = dotSetup(options, true);
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$env:Path=''; $env:ELECTRON_RUN_AS_NODE='prior'; " + cli + " ticket dispatch --host dot; $env:ELECTRON_RUN_AS_NODE"],
    { windowsHide: true, timeout: 15000, encoding: 'utf8' }).trim().split(/\r?\n/);
    assert.deepEqual(JSON.parse(out[0]), ['1', 'ticket', 'dispatch', '--host', 'dot']);
    assert.equal(out[1], 'prior');
  });

test('rejects altered packages, malformed trust and incompatible skills without overwriting', t => {
  const { bundle, codex, trust, skill, options } = fixture(t);
  const badFile = path.join(bundle, 'extra.cjs');
  write(badFile, 'tampered');
  assert.equal(dotSetup(options, true).state, 'error');
  assert.equal(fs.existsSync(codex), false);
  fs.unlinkSync(badFile);
  write(trust, '{broken');
  assert.equal(dotSetup(options, true).state, 'error');
  assert.equal(fs.readFileSync(trust, 'utf8'), '{broken');
  assert.equal(fs.existsSync(skill), false);
  write(trust, '[]');
  const script = path.join(skill, 'scripts', 'dot.cjs');
  write(script, 'personal');
  assert.equal(dotSetup(options, true).state, 'error');
  assert.equal(fs.readFileSync(script, 'utf8'), 'personal');
  assert.equal(fs.readFileSync(trust, 'utf8'), '[]');
  write(path.join(bundle, 'bin', 'team.mjs'), 'changed');
  assert.match(dotSetup(options, true).message, /校验失败/);
});

test('already trusted enhanced Schlenk works before enable, with a read-only queue and no bundled CLI', t => {
  let queue;
  t.after(() => queue?.close());
  const { tmp, bundle, skill, trust, db, options } = fixture(t);
  fs.cpSync(path.join(bundle, 'dot-skill'), skill, { recursive: true });
  write(trust, JSON.stringify([bundle]));
  const local = { ...options, bundle: path.join(tmp, 'missing'), globalCli: path.join(bundle, 'bin', 'team.mjs') };
  assert.equal(dotSetup(local).state, 'unpaired');
  queue = new DatabaseSync(db);
  queue.exec("CREATE TABLE settings(k,v); INSERT INTO settings VALUES('ack','1'); " +
    'CREATE TABLE listeners(slot,active,deadline,beat,session); CREATE TABLE assignments(session,claimed,beat)');
  assert.equal(dotSetup(local).state, 'offline');
  const now = Date.now();
  queue.prepare("INSERT INTO listeners VALUES(1,1,?,?,'session')").run(now + 300000, now);
  const before = fs.readFileSync(db);
  assert.equal(dotSetup(local).state, 'ready');
  assert.deepEqual(fs.readFileSync(db), before);
  queue.prepare('UPDATE listeners SET beat=?').run(now - 140000);
  assert.equal(dotSetup(local).state, 'offline');
  queue.exec('UPDATE listeners SET active=2');
  queue.prepare("INSERT INTO assignments VALUES('session',1,?)").run(now);
  assert.equal(dotSetup(local).state, 'busy');
  queue.exec('UPDATE listeners SET deadline=0');
  assert.equal(dotSetup(local).state, 'offline');
  queue.exec('DROP TABLE listeners');
  assert.equal(dotSetup(local).state, 'error');
  assert.equal(fs.existsSync(path.join(skill, 'spectretta.json')), false);
});
test('individual Dot switch survives restart and guards legacy enable without dropping trust', t => {
  const { tmp, bundle, codex, skill, trust, options } = fixture(t);
  const { createSkillManager } = require('../src/main/skill-manager');
  const start = () => createSkillManager({
    home: tmp, env: options.env, dotRoot: bundle, stateFile: path.join(tmp, 'bundled-skills.json'),
  });
  // Start with the pre-existing installation flow, including generated metadata and trust.
  assert.equal(dotSetup(options, true).enabled, true);
  assert.equal(fs.existsSync(codex), true);
  const savedTrust = fs.readFileSync(trust, 'utf8');
  const selection = { tool: 'codex', skill: 'dot' };
  assert.equal(start().set({ ...selection, enabled: false }).ok, true);
  assert.equal(fs.existsSync(skill), false);
  const restarted = start();
  assert.equal(restarted.isDisabled('codex', 'dot'), true);
  assert.equal(dotSetup({ ...options, skillDisabled: restarted.isDisabled('codex', 'dot') }, true).state, 'disabled');
  assert.equal(fs.existsSync(skill), false);
  assert.equal(fs.readFileSync(trust, 'utf8'), savedTrust);
  assert.equal(restarted.set({ ...selection, enabled: true }).ok, true);
  assert.equal(dotSetup(options).enabled, true);
  assert.equal(fs.readFileSync(trust, 'utf8'), savedTrust);
});

test('Dot trust failure rolls back skill deployment and keeps prior settings', t => {
  const { tmp, bundle, skill, trust, options } = fixture(t);
  write(trust, 'malformed');
  const { createSkillManager } = require('../src/main/skill-manager');
  const stateFile = path.join(tmp, 'bundled-skills.json');
  const manager = createSkillManager({ home: tmp, env: options.env, dotRoot: bundle, stateFile });
  assert.equal(manager.set({ tool: 'codex', skill: 'dot', enabled: true }).ok, false);
  assert.equal(fs.existsSync(skill), false);
  assert.equal(manager.isDisabled('codex', 'dot'), false);
  assert.equal(fs.readFileSync(trust, 'utf8'), 'malformed');
});
