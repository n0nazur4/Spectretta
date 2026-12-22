'use strict';

/*
 * 调用质量判定与每轮数据展示。
 *
 * 目标：把一轮对话来自 CC Switch 请求日志的调用指标判成值不值得标记（缓存偏低、
 * 首字偏慢、错误率偏高），并生成三行纯数据展示（缓存命中率 / 首字延迟 / 错误率与次数）。
 * 正常轮次也照常显示数据，只是不加评价词。
 *
 * 纯函数模块：无文件读写、无网络、无计时器、不依赖第三方包。
 * 判定器只吃汇总结果，不直接读数据库。
 *
 * ── 输入结构（由 src/main/cc-switch-metrics.js 的 summarize / sessionMetrics 产出）──
 *
 * rows（仅 baseline() 使用，对应 proxy_request_logs 的行）：
 *   {
 *     app_type: 'codex' | 'zcode' | 'mcode' | 'claude' | ...,
 *     input_tokens: number,
 *     output_tokens: number,
 *     cache_read_tokens: number,
 *     cache_creation_tokens: number,
 *     input_token_semantics: 0 | 1 | 2,
 *        1 = input_tokens 已含缓存读：命中率 = cache_read / input；
 *        2 = input_tokens 不含缓存读：命中率 = cache_read / (input + cache_read)；
 *        0 = 未知，按 2 计算并把 inferred 置为 true；
 *     first_token_ms: number | null   // null 或 0 表示无采样
 *     status_code, created_at, session_id  // baseline 不使用
 *   }
 *
 * session（evaluate() 使用的会话/时间窗汇总；同时兼容 snake_case 别名）：
 *   {
 *     appType: string,
 *     model: string,                 // 可选；有则优先用（appType, model）基线，否则只用工具基线
 *     requests: number,              // 窗口内请求总数
 *     errors: number,                // 失败请求数（status_code >= 400 或网络失败）
 *     inputTokens: number,
 *     cacheReadTokens: number,
 *     cacheCreationTokens: number,   // 可选，仅透传
 *     inputTokenSemantics: 0 | 1 | 2,
 *     cacheSamples: number,          // 有有效缓存口径的请求数；缺省时按 requests 计
 *     cacheHitRate: number | null,   // 可选预计算命中率（0..1；>1 按百分数容错）；优先采用逐请求汇总的命中率
 *     totalTokens: number,           // 可选；缺省按口径：semantics=1 为 inputTokens，否则 inputTokens + cacheReadTokens
 *     firstTokenSamples: number,     // 有首字采样的请求数
 *     firstTokenP50Ms: number | null,
 *     errorRate: number | null       // 可选预计算错误率（0..1）
 *   }
 *   口径 0 表示命中率只是推断值：仍计算并返回 cacheHitRate 与 inferred，但不产生缓存告警。
 *   总提示词量按口径计：semantics=1 时 inputTokens 已含缓存，总量就是 inputTokens；
 *   semantics=2/0 时总量为 inputTokens + cacheReadTokens。wastedTokens = gap × 总提示词量。
 *
 * baseline（baseline() 的返回值，也可手工构造）：
 *   {
 *     global: { cacheHitRate, firstTokenP50Ms, cacheSamples, firstTokenSamples, ... },
 *     byApp: {
 *       [appType]: { cacheHitRate, firstTokenP50Ms, cacheSamples, firstTokenSamples,
 *                    cacheFallback, firstTokenFallback, cacheInferred, cacheSource, firstTokenSource }
 *     },
 *     byModel: {
 *       [appType]: {
 *         [model]: { cacheHitRate, firstTokenP50Ms, cacheSamples, firstTokenSamples,
 *                    cacheFallback, firstTokenFallback, cacheInferred, cacheSource, firstTokenSource }
 *       }
 *     }
 *   }
 *   rows 的 model 列（也接受 model_name / modelName）用于按（工具, 模型）分桶。
 *   某（工具, 模型）的某指标有效行少于 30 时退到该工具的基线，再退到全局；
 *   某工具的有效行少于 30 时退到全局；全局也不足 30 时对应指标为 null（表示该指标不判）。
 */

