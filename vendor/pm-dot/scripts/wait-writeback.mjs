#!/usr/bin/env node
/**
 * 等待回写：阻塞到任一仓库出现新的 Worker 回写（非派工 note）后打印并退出。
 * 给 Router 的宿主后台任务用——进程退出即唤醒 Router 去验收，不弹任何窗口或通知。
 * 也会在 Worker 进程全部消失却没回写时退出（kind=silent-exit），防止干等。
 *
 * 用法：node scripts/wait-writeback.mjs <仓库根> [...] [--timeout-min 240]
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildWorkers } from '../src/workers-view.mjs';

const args = process.argv.slice(2);
const ti = args.indexOf('--timeout-min');
const timeoutMin = ti >= 0 ? Number(args[ti + 1]) : 240;
const repos = args.filter((a, i) => !a.startsWith('--') && i !== ti + 1);

function lastReports() {
  const out = new Map();
  for (const repo of repos) {
    try {
      const store = JSON.parse(fs.readFileSync(path.join(repo, '.team', 'tickets.json'), 'utf8'));
      for (const t of store.tickets || []) {
        const r = (t.reports || []).filter((x) => x.kind !== 'note').at(-1);
        if (r) out.set(`${repo}|${t.id}`, { at: r.at, kind: r.kind, title: t.title, conclusion: r.conclusion || '' });
      }
    } catch { /* 仓库暂无 .team */ }
  }
  return out;
}

const base = lastReports();
const start = Date.now();
let quietRounds = 0;

function tick() {
  const now = lastReports();
  const changed = [];
  for (const [key, r] of now) {
    if (!base.has(key) || base.get(key).at !== r.at) changed.push({ key, ...r });
  }
  if (changed.length) {
    for (const c of changed) {
      console.log(`WRITEBACK ${c.kind} ${c.key.split('|')[1]} ${path.basename(c.key.split('|')[0])} ${c.title} :: ${c.conclusion.slice(0, 120)}`);
    }
    process.exit(0);
  }
  // 有在途工单但已没有活着的 Worker 进程，连续 3 轮（约 3 分钟）→ 视为静默退出
  let inflight = 0;
  let alive = 0;
  for (const repo of repos) {
    try {
      for (const w of buildWorkers(path.join(repo, '.team'))) {
        if (w.stage === 'in-progress' && w.run) { inflight += 1; if (w.run.running) alive += 1; }
      }
    } catch { /* ignore */ }
  }
  quietRounds = inflight && !alive ? quietRounds + 1 : 0;
  if (quietRounds >= 3) {
    console.log(`SILENT-EXIT ${inflight} 张在途工单的 Worker 进程已全部结束但未回写`);
    process.exit(0);
  }
  if ((Date.now() - start) / 60000 > timeoutMin) {
    console.log(`TIMEOUT ${timeoutMin} 分钟内无回写`);
    process.exit(0);
  }
}

setInterval(tick, 60000);
