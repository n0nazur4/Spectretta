'use strict';

// Read-only metrics reader for the CC Switch desktop database
// (~/.cc-switch/cc-switch.db, table proxy_request_logs).
//
// Only proxy_request_logs is ever queried. Credential tables (providers,
// settings, ...) are never opened or read. The database is opened readOnly and
// closed in a finally block. No third-party dependencies: node:sqlite only.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DB_RELATIVE = path.join('.cc-switch', 'cc-switch.db');
const LOG_TABLE = 'proxy_request_logs';
const HOUR_MS = 60 * 60 * 1000;
const TREND_BUCKETS = 24;
const QUALITY_APPS = new Set([
  'agy', 'antigravity', 'claude', 'codex', 'cursor', 'deepseek', 'dsh', 'gemini',
  'kimi', 'mcode', 'minimax-code', 'openclaw', 'opencode', 'qoder', 'zcode',
]);
const QUALITY_COLUMNS = [
  'app_type', 'created_at', 'input_tokens', 'output_tokens', 'cache_read_tokens',
  'cache_creation_tokens', 'input_token_semantics', 'first_token_ms', 'status_code', 'total_cost_usd',
];
const ROUND_COLUMNS = [...QUALITY_COLUMNS, 'model'];

function toFiniteNumber(value) {
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function optionalNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// Normalize a raw sqlite row so no BigInt leaks into consumers; other tables
// may hold nanosecond integers, so statements are read as BigInt and converted.
function normalizeRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = typeof value === 'bigint' ? Number(value) : value;
  }
  return out;
}

// 1 = input_tokens already includes the cached portion (codex):
//     hit rate = cache_read / input
// 2 = input_tokens excludes the cached portion (zcode, mcode, dsh, agy):
//     hit rate = cache_read / (input + cache_read)
// 0 (or unknown) = unknown semantics (claude, opencode): use the 2 formula and
//     flag the result as inferred.
function rowSemantics(row) {
  const raw = row ? row.input_token_semantics : null;
  const n = optionalNumber(raw);
  if (n === 1) return { reported: 1, inclusive: true, inferred: false };
  if (n === 2) return { reported: 2, inclusive: false, inferred: false };
  return { reported: n === 0 ? 0 : null, inclusive: false, inferred: true };
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

// Nearest-rank percentile over an ascending-sorted array (rank = ceil(p/100*N)).
function percentileSorted(sorted, p) {
  if (!Array.isArray(sorted) || sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length, Math.max(1, rank)) - 1;
  return sorted[index];
}

function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return percentileSorted(sorted, p);
}

/**
 * Read request log rows from the CC Switch database.
 *
 * Opens ~/.cc-switch/cc-switch.db read-only via node:sqlite and returns rows
 * created at or after sinceSec (when provided), optionally restricted to the
 * given appTypes. Any failure (missing database, missing table, locked
 * database, malformed data) yields an empty array instead of throwing.
 *
 * @param {{ home?: string, sinceSec?: number, untilSec?: number, appTypes?: string[], columns?: string[], allowMissingColumns?: boolean }} [options]
 * @returns {object[]}
 */
function readRequestLogs(options = {}) {
  const { home, sinceSec, untilSec, appTypes, columns, allowMissingColumns } = options || {};
  let db = null;
  try {
    const baseDir = home || os.homedir();
    const dbPath = path.join(baseDir, DB_RELATIVE);
    if (!fs.existsSync(dbPath)) return [];

    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });

    const where = [];
    const params = [];
    if (sinceSec !== null && sinceSec !== undefined && sinceSec !== '') {
      const since = optionalNumber(sinceSec);
      if (since !== null) {
        where.push('created_at >= ?');
        params.push(since);
      }
    }
    const until = optionalNumber(untilSec);
    if (until !== null) {
      where.push('created_at <= ?');
      params.push(until);
    }
    const types = Array.isArray(appTypes)
      ? appTypes.filter((value) => typeof value === 'string' && value !== '')
      : [];
    if (types.length > 0) {
      where.push(`app_type IN (${types.map(() => '?').join(', ')})`);
      params.push(...types);
    }

    let selected = Array.isArray(columns)
      ? columns.filter((name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      : [];
    if (allowMissingColumns && selected.length > 0) {
      const available = new Set(db.prepare(`PRAGMA table_info(${LOG_TABLE})`).all().map((column) => column.name));
      selected = selected.filter((column) => available.has(column));
      if (selected.length === 0) return [];
    }
    let sql = `SELECT ${selected.length > 0 ? selected.join(', ') : '*'} FROM ${LOG_TABLE}`;
    if (where.length > 0) sql += ` WHERE ${where.join(' AND ')}`;
    sql += ' ORDER BY created_at ASC';

    const stmt = db.prepare(sql);
    if (typeof stmt.setReadBigInts === 'function') stmt.setReadBigInts(true);
    const rows = [];
    for (const raw of stmt.all(...params)) rows.push(normalizeRow(raw));
    return rows;
  } catch (_) {
    return [];
  } finally {
    try {
      if (db) db.close();
    } catch (_) {
      // Closing a read-only handle must never surface as a read failure.
    }
  }
}

function metricsForRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const requests = list.length;
  let errors = 0;
  let errorSamples = 0;
  let cacheSamples = 0;
  let usageTokens = 0;
  let hasUsage = false;
  let hasCost = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  let totalCostUsd = 0;

  let rateNumerator = 0;
  let rateDenominator = 0;
  let inferredCache = false;
  const semanticsCounts = new Map();

  const firstTokens = [];
  let firstTokenMissing = 0;
  const durations = [];

  for (const row of list) {
    if (!row || typeof row !== 'object') continue;

    const status = optionalNumber(row.status_code);
    if (status !== null && status >= 100) {
      errorSamples += 1;
      if (status >= 400) errors += 1;
    }

    const input = toFiniteNumber(row.input_tokens);
    const output = toFiniteNumber(row.output_tokens);
    const cacheRead = toFiniteNumber(row.cache_read_tokens);
    const cacheCreation = toFiniteNumber(row.cache_creation_tokens);

    inputTokens += input;
    outputTokens += output;
    cacheReadTokens += cacheRead;
    cacheCreationTokens += cacheCreation;
    const cost = optionalNumber(row.total_cost_usd);
    if (cost !== null) {
      hasCost = true;
      totalCostUsd += cost;
    }

    const sem = rowSemantics(row);
    if (sem.reported !== null) {
      semanticsCounts.set(sem.reported, (semanticsCounts.get(sem.reported) || 0) + 1);
    }
    if (sem.inferred) inferredCache = true;

    // Semantics 1: input already contains the cached portion.
    // Semantics 2 / unknown: input excludes the cached portion.
    const denom = sem.inclusive ? input : input + cacheRead;
    if ([row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_creation_tokens]
      .some((value) => optionalNumber(value) !== null)) {
      hasUsage = true;
      usageTokens += denom + output + (sem.inclusive ? 0 : cacheCreation);
    }
    if (denom > 0 && optionalNumber(row.cache_read_tokens) !== null) {
      cacheSamples += 1;
      rateNumerator += cacheRead;
      rateDenominator += denom;
    }

    const firstToken = optionalNumber(row.first_token_ms);
    if (firstToken !== null && firstToken > 0) firstTokens.push(firstToken);
    else firstTokenMissing += 1;

    const duration = optionalNumber(row.duration_ms);
    if (duration !== null) durations.push(duration);
  }

  let cacheSemantics = null;
  let bestCount = -1;
  for (const [value, count] of semanticsCounts) {
    if (count > bestCount || (count === bestCount && (cacheSemantics === null || value < cacheSemantics))) {
      cacheSemantics = value;
      bestCount = count;
    }
  }

  const sortedFirstTokens = [...firstTokens].sort((a, b) => a - b);
  const sortedDurations = [...durations].sort((a, b) => a - b);

  return {
    requests,
    errors,
    errorRate: requests > 0 ? errors / requests : null,
    errorSamples,
    cacheSamples,
    cacheTokenTotal: rateDenominator,
    usageTokens: hasUsage ? usageTokens : null,
    reportedCostUsd: hasCost ? totalCostUsd : null,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    cacheSemantics,
    cacheHitRate: rateDenominator > 0 ? clamp01(rateNumerator / rateDenominator) : null,
    inferredCache,
    firstTokenMs: {
      p50: percentileSorted(sortedFirstTokens, 50),
      p90: percentileSorted(sortedFirstTokens, 90),
      p99: percentileSorted(sortedFirstTokens, 99),
      samples: sortedFirstTokens.length,
      missing: firstTokenMissing,
    },
    durationMs: {
      median: percentileSorted(sortedDurations, 50),
      samples: sortedDurations.length,
    },
    totalCostUsd,
  };
}

/**
 * Group rows by app_type and compute per-tool metrics.
 *
 * @param {object[]} rows
 * @param {{ now?: number }} [options]
 * @returns {object[]} one entry per app_type, sorted by appType
 */