const MIN_BASELINE_ROWS = 30;

const CACHE_GAP_POINTS = 0.25;      // 比基线低 25 个百分点及以上
const MIN_CACHE_TOKENS = 20000;     // 总提示词量不少于 2 万（按口径：semantics=1 仅 inputTokens）
const MIN_CACHE_SAMPLES = 5;        // 至少 5 个有缓存样本的请求才判
const FIRST_TOKEN_RATIO = 4;        // 超过基线 p50 的 4 倍
const FIRST_TOKEN_ABS_MS = 10000;   // 且绝对值超过 10 秒
const MIN_FIRST_TOKEN_SAMPLES = 8;
const ERROR_RATE_LIMIT = 0.2;       // 错误率超过 20%
const MIN_ERROR_REQUESTS = 5;
const WARN_COLOR = '#e0433f';

const KIND_CACHE = 'cache-hit-low';
const KIND_FIRST = 'first-token-slow';
const KIND_ERROR = 'error-rate-high';
const ALERT_METRICS = Object.freeze({
  [KIND_CACHE]: { kind: 'cache', valueKey: 'sessionRate', label: '缓存命中', status: '偏低', style: 'A' },
  [KIND_FIRST]: { kind: 'first-token', valueKey: 'sessionP50Ms', label: '首字', status: '偏慢', style: 'P' },
  [KIND_ERROR]: { kind: 'error', valueKey: 'errorRate', label: '错误率', status: '偏高', style: 'C' },
});
const REPORT_COOLDOWN_MS = 30 * 60 * 1000;
const REPORT_DAY_MS = 24 * 60 * 60 * 1000;
const REPORT_DAILY_LIMIT = 4;

const APP_NAMES = Object.freeze({
  codex: 'Codex',
  zcode: 'ZCode',
  mcode: 'MiniMax Code',
  agy: 'Antigravity',
  claude: 'Claude',
  cursor: 'Cursor',
  gemini: 'Gemini',
  antigravity: 'Antigravity',
  dsh: 'DSH',
  deepseek: 'DeepSeek',
  kimi: 'Kimi',
  qoder: 'Qoder',
  relay: '中转站',
});

function toNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function toNonNeg(value) {
  const n = toNum(value);
  return n !== null && n >= 0 ? n : null;
}

function toPositive(value) {
  const n = toNum(value);
  return n !== null && n > 0 ? n : null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function firstDefined(source, keys) {
  if (!source || typeof source !== 'object') return undefined;
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key];
  }
  return undefined;
}

function normalizeSemantics(value) {
  const n = toNum(value);
  if (n === 1) return 1;
  if (n === 2) return 2;
  return 0;
}

function normalizeRate(value) {
  const n = toNum(value);
  if (n === null) return null;
  const rate = n > 1 && n <= 100 ? n / 100 : n;
  return clamp(rate, 0, 1);
}

/** 命中率：按 input_token_semantics 选择分母；denominator <= 0 时返回 null。 */
function cacheRateFor(semantics, inputTokens, cacheReadTokens) {
  if (inputTokens === null || cacheReadTokens === null) return null;
  const denominator = semantics === 1 ? inputTokens : inputTokens + cacheReadTokens;
  if (denominator <= 0) return null;
  return clamp(cacheReadTokens / denominator, 0, 1);
}

