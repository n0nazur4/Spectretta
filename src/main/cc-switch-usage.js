'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ADAPTER = 'ccswitch-usage';
const CODEX_PROXY_EVIDENCE_MS = 7 * 24 * 60 * 60 * 1000;

// Match the stored request declaration as data. The extractor is never evaluated.
const REQUEST = /^\s*\(\s*\{\s*request\s*:\s*\{\s*url\s*:\s*(["'])(https:\/\/[^"'\s]+\/v1\/usage)\1\s*,\s*method\s*:\s*(["'])GET\3\s*,\s*headers\s*:\s*\{\s*["']?Authorization["']?\s*:\s*(["'])Bearer \{\{apiKey\}\}\4\s*,?\s*\}\s*,?\s*\}\s*,\s*extractor\s*:/;

// Reviewed extractor fingerprint, including its explicit RMB fallback. Whitespace
// within the expression is retained so comments, rewrites and added code cannot
// inherit its fallback.
const RMB_EXTRACTOR = 'f7293e5fb1ef93dd1d32f0703cd8e50caa81541b72ea0b61ec980cf18077e926';
const DIRECT_EXTRACTOR = /^\(\s*([A-Za-z_$][\w$]*)\s*\)\s*=>\s*\(\s*\{\s*isValid\s*:\s*\1\.isValid\s*,\s*remaining\s*:\s*\1\.remaining\s*,\s*unit\s*:\s*\1\.unit\s*,?\s*\}\s*\)\s*,?\s*\}\s*\)\s*;?$/;

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash ? url : null;
  } catch (_) {
    return null;
  }
}

function sameAccount(a, b) {
  const url = httpsUrl(a.baseUrl);
  return !!url && url.origin === httpsUrl(b.baseUrl)?.origin && !!a.apiKey && a.apiKey === b.apiKey;
}

function validEndpoint(baseUrl, usageUrl) {
  const inference = httpsUrl(baseUrl);
  const query = httpsUrl(usageUrl);
  return !!inference && !!query && inference.origin === query.origin && query.pathname === '/v1/usage';
}

// Codex stores the selected inference provider in TOML. Only read the small,
// literal subset needed to identify its URL, refusing ambiguous definitions.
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

function readCredentials(type, config) {
  const env = config?.env || {};
  if (type === 'claude' || type === 'claude-desktop') {
    return { baseUrl: env.ANTHROPIC_BASE_URL, apiKey: env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || env.OPENROUTER_API_KEY || env.GOOGLE_API_KEY };
  }
  if (type === 'codex') return { baseUrl: codexBaseUrl(config?.config), apiKey: config?.auth?.OPENAI_API_KEY };
  if (type === 'gemini') return { baseUrl: env.GOOGLE_GEMINI_BASE_URL || env.GEMINI_BASE_URL, apiKey: env.GEMINI_API_KEY || env.GOOGLE_API_KEY };
  return null;
}

function parseRow(row) {
  try {
    const auth = readCredentials(row.app_type, JSON.parse(row.settings_config));
    if (!auth || typeof auth.baseUrl !== 'string' || typeof auth.apiKey !== 'string' || !auth.apiKey.trim()) return null;
    const source = { baseUrl: auth.baseUrl.trim(), apiKey: auth.apiKey.trim(), from: 'CC Switch (' + row.app_type + ')' };
    let meta;
    try { meta = JSON.parse(row.meta || '{}'); } catch (_) { return { ...source, manualOnly: true }; }
    const usage = meta?.usage_script;
    if (!usage?.enabled) return source;
    const manual = { ...source, manualOnly: true };
    if (usage.language !== 'javascript' || typeof usage.code !== 'string') return manual;
    // A separate query credential/identity is outside this contract.
    if (usage.apiKey || usage.accessToken || usage.userId || usage.baseUrl) return manual;
    const match = REQUEST.exec(usage.code);
    if (!match || !validEndpoint(source.baseUrl, match[2])) return manual;
    const extractor = usage.code.slice(match[0].length).trim().replace(/\r\n/g, '\n');
    const fingerprint = crypto.createHash('sha256').update(extractor).digest('hex');
    const usageCurrency = fingerprint === RMB_EXTRACTOR ? 'CNY' : null;
    if (!usageCurrency && !DIRECT_EXTRACTOR.test(extractor)) return manual;
    return { ...source, type: 'custom', adapter: ADAPTER, usageUrl: new URL(match[2]).href, usageCurrency };
  } catch (_) {
    return null;
  }
}

function discover(home) {
  const file = path.join(home, '.cc-switch', 'cc-switch.db');
  if (!fs.existsSync(file)) return [];
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('SELECT app_type, settings_config, meta FROM providers ORDER BY app_type, id').all();
    return rows.map(parseRow).filter(Boolean);
  } catch (_) {
    return [];
  } finally {
    db?.close();
  }
}

// Codex's selected relay can be absent from the TOML while CC Switch still
// records the provider used by successful proxy requests. Require one stable
// provider across the latest Codex proxy samples, then match its credentials
// in memory against configured quota sources. Nothing from the database row
// is returned to callers.
function codexProxyProvider(home, model, providers, { dbPath } = {}) {
  if (typeof model !== 'string' || !/^ccs-[\w./:+-]+$/i.test(model)) return null;
  const file = dbPath || path.join(home, '.cc-switch', 'cc-switch.db');
  if (!fs.existsSync(file)) return null;
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file, { readOnly: true });
    const nowMs = Date.now();
    const nowSeconds = Math.floor(nowMs / 1000);
    const minSeconds = nowSeconds - Math.floor(CODEX_PROXY_EVIDENCE_MS / 1000);
    const select = `
      SELECT p.id, p.app_type, p.settings_config, p.meta,
        l.request_model, l.status_code, l.data_source, l.created_at, l.rowid AS sample_order
      FROM proxy_request_logs l
      LEFT JOIN providers p ON p.id = l.provider_id AND p.app_type = l.app_type
      WHERE l.app_type = 'codex' AND l.request_model = ? AND l.data_source = 'proxy'
        AND l.status_code = 200 AND l.created_at BETWEEN ? AND ?
      ORDER BY l.created_at DESC, l.rowid DESC LIMIT 4`;
    const secondsRows = db.prepare(select).all(model, minSeconds, nowSeconds);
    const millisRows = db.prepare(select).all(model, nowMs - CODEX_PROXY_EVIDENCE_MS, nowMs);
    const rows = [...secondsRows, ...millisRows].sort((first, second) => {
      const seconds = (value) => Number(value.created_at) > 100000000000 ? Number(value.created_at) / 1000 : Number(value.created_at);
      return seconds(second) - seconds(first) || Number(second.sample_order) - Number(first.sample_order);
    }).slice(0, 4);
    if (rows.length < 1) return null;
    // Keep missing providers in the sample set. Dropping their successful requests
    // would silently assign the current model to an older, still-configured wallet.
    const providerIds = new Set(rows.map((row) => String(row.id || '')));
    if (providerIds.size !== 1 || providerIds.has('')) return null;
    const [row] = rows;
    const ccProvider = parseRow(row);
    if (!ccProvider) return null;
    const matches = (Array.isArray(providers) ? providers : [])
      .filter((provider) => provider?.enabled && sameAccount(provider, ccProvider));
    return matches.length === 1 ? matches[0].id : null;
  } catch (_) {
    return null;
  } finally {
    db?.close();
  }
}

module.exports = { ADAPTER, discover, parseRow, validEndpoint, sameAccount, codexProxyProvider };
