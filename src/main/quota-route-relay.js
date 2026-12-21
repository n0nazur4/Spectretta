'use strict';
// 中转站与 ZCode 路由匹配：把已读出的宿主路由匹配到具体额度源。
const path = require('node:path');
const hostModel = require('./host-model');
const { readJson, urlFor, UNMATCHED } = require('./quota-route-hosts');

const SWITCH_ORIGIN = 'https://aicoding.2233.ai';
const RELAY_TYPES = ['newapi', 'openai', 'custom', 'gemini'];
// ZCode 客户端把 ZCODE_BASE_URL 固定写成应用地址，不是当前模型的 API 端点；
// 这些域名只用于解释「不是中转站」，额度源要按实际模型/计划挑。
const ZCODE_CLIENT_ORIGINS = new Set(['https://zcode.z.ai', 'https://api.z.ai', 'https://open.bigmodel.cn']);
// Kimi 桌面版（type:'kimi'）永不参与 ZCode 候选：ZCode 的 Kimi 是 Moonshot API 余额。
// MiniMax 的 M Plan（订阅窗口）与 API（钱包余额）都归 type:'minimax'，按 Key/地址选具体源。
const ZCODE_TYPES = { deepseek: 'deepseek', zhipu: 'zhipu', kimi: 'moonshot', minimax: 'minimax' };

function verifiedSwitchProxy(route, url, home) {
  if (!(route.dir && route.switchFile && url.port === '18100')) return false;
  const marker = readJson(path.join(route.dir, 'cc-studio.proxy.marker.json'));
  const providers = readJson(path.join(home, '.code-switch', route.switchFile))?.providers;
  const enabled = Array.isArray(providers) ? providers.filter((p) => p?.enabled === true) : [];
  return marker?.hosting_state === 'active_proxy' && marker?.transaction_state === 'committed'
    && urlFor(marker.relay_base_url)?.origin === url.origin && enabled.length === 1
    && urlFor(enabled[0].apiUrl)?.origin === SWITCH_ORIGIN;
}

function endpoint(value) {
  const url = urlFor(value);
  if (!url || url.search || url.hash) return null;
  return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/v1(?:beta)?$/, '');
}

function matchRelayRoute(route, providers, home) {
  const url = urlFor(route.baseUrl);
  if (!url) return UNMATCHED;
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (local && verifiedSwitchProxy(route, url, home)) {
    const matching = providers.filter((p) => p?.adapter === 'codeswitch0011');
    return matching.length === 1 ? { mode: 'matched', id: matching[0].id } : UNMATCHED;
  }
  // 普通中转站可以有多个账户，域名一致只能确认站点。
  if (local || typeof route.key !== 'string' || !route.key.trim()) return UNMATCHED;
  const address = endpoint(route.baseUrl);
  if (!address) return UNMATCHED;
  const matching = providers.filter((p) => p && RELAY_TYPES.includes(p.type) && p.adapter !== 'codeswitch0011'
    && !(p.type === 'gemini' && p.auth === 'oauth')
    && endpoint(p.baseUrl) === address && route.key === p.apiKey);
  return matching.length === 1 ? { mode: 'matched', id: matching[0].id } : UNMATCHED;
}

/**
 * ZCode providerId → 第一方厂商。只认能确认的 providerId 本身：
 * 中转站（superahhilai / new-provider / UUID…）即使模型叫 GLM/deepseek 也不归厂商，
 * 交给中转站 key+baseUrl 匹配或 MANUAL/UNMATCHED。
 */
function zcodeVendor(value) {
  const text = String(value || '').toLowerCase();
  if (!text) return null;
  if (text === 'deepseek' || text.startsWith('deepseek:')) return 'deepseek';
  if (text.includes('moonshot') || text.includes('kimi')) return 'kimi';
  if (text.includes('minimax')) return 'minimax';
  if (text === 'zhipu' || text === 'glm' || text === 'zai'
    || text.includes('zhipu') || text.includes('glm') || text.includes('zai')
    || text.includes('bigmodel')) return 'zhipu';
  return null;
}

function zcodeVendorForUrl(value) {
  const url = urlFor(value);
  if (!url) return null;
  if (url.origin === 'https://zcode.z.ai') return null; // 客户端地址，不指向某一家
  if (/(^|\.)moonshot\.(cn|ai)$/i.test(url.hostname) || /(^|\.)kimi\.(com|ai)$/i.test(url.hostname)) return 'kimi';
  if (/(^|\.)(minimax\.(cn|io|com)|minimaxi\.com)$/i.test(url.hostname)) return 'minimax';
  if (/(^|\.)deepseek\.com$/i.test(url.hostname)) return 'deepseek';
  if (/(^|\.)z\.ai$/i.test(url.hostname) || /(^|\.)bigmodel\.cn$/i.test(url.hostname)) return 'zhipu';
  return null;
}

function zcodeRoute(home, env, model, projectRoot, configuredDir) {
  const dir = configuredDir || path.join(home, '.zcode');
  const mapping = model || hostModel.latest({ dbPath: path.join(dir, 'cli', 'db', 'db.sqlite'), projectRoot });
  if (mapping?.ambiguous) return UNMATCHED;
  const id = mapping?.providerId || mapping?.provider;
  if (id) {
    const rules = readJson(path.join(dir, 'v2', 'provider_config.json'))
      ?.config?.providerConfigRules?.providerRules;
    const hits = (Array.isArray(rules) ? rules : []).filter(rule => rule?.providerId === id);
    if (hits.length > 1) return UNMATCHED;
    const rule = hits[0]?.config;
    const native = readJson(path.join(dir, 'v2', 'config.json'))?.provider?.[id]?.options;
    if (rule || native) {
      const key = rule ? rule.access?.apiKey : native.apiKey;
      const baseUrl = rule ? rule.api?.baseUrl || rule.access?.baseUrl : native.baseURL;
      return { key, baseUrl, vendor: zcodeVendor(id) };
    }
    return UNMATCHED;
  }
  if (projectRoot || mapping) return UNMATCHED;
  const baseUrl = env.ZCODE_BASE_URL;
  if (!env.ZCODE_API_KEY || !baseUrl || ZCODE_CLIENT_ORIGINS.has(urlFor(baseUrl)?.origin)) return UNMATCHED;
  return { baseUrl, key: env.ZCODE_API_KEY };
}

function matchRoute(route, providers, home) {
  if (route.mode) return route;
  const relay = matchRelayRoute(route, providers, home);
  if (relay.mode === 'matched') return relay;
  if (route.vendor && typeof route.key === 'string' && route.key.trim()
    && (!route.baseUrl || zcodeVendorForUrl(route.baseUrl) === route.vendor)) {
    const matches = providers.filter(p => p?.enabled && p.type === ZCODE_TYPES[route.vendor] && p.apiKey === route.key);
    if (matches.length === 1) return { mode: 'matched', id: matches[0].id };
  }
  return relay;
}

module.exports = {
  SWITCH_ORIGIN, RELAY_TYPES, ZCODE_CLIENT_ORIGINS, ZCODE_TYPES,
  verifiedSwitchProxy, endpoint, matchRelayRoute, zcodeVendor, zcodeVendorForUrl, zcodeRoute, matchRoute,
};
