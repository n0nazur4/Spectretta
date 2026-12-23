'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const DAY = 86_400_000;
const MAX_BYTES = 192 * 1024;
const MAX_LINE = 4096;
const APP_TYPES = ['agy', 'codex', 'claude', 'gemini', 'zcode'];
const KINDS = Object.freeze({
  eof: ['连接意外结束', '查看同一时段的线路延迟和服务端重试结果。'],
  tls: ['TLS 握手或证书错误', '核对系统时间、证书和代理的 HTTPS 连接。'],
  refused: ['连接被拒绝', '核对系统代理地址和代理客户端运行状态。'],
  region: ['服务报告地区限制', '查看服务的地区可用性与实际出口。'],
  forbidden: ['访问被拒绝（403）', '核对服务权限与官方账号状态。'],
  rate: ['请求受限（429）', '按服务给出的时间稍后重试，检查配额。'],
  timeout: ['请求超时', '对照连接耗时与服务端响应时间。'],
  upstream: ['上游服务异常', '检查服务状态，稍后重试。'],
  connection: ['连接失败', '核对网络连接和系统代理。'],
});

function classify(message) {
  if (/\b403\b|permission_denied/i.test(message)) {
    return /LOCATION_NOT_ELIGIBLE|location.{0,25}(?:not eligible|unsupported|not supported)|(?:region|country).{0,35}(?:not supported|unsupported|restricted)|unsupported.{0,20}(?:country|region)/i.test(message) ? 'region' : 'forbidden';
  }
  if (/\b429\b|resource_exhausted|rate.?limit/i.test(message)) return 'rate';
  if (/unexpected EOF|(?:err=|:\s*|\bstream\s+)EOF\b|ECONNRESET|connection reset|socket hang up/i.test(message)) return 'eof';
  if (/ECONNREFUSED|connection refused|actively refused/i.test(message)) return 'refused';
  if (/x509|certificate|ERR_TLS|EPROTO|\bTLS\b|SSL routines/i.test(message)) return 'tls';
  if (/ETIMEDOUT|timed? ?out|timeout|deadline[_ ]exceeded|context deadline/i.test(message)) return 'timeout';
  if (/\b5\d\d\b|bad gateway|service unavailable|code\s*=\s*Unavailable/i.test(message)) return 'upstream';
  return null;
}

// glog uses local MMDD without a year. Resolve December rotations in January
// against the file's own modification time instead of assigning today's year.
function glogTime(match, reference) {
  const year = new Date(reference).getFullYear();
  const parts = [+match[2] - 1, +match[3], +match[4], +match[5], +match[6], +match[7].slice(0, 3)];
  const date = new Date(year, ...parts);
  if (+date > reference + DAY) date.setFullYear(year - 1);
  return +date;
}

function parseAgy(line, reference) {
  if (line.length > MAX_LINE) return null;
  const loop = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}) Read loop \(req (\d+)\): err=(.{1,320})$/.exec(line);
  if (loop) {
    const at = +new Date(+loop[1], +loop[2] - 1, +loop[3], +loop[4], +loop[5], +loop[6]);
    return { at, kind: classify(loop[8]), layer: 'loop' };
  }
  const glog = /^(?:ERROR: logging before google\.Init: )?([IWEF])(\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3,6})\s+\d+\s+([\w.-]+\.go):\d+\] (.{1,3000})$/.exec(line);
  if (!glog) return null;
  const [, , , , , , , , source, message] = glog;
  // Tool output, prompts and pasted JSON often contain the same words. Accept
  // only known structured transport diagnostics with an anchored message.
  const attempt = source === 'machine_generate.go' && /^Run: attempt \d+ failed\b/.test(message);
  const config = source === 'aicode_fallback.go' && /^AICode request for \w+ failed\b/.test(message);
  if (source === 'aicode.go' && /^Failed to make AI Code \w+ request \([^)]{1,500}\): \{$/.test(message)) {
    return { at: glogTime(glog, reference), layer: 'request', response: true };
  }
  const reported = source === 'errorreport.go' && /^(?:PERMISSION_DENIED\b|RESOURCE_EXHAUSTED\b|UNAVAILABLE\b|DEADLINE_EXCEEDED\b|WaitForReady failed:)/.test(message);
  if (!(attempt || config || reported)) return null;
  return { at: glogTime(glog, reference), kind: classify(message), layer: attempt ? 'attempt' : 'request' };
}

