'use strict';
// Kimi API（Moonshot 开放平台）：按量余额查询。
// 与 Kimi 桌面版（providers/kimi.js，本地上下文用量）不是一回事：
// 这里读的是 https://api.moonshot.cn/v1/users/me/balance，需要用户自己的 API Key。
// 只读查询，不在模块加载时发请求；解析逻辑拆成纯函数方便单测。
const { requestRetry } = require('../http');
const { base, num, fmtMoney, normBase: normalizeBase } = require('./util');
const discovery = require('../provider-discovery');

const DEFAULT_BASE = 'https://api.moonshot.cn';

// ZCode providerRules 里的模板 → 余额接口所在域名。kimi-code-* 是 Kimi Code 订阅端点，
// 余额接口可能 404；仍保留归一化，错误文案里会明确说明。
const TEMPLATE_BASES = {
  'moonshot-kimi': 'https://api.moonshot.cn',
  'kimi-code-cn': 'https://api.kimi.com',
  'kimi-code-intl': 'https://api.kimi.ai',
};

// ZCode 里能给到 Kimi API Key 的 providerId 都含 moonshot/kimi（例如 moonshot-kimi）。
function isKimiProviderId(value) {
  const text = String(value || '').toLowerCase();
  return text.includes('moonshot') || text.includes('kimi');
}

// 用户从模板填出来的 base 常带 /anthropic、/coding/v1、/v1 后缀；余额接口只认站点根。
// 没写协议头的地址（api.moonshot.cn/v1）也能补成 https。
function normBase(value) {
  return normalizeBase(value, {
    fallback: DEFAULT_BASE,
    addScheme: true,
    suffixes: [/\/anthropic$/i, /\/coding\/v1$/i, /\/v1$/i],
  });
}

// Kimi Code 订阅端点不提供按量余额接口；404 时给出可读原因。
function isKimiCodeBase(value) {
  const text = String(value || '');
  let host = '';
  try { host = new URL(text).hostname.toLowerCase(); } catch (_) { host = text.toLowerCase(); }
  return /(^|\.)kimi\.(com|ai)$/.test(host) || /\/coding(\/|$)/i.test(text);
}

/** 解析余额响应（纯函数）。返回 null 表示缺少可用金额，调用方按失败处理。 */
function parseBalance(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const balance = num(data.available_balance, null);
  if (balance === null) return null;
  return {
    balance,
    granted: num(data.voucher_balance, null),
    toppedUp: num(data.cash_balance, null),
    currency: 'CNY',
  };
}

function failureDetail(data) {
  const detail = data && (data.error?.message || data.error?.type || data.msg || data.message);
  return typeof detail === 'string' && detail.trim() ? ' ' + detail.replace(/\s+/g, ' ').slice(0, 80) : '';
}

async function fetchSnapshot(p, ctx) {
  const s = base(p);
  s.kind = 'balance';
  s.currency = 'CNY';
  if (!p.apiKey) { s.error = '未配置 API Key'; return s; }
  const root = normBase(p.baseUrl);
  const headers = { Authorization: 'Bearer ' + p.apiKey, Accept: 'application/json' };
  let r = null;
  try {
    r = await requestRetry(root + '/v1/users/me/balance', { headers, timeoutMs: 20000 });
  } catch (e) {
    s.error = '余额接口请求失败 ' + (e && e.message ? e.message : '');
    return s;
  }
  if (!r || !r.ok || !r.data) {
    s.error = `余额接口 HTTP ${r ? r.status : 0}` + failureDetail(r && r.data)
      + (r && r.status === 404 && isKimiCodeBase(root) ? ' Kimi Code 订阅未提供余额接口' : '');
    return s;
  }
  const parsed = parseBalance(r.data);
  if (!parsed) {
    s.error = '余额数据为空' + failureDetail(r.data);
    return s;
  }
  s.ok = true;
  s.currency = parsed.currency;
  s.balance = parsed.balance;
  s.granted = parsed.granted;
  s.toppedUp = parsed.toppedUp;
  if (ctx && ctx.wantModels) {
    try {
      const m = await requestRetry(root + '/v1/models', { headers, timeoutMs: 15000 });
      if (m.ok && m.data && Array.isArray(m.data.data)) s.models = m.data.data.map((x) => x.id).filter(Boolean).sort();
    } catch (_) { /* 模型列表只是锦上添花，失败不影响余额 */ }
  }
  s.lines = [`Kimi API 余额 ${fmtMoney(s.balance, s.currency)}`];
  if (num(s.granted, 0) > 0) s.lines.push(`其中赠送 ${fmtMoney(s.granted, s.currency)}`);
  return s;
}

