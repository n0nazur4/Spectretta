'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { dotSkillSource, registerDotRoot, writeDotMetadata } = require('./dot-setup');

const relaySkills = ['handoff', 'takeover'];
const pmAliases = ['schlenk', 'slk', 'project-team'];
const pmTools = new Set(['claude', 'codex', 'cursor', 'dsh', 'zcode', 'antigravity']);
const tools = [
  ['claude', '.claude', 'Claude Code'],
  ['codex', '.codex', 'Codex'],
  ['dsh', '.dsh', 'DeepSeek Harness'],
  ['gemini', '.gemini', 'Gemini CLI'],
  ['cursor', '.cursor', 'Cursor'],
  ['copilot', '.copilot', 'GitHub Copilot'],
  ['qwen', '.qwen', 'Qwen Code'],
  ['codebuddy', '.codebuddy', 'CodeBuddy'],
  ['workbuddy', '.workbuddy', 'WorkBuddy'],
  ['zcode', '.zcode', 'ZCode'],
  ['trae', '.trae-cn', 'TRAE CN'],
  ['junie', '.junie', 'Junie'],
  ['openclaw', '.openclaw', 'OpenClaw'],
  ['antigravity', path.join('.gemini', 'config'), 'Antigravity'],
];

function stat(file, follow = false) {
  try { return follow ? fs.statSync(file) : fs.lstatSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

function linkedDirectory(directory) {
  for (let dir = directory; ; dir = path.dirname(dir)) {
    const entry = stat(dir);
    if (entry && !entry.isDirectory()) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

// Hash both names and contents so that additional files or edits invalidate ownership.
function fingerprint(directory, omit = '') {
  const hash = createHash('sha256');
  function visit(dir, prefix = '') {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const relative = prefix + entry.name;
      if (relative === omit && entry.isFile()) continue;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        hash.update(JSON.stringify(['directory', relative]));
        visit(absolute, relative + '/');
      } else if (entry.isFile()) {
        const digest = createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
        hash.update(JSON.stringify(['file', relative, digest]));
      } else throw new Error('技能内含外部链接或特殊文件');
    }
  }
  visit(directory);
  return hash.digest('hex');
}

function readState(file) {
  const entry = stat(file);
  if (!entry) return {};
  if (!entry.isFile()) throw new Error('技能开关文件由外部管理');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error('技能开关文件格式无效');
  return state;
}

function writeState(file, data) {
  const temp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

function sourceReady(source) {
  if (!source) return false;
  return stat(source)?.isDirectory() && stat(path.join(source, 'SKILL.md'))?.isFile();
}

function legacyDotMatches(target, source) {
  const metadata = path.join(target, 'spectretta.json');
  if (!stat(metadata)?.isFile() || fingerprint(target, 'spectretta.json') !== fingerprint(source)) return false;
  try {
    const { execPath, cli, ...other } = JSON.parse(fs.readFileSync(metadata, 'utf8'));
    const expected = path.join(path.dirname(source), 'bin', 'team.mjs');
    return !Object.keys(other).length && path.isAbsolute(execPath || '') && path.isAbsolute(cli || '') &&
      path.relative(process.execPath, execPath) === '' && path.relative(fs.realpathSync(expected), cli) === '';
  } catch { return false; }
}

function pmReady(root) {
  return root && sourceReady(path.join(root, 'skill')) &&
    stat(path.join(root, 'skill', 'scripts', 'team.mjs'))?.isFile() &&
    stat(path.join(root, 'src', 'board.mjs'))?.isFile();
}

function officialPmLink(globalPmRoot, link) {
  if (!globalPmRoot || !path.isAbsolute(link || '')) return false;
  try {
    const skill = path.join(globalPmRoot, 'skill');
    return pmReady(globalPmRoot) &&
      JSON.parse(fs.readFileSync(path.join(globalPmRoot, 'package.json'), 'utf8')).name === 'schlenk' &&
      stat(path.join(globalPmRoot, 'bin', 'schlenk.mjs'))?.isFile() &&
      path.relative(fs.realpathSync(skill), fs.realpathSync(link)) === '';
  } catch { return false; }
}

function inspectPmAliases(root, globalPmRoot) {
  const links = {};
  let conflict = false, exposed = false;
  for (const alias of pmAliases) {
    const location = path.join(root, alias);
    const entry = stat(location);
    if (!entry) continue;
    const followed = stat(location, true);
    if (entry.isSymbolicLink() && !followed) continue; // Preserve unrelated dangling links.
    const manifest = followed?.isDirectory() && stat(path.join(location, 'SKILL.md'), true);
    if (manifest?.isFile() && manifest.size) exposed = true;
    const link = entry.isSymbolicLink() && fs.readlinkSync(location);
    if (link && officialPmLink(globalPmRoot, link)) links[alias] = link;
    else conflict = true;
  }
  return { links, conflict, exposed };
}

function restorePmLinks(root, globalPmRoot, record) {
  if (!officialPmLink(globalPmRoot, record.restoreLink)) throw new Error('原 Schlenk 安装已移动或缺失');
  const links = { pm: record.restoreLink };
  for (const [alias, link] of Object.entries(record.restoreAliases || {})) {
    if (!pmAliases.includes(alias) || !officialPmLink(globalPmRoot, link) || stat(path.join(root, alias))) {
      throw new Error('原 Schlenk 技能别名已变化或路径已占用');
    }
    links[alias] = link;
  }
  return links;
}

function createSkillManager({
  home, stateFile, relayRoot, pmRoot, globalPmRoot, dotRoot, env = process.env, allowRelay = true,
}) {
  const codexHome = path.isAbsolute(env.CODEX_HOME || '') ? env.CODEX_HOME : path.join(home, '.codex');
  const rows = tools.map(([id, dir, name]) => {
    const toolHome = id === 'codex' ? codexHome : path.join(home, dir);
    const root = path.join(toolHome, 'skills');
    const names = id === 'antigravity' ? [] : [...relaySkills];
    if (pmTools.has(id)) names.push('pm');
    if (id === 'codex') names.push('dot');
    return { id, dir, name, root, toolHome, names };
  });
  function sharedRoot(tool) {
    return rows.some(other =>
      other !== tool && path.relative(tool.root, other.root) === '');
  }

  const sources = {
    handoff: relayRoot && path.join(relayRoot, 'handoff'),
    takeover: relayRoot && path.join(relayRoot, 'takeover'),
    pm: pmRoot && path.join(pmRoot, 'skill'),
    dot: dotRoot && path.join(dotRoot, 'dot-skill'),
  };

  function recordKey(tool, name) { return tool.id + '/' + name; }

  function inspect(tool, name, state) {
    const target = path.join(tool.root, name);
    const source = sources[name];
    const record = state[recordKey(tool, name)];
    const item = { name, path: target, deployed: false, enabled: false, canToggle: false, managed: false };
    try {
      const restore = name === 'pm' && record?.path === target && record.restoreLink;
      const available = name === 'pm' ? pmReady(pmRoot) : sourceReady(source);
      const entry = stat(target);
      if (!entry && restore) item.origin = 'schlenk';
      const manifest = stat(path.join(target, 'SKILL.md'), true);
      item.deployed = !!manifest?.isFile() && manifest.size > 0;
      item.enabled = item.deployed;
      if (linkedDirectory(tool.root) || sharedRoot(tool)) {
        return { ...item, managed: true, status: item.deployed ? 'managed' : 'managed-incomplete', error: '技能目录为共享位置或由外部管理' };
      }
      const official = name === 'pm' && entry?.isSymbolicLink() && officialPmLink(globalPmRoot, fs.readlinkSync(target));
      if (name === 'pm') {
        if (official) item.origin = 'schlenk';
        const aliases = inspectPmAliases(tool.root, globalPmRoot);
        if (tool.id === 'antigravity') {
          const externalRoots = [
            path.join(home, '.agents', 'skills'),
            path.join(home, '.gemini', 'skills'),
            path.join(home, '.gemini', 'antigravity-cli', 'skills'),
            path.join(home, '.gemini', 'antigravity', 'skills'),
          ];
          const external = externalRoots.map(root => {
            const pm = path.join(root, 'pm');
            const externalAliases = inspectPmAliases(root, globalPmRoot);
            return {
              conflict: !!stat(pm) || externalAliases.conflict || Object.keys(externalAliases.links).length > 0,
              exposed: externalAliases.exposed || stat(path.join(pm, 'SKILL.md'), true)?.isFile(),
            };
          });
          if (external.some(entry => entry.conflict) || aliases.conflict || Object.keys(aliases.links).length) {
            const exposed = aliases.exposed || external.some(entry => entry.exposed);
            return { ...item, deployed: item.deployed || exposed, enabled: item.enabled || exposed,
              managed: true, status: 'managed', error: '共享或兼容目录内有 PM，或专用目录内有 PM 别名，已保留原文件' };
          }
        }
        if (aliases.conflict || !official && Object.keys(aliases.links).length) {
          return { ...item, deployed: item.deployed || aliases.exposed, enabled: item.enabled || aliases.exposed,
            managed: true, status: 'managed', error: '此工具的 PM 技能别名存在冲突，已保留原文件' };
        }
      }
      if (!entry) {
        if (restore) {
          try {
            restorePmLinks(tool.root, globalPmRoot, record);
            return { ...item, canToggle: true, status: 'missing' };
          } catch (error) {
            return { ...item, managed: true, status: 'unavailable', error: error.message };
          }
        }
        const canToggle = !!stat(tool.toolHome)?.isDirectory() && available &&
          (allowRelay || !relaySkills.includes(name));
        return { ...item, canToggle, status: available ? 'missing' : 'unavailable',
          ...(!canToggle && { error: '需要本机工具目录和相应的随附技能资源' }) };
      }
      if (entry.isSymbolicLink()) {
        const link = fs.readlinkSync(target);
        const owned = name === 'pm' && (official || record?.path === target && record.link === link);
        const status = item.deployed ? owned ? 'current' : 'managed' : 'broken-link';
        return { ...item, status, managed: !owned, canToggle: owned, enabled: owned || item.enabled,
          ...(!owned && { error: '此技能链接由外部工具管理' }) };
      }
      if (!entry.isDirectory()) return { ...item, status: 'blocked', error: '同名路径不是技能目录' };
      const content = fingerprint(target);
      const tracked = record?.path === target && record.hash === content;
      const pristine = available && (name === 'dot' ? legacyDotMatches(target, source) :
        relaySkills.includes(name) && content === fingerprint(source));
      const owned = tracked || pristine;
      return { ...item, status: pristine || tracked ? 'current' : item.deployed ? 'outdated' : 'external',
        canToggle: owned, ...(!owned && { error: '同名技能由外部提供或已修改，已保留原文件' }) };
    } catch (error) {
      return { ...item, managed: true, status: 'blocked', error: error.message };
    }
  }

  function list() {
    let state = {}, stateError;
    try { state = readState(stateFile); } catch (error) { stateError = error.message; }
    return rows.map(tool => {
      const skills = tool.names.map(name => {
        const item = inspect(tool, name, state);
        return stateError ? { ...item, canToggle: false, error: stateError } : item;
      });
      return { id: tool.id, name: tool.name, dir: tool.dir, path: tool.root, skills,
        present: fs.existsSync(tool.toolHome), deployed: skills.some(item => item.deployed),
        managed: skills.some(item => item.managed), upToDate: skills.every(item => item.status === 'current') };
    });
  }

  function set({ tool: id, skill: name, enabled } = {}) {
    const tool = rows.find(row => row.id === id);
    if (!tool?.names.includes(name) || typeof enabled !== 'boolean') throw new Error('请选择有效的工具和随附技能');
    try {
      const state = readState(stateFile);
      const key = recordKey(tool, name);
      const item = inspect(tool, name, state);
      const target = item.path;
      const source = sources[name];
      if (!item.canToggle && !(item.status === 'unavailable' && !enabled && !stat(target) && state[key]?.disabled)) {
        throw new Error(item.error || '技能无法更改');
      }
      if (!enabled && !stat(target)) {
        if (!state[key]?.disabled || state[key].path !== target) {
          writeState(stateFile, { ...state, [key]: { path: target, disabled: true } });
        }
        return { ok: true };
      }
      if (enabled && item.enabled) {
        if (name === 'dot') registerDotRoot(dotRoot, tool.toolHome);
        if (state[key]?.disabled) {
          const next = { ...state };
          delete next[key];
          writeState(stateFile, next);
        }
        return { ok: true };
      }
      const stage = fs.mkdtempSync(path.join(tool.toolHome, '.spectretta-skill-'));
      const staged = path.join(stage, name);
      const moved = [];
      let saved = false;
      let preserveStage = false;
      try {
        const next = { path: target, disabled: !enabled };
        let entries = [name];
        if (enabled) {
          if (name === 'pm') {
            const restore = item.origin === 'schlenk';
            const links = restore ? restorePmLinks(tool.root, globalPmRoot, state[key]) : { pm: fs.realpathSync(source) };
            entries = Object.keys(links);
            for (const [entry, link] of Object.entries(links)) {
              fs.symlinkSync(link, path.join(stage, entry), process.platform === 'win32' ? 'junction' : 'dir');
            }
            if (!restore) next.link = fs.readlinkSync(staged);
          } else {
            const verifiedDot = name === 'dot' ? dotSkillSource(dotRoot) : '';
            fs.cpSync(verifiedDot || source, staged, { recursive: true });
            if (fingerprint(staged) !== fingerprint(source)) throw new Error('随包技能复制校验失败');
            if (verifiedDot) writeDotMetadata(path.dirname(verifiedDot), staged);
            next.hash = fingerprint(staged);
          }
          const current = inspect(tool, name, state);
          if (!current.canToggle || current.status !== item.status || stat(target)) {
            throw new Error('技能路径已变化，请重新检测');
          }
          fs.mkdirSync(tool.root, { recursive: true });
        } else {
          const current = inspect(tool, name, state);
          if (!current.canToggle || current.status !== item.status || current.origin !== item.origin) {
            throw new Error('技能状态已变化，请重新检测');
          }
          if (item.origin === 'schlenk') {
            next.restoreLink = fs.readlinkSync(target);
            next.restoreAliases = inspectPmAliases(tool.root, globalPmRoot).links;
            entries = [...Object.keys(next.restoreAliases), name];
          }
        }
        for (const entry of entries) {
          const destination = path.join(tool.root, entry);
          const pending = path.join(stage, entry);
          if (enabled && stat(destination)) throw new Error('技能路径已被占用');
          if (!enabled && entry !== name && fs.readlinkSync(destination) !== next.restoreAliases[entry]) {
            throw new Error('Schlenk 技能别名已变化');
          }
          fs.renameSync(enabled ? pending : destination, enabled ? destination : pending);
          moved.push({ destination, pending });
        }
        writeState(stateFile, { ...state, [key]: next });
        saved = true;
        if (enabled && name === 'dot') registerDotRoot(dotRoot, tool.toolHome);
        return { ok: true };
      } catch (error) {
        for (const { destination, pending } of moved.reverse()) {
          try {
            if (!enabled && (linkedDirectory(tool.root) || stat(destination))) throw new Error('目标已占用');
            fs.renameSync(enabled ? destination : pending, enabled ? pending : destination);
          } catch { preserveStage = true; }
        }
        if (saved) writeState(stateFile, state);
        if (preserveStage) throw new Error(error.message + '；请核对技能路径与暂存目录 ' + stage);
        throw error;
      } finally {
        if (!preserveStage) {
          for (const entry of fs.readdirSync(stage, { withFileTypes: true })) {
            if (entry.isSymbolicLink()) fs.unlinkSync(path.join(stage, entry.name));
          }
          fs.rmSync(stage, { recursive: true, force: true });
        }
      }
    } catch (error) { return { ok: false, error: error.message }; }
  }

  function isDisabled(id, name) {
    const tool = rows.find(row => row.id === id);
    const record = readState(stateFile)[id + '/' + name];
    return !!record?.disabled && record.path === path.join(tool.root, name);
  }

  function isShared(id) {
    const tool = rows.find(row => row.id === id);
    return sharedRoot(tool) || linkedDirectory(tool.root);
  }

  return { list, set, isDisabled, isShared };
}

module.exports = { createSkillManager, relaySkills };
