'use strict';

// Read-only view into CC Switch desktop data (~/.cc-switch). Every export
// degrades to an empty result on missing, malformed or locked files and never
// writes, executes stored scripts or returns secrets / account emails.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { base, toEpochSec } = require('./providers/util');

// CC Switch refreshes Agy quota roughly hourly (its own `agy usage` query can
// time out for 30s), so 2 hours is the staleness threshold.
const STALE_MS = 120 * 60 * 1000;
const PANEL = '在 CC Switch 里查看 Antigravity 额度';
const EMAIL_RE = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g;
const BEARER_RE = /\bBearer\s+\S+/gi;
const TOKEN_RE = /\b(?:sk-|AIza|ghp_|gho_|xox[bp]-)[A-Za-z0-9_\-.]{6,}/g;
const SENSITIVE_KEY_RE = /token|key|secret|password|credential|email|authorization/i;

function redactText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text
    .replace(EMAIL_RE, '[redacted]')
    .replace(BEARER_RE, 'Bearer [redacted]')
    .replace(TOKEN_RE, '[redacted]');
}

function sanitize(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 4) return null;
  if (Array.isArray(value)) return value.map(item => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (SENSITIVE_KEY_RE.test(key)) continue;
      out[key] = sanitize(value[key], depth + 1);
    }
    return out;
  }
  return null;
}

function hashAccountId(identity) {
  return crypto.createHash('sha256').update(String(identity || '').trim().toLowerCase()).digest('hex');
}

