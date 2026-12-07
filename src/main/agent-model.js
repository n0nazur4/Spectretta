'use strict';
// 多模型 agent 工具的「当前模型」读取，供桌宠角色跟随（与 cursor-model 同一套映射规则）。
// WorkBuddy：每条会话在 ~/.workbuddy/workbuddy.db 的 sessions 表里记 model，取最近活跃未删除的一条。
// 元宝（WebView2 的 localStorage leveldb）与 Trae（AI 会话库 ModularData/ai-agent/database.db 加密，
// state.vscdb 的 model_list_map 只有模型目录、无选中标记）都无法可靠读到当前模型——不编造，回落 look。
const fs = require('fs');
const path = require('path');
const { characterForModel, prettyModel } = require('./cursor-model');

const WORKBUDDY_DB = path.join(process.env.USERPROFILE || '', '.workbuddy', 'workbuddy.db');
const MINIMAX_DB = path.join(process.env.USERPROFILE || '', '.minimax', 'v2', 'sqlite', 'runtime-state.sqlite');
const QODER_ROOT = path.join(process.env.USERPROFILE || '', '.qoder-cn', 'projects');
const CACHE_MS = 4000;
// WorkBuddy 自家档位名（算力档，不是厂商模型）：别拿去映射，原样显示
const TIER_RE = /^(?:fast|smart|auto|default)[-_ ]?model$/i;

function readWorkbuddy(dbPath = WORKBUDDY_DB) {
  const fail = (error) => ({ ok: false, model: '', label: '', character: null, auto: true, at: 0, error });
  if (!dbPath || !fs.existsSync(dbPath)) return fail('没找到 WorkBuddy 本地数据');
  let q = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    q = new DatabaseSync(dbPath, { readOnly: true });
    const row = q.prepare("select model, updated_at from sessions where deleted_at is null and model is not null and model <> '' order by updated_at desc limit 1").get();
    if (!row) return { ok: true, model: '', label: '', character: null, auto: true, at: 0, error: null };
    const model = String(row.model).trim();
    const tier = TIER_RE.test(model);
    return {
      ok: true,
      model,
      label: tier ? model : prettyModel(model),
      character: tier ? null : characterForModel(model, ''),
      auto: tier,
      at: Number(row.updated_at || 0) / 1000,
      error: null,
    };
  } catch (e) {
    return fail(e.message);
  } finally { if (q) { try { q.close(); } catch (_) { /* */ } } }
}

// MiniMax Code：最近一条未归档且非 hidden 的会话，其 extra_data_json.effectiveModel 形如 minimax/MiniMax-M4。
// 与 WorkBuddy 同一套映射：characterForModel 映射角色、prettyModel 出 label；读不到返回 ok:false，不编造模型。
function readMinimax(dbPath = MINIMAX_DB) {
  const fail = (error) => ({ ok: false, model: '', label: '', character: null, auto: false, at: 0, error });
  if (!dbPath || !fs.existsSync(dbPath)) return fail('没找到 MiniMax Code 本地数据');
  let q = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    q = new DatabaseSync(dbPath, { readOnly: true });
    const row = q.prepare("select extra_data_json, updated_at_ms from local_runtime_sessions where coalesce(archived, 0) = 0 and coalesce(visibility, 'visible') <> 'hidden' and extra_data_json is not null order by updated_at_ms desc limit 1").get();
    if (!row) return { ok: true, model: '', label: '', character: null, auto: false, at: 0, error: null };
    let edj = null;
    try { edj = JSON.parse(String(row.extra_data_json)); } catch (_) { return fail('extra_data_json 不是 JSON'); }
    const model = String((edj && edj.effectiveModel) || '').trim();
    if (!model) return { ok: true, model: '', label: '', character: null, auto: false, at: 0, error: null };
    // effectiveModel 形如 minimax/MiniMax-M4：厂商前缀不进显示名，正文仍按完整 id 映射角色。
    const modelId = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model;
    return {
      ok: true,
      model,
      label: prettyModel(modelId),
      character: characterForModel(model, ''),
      auto: false,
      at: Number(row.updated_at_ms || 0),
      error: null,
    };
  } catch (e) {
    return fail(e.message);
  } finally { if (q) { try { q.close(); } catch (_) { /* */ } } }
}

