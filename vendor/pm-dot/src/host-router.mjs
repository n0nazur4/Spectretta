/**
 * 能力与成本感知派工：综合「能力匹配、额度余量、重置时间、消耗速度、harness、单价」挑宿主与模型档。
 *
 * - 宿主档案与价目表：<repo>/.team/hosts.json（首次使用写入默认值，可手改）
 * - 模型：hosts.<id>.models[] 通用化（id / label / provider / tier / tags / context / inPrice / outPrice /
 *   args / headless），没写的字段沿用宿主默认值；--model <id> 显式指定，优先于 --tier。
 * - 额度来源：AI 桌宠（ai-pet）落盘的渠道快照 state.json（只读，不联网、不碰密钥）。
 *   路径优先级：TEAM_QUOTA_FILE > hosts.json quotaFile > %APPDATA%/AI 桌宠/state.json
 *   模型带 provider 时按该渠道的快照判断额度，否则沿用宿主的 provider。
 * - 消耗速度：每次路由把快照采样进 .team/quota-history.json，按最近 6 小时首尾差估 runway。
 * - 输出：选中的宿主 / 模型档、一行理由与完整排名，供 dispatch-proof 留痕。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadScores, classifyTask, historyFor, historyBoost, DEFAULT_SCORES } from './host-scores.mjs';
import { loadHistory, recordSnapshots, burnFor } from './quota-history.mjs';
import { DEFAULT_HEADLESS, modelLaunchVia } from './host-launch.mjs';
import { checkHostCooldown } from './circuit-breaker.mjs';

/** 默认宿主档案：tags 是擅长领域关键词，provider 对应 ai-pet 渠道 id。 */
export const DEFAULT_HOSTS = {
  version: 1,
  quotaFile: '',
  /** 负责派工的 Router 宿主；只有它声明 nativeSubagent: true 时才走原生子智能体模式。默认空，不自动假设宿主。 */
  routerHost: '',
  /** 建 Worker 工作树时从主仓链接过去的未跟踪大目录（相对代码仓根），如 ["assets/robots"] */
  worktreeLinks: [],
  hosts: {
    codex: {
      label: 'Codex',
      provider: 'codex',
      tags: ['后端', '线程', '并发', '重构', '测试', '打包', '构建', '性能', 'bug', '修复', 'backend', 'refactor', 'test', 'build', 'node', 'python'],
      context: 400000,
      canOpenWindow: false,
      nativeSubagent: false,
      parallel: 2,
      model: { id: 'gpt-5-codex', inPrice: 1.25, outPrice: 10, currency: 'USD', unit: '1M tokens' },
      // 同宿主按任务难度选模型档：轻量任务用便宜档，整合/迁移/发布才用强档。
      models: [
        { id: 'gpt-6.1-terra', tier: 'light', effort: 'low', priceFactor: 0.5, context: 400000, tags: ['文案', '文档', '清单', '核对', '回归', '测试', '配置', '小改动', 'docs', 'checklist'] },
        { id: 'gpt-6.2-sol', tier: 'standard', effort: 'medium', priceFactor: 1, context: 400000, tags: ['后端', '重构', '打包', '构建', '性能', 'bug', '修复', 'backend', 'refactor'] },
        { id: 'gpt-6.2-sol', tier: 'deep', effort: 'high', priceFactor: 1.3, context: 400000, tags: ['架构', '迁移', '整合', '发布', '审查', '多文件', 'architecture', 'migration', 'release'] },
      ],
      harness: { canRun: true, canEdit: true, canOpenWindow: false, supportsImages: false, reliability: 0.9 },
    },
    cursor: {
      label: 'Cursor',
      provider: 'cursor',
      tags: ['ui', '界面', '前端', '交互', '可视化', '布局', '样式', '设计', '向导', '面板', 'frontend', 'react', 'qt'],
      context: 200000,
      canOpenWindow: true,
      nativeSubagent: false,
      parallel: 2,
      model: { id: 'auto', inPrice: 0, outPrice: 0, currency: 'USD', unit: '订阅' },
      models: [
        { id: 'grok-4.7-low-fast', label: 'Grok 4.7 Low Fast', tier: 'light', priceFactor: 0.3, context: 200000, tags: ['小改动', '文案', '测试', '配置', 'docs', 'checklist'] },
        { id: 'auto', label: 'Cursor Auto', tier: 'standard', priceFactor: 1, context: 200000, tags: ['ui', '界面', '前端', '交互', '布局', '样式', 'frontend', 'react'] },
        { id: 'claude-sonnet-5-thinking-high', label: 'Claude Sonnet 5 Thinking', tier: 'deep', priceFactor: 1.5, context: 1000000, tags: ['架构', '重构', '多文件', '复杂交互', 'architecture'] },
      ],
      harness: { canRun: true, canEdit: true, canOpenWindow: true, supportsImages: true, reliability: 0.85 },
    },
    zcode: {
      label: 'Zcode（智谱 GLM）',
      provider: 'zhipu',
      tags: ['渲染', '3d', '图形', '文档', '文案', '翻译', '批量', 'render', 'docs'],
      context: 200000,
      canOpenWindow: false,
      nativeSubagent: false,
      parallel: 2,
      model: { id: 'glm-5', inPrice: 0, outPrice: 0, currency: 'CNY', unit: 'Coding Plan' },
      // Coding Plan 周积分之外的手工额度（ai-pet 快照看不到）；tokens 用完把它改成 0
      manualQuota: [{ name: '免费体验套餐', tokens: 300000000, free: true }],
      harness: { canRun: true, canEdit: true, canOpenWindow: false, supportsImages: false, reliability: 0.78 },
    },
    dsh: {
      label: 'DSH（DeepSeek）',
      provider: 'deepseek',
      tags: ['小改动', '多处', '脚本', '配置', '启动', '路径', '兜底', 'cli', 'script', 'config'],
      context: 128000,
      canOpenWindow: true,
      nativeSubagent: false,
      parallel: 2,
      model: { id: 'deepseek-chat', inPrice: 2, outPrice: 8, currency: 'CNY', unit: '1M tokens' },
      harness: { canRun: true, canEdit: true, canOpenWindow: true, supportsImages: false, reliability: 0.75 },
    },
    claude: {
      label: 'Claude Code（中转站）',
      provider: 'relay',
      tags: ['架构', '设计', '审查', '疑难', '多文件', '规划', 'review', 'architecture'],
      context: 1000000,
      canOpenWindow: false,
      nativeSubagent: false,
      parallel: 1,
      model: { id: 'claude-opus', inPrice: 5, outPrice: 25, currency: 'USD', unit: '1M tokens' },
      harness: { canRun: true, canEdit: true, canOpenWindow: false, supportsImages: true, reliability: 0.85 },
    },
    antigravity: {
      label: 'Antigravity（Gemini）',
      provider: 'antigravity',
      tags: ['全栈', '系统', '多模态', '调研', '重构', '前端', '后端', '嵌入式', 'fullstack', 'research', 'system'],
      context: 1000000,
      canOpenWindow: false,
      nativeSubagent: false,
      parallel: 3,
      model: { id: 'gemini-pro', inPrice: 0, outPrice: 0, currency: 'USD', unit: '订阅' },
      models: [
        { id: 'gemini-flash', label: 'Gemini Flash', tier: 'light', priceFactor: 0.3, context: 1000000, tags: ['侦察', '文档', '小改动', '测试', '审查', 'docs', 'review'] },
        { id: 'gemini-pro', label: 'Gemini Pro', tier: 'standard', priceFactor: 1, context: 1000000, tags: ['全栈', '后端', '前端', '重构', '系统', 'fullstack', 'refactor'] },
        { id: 'gemini-pro', label: 'Gemini Pro (Deep)', tier: 'deep', effort: 'high', priceFactor: 1.2, context: 1000000, tags: ['架构', '迁移', '疑难', '多文件', 'architecture', 'migration'] },
      ],
      harness: { canRun: true, canEdit: true, canOpenWindow: false, supportsImages: true, reliability: 0.9 },
    },
  },
  /** 汇率：把单价折成同一币种比较 */
  fx: { USD: 7.2, CNY: 1 },
  /** 低于该余额（CNY 折算）视为额度不足 */
  lowBalanceCny: 5,
  /** 窗口用量（%）达到该值视为额度耗尽，直到 resetAt */
  windowCutoffPercent: 95,
  /** routerHost 保底余量百分比：防止把管理员自身会话的额度派光（默认预留 15%） */
  routerReservePercent: 15,
  /** 快照超过该分钟数视为陈旧，额度按「未知」处理 */
  staleMinutes: 180,
};

