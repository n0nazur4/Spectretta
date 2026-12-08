'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  readFirstRecord,
  desktopSubagentMeta,
  sameOrInside,
  ticketItems,
  titleOf,
} = require('../src/main/codex-sessions');
const { buildRail } = require('../src/main/charrail');
const { openManagerSession } = require('../src/main/launcher');

function writeRollout(dayDir, name, meta, events) {
  const file = path.join(dayDir, name);
  const lines = [
    JSON.stringify({ type: 'session_meta', payload: meta }),
    ...events.map((event) => JSON.stringify(event)),
  ];
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

test('Codex Desktop 子 Agent meta：长 session_meta 可完整解析，父用户线程不收', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-sessions-'));
  const day = path.join(dir, 'sessions', '2026', '12', '08');
  fs.mkdirSync(day, { recursive: true });
  const bigNote = 'x'.repeat(40_000);
  const childMeta = {
    id: '01a2557b-1128-7171-8e70-22654a27f0f3',
    session_id: '01a253aa-777a-7333-a77b-493998ac88ec',
    parent_thread_id: '01a253aa-777a-7333-a77b-493998ac88ec',
    thread_source: 'subagent',
    originator: 'Codex Desktop',
    cwd: 'D:\\proj\\Spectretta',
    note: bigNote,
    source: {
      subagent: {
        thread_spawn: {
          parent_thread_id: '01a253aa-777a-7333-a77b-493998ac88ec',
          depth: 1,
          agent_path: '/root/spectretta_router',
          agent_nickname: 'Cicero',
        },
      },
    },
  };
  const childFile = writeRollout(day, 'rollout-child.jsonl', childMeta, []);
  const record = readFirstRecord(childFile);
  const meta = desktopSubagentMeta(record);
  assert.equal(meta.id, childMeta.id);
  assert.equal(meta.nickname, 'Cicero');
  assert.equal(meta.parentSession, childMeta.parent_thread_id);
  assert.equal(titleOf(meta), 'Cicero · spectretta_router');

  const parentFile = writeRollout(day, 'rollout-parent.jsonl', {
    id: '01a253aa-777a-7333-a77b-493998ac88ec',
    session_id: '01a253aa-777a-7333-a77b-493998ac88ec',
    source: 'vscode',
    thread_source: 'user',
    originator: 'Codex Desktop',
    cwd: 'D:\\proj\\Spectretta',
  }, []);
  assert.equal(desktopSubagentMeta(readFirstRecord(parentFile)), null);
});

function subagentMeta(id, cwd, nick, parent) {
  return {
    id,
    parent_thread_id: parent,
    thread_source: 'subagent',
    originator: 'Codex Desktop',
    cwd,
    source: { subagent: { thread_spawn: {
      parent_thread_id: parent,
      agent_path: `/root/${nick}`, agent_nickname: nick, depth: 1,
    } } },
  };
}