function median(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function emptyBucket() {
  return {
    rows: 0,
    cacheReadSum: 0,
    cacheDenomSum: 0,
    cacheSamples: 0,
    cacheInferred: false,
    firstTokenValues: [],
    firstTokenSamples: 0,
  };
}

function addRow(bucket, semantics, inputTokens, cacheReadTokens, firstTokenMs) {
  bucket.rows += 1;
  if (inputTokens !== null && cacheReadTokens !== null) {
    const denominator = semantics === 1 ? inputTokens : inputTokens + cacheReadTokens;
    if (denominator > 0) {
      bucket.cacheReadSum += cacheReadTokens;
      bucket.cacheDenomSum += denominator;
      bucket.cacheSamples += 1;
      if (semantics === 0) bucket.cacheInferred = true;
    }
  }
  if (firstTokenMs !== null) {
    bucket.firstTokenValues.push(firstTokenMs);
    bucket.firstTokenSamples += 1;
  }
}

function bucketSummary(bucket) {
  const cacheHitRate = bucket.cacheSamples > 0
    ? clamp(bucket.cacheReadSum / bucket.cacheDenomSum, 0, 1)
    : null;
  return {
    cacheHitRate,
    firstTokenP50Ms: median(bucket.firstTokenValues),
    cacheSamples: bucket.cacheSamples,
    firstTokenSamples: bucket.firstTokenSamples,
    rows: bucket.rows,
    cacheInferred: bucket.cacheInferred,
  };
}

/**
 * 按 app_type 以及（app_type, model）求缓存命中率与首字 p50 基线。
 * 某（工具, 模型）有效行少于 30 时退到工具基线，再退到全局；
 * 工具有效行少于 30 时退到全局；全局也不足 30 时该指标为 null（不判）。
 */
function baseline(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const globalBucket = emptyBucket();
  const appBuckets = new Map();
  const modelBuckets = new Map();

  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const appType = String(row.app_type ?? row.appType ?? '').trim() || 'unknown';
    const model = String(row.model ?? row.model_name ?? row.modelName ?? '').trim();
    const semantics = normalizeSemantics(row.input_token_semantics ?? row.inputTokenSemantics);
    const inputTokens = toNonNeg(row.input_tokens ?? row.inputTokens);
    const cacheReadTokens = toNonNeg(row.cache_read_tokens ?? row.cacheReadTokens);
    const firstTokenMs = toPositive(row.first_token_ms ?? row.firstTokenMs);

    if (!appBuckets.has(appType)) appBuckets.set(appType, emptyBucket());
    addRow(appBuckets.get(appType), semantics, inputTokens, cacheReadTokens, firstTokenMs);
    addRow(globalBucket, semantics, inputTokens, cacheReadTokens, firstTokenMs);

    if (model) {
      if (!modelBuckets.has(appType)) modelBuckets.set(appType, new Map());
      const models = modelBuckets.get(appType);
      if (!models.has(model)) models.set(model, emptyBucket());
      addRow(models.get(model), semantics, inputTokens, cacheReadTokens, firstTokenMs);
    }
  }

  const globalRaw = bucketSummary(globalBucket);
  const globalOkCache = globalRaw.cacheSamples >= MIN_BASELINE_ROWS;
  const globalOkFirst = globalRaw.firstTokenSamples >= MIN_BASELINE_ROWS;
  const global = {
    cacheHitRate: globalOkCache ? globalRaw.cacheHitRate : null,
    firstTokenP50Ms: globalOkFirst ? globalRaw.firstTokenP50Ms : null,
    cacheSamples: globalRaw.cacheSamples,
    firstTokenSamples: globalRaw.firstTokenSamples,
    cacheInferred: globalRaw.cacheInferred,
    cacheSource: globalOkCache ? 'global' : null,
    firstTokenSource: globalOkFirst ? 'global' : null,
  };

  const appOwnOk = new Map();
  const byApp = {};
  for (const [appType, bucket] of appBuckets.entries()) {
    const own = bucketSummary(bucket);
    const ownCacheOk = own.cacheSamples >= MIN_BASELINE_ROWS;
    const ownFirstOk = own.firstTokenSamples >= MIN_BASELINE_ROWS;
    appOwnOk.set(appType, { cache: ownCacheOk, first: ownFirstOk });
    byApp[appType] = {
      cacheHitRate: ownCacheOk ? own.cacheHitRate : global.cacheHitRate,
      firstTokenP50Ms: ownFirstOk ? own.firstTokenP50Ms : global.firstTokenP50Ms,
      cacheSamples: own.cacheSamples,
      firstTokenSamples: own.firstTokenSamples,
      rows: own.rows,
      cacheFallback: !ownCacheOk,
      firstTokenFallback: !ownFirstOk,
      cacheInferred: ownCacheOk ? own.cacheInferred : global.cacheInferred,
      cacheSource: ownCacheOk ? 'app' : (globalOkCache ? 'global' : null),
      firstTokenSource: ownFirstOk ? 'app' : (globalOkFirst ? 'global' : null),
    };
  }

  const byModel = {};
  for (const [appType, models] of modelBuckets.entries()) {
    const appEntry = byApp[appType];
    const appOk = appOwnOk.get(appType) || { cache: false, first: false };
    byModel[appType] = {};
    for (const [model, bucket] of models.entries()) {
      const own = bucketSummary(bucket);
      const ownCacheOk = own.cacheSamples >= MIN_BASELINE_ROWS;
      const ownFirstOk = own.firstTokenSamples >= MIN_BASELINE_ROWS;
      byModel[appType][model] = {
        cacheHitRate: ownCacheOk ? own.cacheHitRate : appEntry.cacheHitRate,
        firstTokenP50Ms: ownFirstOk ? own.firstTokenP50Ms : appEntry.firstTokenP50Ms,
        cacheSamples: own.cacheSamples,
        firstTokenSamples: own.firstTokenSamples,
        rows: own.rows,
        cacheFallback: !ownCacheOk,
        firstTokenFallback: !ownFirstOk,
        cacheInferred: ownCacheOk ? own.cacheInferred : appEntry.cacheInferred,
        cacheSource: ownCacheOk ? 'model' : (appOk.cache ? 'app' : (globalOkCache ? 'global' : null)),
        firstTokenSource: ownFirstOk ? 'model' : (appOk.first ? 'app' : (globalOkFirst ? 'global' : null)),
      };
    }
  }

  return { totalRows: list.length, minSamples: MIN_BASELINE_ROWS, global, byApp, byModel };
}

