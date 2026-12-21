'use strict';

const { quotaWindows, walletIdentity } = require('../shared/usage');
const { quotaSourceIdentity } = require('./quota-route');
const { codexActivity, codexTurnActive, createCodexCompletionTracker } = require('./usage-codex');

const HOUR = 3600000;
// 至少观察满一分钟才发布速度：手动连点刷新或时钟毛刺造成的 1 秒样本不是有效样本。
const MIN_RATE_ELAPSED_MS = 60000;

function observationMs(intervalSec) {
  return Math.max(15 * 60000, 3 * Math.max(60, Number(intervalSec) || 300) * 1000);
}

function sameWindow(prior, current) {
  if (prior.resetsAt === current.resetsAt) return true;
  // Codex can derive resetsAt from a relative countdown, which can vary by a few seconds.
  return prior.resetsAt && current.resetsAt && current.at < prior.resetsAt * 1000
    && Math.abs(prior.resetsAt - current.resetsAt) <= 5;
}

function metrics(provider, s) {
  const money = Number.isFinite(s.usedTotal) ? ['used', s.usedTotal, s.currency || 'USD']
    : Number.isFinite(s.balance) ? ['balance', -s.balance, s.currency] : null;
  if (money) {
    const [key, value, currency] = money;
    return [{ key, value, currency, kind: 'money', granted: s.granted }];
  }
  const windows = quotaWindows(provider, s).filter(w => !w.expired && Number.isFinite(w.usedPercent));
  const ordered = [...windows.filter((w) => w.key === 'primary'), ...windows.filter((w) => w.key !== 'primary')];
  return ordered.map((w) => ({ key: w.key, value: w.usedPercent, kind: 'window', label: w.label, resetsAt: w.resetsAt, windowMinutes: w.windowMinutes, total: w.total }));
}

function createUsageRateTracker() {
  const history = new Map();
  const bindings = new Map();

  function sample(provider, snapshot, intervalSec, now = Date.now()) {
    if (!snapshot || !snapshot.ok || snapshot.stale) {
      bindings.delete(provider.id);
      history.delete(provider.id);
      return;
    }
    const at = Number.isFinite(snapshot.at) ? snapshot.at : now;
    const wallet = walletIdentity(provider, snapshot);
    const key = wallet || provider.id;
    const identity = quotaSourceIdentity(provider);
    bindings.set(provider.id, { key, identity });
    const previous = history.get(key);
    const comparable = previous && (wallet || (previous.identity === identity && previous.source === snapshot.source
      && previous.relay === snapshot.relay && previous.accountKey === snapshot.accountKey));
    const cutoff = now - observationMs(intervalSec);
    const series = metrics(provider, snapshot).map((metric) => {
      const prior = comparable && previous.series.find((item) => item.key === metric.key);
      const current = { ...metric, at, intervals: [] };
      if (!prior || prior.kind !== metric.kind || prior.currency !== metric.currency
        || prior.label !== metric.label || prior.total !== metric.total
        || !sameWindow(prior, current) || prior.windowMinutes !== metric.windowMinutes
        || (metric.key === 'balance' && metric.granted > (prior.granted ?? 0))
        || prior.at < cutoff || metric.value < prior.value) return current;
      // 本地日志/缓存源可能重复返回同一个时间戳：保留已验证的历史区间。
      // 若把时间戳相同但数值不同的样本当成新基线，速度会周期性闪没。
      if (at <= prior.at) return prior;
      current.intervals = prior.intervals.filter((interval) => interval.end > cutoff);
      current.intervals.push({ start: prior.at, end: at, delta: metric.value - prior.value });
      return current;
    });
    history.set(key, { identity, source: snapshot.source, relay: snapshot.relay, accountKey: snapshot.accountKey, series });
  }

  function rates(providers, intervalSec, now = Date.now()) {
    const activeIds = new Set(providers.map((provider) => provider.id));
    for (const id of bindings.keys()) if (!activeIds.has(id)) bindings.delete(id);
    const activeKeys = new Set([...bindings.values()].map(b => b.key));
    for (const key of history.keys()) if (!activeKeys.has(key)) history.delete(key);
    const duration = observationMs(intervalSec);
    const out = {};
    for (const provider of providers) {
      const binding = bindings.get(provider.id);
      if (!binding || binding.identity !== quotaSourceIdentity(provider)) continue;
      const entry = history.get(binding.key);
      if (!entry) continue;
      for (const metric of entry.series) {
        if (metric.resetsAt && metric.resetsAt * 1000 <= now) continue;
        const intervals = metric.intervals.filter((interval) => interval.end > now - duration);
        const amount = intervals.reduce((sum, interval) => sum + interval.delta, 0);
        if (!(amount > 0)) continue;
        const elapsedMs = intervals.at(-1).end - intervals[0].start;
        if (!(elapsedMs >= MIN_RATE_ELAPSED_MS)) continue;
        const perHour = amount * HOUR / elapsedMs;
        if (!(perHour > 0) || !Number.isFinite(perHour)) continue;
        const lastConsumptionAt = intervals.findLast((interval) => interval.delta > 0).end;
        const expiresAt = Math.min(lastConsumptionAt + duration, metric.resetsAt ? metric.resetsAt * 1000 : Infinity);
        out[provider.id] = {
          kind: metric.kind, currency: metric.currency, label: metric.label, metricKey: metric.key,
          perHour, elapsedMs, windowMs: duration, lastConsumptionAt, expiresAt,
        };
        break;
      }
    }
    return out;
  }

  function share(provider, wallet) {
    bindings.set(provider.id, { key: wallet, identity: quotaSourceIdentity(provider) });
  }
  return { sample, share, rates };
}

module.exports = { codexActivity, codexTurnActive, createCodexCompletionTracker, createUsageRateTracker };