const QUOTA_ERROR_RE = /\b429\b|额度|余额不足|quota|insufficient(?:\s+balance)?|rate.?limit|预扣费|credit/i;
const PERMISSION_ERROR_RE = /\b40[13]\b|permission|unauthorized|forbidden|access denied|权限|鉴权|未授权/i;

export function isQuotaError(text) {
  return QUOTA_ERROR_RE.test(String(text || ''));
}

/** 裸 403/401 或权限语句是鉴权失败，不是额度熔断；若同时带额度语义则按额度处理。 */
export function isPermissionError(text) {
  const value = String(text || '');
  return !isQuotaError(value) && PERMISSION_ERROR_RE.test(value);
}

function hostsFile(td) {
  return path.join(td, 'hosts.json');
}

/** 读宿主档案；不存在时写入默认值（便于用户直接编辑）。 */
export function loadHosts(td) {
  const file = hostsFile(td);
  if (!fs.existsSync(file)) {
    fs.mkdirSync(td, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(DEFAULT_HOSTS, null, 2) + '\n', 'utf8');
    return structuredClone(DEFAULT_HOSTS);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  // 逐宿主合并：老 hosts.json 只有 model/headless 时，仍继承默认的 models/harness。
  const hosts = {};
  for (const id of new Set([...Object.keys(DEFAULT_HOSTS.hosts), ...Object.keys(data.hosts || {})])) {
    hosts[id] = { ...structuredClone(DEFAULT_HOSTS.hosts[id] || {}), ...((data.hosts || {})[id] || {}) };
  }
  return {
    ...structuredClone(DEFAULT_HOSTS),
    ...data,
    hosts,
  };
}

function defaultQuotaFile() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'AI 桌宠', 'state.json');
}

/** 读 ai-pet 快照：返回 providerId → snapshot；读不到返回 {}。 */
export function loadQuotaSnapshots(cfg = {}) {
  const file = process.env.TEAM_QUOTA_FILE || cfg.quotaFile || defaultQuotaFile();
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { file, snapshots: data.snapshots || {} };
  } catch {
    return { file, snapshots: {} };
  }
}

/**
 * 把一个渠道快照折算成额度状态。
 * @returns {{state:'ok'|'low'|'exhausted'|'unknown', headroom:number, note:string}}
 *   headroom ∈ [0,1]：剩余比例（余额类按阈值的倍数折算）
 */
