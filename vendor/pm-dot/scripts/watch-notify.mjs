#!/usr/bin/env node
/**
 * 回写提醒：轮询一个或多个仓库的 .team/tickets.json，工单有新回写时弹 Windows 通知。
 * 用法：node scripts/watch-notify.mjs <仓库根> [<仓库根> ...]   （每 30 秒检查一次）
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const repos = process.argv.slice(2);
const seen = new Map();          // repo|ticket → 已知最后一条回写时间

function notify(title, text) {
  const ps = `
Add-Type -AssemblyName System.Windows.Forms
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = [System.Drawing.SystemIcons]::Information
$n.Visible = $true
$n.ShowBalloonTip(10000, ${JSON.stringify(title)}, ${JSON.stringify(text)}, 'Info')
Start-Sleep 11
$n.Dispose()`;
  spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps],
    { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
}

function scan(first) {
  for (const repo of repos) {
    const file = path.join(repo, '.team', 'tickets.json');
    let store;
    try { store = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    for (const t of store.tickets || []) {
      const last = (t.reports || []).filter((r) => r.kind !== 'note').at(-1);
      if (!last) continue;
      const key = `${repo}|${t.id}`;
      if (seen.get(key) === last.at) continue;
      seen.set(key, last.at);
      if (first) continue;
      const kind = { ready: '完成待验收', blocked: '卡住了', done: '已验收' }[last.kind] || last.kind;
      notify(`Worker 回写 · ${kind}`, `${path.basename(repo)}｜${t.title}\n${(last.conclusion || '').slice(0, 80)}`);
      console.log(new Date().toLocaleString(), path.basename(repo), t.id, kind);
    }
  }
}

scan(true);
setInterval(() => scan(false), 30000);
console.log('watching', repos.join(', '));
