/**
 * 额度消耗历史：按分钟采样 ai-pet 渠道快照，估计消耗速度与「还能撑多久」。
 *
 * - 存储：<repo>/.team/quota-history.json（滚动 7 天，最多 2000 条）
 * - 只读快照、不联网；快照本身没有时间序列时，历史由 PM 每次路由时补一条。
 * - burnFor 用最近 6 小时的首尾差估速率；样本不足或跨度 < 5 分钟返回 null（不猜）。
 */
import fs from 'node:fs';
import path from 'node:path';

const MAX_SAMPLES = 2000;
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const BURN_WINDOW_MS = 6 * 3600 * 1000;
const MIN_SPAN_MS = 5 * 60 * 1000;

export function historyPath(td) {
  return path.join(td, 'quota-history.json');
}

export function loadHistory(td) {
  try {
    const data = JSON.parse(fs.readFileSync(historyPath(td), 'utf8'));
    return { version: 1, samples: Array.isArray(data.samples) ? data.samples : [] };
  } catch {
    return { version: 1, samples: [] };
  }
}

export function saveHistory(td, store) {
  fs.mkdirSync(td, { recursive: true });
  fs.writeFileSync(historyPath(td), JSON.stringify(store, null, 2) + '\n', 'utf8');
  return store;
}

function worstWindow(snap) {
  let worst = null;
  for (const w of Array.isArray(snap.windows) ? snap.windows : []) {
    const used = Number(w.usedPercent ?? w.percent);
    if (!Number.isFinite(used)) continue;
    const resetRaw = w.resetAt ?? w.resetsAt ?? w.reset_at ?? w.resetAtMs ?? null;
    const resetMs = resetRaw ? Number(resetRaw) * (Number(resetRaw) < 1e12 ? 1000 : 1) : null;
    if (!worst || used > worst.usedPercent) worst = { usedPercent: used, resetAt: resetMs, label: w.label || w.name || '窗口' };
  }
  return worst;
}

/** 把一个渠道快照追加进历史；同一分钟同一来源只保留一条。 */
export function recordSnapshots(td, snapshots, now = Date.now()) {
  const store = loadHistory(td);
  const minute = Math.floor(now / 60000);
  for (const [source, snap] of Object.entries(snapshots || {})) {
    if (!snap || typeof snap !== 'object' || snap.ok === false) continue;
    const last = [...store.samples].reverse().find((s) => s.source === source);
    if (last && Math.floor(last.at / 60000) === minute) continue;
    const w = worstWindow(snap);
    const balance = Number(snap.balance);
    if (!w && !Number.isFinite(balance)) continue;
    store.samples.push({
      source,
      at: now,
      usedPercent: w ? w.usedPercent : null,
      resetAt: w ? w.resetAt : null,
      balance: Number.isFinite(balance) ? balance : null,
      currency: snap.currency || null,
    });
  }
  const cutoff = now - MAX_AGE_MS;
  store.samples = store.samples.filter((s) => Number(s.at) >= cutoff).slice(-MAX_SAMPLES);
  saveHistory(td, store);
  return store;
}

function hours(ms) {
  return ms / 3600_000;
}

/**
 * 估一个来源的消耗速度。
 * @returns {{usedPerHour:number|null,balanceDropPerHour:number|null,runwayHours:number|null,
 *   samples:number,spanMin:number,trend:'rising'|'flat'|'falling'|'unknown'}|null}
 */
export function burnFor(store, source, now = Date.now()) {
  const samples = (store.samples || [])
    .filter((s) => s.source === source && Number(s.at) >= now - BURN_WINDOW_MS)
    .sort((a, b) => a.at - b.at);
  if (samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const spanMs = last.at - first.at;
  if (spanMs < MIN_SPAN_MS) return null;
  const h = hours(spanMs);

  let usedPerHour = null;
  let runwayHours = null;
  const firstUsed = Number(first.usedPercent);
  const lastUsed = Number(last.usedPercent);
  if (Number.isFinite(firstUsed) && Number.isFinite(lastUsed)) {
    usedPerHour = Math.max(0, (lastUsed - firstUsed) / h);
    if (usedPerHour > 0) runwayHours = Math.max(0, (100 - lastUsed) / usedPerHour);
    else runwayHours = Infinity;
  }

  let balanceDropPerHour = null;
  const firstBal = Number(first.balance);
  const lastBal = Number(last.balance);
  if (Number.isFinite(firstBal) && Number.isFinite(lastBal)) {
    balanceDropPerHour = Math.max(0, (firstBal - lastBal) / h);
    if (balanceDropPerHour > 0) {
      const balRunway = Math.max(0, lastBal / balanceDropPerHour);
      runwayHours = runwayHours == null ? balRunway : Math.min(runwayHours, balRunway);
    }
  }

  const trend = usedPerHour == null
    ? (balanceDropPerHour > 0 ? 'rising' : 'unknown')
    : usedPerHour > 0.2 ? 'rising' : usedPerHour > 0 ? 'flat' : 'falling';
  return {
    usedPerHour: usedPerHour == null ? null : Math.round(usedPerHour * 100) / 100,
    balanceDropPerHour: balanceDropPerHour == null ? null : Math.round(balanceDropPerHour * 100) / 100,
    runwayHours: runwayHours == null || !Number.isFinite(runwayHours) ? runwayHours : Math.round(runwayHours * 10) / 10,
    samples: samples.length,
    spanMin: Math.round(spanMs / 60000),
    trend,
    source: 'history',
  };
}