function resolveBaseline(baselineObj, appType, model) {
  if (!baselineObj || typeof baselineObj !== 'object') {
    return { cacheHitRate: null, firstTokenP50Ms: null, cacheSource: null, firstTokenSource: null };
  }
  const global = baselineObj.global && typeof baselineObj.global === 'object' ? baselineObj.global : null;
  const byApp = baselineObj.byApp && typeof baselineObj.byApp === 'object' ? baselineObj.byApp : null;
  const byModel = baselineObj.byModel && typeof baselineObj.byModel === 'object' ? baselineObj.byModel : null;

  let appEntry = null;
  let flatEntry = null;
  if (byApp && appType && byApp[appType] && typeof byApp[appType] === 'object') appEntry = byApp[appType];
  else if (appType && baselineObj[appType] && typeof baselineObj[appType] === 'object' && !global && !byApp) {
    appEntry = baselineObj[appType];
  } else if (!global && !byApp && !byModel && ('cacheHitRate' in baselineObj || 'firstTokenP50Ms' in baselineObj)) {
    flatEntry = baselineObj;
  }

  let modelEntry = null;
  if (byModel && appType && model && byModel[appType] && typeof byModel[appType] === 'object') {
    const entry = byModel[appType][model];
    if (entry && typeof entry === 'object') modelEntry = entry;
  }

  const pick = (valueKey, sampleKey) => {
    const candidates = [modelEntry, appEntry, flatEntry, global];
    for (const entry of candidates) {
      if (!entry) continue;
      const value = valueKey === 'cacheHitRate'
        ? normalizeRate(entry[valueKey])
        : toPositive(entry[valueKey]);
      if (value === null) continue;
      const samples = toNum(entry[sampleKey]);
      if (samples !== null && samples < MIN_BASELINE_ROWS) continue;
      return value;
    }
    return null;
  };

  const cacheHitRate = pick('cacheHitRate', 'cacheSamples');
  const firstTokenP50Ms = pick('firstTokenP50Ms', 'firstTokenSamples');
  const sourceOf = (metric, value) => {
    if (value === null) return null;
    if (metric === 'cache') {
      if (modelEntry && normalizeRate(modelEntry.cacheHitRate) === value && (toNum(modelEntry.cacheSamples) === null || toNum(modelEntry.cacheSamples) >= MIN_BASELINE_ROWS)) return modelEntry.cacheSource || 'model';
      if (appEntry && normalizeRate(appEntry.cacheHitRate) === value) return appEntry.cacheSource || 'app';
      if (flatEntry && normalizeRate(flatEntry.cacheHitRate) === value) return 'app';
      return 'global';
    }
    if (modelEntry && toPositive(modelEntry.firstTokenP50Ms) === value && (toNum(modelEntry.firstTokenSamples) === null || toNum(modelEntry.firstTokenSamples) >= MIN_BASELINE_ROWS)) return modelEntry.firstTokenSource || 'model';
    if (appEntry && toPositive(appEntry.firstTokenP50Ms) === value) return appEntry.firstTokenSource || 'app';
    if (flatEntry && toPositive(flatEntry.firstTokenP50Ms) === value) return 'app';
    return 'global';
  };
  return {
    cacheHitRate,
    firstTokenP50Ms,
    cacheSource: sourceOf('cache', cacheHitRate),
    firstTokenSource: sourceOf('first', firstTokenP50Ms),
  };
}

