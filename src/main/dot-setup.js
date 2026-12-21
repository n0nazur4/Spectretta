'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const skillFiles = ['SKILL.md', ...['dot', 'pm', 'queue', 'activity', 'delivery'].map(name => 'scripts/' + name + '.cjs')];
const required = ['package.json', 'bin/team.mjs', 'src/dot-dispatch.mjs', 'src/ticket-dispatch.mjs',
  ...skillFiles.map(name => 'dot-skill/' + name)];
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const same = (a, b) => path.relative(a, b) === '';
const quote = s => "'" + s.replaceAll("'", "''") + "'";

// Run only on an explicit user command. Restore the calling PowerShell's Electron mode afterwards.
function command(root) {
  return "& { $prev=$env:ELECTRON_RUN_AS_NODE; try { $env:ELECTRON_RUN_AS_NODE='1'; & " +
    quote(process.execPath) + ' --no-warnings ' + quote(path.join(root, 'bin', 'team.mjs')) +
    ' @args | ForEach-Object { $_ } } finally { $env:ELECTRON_RUN_AS_NODE=$prev } }';
}

function enhancedVersion(root) {
  try {
    const pkg = JSON.parse(read(path.join(root, 'package.json')));
    if (pkg.name === 'schlenk' && typeof pkg.version === 'string' &&
        fs.statSync(path.join(root, 'bin', 'team.mjs')).isFile() &&
        read(path.join(root, 'src', 'ticket-dispatch.mjs')).includes('dot-dispatch.mjs') &&
        read(path.join(root, 'src', 'dot-dispatch.mjs')).includes('pm-new')) return pkg.version;
  } catch {}
  return '';
}

// Trust the packaged directory itself. Never copy an unverified working directory into a trusted root.
function verifyBundle(root) {
  const manifest = JSON.parse(read(path.join(root, 'manifest.json')));
  const { files, version } = manifest;
  if (manifest.schemaVersion !== 1 || !version || !required.every(name => Object.hasOwn(files, name))) return false;
  const seen = new Set();
  function walk(folder, prefix) {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      const key = prefix + entry.name;
      if (entry.isDirectory()) walk(file, key + '/');
      else if (!entry.isFile()) throw new Error('link');
      else if (key !== 'manifest.json' && key !== '.gitattributes') {
        if (files[key] !== digest(file)) throw new Error('checksum');
        seen.add(key);
      }
    }
  }
  walk(root, '');
  return seen.size === Object.keys(files).length && enhancedVersion(root) === version;
}

function readRoots(file) {
  try {
    if (!fs.lstatSync(file).isFile()) throw new Error('link');
    const raw = read(file);
    const roots = JSON.parse(raw);
    if (!Array.isArray(roots) || roots.some(root => typeof root !== 'string' || !path.isAbsolute(root))) throw new Error('format');
    return { raw, roots };
  } catch (e) {
    if (e.code === 'ENOENT') return { raw: null, roots: [] };
    throw new Error('请检查 dot-pm-roots.json 的格式和权限，已保留原文件。');
  }
}

