'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const cursor = require('../src/main/cursor-model');
const zcode = require('../src/main/host-model');
const transcripts = require('../src/main/harness-model');
const agents = require('../src/main/agent-model');
const { useHarnessPortrait } = require('../src/shared/portrait-gate');

function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spectretta-portrait-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeTranscript(dir, name, rows, at) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  fs.utimesSync(file, at / 1000, at / 1000);
}

test('Cursor reads each active top-level composer and ignores selectedModels when the route is Auto', t => {
  const dbPath = path.join(temp(t), 'cursor.sqlite');
  const db = new DatabaseSync(dbPath);
  const now = Date.now();
  try {
    db.exec(`
      create table composerHeaders(composerId text, lastUpdatedAt real, isArchived int, isSubagent int);
      create table cursorDiskKV(key text primary key, value text);
    `);
    const header = db.prepare('insert into composerHeaders values(?,?,?,?)');
    const data = db.prepare('insert into cursorDiskKV values(?,?)');
    for (const [id, model, status, age, archived, child] of [
      ['1', 'claude', 'generating', 100, 0, 0],
      ['2', 'gpt', 'generating', 200, 0, 0],
      ['3', 'gemini', 'running', 300, 0, 0],
      ['4', 'auto', 'generating', 400, 0, 0],
      ['5', 'grok', 'completed', 500, 0, 0],
      ['6', 'grok', 'generating', 600, 0, 1],
      ['7', 'grok', 'generating', 700, 1, 0],
      ['8', 'grok', 'generating', 360000, 0, 0],
    ]) {
      header.run(id, now - age, archived, child);
      data.run('composerData:' + id, JSON.stringify({
        status, lastUpdatedAt: now - age,
        modelConfig: { modelName: model, selectedModels: [{ modelId: 'grok' }] },
      }));
    }
    assert.deepEqual(cursor.runningModels({ dbPath, now }), ['claude', 'gpt', 'gemini']);
    assert.ok(useHarnessPortrait(cursor.runningModels({ dbPath, now })));
  } finally { db.close(); }
});

test('ZCode reads model IDs for each executing session and excludes closed, duplicated owners and supports multiple providers', t => {
  const home = temp(t);
  const dir = path.join(home, '.zcode', 'cli', 'db');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'db.sqlite'));
  const now = Date.now();
  try {
    db.exec(`
      create table session(id text primary key, directory text, time_updated int, time_deleted int, time_archived int);
      create table session_runtime_presence(session_id text, process_id int);
      create table message(id text primary key, session_id text, time_created int, data text);
      create index message_session_time_created_id_idx on message(session_id,time_created,id);
      create table part(id text primary key, message_id text, sequence int, time_created int, time_updated int, data text);
      create index part_message_sequence_idx on part(message_id,sequence,time_created,id);
    `);
    for (const [i, modelId] of ['kimi', 'glm', 'deepseek', 'qwen'].entries()) {
      const id = 's' + i;
      const at = now - (i + 1) * 1000;
      db.prepare('insert into session values(?,?,?,null,null)').run(id, home, at);
      db.prepare('insert into session_runtime_presence values(?,?),(?,?)').run(id, process.pid, id, process.pid);
      db.prepare('insert into message values(?,?,?,?)').run(id, id, at, JSON.stringify({
        role: 'assistant', modelId, providerId: 'provider-' + i, time: { created: at }, finish: i === 3 ? 'stop' : undefined,
      }));
      db.prepare('insert into part values(?,?,1,?,?,?)').run(id, id, at, at, '{"type":"step-start"}');
    }
    assert.deepEqual(zcode.runningModels({ home, now }), ['kimi', 'glm', 'deepseek']);
    assert.deepEqual(zcode.runningHosts({ home, now }), ['zcode']);
  } finally { db.close(); }
});

test('DSH and Claude parse only an unfinished turn per transcript', t => {
  const home = temp(t);
  const now = Date.now();
  const dsh = path.join(home, '.dsh', 'sessions', 'project');
  const claude = path.join(home, '.claude', 'projects', 'project');
  const dshTurn = model => [{ type: 'turn/start' }, { type: 'request/context', data: { model } }];
  const claudeTurn = model => [{ type: 'api-request', params: { model } }];
  for (const [i, name] of ['a', 'b', 'c', 'closed', 'stale'].entries()) {
    const age = name === 'stale' ? 360000 : (i + 1) * 1000;
    writeTranscript(dsh, 'session-' + i + '.jsonl', [
      ...dshTurn(name),
      ...(name === 'closed' ? [{ type: 'turn/end' }] : []),
    ], now - age);
    writeTranscript(claude, 'session-' + i + '.jsonl', [
      ...claudeTurn(name),
      { type: 'assistant', message: { model: name, stop_reason: name === 'closed' ? 'end_turn' : 'tool_use' } },
    ], now - age);
  }
  assert.deepEqual(transcripts.runningModels({ harness: 'dsh', home, now }), ['a', 'b', 'c']);
  assert.deepEqual(transcripts.runningModels({ harness: 'claude', home, now }), ['a', 'b', 'c']);
});

test('Codex uses the model of the current unfinished turn and never inherits the previous turn model', t => {
  const home = temp(t);
  const now = Date.now();
  const date = new Date(now);
  const folders = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0'));
  const dir = path.join(home, '.codex', 'sessions', ...folders);
  const event = type => ({ type: 'event_msg', payload: { type }, timestamp: new Date(now - 1000).toISOString() });
  const context = model => ({ type: 'turn_context', payload: { cwd: home, model } });
  for (const [i, model] of ['a', 'b', 'c', 'closed', 'previous'].entries()) {
    writeTranscript(dir, 'rollout-' + i + '.jsonl', [
      event('task_started'), context(model),
      ...(i >= 3 ? [event('task_complete')] : []),
      ...(i === 4 ? [event('task_started')] : []),
    ], now - (i + 1) * 1000);
  }
  assert.deepEqual(transcripts.runningModels({ harness: 'codex', home, now }), ['a', 'b', 'c']);
});

test('MiniMax Code reads running visible sessions and ignores idle and child sessions', t => {
  const dbPath = path.join(temp(t), 'minimax.sqlite');
  const db = new DatabaseSync(dbPath);
  const now = Date.now();
  try {
    db.exec('create table local_runtime_sessions(status text, updated_at_ms int, extra_data_json text, archived int, visibility text, parent_session_id text)');
    for (const [i, model] of ['a', 'b', 'c', 'idle', 'child'].entries()) {
      db.prepare('insert into local_runtime_sessions values(?,?,?,0,?,?)').run(
        model === 'idle' ? 'idle' : 'running', now - i * 1000,
        JSON.stringify({ effectiveModel: model }), 'visible', model === 'child' ? 'parent' : null,
      );
    }
    assert.deepEqual(agents.runningModels('minimax-code', { dbPath }, now), ['a', 'b', 'c']);
  } finally { db.close(); }
});
