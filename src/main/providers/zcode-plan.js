'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { base } = require('./util');

const logDir = (root = path.join(os.homedir(), '.zcode')) => path.join(root, 'v2', 'logs');
const marker = '[usage-stats] ';
function parseLog(text, provider, now = Date.now()) {
  const snapshot = base(provider);
  snapshot.kind = 'window';
  snapshot.source = 'zcode-log';
  let billingEmpty = false;
  let latestMcp = null;
  for (const line of text.split(/\r?\n/)) {
    const offset = line.indexOf(marker);
    if (offset < 0) continue;
    const message = line.slice(offset + marker.length);
    try {
      const event = JSON.parse(message.slice(message.indexOf('{')));
      if (message.startsWith('billing/balance 请求完成 ') && event.success && event.code === 0) {
        billingEmpty = event.planCount === 0 && event.balanceCount === 0;
      }
      if (!message.startsWith('官方 MCP 额度响应 ') || event.url !== 'https://zcode.z.ai/api/v1/mcp/usage') continue;
      if (event.status !== 200) { latestMcp = null; continue; }
      const response = JSON.parse(event.body);
      latestMcp = response.code === 0 ? response.data : null;
    } catch { /* A partial line can occur while ZCode appends a response. */ }
  }
  const usage = latestMcp?.total_usage;
  const at = latestMcp?.server_time * 1000;
  if (!Number.isFinite(at) || at <= 0 || at > now + 300000 || !Number.isFinite(usage?.limit) || usage.limit <= 0 ||
      !Number.isFinite(usage.remaining) || usage.remaining < 0 || usage.remaining > usage.limit) {
    snapshot.error = billingEmpty ? 'ZCode 未返回套餐或余额条目' : '尚无可核实的 ZCode 额度记录';
    return snapshot;
  }
  const frac = usage.remaining / usage.limit;
  const reset = latestMcp.next_refresh_at;
  return { ...snapshot, ok: true, at, stale: now - at > 2 * 3600000 || (reset > 0 && reset * 1000 <= now),
    fraction: frac, plan: latestMcp.level, extra: { billingEmpty },
    windows: [{ key: 'mcp', label: '官方 MCP', usedPercent: 100 * (1 - frac), total: usage.limit,
      remaining: usage.remaining, resetsAt: Number.isFinite(reset) ? reset : null }] };
}
async function fetchSnapshot(provider) {
  const dir = provider.logDir || logDir();
  const files = (await fs.promises.readdir(dir)).filter(name => /^\d{4}-\d{2}-\d{2}\.log$/.test(name)).sort().reverse();
  for (const name of files.slice(0, 3)) {
    const file = await fs.promises.open(path.join(dir, name), 'r');
    let text;
    try {
      const { size } = await file.stat();
      const buffer = Buffer.alloc(Math.min(size, 2 * 1024 * 1024));
      const read = await file.read(buffer, 0, buffer.length, size - buffer.length);
      text = buffer.toString('utf8', 0, read.bytesRead);
    } finally { await file.close(); }
    if (text.includes(marker)) return parseLog(text, provider);
  }
  return parseLog('', provider);
}
module.exports = { fetchSnapshot, parseLog, logDir };
