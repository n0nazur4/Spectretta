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

test('只收本项目仍在执行的子会话；外项目与已结束线程不进芯片', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-'));
  const day = path.join(home, 'sessions', '2026', '12', '08');
  fs.mkdirSync(day, { recursive: true });
  const now = Date.now();
  const stamp = (ms) => new Date(now - ms).toISOString();
  const project = 'D:\\proj\\Spectretta';
  const other = 'E:\\other\\school';

  writeRollout(day, 'rollout-live.jsonl', {
    id: '01a2557b-1128-7171-8e70-22654a27f0f3',
    parent_thread_id: '01a253aa-777a-7333-a77b-493998ac88ec',
    thread_source: 'subagent',
    originator: 'Codex Desktop',
    cwd: project,
    source: { subagent: { thread_spawn: {
      parent_thread_id: '01a253aa-777a-7333-a77b-493998ac88ec',
      agent_path: '/root/spectretta_router', agent_nickname: 'Cicero', depth: 1,
    } } },
  }, [
    { timestamp: stamp(2000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
    { timestamp: stamp(1000), type: 'event_msg', payload: { type: 'agent_message' } },
  ]);

  writeRollout(day, 'rollout-other.jsonl', {
    id: '01a25643-3029-7a53-ba87-fc8b85526369',
    parent_thread_id: '01a25629-3651-7692-ab98-308668f260b1',
    thread_source: 'subagent',
    originator: 'Codex Desktop',
    cwd: other,
    source: { subagent: { thread_spawn: {
      parent_thread_id: '01a25629-3651-7692-ab98-308668f260b1',
      agent_path: '/root/router_next/run_diagnosis', agent_nickname: 'Turing', depth: 2,
    } } },
  }, [
    { timestamp: stamp(2000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't2' } },
    { timestamp: stamp(500), type: 'event_msg', payload: { type: 'agent_message' } },
  ]);

  writeRollout(day, 'rollout-done.jsonl', {
    id: '01a25642-ff2c-7e91-9d3b-dc2dbc506e53',
    parent_thread_id: '01a25629-3651-7692-ab98-308668f260b1',
    thread_source: 'subagent',
    originator: 'Codex Desktop',
    cwd: project,
    source: { subagent: { thread_spawn: {
      parent_thread_id: '01a25629-3651-7692-ab98-308668f260b1',
      agent_path: '/root/done', agent_nickname: 'Done', depth: 1,
    } } },
  }, [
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
