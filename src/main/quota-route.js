'use strict';

const os = require('node:os');
const {
  readClaude, readCodex, readGemini, readQoder, readConfiguredRoute, readOpenCode, readPi, urlFor, UNMATCHED,
} = require('./quota-route-hosts');
const {
  RELAY_TYPES, zcodeVendor, zcodeRoute, matchRoute,
} = require('./quota-route-relay');

const NATIVE_TYPES = { claude: 'claude-oauth', codex: 'codex', gemini: 'gemini', zcode: 'zhipu', qoder: 'qoder', antigravity: 'antigravity' };

// 这些含凭据的路由仅用于主进程账户核对；检测结果只公开模式和源 ID。
function readRoutes(config, { home = os.homedir(), env = process.env, zcodeModel = null, projectRoot = null, projectRoots = {} } = {}) {
  const activity = config.activity || {};
  const providers = config.providers || [];
  const adapters = Object.create(null);
  for (const agent of config.agents || []) {
    if (agent?.id && agent.quotaRoute) adapters[agent.id] = readConfiguredRoute(agent.quotaRoute);
  }
  const antigravity = providers.filter(p => p?.type === 'antigravity');
  if (antigravity.length || config.agents?.some(a => a?.id === 'antigravity')) {
    const enabled = antigravity.filter(p => p.enabled);
    adapters.antigravity = enabled.length === 1 ? { mode: 'matched', id: enabled[0].id } : UNMATCHED;
  }
  return {
    claude: readClaude(activity, home, env),
    codex: readCodex(activity, providers, home, env, projectRoots.codex ?? projectRoot),
    gemini: readGemini(activity, providers, home, env),
    zcode: zcodeRoute(home, env, zcodeModel, projectRoots.zcode || projectRoot, activity.zcodeDir),
    opencode: readOpenCode(home, env, projectRoot),
    pi: readPi(home, env, projectRoot),
    qoder: readQoder(providers),
    ...adapters,
  };
}

function detectQuotaRoutes(config, { home = os.homedir(), env = process.env, zcodeModel = null, projectRoot = null, projectRoots = {} } = {}) {
  const providers = config.providers || [];
  const routes = readRoutes(config, { home, env, zcodeModel, projectRoot, projectRoots });
  return Object.fromEntries(Object.entries(routes).map(([tool, route]) => [tool, matchRoute(route, providers, home)]));
}

function providerTool(provider) {
  if (provider.type === 'antigravity') return 'antigravity';
  if (typeof provider.quotaTool === 'string' && provider.quotaTool) return provider.quotaTool;
  const native = Object.keys(NATIVE_TYPES).find((tool) => NATIVE_TYPES[tool] === provider.type);
  if (native) return native;
  if (provider.character === 'claude' && RELAY_TYPES.includes(provider.type)) return 'claude';
  return null;
}

// 额度路由只回答「当前工具用哪个源」，不再决定哪些源可以刷新/出现在余额页。
// 所有启用源都照常刷新并显示自己的余额或窗口；停用源仍在这里被挡掉，由
// pruneDisabledState 清掉旧快照（Gemini 旧中转站快照不会因此复活）。
function effectiveQuotaProviders(providers) {
  return (Array.isArray(providers) ? providers : []).filter((provider) => provider && provider.enabled);
}

const ANTIGRAVITY_TEMPORARY = new Set([
  'panel-closed', 'models-closed', 'cli-timeout', 'cli-error', 'cli-missing', 'read-failed',
]);

function previousQuotaSnapshot(provider, current, saved) {
  if (provider.type !== 'antigravity' || !saved) return saved;
  if (current.discardPrevious === true || !saved.ok) return null;
  if (current.accountKey && saved.accountKey && current.accountKey !== saved.accountKey) return null;
  // Same verified account can always keep the last good reading.
  if (current.accountKey && saved.accountKey && current.accountKey === saved.accountKey) return saved;
  // Temporary CLI/panel failures must keep CLI-native snapshots that have no accountKey.
  if (!current.ok && ANTIGRAVITY_TEMPORARY.has(current.extra?.reason)) return saved;
  return null;
}

function quotaSourceIdentity(provider) {
  // Display and reminder settings can change without replacing the underlying account.
  const { id, enabled, name, character, quotaTool, lowBalance, warnPercent, announcements, ...source } = provider;
  return JSON.stringify(Object.fromEntries(Object.entries(source).sort(([first], [second]) => first.localeCompare(second))));
}

// 启动/配置变更/刷新后清理停用数据源的旧快照、模型列表与账本，避免旧文案继续被渲染。
function pruneDisabledState(state, activeIds) {
  if (!state || typeof state !== 'object') return false;
  // 跨 vm realm 的 Set 不能靠 instanceof 判断，直接按可迭代对象重建。
  const ids = new Set(activeIds && typeof activeIds[Symbol.iterator] === 'function' ? activeIds : []);
  let changed = false;
  // T-185：活跃度记录也按源 id 存，删源/改源时一并清掉。
  for (const bucket of ['snapshots', 'models', 'announcements', 'ledgers', 'maxBalanceSeen', 'lastUsedAt']) {
    const map = state[bucket];
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    for (const id of Object.keys(map)) {
      if (ids.has(id)) continue;
      delete map[id];
      changed = true;
    }
  }
  return changed;
}

module.exports = { detectQuotaRoutes, effectiveQuotaProviders, providerTool, pruneDisabledState, quotaSourceIdentity, previousQuotaSnapshot, readQoder, readRoutes, urlFor, zcodeVendor, NATIVE_TYPES, RELAY_TYPES };