// Qoder：~/.qoder-cn/projects/<路径编码>/<uuid>.jsonl，Claude Code 同构。
// 本机 message.model 常是 "gfmodel"/runtime-config 的 "auto"，都不是真实模型名：这些值返回
// ok:false，让调用方回落 look（qwen），不要编造模型。只有能映射到角色的真实模型名才 ok:true。
function qoderHumanUser(o) {
  if (!o || o.type !== 'user' || o.isSidechain || Object.prototype.hasOwnProperty.call(o, 'toolUseResult')) return false;
  const c = o.message && o.message.content;
  if (c === undefined || c === null) return true;
  if (typeof c === 'string') return !!c.trim();
  if (!Array.isArray(c) || !c.length) return true;
  return c.some((x) => x && /^(text|input_text)$/.test(String(x.type || '')) && String(x.text || '').trim());
}
function qoderFiles(root) {
  const out = [];
  try {
    for (const p of fs.readdirSync(root, { withFileTypes: true })) {
      if (!p.isDirectory()) continue;
      const dir = path.join(root, p.name);
      let files = [];
      try { files = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const file = path.join(dir, f.name);
        try { out.push({ file, at: fs.statSync(file).mtimeMs }); } catch (_) { /* 正在被删 */ }
      }
    }
  } catch (_) { /* 目录缺失：上层按读不到处理 */ }
  return out.sort((a, b) => b.at - a.at);
}
// 按「最近一次真人输入」挑会话；同一文件里 assistant/tool_result 再多也不能盖过人的时间。
function qoderLastUser(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return 0; }
  let best = 0;
  for (const line of text.split(/\r?\n/)) {
    let o; try { o = JSON.parse(line); } catch (_) { continue; }
    if (!qoderHumanUser(o)) continue;
    const t = Date.parse(o.timestamp || '');
    if (t > best) best = t;
  }
  return best;
}
function readQoder(root = QODER_ROOT) {
  const fail = (error) => ({ ok: false, model: '', label: '', character: null, auto: false, at: 0, error });
  if (!root || !fs.existsSync(root)) return fail('没找到 Qoder 本地数据');
  const files = qoderFiles(root);
  if (!files.length) return fail('Qoder 还没有会话记录');
  let file = files[0].file, at = 0;
  // 文件 mtime 会被 assistant/工具输出刷新；只在最近几个候选里按真人输入时间挑。
  for (const f of files.slice(0, 8)) {
    const t = qoderLastUser(f.file);
    if (t > at) { at = t; file = f.file; }
  }
  let model = '';
  try {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      let o; try { o = JSON.parse(lines[i]); } catch (_) { continue; }
      if (!o || o.type !== 'assistant') continue;
      const m = String((o.message && o.message.model) || '').trim();
      if (m) { model = m; if (!at) at = Date.parse(o.timestamp || '') || 0; break; }
    }
  } catch (e) { return fail(e.message); }
  if (!model) return fail('Qoder 会话里没有模型字段');
  if (/^(gfmodel|auto|default)$/i.test(model)) return fail(`Qoder 的模型字段是 ${model}，不是真实模型名`);
  const character = characterForModel(model, '');
  if (!character) return fail(`Qoder 的模型 ${model} 没有可映射的角色`);
  return { ok: true, model, label: prettyModel(model), character, auto: false, at, error: null };
}

const READERS = { workbuddy: readWorkbuddy, 'minimax-code': readMinimax, qoder: readQoder };
const cache = new Map();
const lastGood = new Map();
function readModelFile(file, field) {
  try {
    if (fs.statSync(file).size > 1024 * 1024) throw new Error('模型状态文件超过 1 MB');
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const value = field ? String(field).split('.').reduce((v,k)=>v?.[k],JSON.parse(text)) : text.trim();
    if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error('模型字段必须是长度不超过 256 的非空字符串');
    const model=value.trim(), auto=TIER_RE.test(model)||/^(auto|default)$/i.test(model);
    return {ok:true,model,label:auto?model:prettyModel(model),character:auto?null:characterForModel(model,''),auto,at:fs.statSync(file).mtimeMs};
  } catch(e) { return {ok:false,model:'',label:'',character:null,auto:true,error:e.message}; }
}
function info(agentId, { dbPath, sessionDb, modelFile, modelPath, dir } = {}) {
  const reader = modelFile ? () => readModelFile(modelFile, modelPath) : READERS[agentId];
  if (!reader) return null;
  // Qoder 的会话根就是 agent.dir；其它工具仍按 dbPath/sessionDb 取。
  const db = dbPath || sessionDb || (agentId === 'qoder' ? dir : '');
  const cacheKey = JSON.stringify([agentId, db || '', modelFile || '', modelPath || '']);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.info;
  const next = reader(db);
  // 读失败（工具正写库/锁住）沿用上一次成功结果，避免角色闪动；读到档位名是真实状态，不沿用
  if (next.ok) lastGood.set(cacheKey, next);
  else if (lastGood.has(cacheKey) && !modelFile) { const prev = lastGood.get(cacheKey); cache.set(cacheKey, { at: Date.now(), info: prev }); return prev; }
  cache.set(cacheKey, { at: Date.now(), info: next });
  return next;
}
function resetCache() { cache.clear(); lastGood.clear(); }

module.exports = { info, resetCache, readWorkbuddy, readMinimax, readQoder, readModelFile, WORKBUDDY_DB, MINIMAX_DB, QODER_ROOT };
