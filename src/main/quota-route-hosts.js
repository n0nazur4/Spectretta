'use strict';
// 各宿主工具（Claude/Codex/Gemini/OpenCode/Pi/Qoder/自定义适配器）的配置读取。
const fs = require('node:fs');
const path = require('node:path');
const hostModel = require('./host-model');
const ccUsage = require('./cc-switch-usage');
const { pickPath, parseEnv } = require('./providers/util');

const MANUAL = { mode: 'manual' };
const OFFICIAL = { mode: 'official' };
const UNMATCHED = { mode: 'unmatched' };
const DIRECT = { mode: 'direct' };

function readText(file) {
  try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); }
  catch (err) { return err.code === 'ENOENT' ? undefined : null; }
}

function readJson(file) {
  const text = readText(file);
  if (text == null) return text;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (_) { return null; }
}

function urlFor(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch (_) { return null; }
}

function readClaude(activity, home, env) {
  const files = [
    activity.claudeSettingsPath,
    activity.claudeDir && path.join(activity.claudeDir, 'settings.json'),
    env.CLAUDE_CONFIG_DIR && path.join(env.CLAUDE_CONFIG_DIR, 'settings.json'),
    path.join(home, '.claude', 'settings.json'),
  ].filter(Boolean);
  for (const file of new Set(files)) {
    const settings = readJson(file);
    if (settings === undefined) continue;
    if (!settings) return UNMATCHED;
    const selected = settings.env || {};
    const configured = selected.ANTHROPIC_BASE_URL;
    const baseUrl = configured ?? env.ANTHROPIC_BASE_URL;
    const key = selected.ANTHROPIC_AUTH_TOKEN || selected.ANTHROPIC_API_KEY
      || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY;
    if (!baseUrl || urlFor(baseUrl)?.origin === 'https://api.anthropic.com') return OFFICIAL;
    return { baseUrl, key, dir: path.dirname(file), switchFile: 'claude-code.json' };
  }
  return env.ANTHROPIC_BASE_URL
    ? { baseUrl: env.ANTHROPIC_BASE_URL, key: env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY }
    : MANUAL;
}

function tomlSections(text) {
  const sections = new Map([['', Object.create(null)]]);
  let section = sections.get('');
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[\s*([^\]]+)\s*\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      const key = header[1].trim().replace(/["']/g, '');
      section = Object.create(null);
      sections.set(key, section);
      continue;
    }
    const value = /^\s*([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')\s*(?:#.*)?$/.exec(line);
    if (value) section[value[1]] = value[2] ?? value[3];
  }
  return sections;
}

function readCodex(activity, providers, home, env, projectRoot) {
  const dir = env.CODEX_HOME || activity.codexDir || providers.find((p) => p?.type === 'codex' && p.codexHome)?.codexHome
    || path.join(home, '.codex');
  const text = readText(path.join(dir, 'config.toml'));
  if (text === null) return UNMATCHED;
  const manifest = tomlSections(text || '');
  const root = manifest.get('');
  const profile = root.profile ? manifest.get('profiles.' + root.profile) : null;
  const observedModel = require('./harness-model').read({
    harness: 'codex', projectRoot, home, latestMain: !projectRoot,
    dirs: { codexSessionsDir: path.join(dir, 'sessions') },
  })?.model;
  // A locked project or the latest main session wins. When it is unavailable,
  // use Codex's selected profile/root model as explicit local config evidence.
  // A ccs prefix alone is never enough. CC Switch must confirm the account
  // through successful proxy records for that exact model.
  const selectedModel = observedModel || profile?.model || root.model || '';
  if (typeof selectedModel === 'string' && /^ccs-[\w./:+-]+$/i.test(selectedModel)) {
    const providerId = ccUsage.codexProxyProvider(home, selectedModel, providers);
    return providerId ? { mode: 'matched', id: providerId } : UNMATCHED;
  }
  const observed = require('./harness-model').codexSessionProvider(home, dir, projectRoot);
  if (observed === null) return UNMATCHED;
  const id = observed || profile?.model_provider || root.model_provider || 'openai';
  const selected = manifest.get('model_providers.' + id);
  // 进程环境只补 openai 默认端点；自定义 provider 使用其选中的配置。
  const configuredBaseUrl = selected?.base_url;
  const envOnly = !configuredBaseUrl && id === 'openai' && !!env.OPENAI_BASE_URL;
  const baseUrl = configuredBaseUrl || (envOnly ? env.OPENAI_BASE_URL : undefined);
  if (!baseUrl) return id === 'openai' ? (text === undefined ? MANUAL : OFFICIAL) : UNMATCHED;
  if (urlFor(baseUrl)?.origin === 'https://api.openai.com') return OFFICIAL;
  const key = selected?.env_key ? env[selected.env_key]
    : selected?.experimental_bearer_token || (envOnly ? env.OPENAI_API_KEY : readJson(path.join(dir, 'auth.json'))?.OPENAI_API_KEY);
  return { baseUrl, key, dir, switchFile: 'codex.json' };
}

function readGemini(activity, providers, home, env) {
  const saved = providers.find((p) => p?.type === 'gemini' && (p.geminiDir || p.envPath));
  const dir = activity.geminiDir || saved?.geminiDir || path.join(home, '.gemini');
  const text = readText((!activity.geminiDir && saved?.envPath) || path.join(dir, '.env'));
  if (text === null) return UNMATCHED;
  const values = parseEnv(text);
  const baseUrl = env.GOOGLE_GEMINI_BASE_URL || env.GEMINI_BASE_URL
    || values.GOOGLE_GEMINI_BASE_URL || values.GEMINI_BASE_URL;
  const key = env.GEMINI_API_KEY || env.GOOGLE_API_KEY || values.GEMINI_API_KEY || values.GOOGLE_API_KEY;
  const auth = readJson(path.join(dir, 'settings.json'))?.security?.auth?.selectedType;
  if (auth === 'oauth-personal') return OFFICIAL;
  if ((!baseUrl || urlFor(baseUrl)?.hostname === 'generativelanguage.googleapis.com')
    && (auth === 'gemini-api-key' || (!auth && key))) return DIRECT;
  if (!baseUrl) return MANUAL;
  if (urlFor(baseUrl)?.origin === 'https://generativelanguage.googleapis.com') return OFFICIAL;
  return { baseUrl, key };
}

// Qoder 没有可读的账号配置，额度源就是启用的 type:'qoder'（默认 id 'qoder'）。
// 多个同时启用时不猜，交回手动；当前工具 qoder 就不会误挂别人的额度。
function readQoder(providers) {
  const list = (Array.isArray(providers) ? providers : [])
    .filter((provider) => provider && provider.enabled && provider.type === 'qoder');
  if (list.length === 1) return { mode: 'matched', id: list[0].id };
  return list.length ? MANUAL : UNMATCHED;
}

function readConfiguredRoute(adapter) {
  const { file, baseUrlPath, apiKeyPath } = adapter || {};
  if (!file || typeof file !== 'string' || typeof baseUrlPath !== 'string' || !baseUrlPath) return UNMATCHED;
  const config = readJson(file);
  if (!config) return UNMATCHED;
  const baseUrl = pickPath(config, baseUrlPath);
  return baseUrl ? { baseUrl, key: apiKeyPath && pickPath(config, apiKeyPath) } : UNMATCHED;
}

function readOpenCode(home, env, projectRoot) {
  const file = env.OPENCODE_CONFIG || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'opencode.json');
  const config = readJson(file);
  if (!config) return UNMATCHED;
  const dbPath = env.OPENCODE_DB || path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'opencode', 'opencode.db');
  const observed = hostModel.latest({ dbPath, projectRoot, harness: 'opencode' });
  const id = observed?.providerId;
  const options = id && config.provider?.[id]?.options;
  if (!options?.baseURL) return UNMATCHED;
  const ref = typeof options.apiKey === 'string' && /^\{env:(\w+)\}$/.exec(options.apiKey);
  return { baseUrl: options.baseURL, key: ref ? env[ref[1]] : options.apiKey };
}