export function quotaState(snap, cfg, now = Date.now()) {
  const none = { usedPercent: null, resetAt: null, resetInMin: null, windowLabel: null, balance: null, currency: null, stale: false };
  if (!snap) return { state: 'unknown', headroom: 0.5, note: '无快照', ...none };
  if (!snap.ok) return { state: 'unknown', headroom: 0.4, note: `快照失败：${String(snap.error || '').slice(0, 40)}`, ...none };
  const ageMin = snap.at ? (now - snap.at) / 60000 : Infinity;
  const stale = snap.stale || ageMin > cfg.staleMinutes;
  const windows = Array.isArray(snap.windows) ? snap.windows : [];
  let worst = null;
  for (const w of windows) {
    const used = Number(w.usedPercent ?? w.percent);
    if (!Number.isFinite(used)) continue;
    // ai-pet 快照用 resetsAt（复数、秒），也兼容 resetAt / reset_at。
    const resetRaw = w.resetAt ?? w.resetsAt ?? w.reset_at ?? w.resetAtMs ?? null;
    const resetMs = resetRaw ? Number(resetRaw) * (Number(resetRaw) < 1e12 ? 1000 : 1) : null;
    if (resetMs && resetMs < now) continue;               // 已过重置时间的窗口不算
    if (!worst || used > worst.used) worst = { used, label: w.label || w.name || '窗口', resetMs };
  }
  if (worst) {
    const headroom = Math.max(0, (100 - worst.used) / 100);
    const resetInMin = worst.resetMs ? Math.max(0, Math.round((worst.resetMs - now) / 60000)) : null;
    const meta = {
      usedPercent: Math.round(worst.used),
      resetAt: worst.resetMs || null,
      resetInMin,
      windowLabel: worst.label,
      balance: null,
      currency: null,
      stale,
    };
    if (worst.used >= cfg.windowCutoffPercent) {
      const until = worst.resetMs ? new Date(worst.resetMs).toLocaleString('zh-CN', { hour12: false }) : '重置前';
      return { state: 'exhausted', headroom: 0, note: `${worst.label}已用 ${Math.round(worst.used)}%，${until}恢复`, ...meta };
    }
    return { state: stale ? 'unknown' : worst.used >= 80 ? 'low' : 'ok', headroom, note: `${worst.label}已用 ${Math.round(worst.used)}%${stale ? '（快照陈旧）' : ''}`, ...meta };
  }
  const bal = Number(snap.balance);
  if (Number.isFinite(bal)) {
    const cny = bal * (cfg.fx[snap.currency] || 1);
    const headroom = Math.min(1, cny / (cfg.lowBalanceCny * 10));
    const note = `余额 ${bal.toFixed(2)} ${snap.currency || ''}`.trim() + (stale ? '（快照陈旧）' : '');
    const meta = { usedPercent: null, resetAt: null, resetInMin: null, windowLabel: null, balance: bal, currency: snap.currency || null, stale };
    if (cny < cfg.lowBalanceCny) return { state: 'exhausted', headroom: 0, note: `${note}，低于阈值`, ...meta };
    return { state: stale ? 'unknown' : cny < cfg.lowBalanceCny * 3 ? 'low' : 'ok', headroom, note, ...meta };
  }
  return { state: stale ? 'unknown' : 'ok', headroom: 0.6, note: '有效（无余额字段）', ...none, stale };
}

/**
 * 模型级窗口：ai-pet 快照带 modelWindows / geminiModelWindows 时，取该模型自己的用量窗口，
 * 替换掉同组（group == key）的渠道级窗口；没有模型窗口就沿用整份渠道快照。
 */
function snapshotForModel(snap, modelId) {
  const want = String(modelId || '').toLowerCase();
  if (!snap || !want) return snap;
  const list = [...(Array.isArray(snap.modelWindows) ? snap.modelWindows : []),
    ...(Array.isArray(snap.geminiModelWindows) ? snap.geminiModelWindows : [])];
  const hit = list.find((w) => w && [w.id, w.model, w.name, w.label]
    .some((v) => typeof v === 'string' && v.toLowerCase() === want));
  if (!hit || !Number.isFinite(Number(hit.usedPercent))) return snap;
  const base = Array.isArray(snap.windows) ? snap.windows : [];
  const kept = base.filter((w) => !(hit.group && w && w.key === hit.group));
  return { ...snap, windows: [...kept, { label: hit.label || modelId, usedPercent: Number(hit.usedPercent), resetsAt: hit.resetsAt, resetAt: hit.resetAt }] };
}

/**
 * 宿主额度：合并 ai-pet 渠道快照（provider / providers）与手工额度（manualQuota），
 * 取余量最好的一份——任一来源有额度即可派。免费额度标记 free，用于成本归零。
 *
 * 模型带自己的 provider（与宿主 provider 不同）时，只看该渠道的快照与 manualQuota[].model 指向该模型的手工额度；
 * 否则沿用宿主的 provider / providers / manualQuota（旧行为不变）。
 */
export function hostQuota(host, snapshots, cfg, now = Date.now(), model = null) {
  const sources = [];
  const hostIds = [...new Set([...(host.providers || []), ...(host.provider ? [host.provider] : [])])];
  const modelProvider = model?.provider ? String(model.provider) : '';
  const modelScoped = Boolean(modelProvider && !hostIds.includes(modelProvider));
  const ids = modelScoped ? [modelProvider] : hostIds;
  for (const id of ids) {
    sources.push({ ...quotaState(snapshotForModel(snapshots[id], model?.id), cfg, now), source: id, free: false });
  }
  for (const m of host.manualQuota || []) {
    if (modelScoped && m.model !== model.id) continue;
    const tokens = Number(m.tokens) || 0;
    const ok = tokens > 0;
    sources.push({
      state: ok ? 'ok' : 'exhausted',
      headroom: ok ? Math.min(1, tokens / 5e7) : 0,
      note: ok ? `${m.name}约 ${(tokens / 1e8).toFixed(1)} 亿 token` : `${m.name}已用完`,
      source: m.name,
      free: !!m.free,
    });
  }
  if (!sources.length) return { state: 'unknown', headroom: 0.5, note: '未配置额度来源', free: false, all: [] };
  const rank = { ok: 3, low: 2, unknown: 1, exhausted: 0 };
  sources.sort((a, b) => (rank[b.state] - rank[a.state]) || (b.free - a.free) || (b.headroom - a.headroom));
  const best = sources[0];
  const others = sources.slice(1).filter((x) => x.state === 'exhausted').map((x) => x.note);
  // 最好的来源可能是没有重置信息的手工额度；从其它来源补最早的重置时间。
  const resets = sources.map((s) => s.resetAt).filter(Boolean);
  const earliestReset = resets.length ? Math.min(...resets) : null;
  const resetAt = best.resetAt || earliestReset;
  const resetInMin = resetAt ? Math.max(0, Math.round((resetAt - now) / 60000)) : null;
  return {
    ...best,
    resetAt,
    resetInMin,
    note: best.note + (others.length ? `（另：${others.join('；')}）` : ''),
    all: sources,
  };
}

