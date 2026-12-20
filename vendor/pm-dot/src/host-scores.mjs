/**
 * 派工评分与能力学习：每次验收给干活的宿主打分，按「宿主 × 任务类别」沉淀，
 * 供 host-router 在 --host auto 时优先选历史表现好的宿主。
 *
 * - 存储：<repo>/.team/host-scores.json（首次使用写入空表，可手改）
 * - 类别：由工单标题/目标里的关键词归类（ui / 后端 / 渲染 / 导入 / 打包 / 文档 / 测试 / 其它）
 * - 分数：reached=4（好）、gap=2（差）；管理员补修每个 -0.5；--score 1-5 手动覆盖
 * - 平滑：贝叶斯先验 3.5 分 × 4 个样本，样本少时历史分靠近先验，路由影响小
 */
import fs from 'node:fs';
import path from 'node:path';

export const PRIOR_SCORE = 3.5;
export const PRIOR_WEIGHT = 4;
export const MAX_ENTRIES = 200;

/** 任务类别：id 用于存储，label 用于表格/理由。顺序即归类平手时的优先级。 */
export const TASK_CATEGORIES = [
  {
    id: 'ui',
    label: 'ui',
    keywords: ['ui', '界面', '前端', '交互', '可视化', '布局', '样式', '设计', '向导', '面板', 'frontend', 'react', 'qt'],
  },
  {
    id: 'backend',
    label: '后端',
    keywords: ['后端', '接口', 'api', '服务', '数据库', '并发', '线程', '重构', '性能', 'backend', 'refactor', 'node', 'python'],
  },
  { id: 'render', label: '渲染', keywords: ['渲染', '3d', '图形', '着色', 'render', 'shader', '动画'] },
  { id: 'import', label: '导入', keywords: ['导入', '迁移', '采集', '抓取', '解析', 'import', 'ingest', 'etl'] },
  { id: 'build', label: '打包', keywords: ['打包', '构建', '编译', '发布', '部署', 'build', 'package', 'deploy'] },
  { id: 'docs', label: '文档', keywords: ['文档', '文案', '翻译', '说明', 'readme', 'docs', 'doc'] },
  { id: 'test', label: '测试', keywords: ['测试', '用例', '回归', 'test', 'qa'] },
  { id: 'other', label: '其它', keywords: [] },
];

export const DEFAULT_SCORES = {
  version: 1,
  prior: { score: PRIOR_SCORE, weight: PRIOR_WEIGHT },
  hosts: {},
  entries: [],
};

function nowIso() {
  return new Date().toISOString();
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function rawNumber(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v : 0;
}

export function scoresPath(td) {
  return path.join(td, 'host-scores.json');
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** ASCII 关键词按词边界匹配（避免 build 命中 ui），中文关键词直接包含。 */
function keywordHit(text, keyword) {
  const k = String(keyword || '').toLowerCase();
  if (!k) return false;
  if (/^[a-z0-9]/.test(k) && /^[a-z0-9+#._-]+$/.test(k)) {
    return new RegExp(`(^|[^a-z0-9])${escapeRe(k)}(?![a-z0-9])`, 'i').test(text);
  }
  return text.includes(k);
}

/**
 * 按标题/目标文字归类工单。
 * @returns {{id:string,label:string,matched:string[],hits:number}}
 */
export function classifyTask(text) {
  const t = String(text || '').toLowerCase();
  let best = { id: 'other', label: '其它', matched: [], hits: 0 };
  for (const cat of TASK_CATEGORIES) {
    if (!cat.keywords.length) continue;
    const matched = cat.keywords.filter((k) => keywordHit(t, k));
    if (matched.length > best.hits) best = { id: cat.id, label: cat.label, matched, hits: matched.length };
  }
  return best;
}

export function categoryLabel(id) {
  return TASK_CATEGORIES.find((c) => c.id === id)?.label || id || '其它';
}

/** 读评分表；不存在时写入空表（便于用户直接查看/手改）。 */
export function loadScores(td) {
  const file = scoresPath(td);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(td, { recursive: true });
    const empty = structuredClone(DEFAULT_SCORES);
    fs.writeFileSync(file, JSON.stringify(empty, null, 2) + '\n', 'utf8');
    return empty;
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    version: 1,
    prior: { ...DEFAULT_SCORES.prior, ...(data.prior || {}) },
    hosts: data.hosts || {},
    entries: Array.isArray(data.entries) ? data.entries : [],
  };
}

export function saveScores(td, store) {
  store.version = 1;
  store.updatedAt = nowIso();
  fs.mkdirSync(td, { recursive: true });
  fs.writeFileSync(scoresPath(td), JSON.stringify(store, null, 2) + '\n', 'utf8');
  return store;
}

/** 贝叶斯平滑：先验分数按 prior.weight 个样本计入，样本少时权重低。 */
export function smoothedScore(cell, prior = DEFAULT_SCORES.prior) {
  const n = rawNumber(cell?.n);
  const sum = rawNumber(cell?.sum);
  const weight = Math.max(0, rawNumber(prior?.weight));
  const priorScore = rawNumber(prior?.score) || PRIOR_SCORE;
  const denom = n + weight;
  if (denom <= 0) return priorScore;
  return (sum + priorScore * weight) / denom;
}

/** 某宿主在某类别的历史：达标/样本数与平滑分。 */
export function historyFor(store, host, categoryId) {
  const cell = store?.hosts?.[host]?.[categoryId] || null;
  const n = rawNumber(cell?.n);
  const good = rawNumber(cell?.good);
  return {
    cell,
    n,
    good,
    bad: Math.max(0, n - good),
    smoothed: smoothedScore(cell, store?.prior || DEFAULT_SCORES.prior),
  };
}

/** 历史分对路由分的加成：先验附近为 0，样本少时自然衰减。 */
export function historyBoost(history, prior = DEFAULT_SCORES.prior) {
  const base = rawNumber(prior?.score) || PRIOR_SCORE;
  return round2((history.smoothed - base) * 3);
}

export function verdictBaseScore(verdict) {
  return verdict === 'reached' ? 4 : 2;
}

function assertManualScore(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 5) {
    const err = new Error('--score 须为 1-5');
    err.code = 'BAD_SCORE';
    throw err;
  }
  return n;
}

function assertFixups(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    const err = new Error('--fixups 须为非负整数');
    err.code = 'BAD_SCORE';
    throw err;
  }
  return n;
}