// Pi records the provider on model_change and assistant messages. The header cwd
// scopes observations to the project. Only a bounded tail of recent files is read.
function readPi(home, env, projectRoot) {
  const dir = env.PI_CODING_AGENT_DIR || path.join(home, '.pi', 'agent');
  const sessions = path.join(dir, 'sessions');
  const recent = [];
  try {
    for (const folder of fs.readdirSync(sessions, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      for (const name of fs.readdirSync(path.join(sessions, folder.name))) {
        if (!name.endsWith('.jsonl')) continue;
        const file = path.join(sessions, folder.name, name);
        const at = fs.statSync(file).mtimeMs;
        if (Date.now() - at < 86400000) recent.push({ file, at });
      }
    }
  } catch (_) { return UNMATCHED; }
  recent.sort((a, b) => b.at - a.at);
  const ids = new Set();
  let latestAt = 0;
  for (const { file, at } of recent) {
    if (latestAt && latestAt - at > 30000) break;
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      const head = Buffer.alloc(Math.min(size, 8192));
      fs.readSync(fd, head, 0, head.length, 0);
      const header = JSON.parse(head.toString().split('\n')[0]);
      if (projectRoot && (!header.cwd || path.resolve(header.cwd) !== path.resolve(projectRoot))) continue;
      const tail = Buffer.alloc(Math.min(size, 131072));
      fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      let id = '';
      for (const line of tail.toString().split('\n').reverse()) {
        let row;
        try { row = JSON.parse(line); } catch (_) { continue; }
        if (row.type === 'model_change' || row.message?.role === 'assistant') {
          id = row.provider || row.message?.provider || '';
          break;
        }
      }
      latestAt ||= at;
      ids.add(id);
    } catch (_) { return UNMATCHED; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  if (ids.size !== 1) return UNMATCHED;
  const [id] = ids;
  const selected = id && readJson(path.join(dir, 'models.json'))?.providers?.[id];
  if (!selected?.baseUrl) return UNMATCHED;
  return { baseUrl: selected.baseUrl, key: env[selected.apiKey] || selected.apiKey };
}

module.exports = {
  MANUAL, OFFICIAL, UNMATCHED, DIRECT,
  readText, readJson, urlFor,
  readClaude, readCodex, readGemini, readQoder, readConfiguredRoute, readOpenCode, readPi,
};