/** 能力匹配：工单文字命中宿主 tags 的个数（大小写不敏感）。 */
export function capabilityScore(host, text) {
  const t = String(text || '').toLowerCase();
  let hits = 0;
  const matched = [];
  for (const tag of host.tags || []) {
    if (tag && t.includes(String(tag).toLowerCase())) { hits += 1; matched.push(tag); }
  }
  return { hits, matched };
}

/** 任务难度档：显式指定优先；否则按关键词与写集大小推断。 */
export function inferTier({ text = '', paths = [], category } = {}) {
  const t = String(text || '').toLowerCase();
  const pathCount = Array.isArray(paths) ? paths.length : 0;
  const deepWords = ['架构', '迁移', '重构', '整合', '跨模块', '发布', '交付', '全套回归', '安全', '性能', '审查', '审计', 'architecture', 'migration', 'refactor', 'release'];
  const lightWords = ['文案', '文档', '清单', '核对', '格式', '拼写', '小改动', '说明', '注释', 'docs', 'checklist', 'copy'];
  const deepHits = deepWords.filter((k) => t.includes(k));
  const lightHits = lightWords.filter((k) => t.includes(k));
  if (/版本整合|发布说明|升级组合|全套回归/.test(t) || deepHits.length >= 2 || (deepHits.length >= 1 && pathCount >= 6)) {
    return { tier: 'deep', reason: `深任务信号[${deepHits.join('、') || '版本整合'}]，写集 ${pathCount} 个文件`, signals: deepHits };
  }
  if (lightHits.length && !deepHits.length && pathCount <= 3 && category?.id !== 'ui') {
    return { tier: 'light', reason: `轻任务信号[${lightHits.join('、')}]，写集 ${pathCount} 个文件`, signals: lightHits };
  }
  if (category?.id === 'docs' && pathCount <= 5) {
    return { tier: 'light', reason: `文档类任务，写集 ${pathCount} 个文件`, signals: ['docs'] };
  }
  return { tier: 'standard', reason: `常规任务（写集 ${pathCount} 个文件）`, signals: [] };
}

/** 任务对 harness 的硬需求：能否跑命令 / 开界面 / 看图 / 上下文规模。 */
export function taskNeeds({ text = '', category } = {}) {
  const t = String(text || '').toLowerCase();
  return {
    ui: category?.id === 'ui' || /界面|交互|视觉|截图|动画|布局|样式|面板|向导/.test(t),
    commands: /测试|回归|构建|打包|运行|验证|自检|test|build|run|verify/.test(t),
    images: /截图|录屏|视觉|图像|screenshot|visual/.test(t),
    contextK: Math.min(400, 60 + Math.ceil(String(text || '').length / 120)),
  };
}

/** 模型 id 会进入命令行：只放行模型名常见字符，拒绝空白、引号与 shell 元字符。 */
const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]=,+~-]*$/;

export function badModel(message, extra = {}) {
  const err = new Error(message);
  err.code = 'BAD_MODEL';
  Object.assign(err, extra);
  return err;
}

/** 校验 --model / models[].id：非法字符直接报错，不拼进命令行；空值表示“不指定”，原样返回。 */
export function assertModelId(id) {
  const value = String(id ?? '').trim();
  if (!value) return '';
  if (!value || value.length > 120 || !MODEL_ID_RE.test(value)) {
    throw badModel(`模型 id 只能包含字母、数字与 . _ : / @ [ ] = , + ~ -：${JSON.stringify(String(id ?? '').slice(0, 60))}`);
  }
  return value;
}

/** 宿主默认模型：旧配置的 model 可能是字符串（只有 id）。 */
function hostBaseModel(host) {
  const m = host?.model;
  if (typeof m === 'string') return { id: m };
  return m && typeof m === 'object' ? m : {};
}

/** 宿主级默认值：models[] 没写的字段从这里继承。 */
export function hostModelDefaults(host) {
  const base = hostBaseModel(host);
  return {
    id: base.id || '',
    label: '',
    tier: 'standard',
    effort: '',
    priceFactor: 1,
    tags: [],
    provider: host?.provider || '',
    context: Number(host?.context) || 0,
    inPrice: base.inPrice,
    outPrice: base.outPrice,
    currency: base.currency,
    unit: base.unit,
    args: [],
    headless: null,
  };
}

function normalizeModelEntry(host, entry, source) {
  const d = hostModelDefaults(host);
  const tags = Array.isArray(entry.tags) ? entry.tags : (entry.tags ? [entry.tags] : []);
  const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === 'string') : [];
  const headless = Array.isArray(entry.headless) && entry.headless.length ? entry.headless.filter((a) => typeof a === 'string') : null;
  return {
    ...d,
    ...entry,
    id: String(entry.id),
    label: entry.label ? String(entry.label) : '',
    tier: entry.tier || d.tier,
    effort: entry.effort || d.effort,
    priceFactor: Number(entry.priceFactor) || 1,
    tags,
    provider: entry.provider ? String(entry.provider) : d.provider,
    context: Number(entry.context) || d.context,
    inPrice: entry.inPrice ?? d.inPrice,
    outPrice: entry.outPrice ?? d.outPrice,
    args,
    headless,
    source,
  };
}

/**
 * 宿主可选模型：models[] 全部条目 + 宿主默认 model（未在 models[] 里出现时追加，source=host-default）。
 * 难度分档只在 models[] 里挑；默认模型仅供 --model 显式指定与 hosts 列表展示。
 */
export function hostModelEntries(host) {
  const models = Array.isArray(host?.models) ? host.models : [];
  const list = models
    .filter((m) => m && typeof m === 'object' && m.id)
    .map((m) => normalizeModelEntry(host, m, 'model'));
  const defaults = hostModelDefaults(host);
  if (defaults.id && !list.some((m) => m.id.toLowerCase() === defaults.id.toLowerCase())) {
    list.push(normalizeModelEntry(host, { id: defaults.id }, 'host-default'));
  }
  return list;
}