function normalizeEpochSec(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : value;
  if (typeof number === 'number' && Number.isFinite(number)) {
    return Math.round(number > 1e12 ? number / 1000 : number);
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? Math.round(parsed / 1000) : null;
}

function normalizeEpochMs(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : value;
  if (typeof number === 'number' && Number.isFinite(number)) {
    return Math.round(number > 0 && number < 1e12 ? number * 1000 : number);
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

function ccSwitchDir(home) {
  if (typeof home !== 'string' || !home) return null;
  return path.join(home, '.cc-switch');
}

function readJson(file) {
  try {
    if (!file || !fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function hostOf(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  let url;
  try { url = new URL(text); }
  catch (_) {
    try { url = new URL('https://' + text); } catch (_) { return null; }
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  return host || null;
}

// Codex stores the selected inference provider in TOML. Read only the small
// literal subset needed to identify its URL, refusing ambiguous definitions.
// (Same strict subset as cc-switch-usage.js; duplicated to keep that module's
// value-returning surface unchanged.)
function codexBaseUrl(text) {
  if (typeof text !== 'string') return '';
  const sections = new Map();
  let section = '';
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      section = header[1].trim();
      if (sections.has(section)) return '';
      sections.set(section, new Map());
      continue;
    }
    if (/^\s*\[/.test(line)) {
      section = null;
      continue;
    }
    const field = /^\s*(model_provider|base_url)\s*=\s*(["'])([^"'\\]*)\2\s*(?:#.*)?$/.exec(line);
    if (!field || section === null) continue;
    if (!sections.has(section)) sections.set(section, new Map());
    const fields = sections.get(section);
    if (fields.has(field[1])) return '';
    fields.set(field[1], field[3]);
  }
  const root = sections.get('');
  const selected = root?.get('model_provider');
  if (selected && !/^[\w-]+$/.test(selected)) return '';
  return selected
    ? sections.get('model_providers.' + selected)?.get('base_url')
      || sections.get('model_providers."' + selected + '"')?.get('base_url')
      || sections.get("model_providers.'" + selected + "'")?.get('base_url') || ''
    : root?.get('base_url') || '';
}

function parseSettingsConfig(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

// Extract only a hostname. Secrets, OAuth tokens and paths in settings_config
// are never read into the returned object.
function providerHost(appType, config) {
  if (!config || typeof config !== 'object') return null;
  const env = config.env && typeof config.env === 'object' ? config.env : null;
  const type = String(appType || '').toLowerCase();
  if (type === 'claude' || type === 'claude-desktop') {
    return hostOf(env?.ANTHROPIC_BASE_URL);
  }
  if (type === 'codex') {
    return hostOf(codexBaseUrl(config.config));
  }
  if (type === 'gemini') {
    return hostOf(env?.GOOGLE_GEMINI_BASE_URL || env?.GEMINI_BASE_URL);
  }
  if (type === 'pi' || type === 'opencode') {
    const settings = config.settings && typeof config.settings === 'object' ? config.settings : null;
    return hostOf(config.baseUrl || settings?.baseURL || settings?.baseUrl);
  }
  return null;
}

function parseMeta(raw) {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeCategory(raw) {
  const text = raw === null || raw === undefined ? '' : String(raw).trim();
  return text || null;
}

function isOfficialCategory(category) {
  return String(category || '').trim().toLowerCase() === 'official';
}

function openProvidersDb(home) {
  const dir = ccSwitchDir(home);
  if (!dir) return null;
  const file = path.join(dir, 'cc-switch.db');
  if (!fs.existsSync(file)) return null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(file, { readOnly: true });
  } catch (_) {
    return null;
  }
}

function readProviderRows(home) {
  const db = openProvidersDb(home);
  if (!db) return [];
  try {
    const rows = db.prepare(
      'SELECT id, app_type, name, category, is_current, settings_config, meta, limit_daily_usd, limit_monthly_usd FROM providers ORDER BY app_type, id'
    ).all();
    return Array.isArray(rows) ? rows : [];
  } catch (_) {
    return [];
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
}

function pointerAppType(key) {
  const raw = key.slice('currentProvider'.length).toLowerCase();
  if (raw === 'claudedesktop') return 'claude-desktop';
  return raw || 'unknown';
}

function activeProviders(home) {
  try {
    const rows = readProviderRows(home);
    const dir = ccSwitchDir(home);
    const settings = dir ? readJson(path.join(dir, 'settings.json')) : null;
    const byId = new Map(rows.map(row => [String(row.id), row]));
    const result = [];
    const seenAppTypes = new Set();
    const seenIds = new Set();

    const entryFromRow = (row) => {
      const config = parseSettingsConfig(row.settings_config);
      const category = normalizeCategory(row.category);
      return {
        appType: String(row.app_type || ''),
        providerId: String(row.id || ''),
        name: row.name == null ? null : String(row.name),
        category,
        isOfficial: isOfficialCategory(category),
        host: providerHost(row.app_type, config),
      };
    };

    if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
      for (const key of Object.keys(settings)) {
        if (!key.startsWith('currentProvider')) continue;
        const pointerId = settings[key];
        if (typeof pointerId !== 'string' || !pointerId.trim()) continue;
        const row = byId.get(pointerId.trim());
        if (row) {
          const entry = entryFromRow(row);
          const dedupe = entry.appType + '\u0000' + entry.providerId;
          if (seenIds.has(dedupe)) continue;
          seenIds.add(dedupe);
          seenAppTypes.add(entry.appType);
          result.push(entry);
        } else {
          const appType = pointerAppType(key);
          if (seenAppTypes.has(appType)) continue;
          seenAppTypes.add(appType);
          result.push({ appType, providerId: pointerId.trim(), name: null, category: null, isOfficial: false, host: null });
        }
      }
    }

    for (const row of rows) {
      if (!row.is_current) continue;
      const entry = entryFromRow(row);
      if (seenAppTypes.has(entry.appType)) continue;
      seenAppTypes.add(entry.appType);
      result.push(entry);
    }

    result.sort((a, b) => a.appType.localeCompare(b.appType) || a.providerId.localeCompare(b.providerId));
    return result;
  } catch (_) {
    return [];
  }
}

function allProviders(home) {
  try {
    const rows = readProviderRows(home);
    const result = rows.map((row) => {
      const config = parseSettingsConfig(row.settings_config);
      const meta = parseMeta(row.meta);
      const category = normalizeCategory(row.category);
      const limitDailyUsd = finiteOrNull(row.limit_daily_usd);
      const limitMonthlyUsd = finiteOrNull(row.limit_monthly_usd);
      const usage = meta.usage_script;
      return {
        appType: String(row.app_type || ''),
        providerId: String(row.id || ''),
        name: row.name == null ? null : String(row.name),
        category,
        isOfficial: isOfficialCategory(category),
        isCurrent: !!row.is_current,
        host: providerHost(row.app_type, config),
        hasUsageScript: !!(usage && typeof usage === 'object' && usage.enabled),
        hasSpendLimit: limitDailyUsd !== null || limitMonthlyUsd !== null,
        limitDailyUsd,
        limitMonthlyUsd,
      };
    });
    result.sort((a, b) => a.appType.localeCompare(b.appType) || a.providerId.localeCompare(b.providerId));
    return result;
  } catch (_) {
    return [];
  }
}

function liveState(home) {
  const dir = ccSwitchDir(home);
  const raw = dir ? readJson(path.join(dir, 'live-state.json')) : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { version: null, apps: {} };
  const apps = {};
  const sourceApps = raw.apps && typeof raw.apps === 'object' && !Array.isArray(raw.apps) ? raw.apps : {};
  for (const key of Object.keys(sourceApps)) {
    const value = sourceApps[key];
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    apps[key] = {
      mode: typeof value.mode === 'string' ? value.mode : null,
      proxyRoute: typeof value.proxy_route === 'string' ? value.proxy_route : null,
      stackEnabled: value.stack && typeof value.stack === 'object' ? value.stack.enabled === true : false,
    };
  }
  return {
    version: finiteOrNull(raw.version),
    apps,
  };
}

// CC Switch stores Agy quota tiers such as agy_gemini_five_hour and
// agy_third_party_weekly. Map them onto the same window shape antigravity.js
// produces (pool / period / remainingPercent / usedPercent / resetsAt).
function windowsFromTiers(tiers, nowMs) {
  if (!Array.isArray(tiers)) return [];
  const nowSec = Math.floor(nowMs / 1000);
  const seen = new Set();
  const windows = [];
  for (const tier of tiers) {
    if (!tier || typeof tier !== 'object') continue;
    const name = String(tier.name || '').toLowerCase();
    let pool, poolName;
    if (/gemini/.test(name)) {
      pool = 'gemini'; poolName = 'Gemini';
    } else if (/third_party|claude|gpt/.test(name)) {
      pool = 'claude-gpt'; poolName = 'Claude / GPT';
    } else continue;
    let period, periodLabel, windowMinutes;
    if (/five_hour|fivehour|5h/.test(name)) {
      period = '5h'; periodLabel = '五小时'; windowMinutes = 300;
    } else if (/week/.test(name)) {
      period = 'weekly'; periodLabel = '七天'; windowMinutes = 10080;
    } else continue;
    const key = pool + '-' + period;
    if (seen.has(key)) continue;
    const utilization = Number(tier.utilization);
    if (!Number.isFinite(utilization)) continue;
    const usedPercent = Math.max(0, Math.min(100, utilization));
    const remainingPercent = 100 - usedPercent;
    let resetsAt = toEpochSec(tier.resetsAt);
    if (resetsAt !== null && resetsAt <= 0) resetsAt = null;
    seen.add(key);
    windows.push({
      key,
      pool,
      period,
      windowMinutes,
      label: poolName + ' · ' + periodLabel,
      remainingPercent,
      usedPercent,
      exhausted: remainingPercent <= 1,
      resetsAt,
      resetInSeconds: resetsAt !== null && resetsAt > nowSec ? resetsAt - nowSec : null,
    });
  }
  return windows;
}

function sanitizedTiers(tiers) {
  if (!Array.isArray(tiers)) return [];
  return tiers.filter(tier => tier && typeof tier === 'object').map(tier => ({
    name: tier.name == null ? null : redactText(tier.name),
    utilization: finiteOrNull(tier.utilization),
    resetsAt: tier.resetsAt == null ? null : redactText(tier.resetsAt),
  }));
}

function failureMessage(reason, error) {
  if (reason === 'reauth-required') return 'Antigravity 登录已失效，请在 CC Switch 里重新登录';
  if (reason === 'quota-failed') return error ? redactText(error).slice(0, 200) : 'CC Switch 没取到 Antigravity 额度';
  if (reason === 'no-quota') return 'CC Switch 里还没有 Antigravity 额度快照';
  if (reason === 'no-tiers') return 'CC Switch 的 Antigravity 额度快照为空';
  return PANEL;
}

function antigravitySnapshot(home, opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const provider = opts.provider || { id: null, type: 'antigravity-ccswitch', name: 'Antigravity' };
  const snapshot = {
    ...base(provider),
    kind: 'window',
    source: 'ccswitch',
    at: now,
    stale: false,
    accountKey: null,
    accounts: [],
  };
  const fail = (reason) => {
    snapshot.ok = false;
    snapshot.unconfigured = true;
    snapshot.windows = [];
    snapshot.error = failureMessage(reason, null);
    snapshot.extra = { ...snapshot.extra, reason };
    return snapshot;
  };

  const dir = ccSwitchDir(home);
  const file = dir ? path.join(dir, 'agy_accounts.json') : null;
  if (!file || !fs.existsSync(file)) {
    snapshot.extra = { reason: 'ccswitch-missing' };
    return fail('ccswitch-missing');
  }
  const raw = readJson(file);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    snapshot.extra = { reason: 'ccswitch-invalid' };
    return fail('ccswitch-invalid');
  }
  const container = raw.accounts;
  let entries = [];
  if (Array.isArray(container)) {
    entries = container.map((account, index) => [String(account?.email || account?.sub || 'account-' + index), account]);
  } else if (container && typeof container === 'object') {
    entries = Object.entries(container);
  }
  if (!entries.length) {
    snapshot.extra = { reason: 'ccswitch-empty' };
    return fail('ccswitch-empty');
  }

  const accounts = entries.map(([key, account]) => {
    const entry = account && typeof account === 'object' && !Array.isArray(account) ? account : {};
    const identity = entry.email || key || entry.sub || '';
    const accountId = hashAccountId(identity);
    const lq = entry.last_quota && typeof entry.last_quota === 'object' && !Array.isArray(entry.last_quota)
      ? entry.last_quota : null;
    const queriedAt = lq ? normalizeEpochMs(lq.queriedAt) : null;
    const success = lq ? lq.success === true : false;
    const credentialStatus = lq && lq.credentialStatus != null ? redactText(lq.credentialStatus) : null;
    const windows = lq ? windowsFromTiers(lq.tiers, now) : [];
    return {
      accountId,
      requiresReauth: entry.requires_reauth === true,
      authenticatedAt: normalizeEpochSec(entry.authenticated_at),
      success,
      error: lq && lq.error != null ? redactText(lq.error).slice(0, 200) : null,
      queriedAt,
      credentialStatus,
      credentialMessage: lq && lq.credentialMessage != null ? redactText(lq.credentialMessage).slice(0, 200) : null,
      extraUsage: lq ? sanitize(lq.extraUsage) : null,
      tiers: lq ? sanitizedTiers(lq.tiers) : [],
      windows,
      stale: queriedAt !== null ? now - queriedAt >= STALE_MS : null,
    };
  });
  snapshot.accounts = accounts;

  const credentialOk = (account) => !account.credentialStatus || /^(valid|ok|active)$/i.test(account.credentialStatus);
  const eligible = accounts.filter(a => !a.requiresReauth && credentialOk(a) && a.success && a.windows.length);
  eligible.sort((a, b) => (b.queriedAt || 0) - (a.queriedAt || 0));
  const fallback = accounts.find(a => !a.requiresReauth && credentialOk(a) && a.success && a.windows.length)
    || accounts.find(a => !a.requiresReauth) || accounts[0];
  const primary = eligible[0] || fallback;

  snapshot.accountKey = primary.accountId;
  snapshot.at = primary.queriedAt !== null ? primary.queriedAt : now;
  snapshot.stale = primary.queriedAt !== null ? now - primary.queriedAt >= STALE_MS : false;
  snapshot.extra = {
    accountCount: accounts.length,
    authenticatedAt: primary.authenticatedAt,
    requiresReauth: primary.requiresReauth,
    success: primary.success,
    queriedAt: primary.queriedAt,
    credentialStatus: primary.credentialStatus,
    credentialMessage: primary.credentialMessage,
  };

  if (primary.requiresReauth || !credentialOk(primary)) {
    snapshot.extra.reason = 'reauth-required';
    return fail('reauth-required');
  }
  if (!primary.success) {
    snapshot.extra.reason = 'quota-failed';
    snapshot.ok = false;
    snapshot.unconfigured = true;
    snapshot.windows = [];
    snapshot.error = failureMessage('quota-failed', primary.error);
    return snapshot;
  }
  if (!primary.windows.length) {
    snapshot.extra.reason = 'no-tiers';
    return fail('no-tiers');
  }

  snapshot.ok = true;
  snapshot.windows = primary.windows;
  snapshot.error = null;
  return snapshot;
}

module.exports = {
  antigravitySnapshot,
  activeProviders,
  allProviders,
  liveState,
  STALE_MS,
};
