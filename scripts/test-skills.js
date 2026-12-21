'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const skills = require('../src/main/skills');

// 每个用例独立 home + 随包技能，避免碰到开发和测试机的真实用户目录
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-skills-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const source = path.join(dir, 'source');
  for (const name of skills.SKILLS) {
    fs.mkdirSync(path.join(source, name), { recursive: true });
    fs.writeFileSync(path.join(source, name, 'SKILL.md'), `# ${name}`);
    fs.mkdirSync(path.join(source, name, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(source, name, 'scripts', 'run.js'), `// ${name}`);
  }
  fs.mkdirSync(home, { recursive: true });
  return { dir, home, source };
}

test('list only reports tools whose directory exists, and whether the skill is deployed', (t) => {
  const { home, source } = fixture(t);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.codex'));
  let list = skills.list({ home, source });
  assert.equal(list.find(x => x.id === 'claude').present, true);
  assert.equal(list.find(x => x.id === 'claude').deployed, false);
  assert.equal(list.find(x => x.id === 'zcode').present, false);
  assert.equal(list.filter(x => x.present).length, 2);

  assert.equal(skills.deploy({ home, tools: ['claude', 'zcode'], source }).results.find(r => r.id === 'zcode').ok, false);
  list = skills.list({ home, source });
  assert.equal(list.find(x => x.id === 'claude').deployed, true);
  assert.equal(list.find(x => x.id === 'claude').upToDate, true);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'takeover', 'scripts', 'run.js'), 'utf8'), '// takeover');
  // 本机没有的工具目录不会被创建
  assert.equal(fs.existsSync(path.join(home, '.zcode')), false);
});

test('deploy is idempotent and reports outdated copies until redeployed', (t) => {
  const { home, source } = fixture(t);
  fs.mkdirSync(path.join(home, '.codex'));
  const first = skills.deploy({ home, tools: ['codex'], source });
  assert.equal(first.ok, true);
  assert.equal(skills.deploy({ home, tools: ['codex'], source }).ok, true);

  fs.writeFileSync(path.join(source, 'takeover', 'SKILL.md'), '# takeover v2');
  assert.equal(skills.list({ home, source }).find(x => x.id === 'codex').upToDate, false);
  skills.deploy({ home, tools: ['codex'], source });
  assert.equal(skills.list({ home, source }).find(x => x.id === 'codex').upToDate, true);
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'skills', 'takeover', 'SKILL.md'), 'utf8'), '# takeover v2');
});

test('list reports an outdated handoff skill too, not only takeover', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.codex'));
  skills.deploy({ home, tools: ['codex'], source, backupRoot });
  fs.writeFileSync(path.join(home, '.codex', 'skills', 'handoff', 'SKILL.md'), '# handoff outdated');
  assert.equal(skills.list({ home, source }).find(x => x.id === 'codex').upToDate, false);
  skills.deploy({ home, tools: ['codex'], source, backupRoot });
  assert.equal(skills.list({ home, source }).find(x => x.id === 'codex').upToDate, true);
});

test('remove deletes only handoff and takeover and keeps other skills', (t) => {
  const { home, source } = fixture(t);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.claude', 'skills', 'other'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'skills', 'other', 'SKILL.md'), '# other');
  skills.deploy({ home, tools: ['claude'], source });

  const removed = skills.remove({ home, tools: ['claude'] });
  assert.equal(removed.ok, true);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'handoff')), false);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'takeover')), false);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'skills', 'other', 'SKILL.md'), 'utf8'), '# other');
  assert.equal(skills.list({ home, source }).find(x => x.id === 'claude').deployed, false);
});

test('deploy refuses an incomplete bundled skill set and ignores unknown tool ids', (t) => {
  const { home, source } = fixture(t);
  fs.mkdirSync(path.join(home, '.claude'));
  fs.rmSync(path.join(source, 'handoff'), { recursive: true, force: true });
  assert.throws(() => skills.deploy({ home, tools: ['claude'], source }), /随包技能不完整/);
  assert.equal(skills.deploy({ home, tools: ['not-a-tool'], source: fixture(t).source }).ok, false);
});