/** 按 id（大小写不敏感）或 label 找模型；找不到返回 null。 */
export function findHostModel(host, modelId) {
  const want = String(modelId ?? '').trim();
  if (!want) return null;
  const entries = hostModelEntries(host);
  return entries.find((m) => m.id === want)
    || entries.find((m) => m.id.toLowerCase() === want.toLowerCase())
    || entries.find((m) => m.label === want)
    || null;
}

/**
 * 选模型档：显式 --model 优先（优先于 --tier）；否则同宿主若有 models 数组，按难度取最近档；
 * 否则用宿主默认模型。
 * @param {string} [host.id] 仅用于错误提示
 */
export function selectModel(host, tier, { modelId = '' } = {}) {
  const entries = hostModelEntries(host);
  if (modelId) {
    const hit = findHostModel(host, modelId);
    if (!hit) {
      throw badModel(`宿主 ${host?.label || host?.id || '?'} 没有模型 ${modelId}；可选：${entries.map((m) => m.id).join('、') || '（未配置）'}`, {
        host: host?.id || '',
        available: entries.map((m) => m.id),
      });
    }
    return { ...hit, tier: hit.tier || 'standard' };
  }
  const models = entries.filter((m) => m.source === 'model');
  if (!models.length) {
    return { ...hostModelDefaults(host), tier: tier || 'standard', source: 'host' };
  }
  const order = tier === 'light' ? ['light', 'standard', 'deep']
    : tier === 'deep' ? ['deep', 'standard', 'light']
      : ['standard', 'deep', 'light'];
  const pick = order.map((x) => models.find((m) => m.tier === x)).find(Boolean) || models[0];
  return {
    ...pick,
    tier: pick.tier || tier || 'standard',
  };
}

/** harness 适配分：上下文是否够、能否跑命令、能否开界面/看图。 */
export function harnessFit(host, needs, model) {
  const h = host.harness || {};
  const context = Number(model?.context) || Number(h.context) || Number(host.context) || 100000;
  const canRun = h.canRun !== false;
  const canOpenWindow = h.canOpenWindow ?? Boolean(host.canOpenWindow);
  const supportsImages = h.supportsImages !== false;
  let score = 0;
  const notes = [];
  const needCtx = (needs.contextK || 0) * 1000;
  if (needCtx && context >= needCtx) { score += 2; notes.push(`上下文 ${Math.round(context / 1000)}k`); }
  else if (needCtx) { score -= 3; notes.push(`上下文 ${Math.round(context / 1000)}k 偏小`); }
  if (needs.commands) {
    if (canRun) { score += 2; notes.push('能跑命令'); }
    else { score -= 4; notes.push('不能跑命令'); }
  }
  if (needs.ui) {
    if (canOpenWindow) { score += 2; notes.push('能开界面'); }
    else { score -= 1; notes.push('不能开界面'); }
  }
  if (needs.images && !supportsImages) score -= 1;
  if (h.reliability != null) score += (Number(h.reliability) - 0.75) * 4;
  return { score: Math.round(score * 10) / 10, notes, context, canRun, canOpenWindow };
}

/** 估算工单成本（CNY）：按目标文字长度粗估输入输出 token。单价优先用模型自己的 inPrice/outPrice。 */
export function estimateCostCny(host, text, cfg, model = null) {
  const base = host.model || {};
  const m = typeof model === 'number' ? { ...base, priceFactor: model } : { ...base, ...(model || {}) };
  const len = String(text || '').length;
  const inTok = 60000 + len * 400;                         // 读仓 + 上下文
  const outTok = 8000 + len * 60;                          // 改动与回写
  const fx = cfg.fx[m.currency] || 1;
  return ((inTok * (m.inPrice || 0) + outTok * (m.outPrice || 0)) / 1e6) * fx * (Number(m.priceFactor) || 1);
}

/**
 * 每个宿主可选模型及其额度（team hosts / status --json 用）。
 * @param {string[]} [template] 宿主 headless 模板；用于标出模型能否真正传给 CLI
 */
export function hostModelsView(host, snapshots, cfg, now = Date.now(), template = null) {
  return hostModelEntries(host).map((m) => {
    const q = hostQuota(host, snapshots, cfg, now, m);
    return {
      id: m.id,
      label: m.label || m.id,
      tier: m.tier,
      provider: m.provider || '',
      default: m.source === 'host-default',
      state: q.state,
      headroom: Math.round(q.headroom * 100) / 100,
      note: q.note,
      free: !!q.free,
      launch: modelLaunchVia(template, m),
    };
  });
}

/**
 * 为一张工单挑宿主。
 * @param {object} p
 * @param {string} p.td        .team 目录
 * @param {string} p.text      标题 + 目标
 * @param {string[]} [p.exclude] 不考虑的宿主（如刚因额度失败的）
 * @param {Record<string,number>} [p.load] 本批已分配到各宿主的工单数（并行打散）
 * @param {{snapshots:object}} [p.quota] 预读的额度快照（测试注入）
 * @param {(id:string, host:object) => boolean} [p.filterHost] 只保留满足条件的宿主（如必须能后台启动）
 * @param {string} [p.model] --model <id>：只在提供该模型的宿主里挑；没有任何宿主提供时抛 BAD_MODEL
 * @param {string[]} [p.templates] 各宿主 headless 模板（可选，仅用于 models 列表的 launch 标记）
 */