/**
 * 判定一个会话/时间窗，返回 { alerts, metrics, eligible }。
 * alerts 按规则顺序（缓存偏低、首字偏慢、错误率偏高）排列，不截断。
 */
function evaluate(session, baselineObj, opts) {
  const source = session && typeof session === 'object' ? session : {};
  const options = opts && typeof opts === 'object' ? opts : {};

  const appType = String(firstDefined(source, ['appType', 'app_type']) ?? options.appType ?? '').trim();
  const model = String(firstDefined(source, ['model', 'modelName', 'model_name']) ?? options.model ?? '').trim();
  const requests = toNonNeg(firstDefined(source, ['requests', 'requestCount', 'request_count', 'totalRequests']));
  const errorsRaw = toNonNeg(firstDefined(source, ['errors', 'errorCount', 'error_count', 'failedRequests']));
  const inputTokens = toNonNeg(firstDefined(source, ['inputTokens', 'input_tokens']));
  const cacheReadTokens = toNonNeg(firstDefined(source, ['cacheReadTokens', 'cache_read_tokens']));
  const semantics = normalizeSemantics(firstDefined(source, ['inputTokenSemantics', 'input_token_semantics']));

  const hitRate = normalizeRate(firstDefined(source, ['cacheHitRate', 'cache_hit_rate']))
    ?? cacheRateFor(semantics, inputTokens, cacheReadTokens);
  const inferred = (semantics === 0 && hitRate !== null) || source.inferred === true;

  const cacheSamplesRaw = toNonNeg(firstDefined(source, ['cacheSamples', 'cache_samples', 'cacheRequestCount', 'cache_request_count']));
  const cacheSamples = cacheSamplesRaw !== null ? cacheSamplesRaw : (requests !== null ? requests : 0);

  // 总提示词量按口径：semantics=1 时 inputTokens 已含缓存；否则为 inputTokens + cacheReadTokens。
  let totalTokens;
  if (inputTokens !== null && cacheReadTokens !== null) {
    totalTokens = semantics === 1 ? inputTokens : inputTokens + cacheReadTokens;
  } else {
    const explicitTotal = toNonNeg(firstDefined(source, ['totalTokens', 'total_tokens']));
    totalTokens = explicitTotal !== null ? explicitTotal : (inputTokens || 0) + (cacheReadTokens || 0);
  }

  totalTokens = toNonNeg(source.cacheTokenTotal) ?? totalTokens;
  const firstTokenSamples = toNonNeg(firstDefined(source, ['firstTokenSamples', 'first_token_samples', 'firstTokenCount', 'first_token_count'])) || 0;
  const firstTokenP50Ms = toPositive(firstDefined(source, ['firstTokenP50Ms', 'first_token_p50_ms', 'first_token_ms_p50']));

  const errorSamples = toNonNeg(source.errorSamples) ?? requests;
  let errorRate = null;
  let errors = errorsRaw;
  if (errorSamples !== null && errorSamples > 0 && errors !== null) errorRate = clamp(errors / errorSamples, 0, 1);
  if (errorRate === null) errorRate = normalizeRate(firstDefined(source, ['errorRate', 'error_rate']));
  if (errors === null && errorRate !== null && requests !== null) errors = Math.round(errorRate * requests);

  const base = resolveBaseline(baselineObj, appType, model);
  const config = {
    cacheGapPoints: toPositive(options.cacheGapPoints) !== null ? options.cacheGapPoints : CACHE_GAP_POINTS,
    minCacheTokens: toPositive(options.minCacheTokens) !== null ? options.minCacheTokens : MIN_CACHE_TOKENS,
    minCacheSamples: toPositive(options.minCacheSamples) !== null ? options.minCacheSamples : MIN_CACHE_SAMPLES,
    firstTokenRatio: toPositive(options.firstTokenRatio) !== null ? options.firstTokenRatio : FIRST_TOKEN_RATIO,
    firstTokenMinMs: toPositive(options.firstTokenMinMs) !== null ? options.firstTokenMinMs : FIRST_TOKEN_ABS_MS,
    directFirstTokenMs: toPositive(options.firstTokenP50Ms),
    minFirstTokenSamples: toPositive(options.minFirstTokenSamples) !== null ? options.minFirstTokenSamples : MIN_FIRST_TOKEN_SAMPLES,
    errorRateLimit: toPositive(options.errorRateLimit) !== null ? options.errorRateLimit : ERROR_RATE_LIMIT,
    minErrorRequests: toPositive(options.minRequests) !== null ? options.minRequests : MIN_ERROR_REQUESTS,
  };

  const alerts = [];

  // 规则 1：缓存命中率偏低（样本 >= 5；口径未知/推断值不报警）。
  const cacheEligible = base.cacheHitRate !== null
    && hitRate !== null
    && !inferred
    && semantics !== 0
    && cacheSamples >= config.minCacheSamples
    && totalTokens >= config.minCacheTokens;
  if (cacheEligible) {
    const gap = base.cacheHitRate - hitRate;
    if (gap >= config.cacheGapPoints - 1e-9) {
      alerts.push({
        kind: KIND_CACHE,
        appType,
        sessionRate: hitRate,
        baselineRate: base.cacheHitRate,
        gap,
        totalTokens,
        wastedTokens: Math.round(gap * totalTokens),
        inferred,
      });
    }
  }

  // 规则 2：首字偏慢。
  const effectiveFirstTokenLimit = config.directFirstTokenMs !== null
    ? config.directFirstTokenMs
    : (base.firstTokenP50Ms !== null
      ? Math.max(base.firstTokenP50Ms * config.firstTokenRatio, config.firstTokenMinMs)
      : null);
  const firstTokenEligible = firstTokenP50Ms !== null
    && firstTokenSamples >= config.minFirstTokenSamples
    && effectiveFirstTokenLimit !== null;
  if (firstTokenEligible && firstTokenP50Ms > effectiveFirstTokenLimit) {
    alerts.push({
      kind: KIND_FIRST,
      appType,
      sessionP50Ms: firstTokenP50Ms,
      baselineP50Ms: base.firstTokenP50Ms,
      thresholdMs: effectiveFirstTokenLimit,
      samples: firstTokenSamples,
      inferred: false,
    });
  }

  // 规则 3：错误率高。
  const errorEligible = errorSamples !== null && errorSamples >= config.minErrorRequests && errorRate !== null;
  if (errorEligible && errorRate > config.errorRateLimit + 1e-9) {
    alerts.push({
      kind: KIND_ERROR,
      appType,
      requests,
      errors: errors === null ? Math.round(errorRate * requests) : errors,
      errorRate,
      inferred: false,
    });
  }

  const metrics = {
    appType,
    model,
    cacheHitRate: hitRate,
    baselineCacheHitRate: base.cacheHitRate,
    baselineCacheSource: base.cacheSource || null,
    cacheSamples,
    totalTokens,
    firstTokenP50Ms,
    baselineFirstTokenP50Ms: base.firstTokenP50Ms,
    baselineFirstTokenSource: base.firstTokenSource || null,
    firstTokenSamples,
    requests,
    errors,
    errorRate,
    inferred: inferred === true,
    thresholds: {
      cacheGapPoints: config.cacheGapPoints,
      minCacheTokens: config.minCacheTokens,
      minCacheSamples: config.minCacheSamples,
      firstTokenP50Ms: effectiveFirstTokenLimit,
      minFirstTokenSamples: config.minFirstTokenSamples,
      errorRateLimit: config.errorRateLimit,
      minErrorRequests: config.minErrorRequests,
    },
  };

  return {
    alerts,
    metrics,
    eligible: { [KIND_CACHE]: cacheEligible, [KIND_FIRST]: firstTokenEligible, [KIND_ERROR]: errorEligible },
  };
}