function register(file, previous, root) {
  if (previous.roots.some(item => same(item, root))) return;
  const tmp = file + '.' + randomUUID();
  try {
    // Put the new root first. Older Dot releases call realpath on every entry until the first match.
    fs.writeFileSync(tmp, JSON.stringify([root, ...previous.roots], null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (readRoots(file).raw !== previous.raw) throw new Error('changed');
    if (previous.raw === null) fs.linkSync(tmp, file);
    else fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function dotSkillSource(bundle) {
  try {
    if (!fs.lstatSync(bundle).isDirectory() || !verifyBundle(bundle)) throw new Error('invalid');
    return path.join(fs.realpathSync(bundle), 'dot-skill');
  } catch {
    throw new Error('Dot 增强包校验失败，请检查安装文件。');
  }
}

function writeDotMetadata(root, skill) {
  fs.writeFileSync(path.join(skill, 'spectretta.json'), JSON.stringify({
    execPath: process.execPath, cli: path.join(root, 'bin', 'team.mjs'),
  }, null, 2), { flag: 'wx' });
}

function registerDotRoot(bundle, codex) {
  const root = path.dirname(dotSkillSource(bundle));
  checkSkillDirectory(path.join(codex, 'skills'));
  const trust = path.join(codex, 'dot-pm-roots.json');
  register(trust, readRoots(trust), root);
}

function checkSkillDirectory(directory) {
  for (let dir = directory; ; dir = path.dirname(dir)) {
    const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error('link');
    if (path.dirname(dir) === dir) return;
  }
}

function installSkill(root, skill) {
  const dir = path.dirname(skill);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error('link');
  const stage = fs.mkdtempSync(path.join(dir, '.dot-'));
  try {
    fs.mkdirSync(path.join(stage, 'scripts'));
    for (const name of skillFiles) fs.copyFileSync(path.join(root, 'dot-skill', name), path.join(stage, name));
    writeDotMetadata(root, stage);
    fs.renameSync(stage, skill);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

// dot.cjs health also initializes and migrates its database. A settings refresh must never do that.
function queueState(file) {
  if (!fs.existsSync(file)) return 'unpaired';
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=150');
    if (!db.prepare("SELECT v FROM settings WHERE k='ack'").get()?.v) return 'unpaired';
    const row = db.prepare('SELECT active,beat,deadline,session FROM listeners WHERE slot=1').get();
    const now = Date.now();
    if (!row?.active || !(row.deadline > now)) return 'offline';
    if (row.active === 2) {
      const task = db.prepare('SELECT beat FROM assignments WHERE session=? ORDER BY claimed DESC,rowid DESC LIMIT 1').get(row.session);
      return Math.max(row.beat || 0, task?.beat || 0) + 120000 > now ? 'busy' : 'offline';
    }
    return row.active === 1 && row.beat + 10000 > now ? 'ready' : 'offline';
  } finally { db.close(); }
}

const messages = {
  missing: '未找到 Dot 增强包，请检查安装文件。',
  disabled: 'Dot 增强包可用，启用后可在 Codex 中配对。',
  unpaired: '请在 Codex 中使用 $dot 配对并连接本机接单端。',
  offline: '已配对，请在 Codex 中使用 $dot 连接本机接单端。',
  busy: '本机接单端正在处理工单。',
  ready: '本机接单端在线，可以接单。',
  error: '无法读取本机接单状态，请检查 Dot 队列和权限。',
};

function dotSetup({
  bundle, activeCli, globalCli, home = os.homedir(), env = process.env, skillDisabled = false, skillReadOnly = false,
}, enable = false) {
  const codex = env.CODEX_HOME || path.join(home, '.codex');
  const skill = path.join(codex, 'skills', 'dot');
  const trust = path.join(codex, 'dot-pm-roots.json');
  const queue = path.join(env.DOT_QUEUE_DIR || path.join(env.LOCALAPPDATA || home, 'CodexDotQueue'), 'tasks.sqlite');
  let enabled = false, schlenkVersion = '', cli = '';
  const result = (state, message = messages[state]) => ({ schlenkVersion, enhanced: !!schlenkVersion, enabled, state, message, cli });
  if (!path.isAbsolute(codex)) return result('error', 'Codex 用户目录必须是绝对路径。');
  if (skillDisabled && enable) return result('disabled', '已在随附技能中关闭 Dot，请在那里重新启用。');
  if (skillReadOnly && enable) return result('error', 'Codex 技能目录为共享位置或由外部管理。');
  let previous;
  try { previous = readRoots(trust); }
  catch (e) { return result('error', e.message); }
  try {
    const installed = fs.lstatSync(skill, { throwIfNoEntry: false });
    const hasSkill = installed?.isDirectory() && skillFiles.every(name =>
      fs.lstatSync(path.join(skill, name), { throwIfNoEntry: false })?.isFile());
    // Only recognize the configured or default local Schlenk. Never run a script named in user metadata.
    if (hasSkill) {
      for (const candidate of [activeCli, globalCli]) {
        if (!candidate || !fs.existsSync(candidate)) continue;
        const root = path.dirname(path.dirname(fs.realpathSync(candidate)));
        if (same(root, bundle) || !previous.roots.some(item => same(item, root))) continue;
        schlenkVersion = enhancedVersion(root);
        if (schlenkVersion) {
          enabled = true;
          cli = command(root);
          return result(queueState(queue));
        }
      }
    }
    if (!fs.existsSync(bundle)) return result('missing');
    let root;
    try { root = path.dirname(dotSkillSource(bundle)); }
    catch (error) { return result('error', error.message); }
    schlenkVersion = enhancedVersion(root);
    if (installed && (!hasSkill || !skillFiles.slice(1).every(name =>
      digest(path.join(skill, name)) === digest(path.join(root, 'dot-skill', name))))) {
      return result('error', '已有不同版本的 Dot 技能，已保留原文件。请先核对 Codex 的 skills/dot 目录。');
    }
    if (enable) {
      checkSkillDirectory(path.dirname(skill));
      if (!installed) installSkill(root, skill);
      try { register(trust, previous, root); }
      catch (error) {
        if (!installed) fs.rmSync(skill, { recursive: true, force: true });
        throw error;
      }
    } else if (!installed || !previous.roots.some(item => same(item, root))) return result('disabled');
    enabled = true;
    cli = command(root);
    return result(queueState(queue));
  } catch {
    return enabled ? result('error') : result('error', '无法启用 Dot，请检查 Codex 技能目录和信任文件的权限。');
  }
}

module.exports = { dotSetup, dotSkillSource, registerDotRoot, writeDotMetadata };