export function routeHost({ td, text, paths = [], exclude = [], load = {}, quota, tier, model = '', now = Date.now(), filterHost, templates = {} }) {
  const cfg = loadHosts(td);
  const q = quota || loadQuotaSnapshots(cfg);
  const modelId = String(model || '').trim();
  if (modelId) assertModelId(modelId);
  // 每次路由采样一次，供消耗速度/runway 估计；测试注入的快照也会进入临时目录。
  const histStore = recordSnapshots(td, q.snapshots, now);
  // 历史成绩：标题/目标归类后按「宿主 × 类别」平滑打分，样本少时影响小
  const scores = loadScores(td);
  const category = classifyTask(text);
  const tierInfo = tier
    ? { tier, reason: '显式指定', signals: [] }
    : modelId
      ? { tier: 'standard', reason: `显式模型 ${modelId}`, signals: [] }
      : inferTier({ text, paths, category });
  const needs = taskNeeds({ text, category });
  const prior = scores.prior || DEFAULT_SCORES.prior;
  const ranking = [];
  const missingModel = [];
  for (const [id, host] of Object.entries(cfg.hosts)) {
    if (exclude.includes(id)) continue;
    if (filterHost && !filterHost(id, host)) continue;
    let mdl;
    try {
      mdl = selectModel(host, tierInfo.tier, { modelId });
    } catch (e) {
      if (e.code !== 'BAD_MODEL') throw e;
      missingModel.push(`${id}（可选：${(e.available || []).join('、') || '无'}）`);
      continue;
    }
    const cap = capabilityScore(host, text);
    const modelCap = capabilityScore({ tags: mdl.tags || [] }, text);
    const quotaInfo = hostQuota(host, q.snapshots, cfg, now, mdl);
    let burn = quotaInfo.source ? burnFor(histStore, quotaInfo.source, now) : null;
    // 历史样本不足时，用 ai-pet 快照的 todayUsage 估算余额还能撑几天（保守按今日消耗延续）。
    if (!burn && quotaInfo.balance != null && quotaInfo.source) {
      const today = Number(q.snapshots[quotaInfo.source]?.todayUsage);
      if (Number.isFinite(today) && today > 0) {
        burn = {
          usedPerHour: null,
          balanceDropPerHour: Math.round((today / 24) * 100) / 100,
          runwayHours: Math.round((Number(quotaInfo.balance) / today) * 24 * 10) / 10,
          samples: 1,
          spanMin: 0,
          trend: 'rising',
          source: 'todayUsage',
        };
      }
    }
    const harness = harnessFit(host, needs, mdl);
    const cost = quotaInfo.free ? 0 : estimateCostCny(host, text, cfg, mdl);
    // 并发打满（本批已派数 ≥ parallel）后大幅降分：先分散给别的宿主，全满才回落
    const used = load[id] || 0;
    const cap0 = Math.max(1, host.parallel || 1);
    const busy = used >= cap0 ? 100 : used / cap0;
    const hist = historyFor(scores, id, category.id);
    const histBonus = historyBoost(hist, prior);

    // 重置时间与临期套利（Expiring Quota Arbitrage）：
    // 1. 距离窗口重置 ≤ 60 分钟且剩余比例 ≥ 25% → 即将作废的免费临期算力，拉高优先级先榨干！
    // 2. 低余量但很快重置的宿主小幅加分；无重置信息保持中性。
    const resetInH = quotaInfo.resetInMin != null ? quotaInfo.resetInMin / 60 : null;
    let resetScore = 0;
    let expiringTag = '';
    if (quotaInfo.state !== 'exhausted' && resetInH != null) {
      if (quotaInfo.resetInMin <= 60 && quotaInfo.headroom >= 0.25) {
        resetScore = 3.5 + quotaInfo.headroom * 2;
        expiringTag = `临期套利[${Math.round(quotaInfo.resetInMin)}m后重置,余${Math.round(quotaInfo.headroom * 100)}%]`;
      } else {
        resetScore = quotaInfo.headroom < 0.25
          ? Math.max(-2, Math.min(3, 3 - resetInH / 6))
          : 0.5;
      }
    }
    // 消耗速度：runway 撑不到一轮就重罚，充足则小幅加分。
    let runwayScore = 0;
    if (burn && burn.runwayHours != null) {
      if (burn.runwayHours === Infinity || burn.runwayHours >= 8) runwayScore = 2;
      else if (burn.runwayHours >= 3) runwayScore = 1;
      else runwayScore = -4;
    }

    // 硬门禁过滤（Hard Capability Veto & Router Reserve Watermark）：
    // 1. 任务需要运行命令/测试时，canRun === false（如纯编辑模式）一票否决，防止交白卷。
    // 2. 当前宿主就是 routerHost 且窗口剩余比例 ≤ routerReservePercent（默认 15%）时，留给管理员自身会话，不再外派普通 Worker。
    let vetoReason = '';
    const cooldown = td ? checkHostCooldown(td, id, { now }) : { blocked: false, state: 'closed', remainingSec: 0, reason: '' };
    if (needs.commands && host.harness?.canRun === false) {
      vetoReason = '任务需执行命令但宿主 canRun=false';
    } else if (
      cfg.routerHost
      && cfg.routerHost.toLowerCase() === id.toLowerCase()
      && quotaInfo.usedPercent != null
      && (100 - quotaInfo.usedPercent) <= (cfg.routerReservePercent ?? 15)
    ) {
      vetoReason = `保留管理员宿主保底水位（余量 ${100 - quotaInfo.usedPercent}% ≤ ${cfg.routerReservePercent ?? 15}%）`;
    } else if (cooldown.blocked) {
      vetoReason = cooldown.remainingSec
        ? `宿主熔断冷却中（剩余 ${cooldown.remainingSec}s：${cooldown.reason || '429'}）`
        : (cooldown.reason || '宿主熔断冷却中');
    }
    const eligible = quotaInfo.state !== 'exhausted' && !vetoReason;

    const score =
      cap.hits * 10 +
      modelCap.hits * 4 +
      quotaInfo.headroom * 8 +
      resetScore +
      runwayScore +
      harness.score -
      Math.min(cost, 20) * 0.3 -
      busy * 8 +
      histBonus;
    const signals = [
      cap.hits ? `能力[${cap.matched.join('、')}]` : '能力[通用]',
      modelCap.hits ? `模型档[${modelCap.matched.join('、')}]` : '',
      `额度[${quotaInfo.note}]`,
      expiringTag,
      vetoReason ? `拦截[${vetoReason}]` : '',
      resetInH != null ? `重置[${Math.round(resetInH * 60)} 分钟]` : '',
      burn?.runwayHours != null ? `可撑[${burn.runwayHours === Infinity ? '∞' : burn.runwayHours + 'h'}]` : '',
      ...harness.notes,
    ].filter(Boolean);
    ranking.push({
      host: id,
      label: host.label,
      eligible,
      vetoReason: vetoReason || null,
      cooldownState: cooldown.state,
      score: Math.round(score * 10) / 10,
      matched: cap.matched,
      quota: quotaInfo,
      costCny: Math.round(cost * 100) / 100,
      model: mdl.id,
      modelLabel: mdl.label || '',
      modelTier: mdl.tier,
      modelProvider: mdl.provider || '',
      modelSpec: mdl,
      effort: mdl.effort,
      models: hostModelsView(host, q.snapshots, cfg, now, templates[id]),
      burn,
      harness: { score: harness.score, notes: harness.notes },
      reset: { resetAt: quotaInfo.resetAt || null, resetInMin: quotaInfo.resetInMin ?? null },
      signals,
      history: {
        category: category.id,
        label: category.label,
        n: hist.n,
        good: hist.good,
        smoothed: Math.round(hist.smoothed * 100) / 100,
        boost: histBonus,
      },
    });
  }
  ranking.sort((a, b) => (b.eligible - a.eligible) || (b.score - a.score));
  const pick = ranking.find((r) => r.eligible);
  if (!pick && modelId && !ranking.length) {
    throw badModel(`没有宿主提供模型 ${modelId}：${missingModel.join('；') || '没有符合条件的宿主'}`, { model: modelId });
  }
  if (!pick) {
    const resets = ranking
      .filter((r) => !r.eligible && r.quota.resetAt)
      .map((r) => Number(r.quota.resetAt));
    const retryAt = resets.length ? Math.min(...resets) : null;
    const retryInMin = retryAt ? Math.max(0, Math.round((retryAt - now) / 60000)) : null;
    const when = retryAt ? `；最早 ${new Date(retryAt).toLocaleString('zh-CN', { hour12: false })}（约 ${retryInMin} 分钟后）恢复` : '';
    const allQuotaExhausted = ranking.length > 0 && ranking.every((r) => !r.vetoReason && r.quota.state === 'exhausted');
    const prefix = allQuotaExhausted ? '没有额度可用的宿主' : '没有额度或能力可用的宿主';
    const detail = ranking.length
      ? `${prefix}：${ranking.map((r) => `${r.host}(${r.vetoReason || r.quota.note})`).join('；')}`
      : '没有符合条件的宿主（额度或执行能力过滤后为空）';
    const err = new Error(detail + when);
    err.code = 'NO_HOST';
    err.retryAt = retryAt;
    err.retryInMin = retryInMin;
    err.ranking = ranking;
    throw err;
  }
  const skipped = ranking.filter((r) => !r.eligible).map((r) => `${r.host}：${r.vetoReason || r.quota.note}`);
  const histLine = pick.history.n
    ? `，历史 ${pick.history.label} 类 ${pick.history.good}/${pick.history.n} 次达标`
    : '';
  const burnLine = pick.burn?.runwayHours != null
    ? `，按近 ${pick.burn.spanMin} 分钟速度可撑 ${pick.burn.runwayHours === Infinity ? '∞' : pick.burn.runwayHours + 'h'}`
    : '';
  const reason =
    `选 ${pick.label}/${pick.model}（${pick.modelTier} 档，${tierInfo.reason}）：擅长[${pick.matched.join('、') || '通用'}]${histLine}，${pick.quota.note}${burnLine}，预估 ¥${pick.costCny}` +
    (skipped.length ? `；跳过 ${skipped.join('，')}` : '');
  return {
    host: pick.host,
    model: pick.model,
    modelLabel: pick.modelLabel,
    modelSpec: pick.modelSpec,
    tier: pick.modelTier,
    reason,
    ranking,
    quotaFile: q.file,
    category,
    tierInfo,
    needs,
    retryAt: null,
  };
}