function ruleBase(rule) {
  const configured = rule?.config?.api?.baseUrl || rule?.config?.access?.baseUrl;
  if (typeof configured === 'string' && configured.trim()) return normBase(configured);
  const id = String(rule?.templateId || rule?.providerId || '').toLowerCase();
  if (TEMPLATE_BASES[id]) return TEMPLATE_BASES[id];
  if (id.includes('moonshot')) return 'https://api.moonshot.cn';
  if (id.includes('kimi')) return 'https://api.kimi.com';
  return null;
}

/**
 * 从 ZCode 的 provider 配置里找 Kimi API 的 Key 和 base（只读，不打印 Key）。
 * 找不到、文件损坏或没有 Key 都返回 null。
 */
function detectFromZcode({ home } = {}) {
  for (const rule of discovery.readZcodeRules({ home })) {
    if (!rule || typeof rule !== 'object') continue;
    if (!isKimiProviderId(rule.providerId) && !isKimiProviderId(rule.templateId)) continue;
    const apiKey = discovery.ruleApiKey(rule);
    if (!apiKey) continue;
    const baseUrl = ruleBase(rule);
    if (!baseUrl) continue;
    return { baseUrl, apiKey, templateId: rule.templateId || rule.providerId || '', from: 'ZCode Kimi API' };
  }
  return null;
}

const offIdsStore = discovery.createOffIdsHolder();
function setOffIds(ids) { offIdsStore.set(ids); }

/**
 * 幂等补种：已有 moonshot 源且带 Key 时完全不动（尊重用户名称/启停/地址）；
 * 缺 Key 的条目（默认模板或刚添加未填）补上 Key 并启用，否则补种出来的源永远不可见。
 * 用户显式删除源后，若 ZCode 仍配置该 Key，下次启动会再次补种（与 Kimi 桌面版规则一致）。
 * @param {Set<string>|string[]} [offIds] 墓碑 id 集合：用户显式停用过的源只补 Key，不启用。
 * @returns {boolean} 是否改动了 providers
 */
function seedProvider(providers, detected, offIds) {
  if (!Array.isArray(providers) || !detected) return false;
  return discovery.seedDetected(providers, [detected], offIds === undefined ? offIdsStore.get() : offIds, {
    matches: (existing) => existing.type === 'moonshot',
    fill: (existing, item) => { if (!existing.baseUrl && item.baseUrl) existing.baseUrl = normBase(item.baseUrl); },
    create: (item, list) => ({
      id: discovery.uniqueId(list, 'kimi-api'),
      type: 'moonshot',
      name: 'Kimi API',
      enabled: true,
      character: 'kimi',
      baseUrl: normBase(item.baseUrl),
      apiKey: typeof item.apiKey === 'string' ? item.apiKey.trim() : '',
      lowBalance: 5,
      warnPercent: 90,
    }),
  });
}

module.exports = {
  DEFAULT_BASE,
  TEMPLATE_BASES,
  normBase,
  isKimiCodeBase,
  parseBalance,
  fetchSnapshot,
  detectFromZcode,
  seedProvider,
  setOffIds,
};
