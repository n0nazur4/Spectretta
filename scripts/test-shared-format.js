'use strict';
/*
 * T-335 共享格式化（src/shared/format.js）：
 * 断言 esc / fmtMoney / fmtLeft 等函数在典型与边界输入上的输出，与改动前各渲染层本地实现逐字一致。
 *
 * 覆盖的原实现：
 *   - esc：petmenu.js / panel.js / settings.js / transfer.js（同一规则）
 *   - fmtMoney：pet.js 口径（未知非空单位保留后缀）与 panel.js 口径（未知单位丢弃）
 *   - fmtLeft：pet.js 气泡紧凑口径与 panel.js 中文口径
 *   - money：agentmap.js 口径（缺失「余额未知」+ 原值拼币种）
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const format = require('../src/shared/format');

/* ---------- 改动前的实现，作为逐字比对基准 ---------- */
const oldEscPetmenu = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const oldEscPanel = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function oldFmtMoneyPet(value, unit) {
  if (!Number.isFinite(value)) return '—';
  const amount = Math.abs(value) >= 1000 ? value.toFixed(0) : value.toFixed(2);
  if (unit === 'USD') return '$' + amount;
  if (unit === 'CNY') return '¥' + amount;
  if (/^[A-Z]{3}$/.test(unit)) return unit + ' ' + amount;
  return unit ? amount + ' ' + unit : amount;
}
const oldFmtMoneyPanel = (v, cur) => (v === null || v === undefined || !Number.isFinite(v)) ? '—' : (cur === 'USD' ? '$' : cur === 'CNY' ? '¥' : (/^[A-Z]{3}$/.test(cur) ? cur + ' ' : '')) + (Math.abs(v) >= 1000 ? v.toFixed(0) : v.toFixed(2));

const oldFmtLeftPet = (sec) => {
  if (!Number.isFinite(sec)) return '';
  const s = Math.max(0, sec);
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}天${h}h` : h ? `${h}h${m}m` : `${m}m`;
};
function oldFmtLeftPanel(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  if (sec < 60) return '不到1分钟';
  const minutes = Math.floor(sec / 60);
  const hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
  if (days) return days + '天' + (hours % 24 ? (hours % 24) + '小时' : '');
  if (hours) return hours + '小时' + (minutes % 60 ? (minutes % 60) + '分' : '');
  return minutes + '分钟';
}
const oldMoneyAgentmap = (value, currency) => (value === null || value === undefined ? '余额未知' : value + (currency ? ' ' + currency : ''));

const ESC_CASES = [null, undefined, '', '没有特殊字符', '<a href="x">&</a>', '&', '<', '>', '"', "'", 0, 123, false, { toString: () => '&' }];
const MONEY_CASES = [
  [12.5, 'USD'], [12.5, 'CNY'], [-12.345, 'CNY'], [5, 'EUR'], [999.99, 'USD'], [1000, 'USD'], [1234.56, 'CNY'],
  [0, 'USD'], [5, '积分'], [5, 'usd'], [5, null], [5, undefined], [5, ''],
  [null, 'USD'], [undefined, 'USD'], [NaN, 'USD'], [Infinity, 'USD'], [-Infinity, 'CNY'],
];
const LEFT_CASES = [-1, 0, 1, 30, 59, 60, 61, 90, 3599, 3600, 3601, 3660, 7200, 86399, 86400, 86401, 90000, 172800, 90061000, NaN, Infinity, -Infinity, null, undefined, '60'];
const RAW_MONEY_CASES = [[null, 'USD'], [undefined, 'CNY'], [12.5, 'USD'], [0, null], [3, ''], [100, 'CNY'], ['5.5', 'USD'], [0, 'USD']];

test('esc matches the previous petmenu / panel / settings / transfer implementation', () => {
  for (const input of ESC_CASES) {
    assert.equal(format.esc(input), oldEscPetmenu(input), 'esc (petmenu 口径) input=' + JSON.stringify(input));
    assert.equal(format.esc(input), oldEscPanel(input), 'esc (panel 口径) input=' + JSON.stringify(input));
  }
});

test('fmtMoney matches pet.js semantics for every case', () => {
  for (const [value, unit] of MONEY_CASES) {
    assert.equal(format.fmtMoney(value, unit), oldFmtMoneyPet(value, unit), `fmtMoney(${String(value)}, ${JSON.stringify(unit)})`);
  }
});

test('fmtMoneyCompact matches panel.js semantics for every case', () => {
  for (const [value, unit] of MONEY_CASES) {
    assert.equal(format.fmtMoneyCompact(value, unit), oldFmtMoneyPanel(value, unit), `fmtMoneyCompact(${String(value)}, ${JSON.stringify(unit)})`);
  }
});

test('fmtLeftCompact matches pet.js bubble semantics for every case', () => {
  for (const sec of LEFT_CASES) {
    assert.equal(format.fmtLeftCompact(sec), oldFmtLeftPet(sec), 'fmtLeftCompact(' + String(sec) + ')');
  }
});

test('fmtLeft matches panel.js semantics for every case', () => {
  for (const sec of LEFT_CASES) {
    assert.equal(format.fmtLeft(sec), oldFmtLeftPanel(sec), 'fmtLeft(' + String(sec) + ')');
  }
});

test('fmtMoneyRaw matches agentmap.js semantics for every case', () => {
  for (const [value, currency] of RAW_MONEY_CASES) {
    assert.equal(format.fmtMoneyRaw(value, currency), oldMoneyAgentmap(value, currency), `fmtMoneyRaw(${String(value)}, ${JSON.stringify(currency)})`);
  }
});

test('format.js is also a browser global script exposing PetFormat', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'shared', 'format.js'), 'utf8');
  const sandbox = vm.createContext({});
  vm.runInContext(source, sandbox, { filename: 'format.js' });
  assert.equal(typeof sandbox.PetFormat, 'object');
  for (const name of ['esc', 'fmtMoney', 'fmtMoneyCompact', 'fmtMoneyRaw', 'fmtLeft', 'fmtLeftCompact']) {
    assert.equal(typeof sandbox.PetFormat[name], 'function', 'PetFormat.' + name);
  }
  assert.equal(sandbox.PetFormat.esc('<x>'), '&lt;x&gt;');
  assert.equal(sandbox.PetFormat.fmtMoney(12, 'CNY'), '¥12.00');
  assert.equal(sandbox.PetFormat.fmtMoneyCompact(12, '积分'), '12.00');
  assert.equal(sandbox.PetFormat.fmtLeft(90), '1分钟');
  assert.equal(sandbox.PetFormat.fmtLeftCompact(90), '1m');
  assert.equal(sandbox.PetFormat.fmtMoneyRaw(null, 'USD'), '余额未知');
});
