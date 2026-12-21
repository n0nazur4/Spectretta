'use strict';
// PM 状态与交接展示域（team-radar / module-tree / cockpit / charrail）共用的纯工具。
// 与 host-common.js 的同名函数不同口径的条目各自保留，不在此强行统一：
//   - oneLineUtf16 保持 team-radar / module-tree 原有的 UTF-16 长度截断口径；
//   - host-common.oneLine 按码点截断，供 charrail / cockpit 使用；
//     pm-prompts 保留本地同口径副本（handoff 组件清单暂未包含 host-common.js）；
//   - module-status 的 oneLine 额外剥 ANSI 颜色码，留在 module-status.js。

/** 单行化并按 UTF-16 长度截断，超长补省略号（team-radar / module-tree 原口径）。 */
function oneLineUtf16(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** 时间值转 ISO；空值与非法值返回空串。 */
function isoOf(value) {
  if (value === null || value === undefined || value === '') return '';
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

/** 雷达/值守条条目主键：source:id。 */
function itemKey(item) {
  return `${item.source}:${item.id}`;
}

/** 宿主 → 桌宠角色（与 Schlenk 的 HOST_CHARACTER 同口径；Cursor 不给固定角色）。 */
const HOST_CHARACTER = Object.freeze({
  codex: 'codex',
  zcode: 'zcode',
  dsh: 'deepseek',
  deepseek: 'deepseek',
  claude: 'claude',
  gemini: 'gemini',
  antigravity: 'gemini',
  kimi: 'kimi',
});

function hostCharacter(host) {
  return HOST_CHARACTER[host] || '';
}

module.exports = { oneLineUtf16, isoOf, itemKey, HOST_CHARACTER, hostCharacter };