function summarize(rows, options = {}) {
  void options; // `now` is accepted for symmetry; metrics are purely row-derived.
  const groups = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const key = row.app_type === null || row.app_type === undefined || row.app_type === ''
      ? 'unknown'
      : String(row.app_type);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map((appType) => ({ appType, ...metricsForRows(groups.get(appType)) }));
}

/**
 * Metrics for a single session (same shape as summarize's per-tool entry),
 * plus request time span and requests-per-minute.
 *
 * @param {object[]} rows
 * @param {string} sessionId
 * @param {{ now?: number }} [options]
 * @returns {object}
 */
function sessionMetrics(rows, sessionId, options = {}) {
  void options;
  const list = Array.isArray(rows) ? rows : [];
  const target = sessionId === null || sessionId === undefined ? null : String(sessionId);
  const matched = target === null
    ? []
    : list.filter((row) => row && typeof row === 'object'
      && row.session_id !== null && row.session_id !== undefined
      && String(row.session_id) === target);

  let minCreated = null;
  let maxCreated = null;
  for (const row of matched) {
    const created = optionalNumber(row.created_at);
    if (created === null) continue;
    if (minCreated === null || created < minCreated) minCreated = created;
    if (maxCreated === null || created > maxCreated) maxCreated = created;
  }
  const spanSec = minCreated !== null && maxCreated !== null ? maxCreated - minCreated : 0;
  const requests = matched.length;
  const requestsPerMinute = spanSec > 0 ? requests / (spanSec / 60) : 0;

  return {
    sessionId: target,
    ...metricsForRows(matched),
    spanStart: minCreated,
    spanEnd: maxCreated,
    spanSec,
    requestsPerMinute,
  };
}

/**
 * Keep only rows whose created_at falls within [now - windowSec, now].
 *
 * @param {object[]} rows
 * @param {{ now?: number, windowSec?: number }} [options]
 * @returns {object[]}
 */
function rollingWindow(rows, options = {}) {
  const { now, windowSec } = options || {};
  const span = optionalNumber(windowSec);
  if (span === null || span <= 0) return [];
  const nowValue = optionalNumber(now);
  const nowSec = nowValue === null ? Math.floor(Date.now() / 1000) : nowValue;
  const start = nowSec - span;
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    if (!row || typeof row !== 'object') return false;
    const created = optionalNumber(row.created_at);
    return created !== null && created >= start && created <= nowSec;
  });
}

function readCallQualityTrend({ now = Date.now(), home = os.homedir(), readLogs = readRequestLogs } = {}) {
  const endMs = now;
  const startMs = endMs - TREND_BUCKETS * HOUR_MS;
  const rows = readLogs({
    home,
    sinceSec: Math.ceil(startMs / 1000),
    untilSec: Math.floor(endMs / 1000),
    appTypes: [...QUALITY_APPS],
    columns: QUALITY_COLUMNS,
    allowMissingColumns: true,
  });
  const tools = new Map();
  for (const row of rows) {
    const seconds = optionalNumber(row?.created_at);
    if (seconds === null || !QUALITY_APPS.has(row.app_type)) continue;
    const at = seconds * 1000;
    if (at < startMs || at > endMs) continue;
    let buckets = tools.get(row.app_type);
    if (!buckets) {
      buckets = Array.from({ length: TREND_BUCKETS }, () => []);
      tools.set(row.app_type, buckets);
    }
    const index = Math.min(TREND_BUCKETS - 1, Math.floor((at - startMs) / HOUR_MS));
    buckets[index].push(row);
  }
  const series = [...tools.keys()].sort().map((appType) => ({
    appType,
    buckets: tools.get(appType).map((bucket, index) => {
      const summary = metricsForRows(bucket);
      return {
        startMs: startMs + index * HOUR_MS,
        endMs: startMs + (index + 1) * HOUR_MS,
        requests: summary.requests,
        cacheHitRate: summary.cacheHitRate,
        firstTokenP50Ms: summary.firstTokenMs.p50,
        errorRate: summary.errorSamples ? summary.errors / summary.errorSamples : null,
        totalTokens: summary.usageTokens,
        totalCostUsd: summary.reportedCostUsd,
      };
    }),
  }));
  return {
    detected: series.length > 0 || fs.existsSync(path.join(home, DB_RELATIVE)),
    startMs, endMs, bucketMs: HOUR_MS, series,
  };
}

module.exports = {
  QUALITY_APPS,
  ROUND_COLUMNS,
  readCallQualityTrend,
  readRequestLogs,
  summarize,
  sessionMetrics,
  rollingWindow,
  // exported for tests / callers that need the same percentile convention
  percentile,
};
