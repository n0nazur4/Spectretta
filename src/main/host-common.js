'use strict';
// 宿主读取器（Cursor / ZCode / Harness / 各 agent / 会话扫描）共用的纯工具：
// 文本收敛、对象判定、有界文件切片与 Qoder 真人消息判定。

const fs = require('node:fs');

/** 单行化并按字符（码点）截断，超长补省略号。 */
function oneLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

/** 只接受普通对象；数组和 null 都算没有。 */
function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** 读文件的有界切片；负起点按 0 处理，失败返回空串。 */
function readSlice(file, start, length) {
  if (length <= 0) return '';
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, Math.max(0, start));
    return buffer.toString('utf8', 0, read);
  } catch (_) {
    return '';
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* 只读句柄 */ } }
  }
}

// Qoder：~/.qoder-cn/projects/<路径编码>/<uuid>.jsonl，Claude Code 同构。
// Qoder 会把工具结果也写成 type:'user'（带 toolUseResult / content[].type='tool_result'），
// 那不是人打的字；只认真正的用户消息（文本），assistant 与文件 mtime 同样不算。
function qoderHumanUser(o) {
  if (!o || o.type !== 'user' || o.isSidechain || Object.prototype.hasOwnProperty.call(o, 'toolUseResult')) return false;
  const c = o.message && o.message.content;
  if (c === undefined || c === null) return true;
  if (typeof c === 'string') return !!c.trim();
  if (!Array.isArray(c) || !c.length) return true;
  return c.some((x) => x && /^(text|input_text)$/.test(String(x.type || '')) && String(x.text || '').trim());
}

// 只读打开 sqlite：打不开会抛错，由调用方或 withReadonlyDb 处理。
function openReadonlyDb(dbPath) {
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(dbPath, { readOnly: true });
}

// 宿主的「运行中模型」查询共用的 SQLite 外壳：缺库、打开失败、busy 或查询抛错时返回
// fallback；busy_timeout 避免主进程读库时长时间阻塞。begin=true 时在只读事务里执行。
function withReadonlyDb(dbPath, fn, { begin = false, timeoutMs = 25, fallback = null } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return fallback;
  let db;
  try {
    db = openReadonlyDb(dbPath);
    db.exec(`pragma busy_timeout=${Number(timeoutMs) || 0}${begin ? '; begin' : ''}`);
    return fn(db);
  } catch (_) {
    return fallback;
  } finally {
    if (db) { try { db.close(); } catch (_) { /* 只读句柄 */ } }
  }
}

// 三处 applyHostFields / applyHosts 共用的宿主身份字段：保留 Harness 身份与默认模型。
function harnessBase(host) {
  return {
    ...host,
    harness: host.host,
    harnessLabel: host.harnessLabel || host.label || host.host,
    harnessModel: host.harnessModel || host.model || '',
  };
}

// 本机实际观察到的模型字段；没有证据时 label 显式写「未知」。
function observedFields({ model = '', label = '未知', source = '', character = '', at = '' } = {}) {
  return {
    observedModel: model,
    observedModelLabel: label,
    observedModelSource: source,
    observedCharacter: character,
    observedAt: at,
  };
}

module.exports = { oneLine, asObject, readSlice, qoderHumanUser, openReadonlyDb, withReadonlyDb, harnessBase, observedFields };