/** 派工执行模式：auto 依次尝试 subagent → headless → manual。 */
export const DISPATCH_MODES = Object.freeze(['auto', 'subagent', 'headless', 'manual']);

export function normalizeDispatchMode(mode) {
  const value = String(mode || 'auto').trim().toLowerCase();
  if (!DISPATCH_MODES.includes(value)) {
    const err = new Error(`--mode 只能是 ${DISPATCH_MODES.join('|')}，收到 ${JSON.stringify(mode)}`);
    err.code = 'BAD_MODE';
    throw err;
  }
  return value;
}

/** 显式 --host 是具体宿主；auto / generic / both 视为「让路由决定」。 */
function explicitHost(host) {
  const value = String(host || '').trim().toLowerCase();
  return value && !['auto', 'generic', 'both'].includes(value) ? value : '';
}

/**
 * subagent 模式候选：routerHost 声明 nativeSubagent，额度可用且未超出 parallel。
 * --model 指定时 routerHost 必须提供该模型，且按该模型的额度判断。
 */
function subagentCandidate({ cfg, requestedHost, routerHost, exclude = [], quota, load, now, tier, modelId }) {
  const id = String(routerHost || cfg.routerHost || '').trim().toLowerCase();
  if (!id) return { ok: false, reason: '未配置 routerHost（hosts.json 顶层 routerHost 或 --router-host）' };
  if (exclude.includes(id)) return { ok: false, reason: `routerHost=${id} 已在本工单宿主历史里` };
  const host = cfg.hosts[id];
  if (!host) return { ok: false, reason: `routerHost=${id} 不在 hosts.json` };
  if (host.nativeSubagent !== true) return { ok: false, reason: `${id} 未声明 nativeSubagent: true` };
  if (requestedHost && requestedHost !== id) {
    return { ok: false, reason: `显式 --host=${requestedHost} 与 routerHost=${id} 不一致` };
  }
  let mdl = null;
  if (modelId) {
    mdl = findHostModel(host, modelId);
    if (!mdl) return { ok: false, reason: `routerHost=${id} 没有模型 ${modelId}` };
  } else {
    mdl = selectModel(host, tier || 'standard');
  }
  const state = hostQuota(host, quota.snapshots, cfg, now, mdl);
  if (state.state === 'exhausted') return { ok: false, reason: `${id} 额度不可用：${state.note}` };
  const cap = Math.max(1, Number(host.parallel) || 1);
  const used = Number(load[id]) || 0;
  if (used >= cap) return { ok: false, reason: `${id} 并发已满 ${used}/${cap}` };
  return {
    ok: true,
    host: id,
    quota: state,
    model: mdl,
    reason: `routerHost=${id} 声明 nativeSubagent，${state.note}，并发 ${used}/${cap}`,
  };
}

