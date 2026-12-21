'use strict';
// ZCode provider_config 的读取、Key 提取与幂等补种：moonshot 与 minimax 共用。
const fs = require('fs');
const os = require('os');
const path = require('path');

function ruleApiKey(rule) {
  const key = rule?.config?.access?.apiKey || rule?.config?.apiKey || rule?.apiKey;
  return typeof key === 'string' && key.trim() ? key.trim() : '';
}

function readZcodeRules({ home } = {}) {
  const root = typeof home === 'string' && home ? home : (process.env.USERPROFILE || os.homedir());
  const file = path.join(root, '.zcode', 'v2', 'provider_config.json');
  let config = null;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return []; }
  const rules = config?.config?.providerConfigRules?.providerRules;
  return Array.isArray(rules) ? rules : [];
}

function ruleIds(rule) {
  return [rule.providerId, rule.templateId]
    .filter((value) => typeof value === 'string' && value.trim())
    .map((value) => value.toLowerCase());
}

// 用户显式停用的源（墓碑 id）：主进程在补种前告知，命中的源只补 Key、不启用。
function createOffIdsHolder() {
  let ids = new Set();
  return {
    get() { return ids; },
    set(value) { ids = value instanceof Set ? value : new Set(Array.isArray(value) ? value : []); },
  };
}

function uniqueId(providers, stem) {
  let id = stem;
  let index = 2;
  while (providers.some((provider) => provider && provider.id === id)) id = stem + '-' + index++;
  return id;
}

/**
 * 幂等补种通用循环：
 * - items 里每项必须有 apiKey；
 * - matches 命中已有源且该源已有 Key 时完全不动；
 * - 缺 Key 时补 Key（fill 可补额外字段），墓碑里的源不启用；没有同形条目才 create。
 */
function seedDetected(providers, items, offIds, { matches, fill, create }) {
  if (!Array.isArray(providers)) return false;
  const off = offIds instanceof Set ? offIds : new Set(Array.isArray(offIds) ? offIds : []);
  let changed = false;
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const apiKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
    if (!apiKey) continue;
    const existing = providers.find((provider) => provider && matches(provider, item));
    if (existing) {
      if (typeof existing.apiKey === 'string' && existing.apiKey.trim()) continue;
      existing.apiKey = apiKey;
      if (fill) fill(existing, item);
      // 墓碑里的源是用户显式停用过的：补 Key 也不启用。
      if (!off.has(existing.id)) existing.enabled = true;
      changed = true;
      continue;
    }
    providers.push(create(item, providers));
    changed = true;
  }
  return changed;
}

module.exports = { ruleApiKey, readZcodeRules, ruleIds, createOffIdsHolder, uniqueId, seedDetected };