/**
 * 记录一次验收评分。
 *
 * @param {string} td .team 目录
 * @param {{
 *   host: string, verdict: 'reached'|'gap', task?: string,
 *   score?: number|string|null,      手动覆盖 1-5
 *   fixups?: number|string,          管理员补修次数（每个 -0.5）
 *   rerouted?: boolean,              是否改派过
 *   durationMs?: number|null,        派工到回写耗时
 *   tokensUsed?: number|null,        日志里的 token 用量
 *   ticketId?: string|null, moduleId?: string|null,
 * }} opts
 * @returns {{skipped:boolean, reason?:string, entry?:object, category?:object, cell?:object,
 *   smoothed?:number, history?:object}}
 */
export function recordScore(td, opts = {}) {
  const host = String(opts.host || '').trim();
  if (!host) return { skipped: true, reason: '工单没有宿主记录' };
  const verdict = opts.verdict === 'reached' ? 'reached' : 'gap';
  const fixups = assertFixups(opts.fixups);
  const manual = opts.score !== undefined && opts.score !== null && opts.score !== '';
  const score = manual
    ? round2(assertManualScore(opts.score))
    : round2(Math.min(5, Math.max(1, verdictBaseScore(verdict) - 0.5 * fixups)));
  const task = String(opts.task || '').trim().slice(0, 160);
  const category = classifyTask(task);
  const durationMs = opts.durationMs != null && Number.isFinite(Number(opts.durationMs))
    && Number(opts.durationMs) >= 0
    ? Math.round(Number(opts.durationMs))
    : null;
  const tokensUsed = opts.tokensUsed != null && Number.isFinite(Number(opts.tokensUsed))
    && Number(opts.tokensUsed) >= 0
    ? Math.round(Number(opts.tokensUsed))
    : null;

  const store = loadScores(td);
  const at = nowIso();
  const entry = {
    at,
    host,
    category: category.id,
    categoryLabel: category.label,
    task,
    verdict,
    score,
    manual,
    fixups,
    rerouted: !!opts.rerouted,
    durationMs,
    tokensUsed,
    ticketId: opts.ticketId || null,
    moduleId: opts.moduleId || null,
  };
  store.hosts[host] = store.hosts[host] || {};
  const cell = store.hosts[host][category.id] || { n: 0, sum: 0, good: 0, bad: 0, lastAt: null };
  cell.n += 1;
  cell.sum = round2(cell.sum + score);
  if (verdict === 'reached') cell.good += 1;
  else cell.bad += 1;
  cell.lastAt = at;
  store.hosts[host][category.id] = cell;
  store.entries.push(entry);
  if (store.entries.length > MAX_ENTRIES) store.entries.splice(0, store.entries.length - MAX_ENTRIES);
  saveScores(td, store);

  return {
    skipped: false,
    entry,
    category,
    cell,
    smoothed: round2(smoothedScore(cell, store.prior)),
    history: historyFor(store, host, category.id),
  };
}

function categoryOrder(id) {
  const i = TASK_CATEGORIES.findIndex((c) => c.id === id);
  return i < 0 ? TASK_CATEGORIES.length : i;
}

/**
 * 宿主 × 类别成绩表（终端文本）。每个宿主先给合计，再按类别展开。
 */
export function formatScoreTable(store = DEFAULT_SCORES) {
  const prior = { ...DEFAULT_SCORES.prior, ...(store.prior || {}) };
  const lines = [
    `成绩表（宿主 × 类别；达标/样本 · 平滑分，先验 ${prior.score} 分 × ${prior.weight} 样本）`,
    `来源: host-scores.json（每次 team decide accept 自动记录）`,
  ];
  const hosts = Object.entries(store.hosts || {}).filter(([, cats]) => cats && Object.keys(cats).length);
  if (!hosts.length) {
    lines.push('（还没有评分）');
    return lines.join('\n');
  }
  const row = (host, label, good, n, smoothed) =>
    `${host.padEnd(9)}${label.padEnd(7)}${`${good}/${n}`.padEnd(11)}${smoothed.toFixed(1)}`;
  lines.push(`${'宿主'.padEnd(9)}${'类别'.padEnd(7)}${'达标/样本'.padEnd(11)}平滑分`);
  for (const [host, cats] of hosts.sort(([a], [b]) => a.localeCompare(b))) {
    const cells = Object.entries(cats);
    const totalN = cells.reduce((s, [, c]) => s + rawNumber(c?.n), 0);
    const totalGood = cells.reduce((s, [, c]) => s + rawNumber(c?.good), 0);
    const totalSum = cells.reduce((s, [, c]) => s + rawNumber(c?.sum), 0);
    lines.push(row(host, '合计', totalGood, totalN, smoothedScore({ n: totalN, sum: totalSum }, prior)));
    for (const [catId, cell] of cells.sort(([a], [b]) => categoryOrder(a) - categoryOrder(b))) {
      lines.push(row('', categoryLabel(catId), rawNumber(cell?.good), rawNumber(cell?.n),
        smoothedScore(cell, prior)));
    }
  }
  return lines.join('\n');
}