test('links owned by another manager are reported and never written through or deleted', (t) => {
  const { home, source, dir } = fixture(t);
  fs.mkdirSync(path.join(home, '.claude', 'skills'), { recursive: true });
  const managed = path.join(dir, 'managed');
  for (const name of skills.SKILLS) {
    fs.mkdirSync(path.join(managed, name), { recursive: true });
    fs.writeFileSync(path.join(managed, name, 'SKILL.md'), `# ${name}`);
  }
  for (const name of skills.SKILLS) fs.symlinkSync(path.join(managed, name), path.join(home, '.claude', 'skills', name), 'junction');

  const listed = skills.list({ home, source }).find(x => x.id === 'claude');
  assert.equal(listed.managed, true);
  assert.equal(listed.deployed, true);

  const deployed = skills.deploy({ home, tools: ['claude'], source });
  assert.equal(deployed.ok, true);
  assert.equal(deployed.results[0].skipped, true);
  assert.equal(fs.readFileSync(path.join(managed, 'takeover', 'SKILL.md'), 'utf8'), '# takeover', '链接目标内容不被覆盖');

  const removed = skills.remove({ home, tools: ['claude'] });
  assert.equal(removed.ok, false);
  assert.match(removed.results[0].error, /外部工具管理/);
  assert.equal(fs.existsSync(path.join(managed, 'handoff', 'SKILL.md')), true, '链接目标不能被删');
  assert.equal(fs.lstatSync(path.join(home, '.claude', 'skills', 'handoff')).isSymbolicLink(), true);
});

function treeFiles(root) {
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const next = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) walk(next);
      else if (e.isFile()) out[next] = fs.readFileSync(path.join(root, rel, e.name), 'utf8');
    }
  };
  if (fs.existsSync(root)) walk('');
  return out;
}

test('deploy backs up customized skills before overwriting', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.codex'));
  skills.deploy({ home, tools: ['codex'], source, backupRoot });
  const custom = '# handoff user copy';
  fs.writeFileSync(path.join(home, '.codex', 'skills', 'handoff', 'SKILL.md'), custom);
  const before = treeFiles(path.join(home, '.codex', 'skills', 'handoff'));

  const redeployed = skills.deploy({ home, tools: ['codex'], source, backupRoot });
  assert.equal(redeployed.ok, true);
  const backups = redeployed.results[0].backups;
  assert.ok(backups && backups.length === 1);
  assert.equal(backups[0].skill, 'handoff');
  assert.deepEqual(treeFiles(backups[0].path), before);
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'skills', 'handoff', 'SKILL.md'), 'utf8'), '# handoff');
});

test('remove backs up customized skills before deleting', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.claude'));
  skills.deploy({ home, tools: ['claude'], source, backupRoot });
  const custom = '# takeover user copy';
  fs.writeFileSync(path.join(home, '.claude', 'skills', 'takeover', 'SKILL.md'), custom);
  const before = treeFiles(path.join(home, '.claude', 'skills', 'takeover'));

  const removed = skills.remove({ home, tools: ['claude'], source, backupRoot });
  assert.equal(removed.ok, true);
  const backups = removed.results[0].backups;
  assert.ok(backups && backups.length === 1);
  assert.equal(backups[0].skill, 'takeover');
  assert.deepEqual(treeFiles(backups[0].path), before);
  assert.equal(fs.existsSync(path.join(home, '.claude', 'skills', 'takeover')), false);
});

test('deploy replaces the managed skill tree exactly and backs up files dropped from the bundle', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.cursor'));
  skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  const extra = path.join(home, '.cursor', 'skills', 'handoff', 'notes.txt');
  fs.writeFileSync(extra, 'user note');

  const first = skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  const backup = first.results[0].backups.find(b => b.skill === 'handoff');
  assert.ok(backup);
  assert.equal(fs.readFileSync(path.join(backup.path, 'notes.txt'), 'utf8'), 'user note');
  assert.equal(fs.existsSync(extra), false, '旧版本遗留文件不能留在已部署的技能里');
  assert.equal(skills.list({ home, source }).find(x => x.id === 'cursor').upToDate, true);
  const again = skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  assert.equal(again.results[0].backups, undefined, '精确覆盖后重复部署不再产生备份');
});

