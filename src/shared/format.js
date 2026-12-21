'use strict';
(function (root) {
  // 渲染层共享格式化：纯函数，无 DOM / IPC 依赖。浏览器里作为全局脚本先于页面脚本加载（window.PetFormat），
  // Node 侧（单测 / 主进程若需要）走 module.exports，加载方式与 src/shared 下其它文件一致。
  // HTML 转义：四个字符统一转到实体；null / undefined 转空串。
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // 金额（pet.js 口径）：未知非空单位保留后缀，例如「100.00 积分」；缺失/非有限显示「—」。
  function fmtMoney(value, unit) {
    if (!Number.isFinite(value)) return '—';
    const amount = Math.abs(value) >= 1000 ? value.toFixed(0) : value.toFixed(2);
    if (unit === 'USD') return '$' + amount;
    if (unit === 'CNY') return '¥' + amount;
    if (/^[A-Z]{3}$/.test(unit)) return unit + ' ' + amount;
    return unit ? amount + ' ' + unit : amount;
  }
  // 金额（panel.js 口径）：只有 USD / CNY / 三位大写币种带前缀或前缀码，其它单位（如「积分」）只显示数字。
  function fmtMoneyCompact(value, unit) {
    if (!Number.isFinite(value)) return '—';
    const amount = Math.abs(value) >= 1000 ? value.toFixed(0) : value.toFixed(2);
    if (unit === 'USD') return '$' + amount;
    if (unit === 'CNY') return '¥' + amount;
    if (/^[A-Z]{3}$/.test(unit)) return unit + ' ' + amount;
    return amount;
  }
  // 金额（agentmap.js 口径）：缺失显示「余额未知」，有值时按原值直接拼币种（不补小数位）。
  function fmtMoneyRaw(value, currency) {
    return value === null || value === undefined ? '余额未知' : value + (currency ? ' ' + currency : '');
  }

  // 剩余时间（panel.js 口径）：不到1分钟 / N分钟 / N小时M分 / N天M小时。
  function fmtLeft(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return '';
    if (sec < 60) return '不到1分钟';
    const minutes = Math.floor(sec / 60);
    const hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
    if (days) return days + '天' + (hours % 24 ? (hours % 24) + '小时' : '');
    if (hours) return hours + '小时' + (minutes % 60 ? (minutes % 60) + '分' : '');
    return minutes + '分钟';
  }
  // 剩余时间（pet.js 气泡口径）：紧凑格式 d天h / h m / m，例如 1天0h、1h30m、45m。
  function fmtLeftCompact(sec) {
    if (!Number.isFinite(sec)) return '';
    const s = Math.max(0, sec);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    return d ? `${d}天${h}h` : h ? `${h}h${m}m` : `${m}m`;
  }

  const format = { esc, fmtMoney, fmtMoneyCompact, fmtMoneyRaw, fmtLeft, fmtLeftCompact };
  if (typeof module === 'object' && module.exports) module.exports = format;
  else root.PetFormat = format;
})(typeof globalThis === 'object' ? globalThis : this);