/* ── 展示 ───────────────────────────────────────────────────────────── */

function isWideChar(ch) {
  const code = ch.codePointAt(0);
  return code >= 0x2e80; // CJK 汉字、全角标点
}

/** 以「一个汉字 = 1」计的显示宽度：半角字符按 0.5 计。 */
function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) width += isWideChar(ch) ? 1 : 0.5;
  return width;
}

function fitWidth(text, maxWidth = 24) {
  let value = String(text == null ? '' : text).trim();
  if (displayWidth(value) <= maxWidth) return value;
  let out = '';
  let width = 0;
  for (const ch of value) {
    const w = isWideChar(ch) ? 1 : 0.5;
    if (width + w > maxWidth - 0.5) break;
    out += ch;
    width += w;
  }
  return out + '…';
}

function fmtPercent(rate) {
  return String(Math.round(clamp(rate, 0, 1) * 100));
}

function fmtSeconds(ms) {
  const sec = Math.round(ms / 100) / 10;
  return Number.isInteger(sec) ? String(sec) : sec.toFixed(1);
}

function formatCost(usd) {
  const value = Math.max(0, Number(usd) || 0);
  if (value >= 1) return value.toFixed(2);
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') || '0';
}

function appLabel(appType) {
  const raw = String(appType == null ? '' : appType).trim();
  const key = raw.toLowerCase();
  if (key === 'relay' || key === 'proxy' || key === 'api' || key === '中转站') return '中转站';
  if (APP_NAMES[key]) return APP_NAMES[key];
  return raw || '这轮';
}