test('只收本项目仍在执行的子会话；外项目与已结束线程不进芯片', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
  const day = path.join(home, 'sessions', '2026', '12', '08');
  fs.mkdirSync(day, { recursive: true });
  const now = Date.now();
  const stamp = (ms) => new Date(now - ms).toISOString();
  const project = 'D:\\proj\\Spectretta';
  const other = 'E:\\other\\school';

  writeRollout(day, 'rollout-live.jsonl', subagentMeta(
    '01a2557b-1128-7171-8e70-22654a27f0f3', project, 'Cicero',
    '01a253aa-777a-7333-a77b-493998ac88ec',
  ), [
    { timestamp: stamp(2000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
    { timestamp: stamp(1000), type: 'event_msg', payload: { type: 'agent_message' } },
  ]);

  writeRollout(day, 'rollout-other.jsonl', subagentMeta(
    '01a25643-3029-7a53-ba87-fc8b85526369', other, 'Turing',
    '01a25629-3651-7692-ab98-308668f260b1',
  ), [
    { timestamp: stamp(2000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
    { timestamp: stamp(500), type: 'event_msg', payload: { type: 'agent_message' } },
  ]);

  writeRollout(day, 'rollout-done.jsonl', subagentMeta(
    '01a25642-ff2c-7e91-9d3b-dc2dbc506e53', project, 'Done',
    '01a25629-3651-7692-ab98-308668f260b1',
  ), [
    { timestamp: stamp(3000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't3' } },
    { timestamp: stamp(1000), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't3' } },
  ]);

  const items = ticketItems({ home, projectRoot: project, now });
  assert.equal(items.length, 1);
  assert.equal(items[0].sessionId, '01a2557b-1128-7171-8e70-22654a27f0f3');
  assert.equal(items[0].host, 'codex');
  assert.equal(items[0].lane, 'working');
  assert.equal(items[0].run.running, true);
  assert.match(items[0].title, /Cicero/);
  assert.equal(items[0].parentSession, '01a253aa-777a-7333-a77b-493998ac88ec');
  assert.equal(sameOrInside(project, path.join(project, 'flask')), true);
  assert.equal(sameOrInside(project, other), false);
});

test('T-253：旧 mtime + 新事件仍进芯片；已终止与历史静默不进', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-stale-mtime-'));
  const day = path.join(home, 'sessions', '2026', '12', '08');
  fs.mkdirSync(day, { recursive: true });
  const now = Date.now();
  const stamp = (ms) => new Date(now - ms).toISOString();
  const project = 'D:\\proj\\Spectretta';
  const staleAt = new Date(now - 40 * 60 * 1000);

  const live = writeRollout(day, 'rollout-stale-mtime-live.jsonl', subagentMeta(
    '01a2564f-68cb-7462-a8f8-09ae501c87ab', project, 'Boyle',
    '01a253aa-777a-7333-a77b-493998ac88ec',
  ), [
    { timestamp: stamp(35 * 60 * 1000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-live' } },
    { timestamp: stamp(2000), type: 'event_msg', payload: { type: 'token_count' } },
    { timestamp: stamp(1000), type: 'event_msg', payload: { type: 'agent_reasoning' } },
  ]);
  fs.utimesSync(live, staleAt, staleAt);
  assert.ok(fs.statSync(live).mtimeMs < now - 15 * 60 * 1000, '夹具 mtime 已陈旧');

  const done = writeRollout(day, 'rollout-stale-mtime-done.jsonl', subagentMeta(
    '01a25650-1111-7222-8333-444455556666', project, 'Done',
    '01a253aa-777a-7333-a77b-493998ac88ec',
  ), [
    { timestamp: stamp(4000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-done' } },
    { timestamp: stamp(1000), type: 'event_msg', payload: { type: 'token_count' } },
    { timestamp: stamp(500), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't-done' } },
  ]);
  fs.utimesSync(done, staleAt, staleAt);

  const silent = writeRollout(day, 'rollout-stale-mtime-silent.jsonl', subagentMeta(
    '01a25651-aaaa-7bbb-8ccc-ddddeeeeffff', project, 'Silent',
    '01a253aa-777a-7333-a77b-493998ac88ec',
  ), [
    { timestamp: stamp(50 * 60 * 1000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-old' } },
    { timestamp: stamp(49 * 60 * 1000), type: 'event_msg', payload: { type: 'token_count' } },
  ]);
  fs.utimesSync(silent, staleAt, staleAt);

  const items = ticketItems({ home, projectRoot: project, now });
  assert.equal(items.length, 1, '仅旧 mtime 但事件仍活跃的会话进芯片');
  assert.equal(items[0].sessionId, '01a2564f-68cb-7462-a8f8-09ae501c87ab');
  assert.equal(items[0].run.running, true);
  assert.ok(Date.parse(items[0].lastActivityAt) >= now - 15 * 60 * 1000);
});

test('值守条把 Codex 子会话收成芯片，其它宿主不受影响；点击载荷带 sessionId', () => {
  const sessionTickets = [{
    id: 'Cicero:01a2557b',
    source: 'codex',
    title: 'Cicero · spectretta_router',
    host: 'codex',
    hostLabel: 'Codex',
    character: 'codex',
    lane: 'working',
    sessionLabel: 'Cicero',
    parentSession: '01a253aa-777a-7333-a77b-493998ac88ec',
    sessionId: '01a2557b-1128-7171-8e70-22654a27f0f3',
    worktree: 'D:\\proj\\Spectretta',
    lastActivityAt: new Date().toISOString(),
    run: { running: true, stale: false, idleSec: 2 },
  }];
  const radar = {
    project: { name: 'Spectretta' },
    hosts: [
      { host: 'codex', label: 'Codex', character: 'codex', state: 'ok' },
      { host: 'cursor', label: 'Cursor', character: 'grok', state: 'ok' },
    ],
    lanes: [{
      key: 'working',
      items: [{
        id: 'T-245', source: 'pm', title: '其它宿主票', host: 'cursor', lane: 'working',
        character: 'grok', sessionLabel: 'cursor-worker',
        run: { running: true, stale: false, idleSec: 1 },
        lastActivityAt: new Date().toISOString(),
      }],
    }],
  };
  const model = buildRail({ radar, sessionTickets, runningHosts: ['codex'] });
  assert.deepEqual(model.roster.map((entry) => entry.host).sort(), ['codex', 'cursor']);
  const codex = model.entries.find((entry) => entry.host === 'codex');
  assert.equal(codex.count, 1);
  assert.equal(codex.tickets[0].sessionId, '01a2557b-1128-7171-8e70-22654a27f0f3');
  assert.equal(codex.tickets[0].parentSession, '01a253aa-777a-7333-a77b-493998ac88ec');
  assert.equal(codex.chip.title, 'Cicero · spectretta_router');
  const cursor = model.entries.find((entry) => entry.host === 'cursor');
  assert.equal(cursor.count, 1);
  assert.equal(cursor.tickets[0].id, 'T-245');
});

test('Codex 工单点击走线程深链，非法 id 不打开', async () => {
  const opened = [];
  const ok = await openManagerSession(
    { host: 'codex', sessionId: '01a2557b-1128-7171-8e70-22654a27f0f3' },
    async (url) => { opened.push(url); },
  );
  assert.equal(ok, true);
  assert.equal(opened[0], 'codex://threads/01a2557b-1128-7171-8e70-22654a27f0f3');
  const bad = await openManagerSession({ host: 'codex', sessionId: 'Cicero:01a2557b' }, async () => {
    throw new Error('should not open');
  });
  assert.equal(bad, false);
});