/**
 * 选派工执行模式与宿主。auto 的顺序固定：subagent → headless → manual；模型维度不改变该顺序。
 *
 * @param {object} p
 * @param {string} p.td
 * @param {'auto'|'subagent'|'headless'|'manual'} [p.mode]
 * @param {string} [p.host] 显式宿主；auto/generic 时交给路由
 * @param {string} [p.routerHost] 覆盖 hosts.json 的 routerHost
 * @param {string} [p.model] --model <id>：显式指定模型，优先于 --tier；没有任何宿主提供时抛 BAD_MODEL
 * @param {(id:string, host:object) => boolean} [p.background] 宿主是否有可后台执行的 headless 命令
 * @param {boolean} [p.skipSubagent] 跳过 subagent（subagent 启动失败后的顺延）
 */
export function selectDispatchMode({
  td,
  mode = 'auto',
  host = '',
  routerHost = '',
  text = '',
  paths = [],
  exclude = [],
  load = {},
  quota,
  tier,
  model = '',
  background = () => true,
  skipSubagent = false,
  now = Date.now(),
} = {}) {
  const want = normalizeDispatchMode(mode);
  const cfg = loadHosts(td);
  const requestedHost = explicitHost(host);
  const q = quota || loadQuotaSnapshots(cfg);
  const modelId = assertModelId(model || '');
  if (modelId) {
    // 模型维度：只在提供该模型的宿主里选；没有宿主提供属于配置错误，直接报错。
    // 显式 --host 与 --model 同时给出：先指出该宿主没有这个模型，再谈全局
    const own = cfg.hosts[requestedHost];
    if (requestedHost && !findHostModel(own || {}, modelId)) {
      throw badModel(`宿主 ${requestedHost} 没有模型 ${modelId}；可选：${hostModelEntries(own || {}).map((m) => m.id).join('、') || '无'}`, { model: modelId, host: requestedHost });
    }
    const owners = Object.entries(cfg.hosts).filter(([, h]) => findHostModel(h, modelId));
    if (!owners.length) {
      const menu = Object.entries(cfg.hosts)
        .map(([id, h]) => `${id}[${hostModelEntries(h).map((m) => m.id).join('、') || '无'}]`)
        .join('；');
      throw badModel(`没有宿主提供模型 ${modelId}。可选：${menu}`, { model: modelId });
    }
  }
  const skipped = [];
  const sub = subagentCandidate({ cfg, requestedHost, routerHost, exclude, quota: q, load, now, tier, modelId });
  if (!sub.ok) skipped.push({ mode: 'subagent', reason: sub.reason });
  const routerHostId = String(routerHost || cfg.routerHost || '').trim().toLowerCase();
  const tierInfo = tier
    ? { tier, reason: '显式指定', signals: [] }
    : inferTier({ text, paths });

  const tryHeadless = () => {
    // 显式宿主只考虑它自己；否则在全部宿主里按能力/额度排名。
    const excluded = new Set(exclude);
    if (requestedHost) {
      for (const id of Object.keys(cfg.hosts)) if (id !== requestedHost) excluded.add(id);
    }
    try {
      const routing = routeHost({
        td,
        text,
        paths,
        tier,
        model: modelId,
        quota: q,
        exclude: [...excluded],
        load,
        now,
        filterHost: (id, cfgHost) => background(id, cfgHost),
        templates: Object.fromEntries(Object.entries(cfg.hosts).map(([id, h]) => [id, h.headless || DEFAULT_HEADLESS[id]])),
      });
      return { ok: true, routing };
    } catch (e) {
      return { ok: false, reason: e.message, code: e.code };
    }
  };

  const manualModel = () => {
    const target = cfg.hosts[requestedHost || sub.host || routerHostId];
    return target ? (modelId ? findHostModel(target, modelId) : selectModel(target, tierInfo.tier)) : null;
  };

  if (want === 'manual') {
    return {
      mode: 'manual',
      host: requestedHost || sub.host || routerHostId || 'generic',
      routerHost: routerHostId,
      model: manualModel(),
      reason: '显式 manual：请人工新开 Worker 会话',
      skipped,
    };
  }

  if (want === 'subagent') {
    if (sub.ok) return { mode: 'subagent', host: sub.host, routerHost: sub.host, model: sub.model, reason: sub.reason, quota: sub.quota, skipped };
    const err = new Error(`subagent 模式不可用：${sub.reason}`);
    err.code = 'BAD_MODE';
    throw err;
  }

  if (want === 'headless') {
    const picked = tryHeadless();
    if (!picked.ok) {
      const err = new Error(`headless 模式无可用宿主：${picked.reason}`);
      err.code = picked.code || 'NO_HOST';
      throw err;
    }
    return {
      mode: 'headless',
      host: picked.routing.host,
      routerHost: routerHostId,
      routing: picked.routing,
      reason: picked.routing.reason,
      skipped,
    };
  }

  // auto：subagent 优先，其次 headless，最后 manual。
  if (!skipSubagent && sub.ok) {
    return { mode: 'subagent', host: sub.host, routerHost: sub.host, model: sub.model, reason: sub.reason, quota: sub.quota, skipped };
  }
  const picked = tryHeadless();
  if (picked.ok) {
    return {
      mode: 'headless',
      host: picked.routing.host,
      routerHost: routerHostId,
      routing: picked.routing,
      reason: picked.routing.reason,
      skipped,
    };
  }
  skipped.push({ mode: 'headless', reason: picked.reason });
  return {
    mode: 'manual',
    host: requestedHost || 'generic',
    routerHost: routerHostId,
    reason: `没有可后台的宿主：${picked.reason}`,
    skipped,
  };
}