// 在 24 个汉字宽度内尽量保留整段；带标记后缀时先裁主体再加后缀。
function fitWithSuffix(base, suffix, maxWidth = 24) {
  const text = String(base == null ? '' : base);
  const tail = suffix ? String(suffix) : '';
  if (!tail) return fitWidth(text, maxWidth);
  if (displayWidth(text + tail) <= maxWidth) return text + tail;
  const room = maxWidth - displayWidth(tail);
  if (room <= 1) return fitWidth(text + tail, maxWidth);
  return fitWidth(text, room) + tail;
}

/**
 * 把一轮的评估结果变成三行纯数据展示：
 *   1. {工具} 缓存命中 [约 ]{rate}%（偏低追加「 · 偏低」并标红）
 *   2. 首字 {p50}秒（偏慢追加「 · 偏慢」并标红；无采样写「首字 无采样」）
 *   3. 错误率 {rate}%[ · 偏高] · 这轮 {n} 次[ · 约 $cost]（放不下从后往前省略；偏高整行标红）
 * 每行不超过 24 个汉字宽度；正常时不加任何评价词。
 * ctx: { appType, relay }；evaluation 为 evaluate() 的返回值（metrics 可带 costUsd/totalCostUsd）。
 */
function dataLines(evaluation, ctx) {
  const options = ctx && typeof ctx === 'object' ? ctx : {};
  const source = evaluation && typeof evaluation === 'object' ? evaluation : {};
  const metrics = source.metrics && typeof source.metrics === 'object' ? source.metrics : source;
  const alerts = Array.isArray(source.alerts)
    ? source.alerts
    : (Array.isArray(source) ? source : []);
  const kinds = new Set(alerts.map((alert) => alert && alert.kind).filter(Boolean));
  const cacheLow = kinds.has(KIND_CACHE);
  const firstSlow = kinds.has(KIND_FIRST);
  const errorHigh = kinds.has(KIND_ERROR);

  const appType = String(firstDefined(options, ['appType', 'app_type'])
    ?? firstDefined(source, ['appType', 'app_type'])
    ?? firstDefined(metrics, ['appType', 'app_type']) ?? '').trim();
  const label = appLabel(appType);
  const inferred = metrics.inferred === true;

  const hitRate = toNum(firstDefined(metrics, ['cacheHitRate', 'cache_hit_rate']));
  const firstCurrent = hitRate === null
    ? label + ' 缓存命中 —'
    : label + ' 缓存命中' + (inferred ? '约 ' : ' ') + fmtPercent(hitRate) + '%';
  const firstText = fitWithSuffix(firstCurrent, cacheLow ? ' · 偏低' : '', 24);
  const line1 = { t: firstText, s: 'A' };
  if (cacheLow) line1.c = WARN_COLOR;

  const p50 = toPositive(firstDefined(metrics, ['firstTokenP50Ms', 'first_token_p50_ms']));
  const secondBase = p50 === null ? '首字 无采样' : '首字 ' + fmtSeconds(p50) + '秒';
  const line2 = { t: fitWithSuffix(secondBase, firstSlow && p50 !== null ? ' · 偏慢' : '', 24), s: 'P' };
  if (firstSlow && p50 !== null) line2.c = WARN_COLOR;

  // 第三行：错误率、本轮次数、以及中转/按量 API 的费用；放不下从后往前省略。
  const errorRate = toNum(firstDefined(metrics, ['errorRate', 'error_rate']));
  const errBase = '错误率 ' + (errorRate === null ? '—' : fmtPercent(errorRate) + '%');
  const errPart = errorHigh ? errBase + ' · 偏高' : errBase;
  const requests = toNonNeg(firstDefined(metrics, ['requests', 'requestCount', 'request_count']));
  const countPart = '这轮 ' + (requests === null ? '—' : String(Math.round(requests))) + ' 次';
  const cost = toNum(firstDefined(metrics, ['costUsd', 'totalCostUsd', 'cost']))
    ?? toNum(firstDefined(source, ['costUsd', 'totalCostUsd', 'cost']))
    ?? toNum(firstDefined(options, ['costUsd', 'totalCostUsd', 'cost']));
  const parts = [errPart, countPart];
  if (options.relay === true && cost !== null && cost > 0) parts.push('约 $' + formatCost(cost));
  while (parts.length > 1 && displayWidth(parts.join(' · ')) > 24) parts.pop();
  let thirdText = parts.join(' · ');
  if (displayWidth(thirdText) > 24) thirdText = fitWidth(thirdText, 24);
  const line3 = { t: thirdText, s: 'C' };
  if (errorHigh) line3.c = WARN_COLOR;

  return [line1, line2, line3];
}