test('deploy does not backup when bundled and target content already match', (t) => {
  const { home, source, dir } = fixture(t);
  const backupRoot = path.join(dir, 'skill-backups');
  fs.mkdirSync(path.join(home, '.cursor'));
  skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  const again = skills.deploy({ home, tools: ['cursor'], source, backupRoot });
  assert.equal(again.ok, true);
  assert.equal(again.results[0].backups, undefined);
  assert.ok(!fs.existsSync(backupRoot) || fs.readdirSync(backupRoot).length === 0);
});

test('a managed handoff and a missing takeover are handled independently', (t) => {
  const { home, source, dir } = fixture(t);
  const root = path.join(home, '.zcode', 'skills');
  const thirdParty = path.join(dir, 'manager', 'handoff');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(thirdParty, { recursive: true });
  fs.writeFileSync(path.join(thirdParty, 'SKILL.md'), 'external version');
  fs.symlinkSync(thirdParty, path.join(root, 'handoff'), 'junction');
  const statuses = () => skills.list({ home, source }).find(r => r.id === 'zcode').skills.map(s => s.status);
  assert.deepEqual(statuses(), ['managed', 'missing']);

  const added = skills.deploy({ home, source, tools: ['zcode'] });
  assert.equal(added.ok, true);
  assert.equal(added.results[0].skills[0].skipped, true);
  assert.deepEqual(statuses(), ['managed', 'current']);
  assert.equal(skills.remove({ home, source, tools: ['zcode'], skills: ['takeover'] }).ok, true);
  assert.deepEqual(statuses(), ['managed', 'missing']);
  assert.equal(fs.readFileSync(path.join(thirdParty, 'SKILL.md'), 'utf8'), 'external version');
});

test('a dangling link is replaced only by an explicit single-skill repair and its original link is saved', (t) => {
  const { home, source, dir } = fixture(t);
  const root = path.join(home, '.zcode', 'skills');
  const link = path.join(root, 'takeover');
  const missingTarget = path.join(dir, 'manager', 'missing');
  fs.mkdirSync(root, { recursive: true });
  fs.symlinkSync(missingTarget, link, 'junction');
  const original = fs.readlinkSync(link);
  const options = { home, source, tools: ['zcode'], skills: ['takeover'] };
  assert.equal(skills.list(options).find(t => t.id === 'zcode').skills[1].status, 'broken-link');
  assert.equal(skills.deploy(options).ok, false);
  assert.equal(skills.remove(options).ok, false);
  assert.throws(() => skills.deploy({ ...options, skills: undefined, repairLink: true }), /单独/);
  assert.equal(fs.readlinkSync(link), original);

  const repaired = skills.deploy({ ...options, repairLink: true });
  assert.ok(repaired.ok, JSON.stringify(repaired));
  assert.equal(fs.readlinkSync(repaired.results[0].backups[0].path), original);
  assert.equal(fs.existsSync(missingTarget), false);
  assert.equal(fs.readFileSync(path.join(link, 'SKILL.md'), 'utf8'), '# takeover');
  assert.equal(skills.deploy({ ...options, repairLink: true }).ok, false, 'stale UI cannot replace a now healthy skill');
});

test('an external skills root is read only, including its missing skills', (t) => {
  const { home, source, dir } = fixture(t);
  const tool = path.join(home, '.zcode');
  const target = path.join(dir, 'shared');
  fs.mkdirSync(tool);
  fs.mkdirSync(target);
  fs.symlinkSync(target, path.join(tool, 'skills'), 'junction');
  const options = { home, source, tools: ['zcode'] };
  assert.deepEqual(skills.list(options).find(r => r.id === 'zcode').skills.map(s => s.status),
    ['managed-incomplete', 'managed-incomplete']);
  assert.equal(skills.deploy(options).ok, false);
  assert.deepEqual(fs.readdirSync(target), []);
});

