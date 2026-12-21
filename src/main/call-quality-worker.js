'use strict';
// 在 utilityProcess 里读 CC Switch 的 14 天请求日志并算调用质量基线。
// 实测 6 万行全量读取在主进程要 866 毫秒，会卡住桌宠；这里只取基线需要的六列，
// 超时/失败由 scan-pool 降级，主进程按「不判」处理。
const { readRequestLogs } = require('./cc-switch-metrics');
const { baseline } = require('./call-quality');

// 只取 call-quality.baseline 实际用到的列；不读状态码、费用、错误信息等其它列。
const BASELINE_COLUMNS = [
  'app_type',
  'model',
  'input_tokens',
  'cache_read_tokens',
  'input_token_semantics',
  'first_token_ms',
];

function baselineResult(message = {}) {
  const options = { columns: BASELINE_COLUMNS };
  if (Number.isFinite(message.sinceSec)) options.sinceSec = message.sinceSec;
  if (typeof message.home === 'string' && message.home) options.home = message.home;
  const rows = readRequestLogs(options);
  return baseline(rows);
}

function handle(message) {
  const op = message && message.op;
  if (op === 'baseline') return { baseline: baselineResult(message) };
  throw new Error('unknown call-quality worker op: ' + String(op || ''));
}

if (process.parentPort) {
  process.parentPort.on('message', (event) => {
    const message = (event && event.data) || {};
    if (!message.id) return;
    try {
      process.parentPort.postMessage({ id: message.id, ok: true, value: handle(message) });
    } catch (error) {
      process.parentPort.postMessage({ id: message.id, ok: false, error: String(error && error.message || error) });
    }
  });
}

module.exports = { handle, baselineResult, BASELINE_COLUMNS };