function alertLines(appType, alerts) {
  return alerts.flatMap((alert, index) => {
    const metric = ALERT_METRICS[alert.kind];
    const value = metric && alert[metric.valueKey];
    if (!Number.isFinite(value)) return [];
    const measured = metric.kind === 'first-token' ? fmtSeconds(value) + '秒' : fmtPercent(value) + '%';
    const tool = index === 0 ? appLabel(appType) + ' ' : '';
    return [{
      t: fitWithSuffix(tool + metric.label + ' ' + measured, ' · ' + metric.status),
      s: metric.style,
      c: WARN_COLOR,
    }];
  });
}

function recentReports(history, now) {
  return (Array.isArray(history) ? history : [])
    .filter((entry) => entry && entry.at > now - REPORT_DAY_MS && entry.at <= now &&
      (Array.isArray(entry.kinds) || Object.hasOwn(ALERT_METRICS, entry.kind)));
}

function reportableAlerts(appType, alerts, history, now) {
  const byApp = recentReports(history, now).filter((entry) => entry.appType === appType);
  if (new Set(byApp.map((entry) => entry.at)).size >= REPORT_DAILY_LIMIT) return [];
  return alerts.filter(({ kind }) => Object.hasOwn(ALERT_METRICS, kind) && !byApp.some((entry) =>
    now - entry.at < REPORT_COOLDOWN_MS && (entry.kinds || [entry.kind]).includes(kind)));
}

module.exports = { baseline, evaluate, dataLines, alertLines, ALERT_METRICS, recentReports, reportableAlerts };