test('an unreadable skill stays intact while its sibling can deploy', (t) => {
  const { home, source } = fixture(t);
  const locked = path.join(home, '.codex', 'skills', 'handoff', 'SKILL.md');
  fs.mkdirSync(path.dirname(locked), { recursive: true });
  fs.writeFileSync(locked, 'private');
  const original = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', function (file, ...args) {
    if (file === locked) throw Object.assign(new Error('denied'), { code: 'EPERM' });
    return original.call(this, file, ...args);
  });
  const options = { home, source, tools: ['codex'] };
  const row = skills.list(options).find(t => t.id === 'codex');
  assert.equal(row.skills[0].status, 'blocked');
  assert.match(row.skills[0].error, /无权/);
  assert.equal(skills.deploy(options).ok, false);
  assert.equal(skills.remove({ ...options, skills: ['handoff'] }).ok, false);
  assert.equal(fs.readFileSync(locked, 'utf8'), 'private');
  assert.equal(fs.readFileSync(path.join(home, '.codex', 'skills', 'takeover', 'SKILL.md'), 'utf8'), '# takeover');
});

test('a failed replacement restores the original and can be retried', (t) => {
  const { home, source } = fixture(t);
  const dest = path.join(home, '.codex', 'skills', 'handoff');
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, 'notes'), 'preserve me');
  const original = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', function (from, to) {
    if (path.basename(from) === 'next' && to === dest) throw new Error('write failed');
    return original.call(this, from, to);
  });
  const options = { home, source, tools: ['codex'], skills: ['handoff'] };
  assert.equal(skills.list(options).find(r => r.id === 'codex').skills[0].status, 'incomplete');
  assert.equal(skills.deploy(options).ok, false);
  assert.deepEqual(treeFiles(dest), { notes: 'preserve me' });
  mock.mock.restore();
  const retry = skills.deploy(options);
  assert.equal(retry.ok, true);
  assert.deepEqual(treeFiles(retry.results[0].backups[0].path), { notes: 'preserve me' });
  assert.equal(fs.existsSync(path.join(path.dirname(dest), 'takeover')), false);
});
const { createSkillManager } = require('../src/main/skill-manager');

