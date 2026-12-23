'use strict';

const { TARGETS } = require('./network-proxy');
const { sampleHTTP, STABLE_MS } = require('./network-sample');
const { discover, startCandidates } = require('./network-mihomo');

const DEFAULT_APPS = ['agy', 'codex', 'claude'];
const QUICK_COUNT = 4;
const QUICK_LIMIT_MS = 45_000;
const DEEP_LIMIT_MS = 120_000;
const MAX_PARALLEL = 8;

function rank(a, b, app) {
  const score = row => {
    const results = app ? [row.results[app]] : Object.values(row.results);
    const total = results.reduce((sum, r) => sum + (r?.total || 0), 0);
    const ok = results.reduce((sum, r) => sum + (r?.ok || 0), 0);
    const latency = results.filter(r => Number.isFinite(r?.latencyMs));
    return [total ? ok / total : 0, Math.min(...results.map(r => r?.stableSeconds || 0)),
      latency.length ? latency.reduce((sum, r) => sum + r.latencyMs, 0) / latency.length : Infinity];
  };
  const left = score(a), right = score(b);
  return right[0] - left[0] || right[1] - left[1] || left[2] - right[2];
}

function createComparison({ findCandidates = discover, launch = startCandidates, sample = sampleHTTP,
  quickLimitMs = QUICK_LIMIT_MS, deepLimitMs = DEEP_LIMIT_MS, stableMs = STABLE_MS } = {}) {
  return async function runComparison({ appData, route, routes = {}, mode = 'quick', appType = null, signal, onProgress } = {}) {
    if (!['quick', 'deep'].includes(mode) || (appType !== null && !Object.hasOwn(TARGETS, appType))) {
      return { rows: [], message: '无法识别测试模式或工具。' };
    }
    const apps = appType === null ? DEFAULT_APPS : [appType];
    const quickCount = appType === null ? 2 : QUICK_COUNT;
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(() => { timedOut = true; abort(); }, mode === 'deep' ? deepLimitMs : quickLimitMs);
    const rows = [];
    let note = '', core;
    const publish = message => {
      const payload = { rows: structuredClone([...rows].sort((a, b) => rank(a, b, appType))), message };
      try { onProgress?.(payload); } catch { /* UI callbacks cannot strand children. */ }
      return payload;
    };
    const empty = () => ({ ok: 0, total: 0, latencyMs: null, stableSeconds: null, stableOk: null, reason: '等待测试。' });
    const add = (result, measured, deep = false) => {
      result.total++;
      if (measured.ok) {
        result.latencyMs = Math.round(((result.latencyMs || 0) * result.ok + measured.latencyMs) / (result.ok + 1));
        result.ok++;
      }
      if (measured.stableSeconds !== null) result.stableSeconds = measured.stableSeconds;
      if (deep) result.stableOk = measured.ok === true;
      result.reason = measured.reason;
    };
    async function withRoute(job, work) {
      try {
        if (controller.signal.aborted) return;
        const currentRoute = job.candidate ? core?.routes[job.index] : route;
        if (job.candidate && !currentRoute) {
          for (const app of apps) job.row.results[app].reason = '独立内核启动失败，未进行节点请求。';
          return;
        }
        await work(currentRoute);
      } catch {
        for (const app of apps) if (!job.row.results[app].total) job.row.results[app].reason = controller.signal.aborted ? '测试已停止。' : '独立内核启动失败，未进行节点请求。';
      }
    }
    async function pool(jobs, work) {
      let index = 0;
      await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, jobs.length) }, async () => {
        while (!controller.signal.aborted) {
          const job = jobs[index++];
          if (!job) return;
          await work(job);
        }
      }));
    }
    try {
      if (controller.signal.aborted) return publish('测试已取消。');
      const found = await findCandidates(appData, routes, apps);
      note = found.message;
      const candidates = found.candidates.slice(0, 7);
      const jobs = [{ label: '当前系统分流', candidate: null }, ...candidates.map((candidate, index) => ({ label: candidate.label, candidate, index }))]
        .map(job => ({ ...job, row: { node: job.label, results: Object.fromEntries(apps.map(app => [app, empty()])) } }));
      rows.push(...jobs.map(job => job.row));
      publish('快速测试开始，每个工具、每条线路采样 ' + quickCount + ' 次。' + note);
      if (candidates.length && !controller.signal.aborted) {
        try { core = await launch(candidates, controller.signal); }
        catch { if (!controller.signal.aborted) note += ' 独立内核无法安全启动，候选节点未测试。'; }
      }
      await pool(jobs, job => withRoute(job, async currentRoute => {
        for (let attempt = 0; attempt < quickCount; attempt++) {
          for (const app of apps) {
            if (controller.signal.aborted) return;
            const measured = await sample(TARGETS[app][1], currentRoute, controller.signal);
            if (!controller.signal.aborted) add(job.row.results[app], measured);
            publish('快速测试进行中。' + note);
          }
        }
      }));
      if (mode === 'deep' && !controller.signal.aborted) {
        // At most two preferred routes for each tool. Different tools may choose different routes.
        const preferred = [];
        for (const app of apps) {
          const passing = jobs.filter(job => job.row.results[app].ok > 0);
          const nodeRoutes = passing.filter(job => job.candidate);
          const best = (nodeRoutes.length ? nodeRoutes : passing).sort((a, b) => rank(a.row, b.row, app)).slice(0, 2);
          for (const job of best) preferred.push([job, app]);
        }
        publish('深度测试优选线路，检查同一 TLS 连接能否保持约 63 秒。' + note);
        await pool(preferred, ([job, app]) => withRoute(job, async currentRoute => {
          if (controller.signal.aborted) return;
          const result = job.row.results[app];
          result.stableOk = false;
          result.reason = '同一连接保持测试中。';
          publish('深度连接保持测试进行中。' + note);
          const measured = await sample(TARGETS[app][1], currentRoute, controller.signal, { stableMs });
          if (!controller.signal.aborted) add(result, measured, true);
          else { result.stableSeconds = measured.stableSeconds; result.reason = '连接保持测试已停止。'; }
          publish('深度连接保持测试进行中。' + note);
        }));
      }
      for (const row of rows) for (const result of Object.values(row.results)) {
        if (result.total === 0 && result.reason === '等待测试。') result.reason = '未完成测试。';
      }
      return publish((timedOut ? '已达到总时限，保留已完成样本。' : signal?.aborted ? '测试已取消，保留已完成样本。' : '测试完成，按成功率、连接稳定时间和延迟排序。') +
        ' 结果仅说明固定服务根路径的连接情况。' + note);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      controller.abort();
      await core?.stop();
    }
  };
}

module.exports = { runComparison: createComparison(), createComparison, rank };