function fingerprint(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

function createLogReader(dir) {
  const cursors = new Map();
  return async function readLogs(now) {
    const names = ['language_server.log', 'language_server.log.1', 'language_server.log.old'];
    const events = [];
    for (const name of names) {
      let handle;
      try {
        handle = await fs.promises.open(path.join(dir, name), 'r');
        const stat = await handle.stat({ bigint: true });
        const mtime = Number(stat.mtimeMs);
        if (mtime < now - DAY || !stat.isFile()) continue;
        const size = Number(stat.size);
        const identity = [stat.dev, stat.ino, stat.birthtimeMs].join('/');
        const previous = cursors.get(name);
        // Detect truncate-and-regrow even if file ID and final size survive.
        let resumes = previous && previous.identity === identity && previous.end <= size;
        if (resumes && previous.tail.length) {
          const check = Buffer.alloc(previous.tail.length);
          await handle.read(check, 0, check.length, previous.end - check.length);
          resumes = check.equals(previous.tail);
        }
        const start = Math.max(resumes ? previous.end : 0, size - MAX_BYTES);
        if (resumes && start === size) continue;
        const buffer = Buffer.alloc(size - start);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
        const bytes = buffer.subarray(0, bytesRead);
        const end = start + bytesRead;
        let data = resumes && start === previous.end ? Buffer.concat([previous.partial, bytes]) : bytes;
        if (start > 0 && !(resumes && start === previous.end)) {
          const newline = data.indexOf(10);
          data = newline < 0 ? Buffer.alloc(0) : data.subarray(newline + 1);
        }
        const lastNewline = data.lastIndexOf(10);
        const partial = data.subarray(lastNewline + 1);
        const cursor = { identity, end, tail: Buffer.from(bytes.subarray(-64)), partial: partial.length <= MAX_LINE ? Buffer.from(partial) : Buffer.from('!'),
          response: resumes && start === previous.end ? previous.response : null };
        cursors.set(name, cursor);
        if (lastNewline < 0) continue;
        for (const line of data.subarray(0, lastNewline).toString('utf8').split(/\r?\n/)) {
          // Only consume JSON immediately following a genuine AI Code error
          // header. Arbitrary JSON output and quoted conversations are ignored.
          if (cursor.response) {
            const pending = cursor.response;
            if (/^\s*[\s"{}\[\],\d-]/.test(line) && pending.json.length + line.length < MAX_LINE) {
              pending.json += '\n' + line;
              if (/^\}\s*$/.test(line)) {
                try {
                  const error = JSON.parse(pending.json).error;
                  const reason = Array.isArray(error?.details) && error.details.some(d => d?.reason === 'LOCATION_NOT_ELIGIBLE');
                  const kind = classify(String(error?.code) + ' ' + (reason ? 'LOCATION_NOT_ELIGIBLE' : '') + ' ' + String(error?.message || '').slice(0, 320));
                  if (kind) events.push({ at: pending.at, kind, layer: 'request', appType: 'agy', id: pending.id });
                } catch { /* Incomplete/malformed provider response. */ }
                cursor.response = null;
              }
              continue;
            }
            cursor.response = null;
          }
          const event = parseAgy(line.trimEnd(), mtime);
          if (event?.response) cursor.response = { at: event.at, id: fingerprint(line.trimEnd()), json: '{' };
          if (event?.kind && event.at >= now - DAY && event.at <= now + 60_000) {
            events.push({ ...event, appType: 'agy', id: fingerprint(line.trimEnd()) });
          }
        }
      } catch { /* Missing or rotating log. */ }
      finally { if (handle) await handle.close().catch(() => {}); }
    }
    return events;
  };
}

// Project only numeric status and a stable row identifier. No error text,
// prompts, request headers or provider credentials enter the diagnostic.
function readSwitchErrors(home, now) {
  const filename = path.join(home, '.cc-switch', 'cc-switch.db');
  if (!fs.existsSync(filename)) return { errors: [], successes: [] };
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(filename, { readOnly: true });
    const rows = db.prepare("SELECT rowid AS id, app_type, created_at, status_code FROM proxy_request_logs WHERE created_at BETWEEN ? AND ? AND (status_code >= 400 OR status_code = 0) AND app_type IN ('agy','antigravity','codex','claude','gemini','zcode') ORDER BY created_at DESC LIMIT 128").all(Math.floor((now - DAY) / 1000), Math.ceil(now / 1000));
    let successes = [];
    try {
      successes = db.prepare("SELECT app_type, MAX(created_at) AS at FROM proxy_request_logs WHERE created_at BETWEEN ? AND ? AND status_code BETWEEN 200 AND 299 AND output_tokens > 0 AND app_type IN ('agy','antigravity','codex','claude','gemini','zcode') GROUP BY app_type").all(Math.floor((now - DAY) / 1000), Math.ceil(now / 1000));
    } catch { /* Older schemas can still report HTTP failures. */ }
    const errors = rows.map(row => ({
      appType: row.app_type === 'antigravity' ? 'agy' : row.app_type,
      kind: row.status_code === 0 ? 'connection' : classify(String(row.status_code)),
      at: row.created_at * 1000, layer: 'request',
      id: fingerprint([row.id, row.created_at, row.app_type, row.status_code].join('/')),
    })).filter(event => event.kind);
    return { errors, successes: successes.map(row => ({ appType: row.app_type === 'antigravity' ? 'agy' : row.app_type, at: row.at * 1000 })) };
  } catch { return { errors: [], successes: [] }; }
  finally { db?.close(); }
}

// Go emits both a Read loop transport failure and an attempt failure for the
// same request. Pair one-to-one within the same second without merging retries.
function groupEvents(records) {
  const paired = new Map();
  const groups = new Map();
  for (const event of records) {
    const key = [event.appType, event.kind, Math.floor(event.at / 60_000)].join('/');
    let group = groups.get(key);
    if (!group) {
      const [label, advice] = KINDS[event.kind];
      group = { at: event.at, firstAt: event.at, appType: event.appType, kind: event.kind, label, advice, count: 0 };
      groups.set(key, group);
    }
    group.at = Math.max(group.at, event.at);
    group.firstAt = Math.min(group.firstAt, event.at);
    if (event.layer === 'request') { group.count++; continue; }
    const pairKey = key + '/' + Math.floor(event.at / 1000);
    const pair = paired.get(pairKey) || { loop: 0, attempt: 0 };
    if (++pair[event.layer] > pair[event.layer === 'loop' ? 'attempt' : 'loop']) group.count++;
    paired.set(pairKey, pair);
  }
  return [...groups.values()].sort((a, b) => b.at - a.at).slice(0, 96);
}

module.exports = { APP_TYPES, DAY, KINDS, classify, createLogReader, groupEvents, readSwitchErrors };