function pmFixture(root) {
  fs.mkdirSync(path.join(root, 'skill', 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"schlenk"}');
  fs.writeFileSync(path.join(root, 'bin', 'schlenk.mjs'), '');
  fs.writeFileSync(path.join(root, 'skill', 'SKILL.md'), '# PM');
  fs.writeFileSync(path.join(root, 'skill', 'scripts', 'team.mjs'), 'import "../../src/board.mjs";');
  fs.writeFileSync(path.join(root, 'src', 'board.mjs'), 'console.log("fixture package");');
}

function managerFixture(t) {
  const { home, source, dir } = fixture(t);
  const globalPmRoot = path.join(dir, 'npm', 'node_modules', 'schlenk');
  const pmRoot = path.join(dir, 'app', 'pm-cli');
  const stateFile = path.join(dir, 'app', 'bundled-skills.json');
  pmFixture(globalPmRoot);
  pmFixture(pmRoot);
  fs.mkdirSync(path.join(home, '.codex', 'skills'), { recursive: true });
  fs.mkdirSync(path.join(home, '.cursor', 'skills'), { recursive: true });
  const options = { home, relayRoot: source, pmRoot, globalPmRoot, stateFile, env: {} };
  return { options, home, source, globalPmRoot, pmRoot, stateFile,
    start: () => createSkillManager(options) };
}

function skillRow(manager, tool, name) {
  return manager.list().find(x => x.id === tool).skills.find(s => s.name === name);
}

function junction(from, to) {
  fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
}

test('switches are independent across tools and skills and survive recreation', t => {
  const { start, home } = managerFixture(t);
  const manager = start();
  const handoff = { tool: 'codex', skill: 'handoff' };
  assert.equal(fs.existsSync(path.join(home, '.codex', 'skills', 'handoff')), false);
  assert.equal(manager.set({ ...handoff, enabled: true }).ok, true);
  assert.equal(manager.set({ tool: 'cursor', skill: 'handoff', enabled: true }).ok, true);
  assert.equal(manager.set({ tool: 'codex', skill: 'takeover', enabled: true }).ok, true);
  assert.equal(start().set({ ...handoff, enabled: false }).ok, true);
  const restarted = start();
  assert.equal(restarted.isDisabled('codex', 'handoff'), true);
  assert.equal(skillRow(restarted, 'codex', 'handoff').enabled, false);
  assert.equal(skillRow(restarted, 'cursor', 'handoff').enabled, true);
  assert.equal(skillRow(restarted, 'codex', 'takeover').enabled, true);
  assert.equal(restarted.set({ ...handoff, enabled: true }).ok, true);
  assert.equal(restarted.isDisabled('codex', 'handoff'), false);
});

test('app PM runs with its package dependencies and disabling leaves the package in place', t => {
  const { pmRoot, start } = managerFixture(t);
  const manager = start();
  const selection = { tool: 'codex', skill: 'pm' };
  assert.equal(manager.set({ ...selection, enabled: true }).ok, true);
  const { execFileSync } = require('node:child_process');
  const row = skillRow(manager, 'codex', 'pm');
  assert.equal(row.enabled, true);
  assert.equal(execFileSync(process.execPath, [path.join(row.path, 'scripts', 'team.mjs')], {
    encoding: 'utf8',
  }).trim(), 'fixture package');
  assert.equal(start().set({ ...selection, enabled: false }).ok, true);
  assert.equal(fs.existsSync(row.path), false);
  assert.equal(fs.existsSync(path.join(pmRoot, 'skill', 'scripts', 'team.mjs')), true);
});

test('official Schlenk links pause and resume per tool without changing target or siblings', t => {
  const { home, globalPmRoot, start, stateFile } = managerFixture(t);
  const manager = start();
  const original = path.join(globalPmRoot, 'skill');
  const codex = path.join(home, '.codex', 'skills', 'pm');
  const cursor = path.join(home, '.cursor', 'skills', 'pm');
  junction(original, codex);
  junction(original, cursor);
  const alias = path.join(path.dirname(codex), 'schlenk');
  const dangling = path.join(path.dirname(codex), 'project-team');
  junction(original, alias);
  junction(path.join(home, 'unknown'), dangling);
  const aliasRaw = fs.readlinkSync(alias);
  const raw = fs.readlinkSync(codex);
  assert.equal(skillRow(manager, 'codex', 'pm').origin, 'schlenk');
  assert.equal(skillRow(manager, 'codex', 'pm').canToggle, true);
  const selection = { tool: 'codex', skill: 'pm' };
  assert.equal(manager.set({ ...selection, enabled: false }).ok, true);
  assert.equal(fs.existsSync(codex), false);
  assert.equal(fs.existsSync(alias), false);
  assert.equal(fs.lstatSync(dangling).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(cursor), original);
  const restarted = start();
  assert.equal(skillRow(restarted, 'codex', 'pm').origin, 'schlenk');
  assert.equal(skillRow(restarted, 'codex', 'pm').enabled, false);
  assert.equal(restarted.set({ ...selection, enabled: false }).ok, true);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8'))['codex/pm'].restoreLink, raw);
  fs.mkdirSync(codex);
  fs.writeFileSync(path.join(codex, 'SKILL.md'), '# external');
  assert.equal(restarted.set({ ...selection, enabled: true }).ok, false);
  assert.equal(fs.readFileSync(path.join(codex, 'SKILL.md'), 'utf8'), '# external');
  fs.rmSync(codex, { recursive: true });
  assert.equal(restarted.set({ ...selection, enabled: true }).ok, true);
  assert.equal(fs.readlinkSync(codex), raw);
  assert.equal(fs.readlinkSync(alias), aliasRaw);
  assert.equal(fs.readFileSync(path.join(original, 'SKILL.md'), 'utf8'), '# PM');
});

test('external same-name skill, modified copy, PM aliases and shared dirs remain untouched', t => {
  const { home, options, globalPmRoot, pmRoot, start } = managerFixture(t);
  const manager = start();
  const selected = { tool: 'codex', skill: 'handoff' };
  assert.equal(manager.set({ ...selected, enabled: true }).ok, true);
  const manifest = path.join(skillRow(manager, 'codex', 'handoff').path, 'SKILL.md');
  fs.writeFileSync(manifest, 'locally modified');
  assert.equal(manager.set({ ...selected, enabled: true }).ok, false);
  assert.equal(manager.set({ ...selected, enabled: false }).ok, false);
  assert.equal(fs.readFileSync(manifest, 'utf8'), 'locally modified');
  const skillsDir = path.join(home, '.codex', 'skills');
  const pm = path.join(skillsDir, 'pm');
  junction(path.join(pmRoot, 'skill'), pm);
  assert.equal(skillRow(manager, 'codex', 'pm').canToggle, false, 'app only controls a link it installed');
  assert.equal(manager.set({ tool: 'codex', skill: 'pm', enabled: false }).ok, false);
  const cursor = path.join(home, '.cursor', 'skills');
  junction(path.join(globalPmRoot, 'skill'), path.join(cursor, 'pm'));
  junction(path.join(pmRoot, 'skill'), path.join(cursor, 'slk'));
  assert.equal(skillRow(manager, 'cursor', 'pm').canToggle, false, 'an unrelated alias still exposes PM');
  const shared = createSkillManager({ ...options, env: { CODEX_HOME: path.join(home, '.cursor') } });
  assert.equal(skillRow(shared, 'codex', 'takeover').canToggle, false);
  assert.equal(skillRow(shared, 'cursor', 'takeover').canToggle, false);
});

test('Antigravity toggles and restores only its dedicated official PM', t => {
  const { home, globalPmRoot, start } = managerFixture(t);
  const original = path.join(globalPmRoot, 'skill');
  const root = path.join(home, '.gemini', 'config', 'skills');
  const target = path.join(root, 'pm');
  const shared = path.join(home, '.agents', 'skills', 'other');
  const gemini = path.join(home, '.gemini', 'skills', 'other');
  for (const dir of [root, shared, gemini]) fs.mkdirSync(dir, { recursive: true });
  for (const dir of [shared, gemini]) fs.writeFileSync(path.join(dir, 'SKILL.md'), '# Other');
  junction(original, target);
  const cursor = path.join(home, '.cursor', 'skills', 'pm');
  junction(original, cursor);
  const raw = fs.readlinkSync(target);
  const manager = start();
  const row = manager.list().find(tool => tool.id === 'antigravity');
  assert.deepEqual(row.skills.map(skill => skill.name), ['pm']);
  assert.equal(row.path, root);
  assert.equal(row.skills[0].origin, 'schlenk');
  assert.equal(row.skills[0].canToggle, true);
  const selection = { tool: 'antigravity', skill: 'pm' };
  assert.equal(manager.set({ ...selection, enabled: false }).ok, true);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.realpathSync(cursor), original);
  const restarted = start();
  assert.equal(skillRow(restarted, 'antigravity', 'pm').enabled, false);
  assert.equal(restarted.set({ ...selection, enabled: true }).ok, true);
  assert.equal(fs.readlinkSync(target), raw);
  for (const dir of [shared, gemini]) assert.equal(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'), '# Other');
});

test('Antigravity preserves overlapping shared or legacy PM and externally owned dedicated PM', t => {
  const { home, globalPmRoot, pmRoot, start } = managerFixture(t);
  const dedicated = path.join(home, '.gemini', 'config', 'skills');
  fs.mkdirSync(dedicated, { recursive: true });
  const target = path.join(dedicated, 'pm');
  const official = path.join(globalPmRoot, 'skill');
  junction(official, target);
  const manager = start();
  const selection = { tool: 'antigravity', skill: 'pm' };
  for (const parts of [['.agents', 'skills', 'pm'], ['.gemini', 'antigravity-cli', 'skills', 'schlenk']]) {
    const collision = path.join(home, ...parts);
    fs.mkdirSync(path.dirname(collision), { recursive: true });
    junction(official, collision);
    assert.equal(skillRow(manager, 'antigravity', 'pm').canToggle, false);
    assert.equal(manager.set({ ...selection, enabled: false }).ok, false);
    assert.equal(fs.realpathSync(collision), official);
    assert.equal(fs.realpathSync(target), official);
    fs.unlinkSync(collision);
  }
  fs.unlinkSync(target);
  junction(path.join(pmRoot, 'skill'), target);
  assert.equal(skillRow(manager, 'antigravity', 'pm').canToggle, false);
  assert.equal(manager.set({ ...selection, enabled: false }).ok, false);
  assert.equal(fs.realpathSync(target), path.join(pmRoot, 'skill'));
});

test('failed switch restores the original location and leaves the saved state intact', t => {
  const { home, globalPmRoot, stateFile, start } = managerFixture(t);
  const original = path.join(globalPmRoot, 'skill');
  const codex = path.join(home, '.codex', 'skills', 'pm');
  junction(original, codex);
  const alias = path.join(path.dirname(codex), 'schlenk');
  junction(original, alias);
  const manager = start();
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === stateFile) throw new Error('state is locked');
    rename(from, to);
  });
  const selection = { tool: 'codex', skill: 'pm' };
  assert.match(manager.set({ ...selection, enabled: false }).error, /state is locked/);
  assert.equal(fs.realpathSync(codex), original);
  assert.equal(fs.realpathSync(alias), original);
  assert.equal(fs.existsSync(stateFile), false);
  mock.mock.restore();
  assert.equal(manager.set({ ...selection, enabled: false }).ok, true);
});
test('official npm Schlenk link remains manageable when npm links the package source', t => {
  const { globalPmRoot, home, start } = managerFixture(t);
  const checkout = path.join(path.dirname(globalPmRoot), 'checkout');
  fs.renameSync(globalPmRoot, checkout);
  junction(checkout, globalPmRoot);
  const link = path.join(home, '.codex', 'skills', 'pm');
  junction(path.join(globalPmRoot, 'skill'), link);
  const alias = path.join(path.dirname(link), 'schlenk');
  junction(path.join(checkout, 'skill'), alias);
  const manager = start();
  assert.equal(skillRow(manager, 'codex', 'pm').origin, 'schlenk');
  assert.equal(manager.set({ tool: 'codex', skill: 'pm', enabled: false }).ok, true);
  assert.equal(start().set({ tool: 'codex', skill: 'pm', enabled: true }).ok, true);
  assert.equal(fs.realpathSync(link), path.join(checkout, 'skill'));
  assert.equal(fs.readlinkSync(alias), path.join(checkout, 'skill'));
});
test('PM and its aliases may directly target the verified npm-linked checkout', t => {
  const { globalPmRoot, home, start } = managerFixture(t);
  const checkout = path.join(path.dirname(globalPmRoot), 'checkout');
  fs.renameSync(globalPmRoot, checkout);
  junction(checkout, globalPmRoot);
  const toolSkills = path.join(home, '.codex', 'skills');
  const main = path.join(toolSkills, 'pm');
  const alias = path.join(toolSkills, 'schlenk');
  const target = path.join(checkout, 'skill');
  junction(target, main);
  junction(target, alias);
  const selection = { tool: 'codex', skill: 'pm' };
  assert.equal(skillRow(start(), 'codex', 'pm').origin, 'schlenk');
  assert.equal(start().set({ ...selection, enabled: false }).ok, true);
  assert.equal(fs.existsSync(main), false);
  assert.equal(fs.existsSync(alias), false);
  assert.equal(start().set({ ...selection, enabled: true }).ok, true);
  assert.equal(fs.readlinkSync(main), target);
  assert.equal(fs.readlinkSync(alias), target);
  fs.unlinkSync(globalPmRoot);
  pmFixture(globalPmRoot);
  assert.equal(skillRow(start(), 'codex', 'pm').canToggle, false);
  assert.equal(start().set({ ...selection, enabled: false }).ok, false);
  assert.equal(fs.readlinkSync(main), target);
  assert.equal(fs.readlinkSync(alias), target);
});
