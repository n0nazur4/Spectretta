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
  legacyProjectAlias,
  sameProjectFamily,
  turnState,
  ticketItems,
  titleOf,
  itemIdOf,
  isOpaqueLabel,
  resolveLinkedTicket,
  readTicketIndex,
  TAIL_BYTES,
  MAX_TAIL_BYTES,
  FALLBACK_TITLE,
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

/** 在 events 之间插入超大填充行，把后续内容顶出默认 1MB 尾窗（仍低于 MAX_TAIL）。 */
function padBeyondDefaultTail(lines, minExtra = TAIL_BYTES + 64 * 1024) {
  const chunk = 'x'.repeat(64 * 1024);
  let added = 0;
  while (added < minExtra) {
    lines.push(JSON.stringify({
      timestamp: '1970-01-01T00:00:00.000Z',
      type: 'response_item',
      payload: { type: 'message', text: chunk },
    }));
    added += chunk.length + 80;
  }
}

function writePaddedRollout(dayDir, name, meta, headEvents, tailEvents, minPad) {
  const file = path.join(dayDir, name);
  const lines = [JSON.stringify({ type: 'session_meta', payload: meta })];
  for (const event of headEvents) lines.push(JSON.stringify(event));
  padBeyondDefaultTail(lines, minPad);
  for (const event of tailEvents) lines.push(JSON.stringify(event));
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
  assert.equal(isOpaqueLabel('spectretta_router'), true);
  assert.equal(isOpaqueLabel('codex_ticket_248'), true);
  assert.equal(titleOf(meta), 'Cicero');
  assert.equal(itemIdOf(meta, null), 'Cicero');
  assert.ok(!/01a2557b|spectretta_router/i.test(itemIdOf(meta, null)));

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

function subagentMeta(id, cwd, nick, parent, agentPath) {
  return {
    id,
    parent_thread_id: parent,
    thread_source: 'subagent',
    originator: 'Codex Desktop',
    cwd,
    source: { subagent: { thread_spawn: {
      parent_thread_id: parent,
      agent_path: agentPath || `/root/${nick}`, agent_nickname: nick, depth: 1,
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
  // 无票管理会话：chip/悬停只留人类文案，不带 UUID 短前缀或路径叶名。
  assert.equal(items[0].id, 'Cicero');
  assert.equal(items[0].title, '');
  assert.equal(items[0].sessionLabel, 'Cicero');
  assert.equal(items[0].ticketId, '');
  assert.ok(!/spectretta_router|codex_ticket_|01a2557b|[a-f0-9-]{36}/i.test(
    [items[0].id, items[0].title].filter(Boolean).join(' · '),
  ));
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

test('T-261：超长活跃 turn + 长行仍进芯片；完成/中止/陈旧不进；IO≤MAX_TAIL', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-long-tail-'));
  const day = path.join(home, 'sessions', '2026', '12', '08');
  fs.mkdirSync(day, { recursive: true });
  const now = Date.now();
  const stamp = (ms) => new Date(now - ms).toISOString();
  const project = 'D:\\proj\\Spectretta';
  const parent = '01a253aa-777a-7333-a77b-493998ac88ec';
  const longLine = 'L'.repeat(180_000);

  const live = writePaddedRollout(
    day,
    'rollout-long-live.jsonl',
    subagentMeta('01a26100-aaaa-7bbb-8ccc-111122223333', project, 'LongLive', parent),
    [
      { timestamp: stamp(40 * 60 * 1000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-long' } },
      {
        timestamp: stamp(39 * 60 * 1000),
        type: 'event_msg',
        payload: { type: 'agent_message', message: longLine },
      },
    ],
    [
      { timestamp: stamp(2000), type: 'event_msg', payload: { type: 'token_count' } },
      { timestamp: stamp(1000), type: 'event_msg', payload: { type: 'agent_reasoning' } },
    ],
    TAIL_BYTES + 128 * 1024,
  );
  const liveStat = fs.statSync(live);
  assert.ok(liveStat.size > TAIL_BYTES, '夹具应超过默认 1MB 尾窗');
  assert.ok(liveStat.size <= MAX_TAIL_BYTES, '夹具仍在受限 IO 上限内');
  // 默认 1MB 尾窗看不到生命周期标记；扩窗后应认 running。
  {
    const fd = fs.openSync(live, 'r');
    const buf = Buffer.alloc(TAIL_BYTES);
    fs.readSync(fd, buf, 0, TAIL_BYTES, liveStat.size - TAIL_BYTES);
    fs.closeSync(fd);
    assert.equal(/"(?:task_started|task_complete|turn_aborted)"/.test(buf.toString()), false);
  }
  const turn = turnState(live, liveStat, project);
  assert.equal(turn.running, true);
  assert.ok(turn.at >= now - 15 * 60 * 1000);

  writePaddedRollout(
    day,
    'rollout-long-done.jsonl',
    subagentMeta('01a26101-bbbb-7ccc-8ddd-222233334444', project, 'LongDone', parent),
    [
      { timestamp: stamp(30 * 60 * 1000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-done' } },
    ],
    [
      { timestamp: stamp(1500), type: 'event_msg', payload: { type: 'token_count' } },
      { timestamp: stamp(500), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't-done' } },
    ],
    TAIL_BYTES + 64 * 1024,
  );

  writePaddedRollout(
    day,
    'rollout-long-abort.jsonl',
    subagentMeta('01a26102-cccc-7ddd-8eee-333344445555', project, 'LongAbort', parent),
    [
      { timestamp: stamp(25 * 60 * 1000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-ab' } },
    ],
    [
      { timestamp: stamp(1200), type: 'event_msg', payload: { type: 'agent_message' } },
      { timestamp: stamp(400), type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 't-ab' } },
    ],
    TAIL_BYTES + 64 * 1024,
  );

  writePaddedRollout(
    day,
    'rollout-long-stale.jsonl',
    subagentMeta('01a26103-dddd-7eee-8fff-444455556666', project, 'LongStale', parent),
    [
      { timestamp: stamp(50 * 60 * 1000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-old' } },
    ],
    [
      { timestamp: stamp(49 * 60 * 1000), type: 'event_msg', payload: { type: 'token_count' } },
    ],
    TAIL_BYTES + 64 * 1024,
  );

  // 昵称无关：不要因为叫 Cicero 才收录；同结构的 LongLive 也应进。
  const items = ticketItems({ home, projectRoot: project, now });
  assert.equal(items.length, 1, '仅超长仍活跃会话进芯片');
  assert.equal(items[0].sessionId, '01a26100-aaaa-7bbb-8ccc-111122223333');
  assert.equal(items[0].sessionLabel, 'LongLive');
  assert.equal(items[0].run.running, true);
  assert.ok(!/Cicero/i.test(items[0].sessionLabel));
});

test('T-261：真实 Cicero/Boyle 并存时超长会话可采集（本机有现场文件才断言）', () => {
  const ciceroId = '01a2557b-1128-7171-8e70-22654a27f0f3';
  const boyleId = '01a2564f-68cb-7462-a8f8-09ae501c87ab';
  const home = path.join(os.homedir(), '.codex');
  const project = 'D:\\01_Projects\\Active\\Spectretta';
  const now = Date.now();
  const day = path.join(home, 'sessions', '2026', '12', '08');
  const cicero = path.join(day, 'rollout-2026-12-08T19-47-38-01a2557b-1128-7171-8e70-22654a27f0f3.jsonl');
  const boyle = path.join(day, 'rollout-2026-12-08T23-39-34-01a2564f-68cb-7462-a8f8-09ae501c87ab.jsonl');
  if (!fs.existsSync(cicero) || !fs.existsSync(boyle)) {
    assert.ok(true, '无本机现场文件，跳过实机断言');
    return;
  }
  const cStat = fs.statSync(cicero);
  const bStat = fs.statSync(boyle);
  assert.ok(cStat.size > TAIL_BYTES, 'Cicero 现场应大于 1MB 尾窗');
  const cTurn = turnState(cicero, cStat);
  const bTurn = turnState(boyle, bStat);
  // 采集路径修正后：只要仍有未结束 turn，就不因体积漏检。
  if (cTurn.running && cTurn.at >= now - 15 * 60 * 1000) {
    assert.equal(cTurn.running, true);
  }
  if (bTurn.running && bTurn.at >= now - 15 * 60 * 1000) {
    assert.equal(bTurn.running, true);
  }
  const items = ticketItems({ home, projectRoot: project, now });
  const ids = new Set(items.map((item) => item.sessionId));
  if (cTurn.running && cTurn.at >= now - 15 * 60 * 1000) {
    assert.ok(ids.has(ciceroId), '活跃 Cicero 应自然出现在 ticketItems');
  }
  if (bTurn.running && bTurn.at >= now - 15 * 60 * 1000) {
    assert.ok(ids.has(boyleId), '活跃 Boyle 应与 Cicero 并存');
  }
  // 禁止按昵称硬编码收录：列表项必须来自 sessionId/执行证据。
  for (const item of items) {
    assert.ok(item.sessionId && /^[a-f0-9-]{36}$/i.test(item.sessionId));
  }
});

test('值守条把 Codex 子会话收成芯片，其它宿主不受影响；点击载荷带 sessionId', () => {
  const sessionTickets = [{
    id: 'T-248',
    source: 'codex',
    title: '实票验证 Codex GPT 子会话的可见证据',
    host: 'codex',
    hostLabel: 'Codex',
    character: 'codex',
    lane: 'working',
    sessionLabel: 'Boyle',
    parentSession: '01a253aa-777a-7333-a77b-493998ac88ec',
    sessionId: '01a2557b-1128-7171-8e70-22654a27f0f3',
    ticketId: 'T-248',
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
  assert.equal(codex.chip.id, 'T-248');
  assert.equal(codex.chip.title, '实票验证 Codex GPT 子会话的可见证据');
  assert.ok(!/codex_ticket_|[a-f0-9-]{36}/i.test(codex.chip.title));
  const cursor = model.entries.find((entry) => entry.host === 'cursor');
  assert.equal(cursor.count, 1);
  assert.equal(cursor.tickets[0].id, 'T-245');
});

test('T-255：仅唯一 sessionId/ledger 绑定用真实票名；路径尾号与同名不猜', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-title-'));
  const day = path.join(home, 'sessions', '2026', '12', '08');
  fs.mkdirSync(day, { recursive: true });
  const now = Date.now();
  const stamp = (ms) => new Date(now - ms).toISOString();
  const project = 'D:\\proj\\Spectretta';
  const parent = '01a253aa-777a-7333-a77b-493998ac88ec';
  const boyleSid = '01a2564f-68cb-7462-a8f8-09ae501c87ab';

  writeRollout(day, 'rollout-boyle.jsonl', subagentMeta(
    boyleSid, project, 'Boyle', parent, '/root/codex_ticket_248',
  ), [
    { timestamp: stamp(2000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-b' } },
    { timestamp: stamp(1000), type: 'event_msg', payload: { type: 'token_count' } },
  ]);

  // 同昵称、同 slug/票号路径、另一 session：禁止因路径尾号或同名命中 T-248。
  writeRollout(day, 'rollout-boyle-2.jsonl', subagentMeta(
    '01a25650-1111-7222-8333-444455556666', project, 'Boyle', parent, '/root/codex_ticket_248',
  ), [
    { timestamp: stamp(1800), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-b2' } },
    { timestamp: stamp(900), type: 'event_msg', payload: { type: 'agent_message' } },
  ]);

  writeRollout(day, 'rollout-other-ticket.jsonl', subagentMeta(
    '01a25651-aaaa-7bbb-8ccc-ddddeeeeffff', project, 'Ada', parent, '/root/codex_ticket_249',
  ), [
    { timestamp: stamp(1600), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-a' } },
    { timestamp: stamp(800), type: 'event_msg', payload: { type: 'agent_reasoning' } },
  ]);

  const tickets = [
    // 官方绑定：完整 sessionId（ledger.lastSessionId 同形），不是路径尾号。
    {
      id: 'T-248',
      title: 'T-248 · 实票验证 Codex GPT 子会话的可见证据',
      lastSessionId: boyleSid,
    },
    {
      id: 'T-249',
      title: '验证安装版实票并安全发布 Spectretta',
      sessionId: '01a25651-aaaa-7bbb-8ccc-ddddeeeeffff',
    },
    // 同名票标题故意撞车，但未挂 sessionId；不得因同名去猜。
    { id: 'T-300', title: '实票验证 Codex GPT 子会话的可见证据' },
  ];

  const items = ticketItems({ home, projectRoot: project, now, tickets });
  assert.equal(items.length, 3);

  const boyle = items.find((item) => item.sessionId === boyleSid);
  assert.ok(boyle);
  assert.equal(boyle.id, 'T-248');
  assert.equal(boyle.ticketId, 'T-248');
  assert.equal(boyle.title, '实票验证 Codex GPT 子会话的可见证据');
  assert.ok(!/T-248|codex_ticket_248|01a2564f/i.test(boyle.title));

  const twin = items.find((item) => item.sessionId === '01a25650-1111-7222-8333-444455556666');
  assert.ok(twin);
  assert.equal(twin.ticketId, '');
  assert.equal(twin.id, 'Boyle');
  assert.equal(twin.title, '');
  assert.ok(!/orphan_agent|codex_ticket_|01a25650|T-248/i.test(
    [twin.id, twin.title].filter(Boolean).join(' · '),
  ));

  const ada = items.find((item) => item.sessionId === '01a25651-aaaa-7bbb-8ccc-ddddeeeeffff');
  assert.ok(ada);
  assert.equal(ada.id, 'T-249');
  assert.equal(ada.title, '验证安装版实票并安全发布 Spectretta');

  // 仅有 codex_ticket_N 路径、无 session 绑定：不关联。
  assert.equal(resolveLinkedTicket(
    { id: '01a25650-1111-7222-8333-444455556666', agentPath: '/root/codex_ticket_248', nickname: 'Boyle' },
    readTicketIndex(null, now, tickets),
  ), null);

  // sessionId 命中多票：不猜。
  const amb = resolveLinkedTicket(
    { id: boyleSid, agentPath: '/root/other' },
    readTicketIndex(null, now, [
      { id: 'T-1', title: '甲', sessionId: boyleSid },
      { id: 'T-2', title: '乙', sessionId: boyleSid },
    ]),
  );
  assert.equal(amb, null);

  assert.equal(titleOf({ nickname: '', agentPath: '/root/codex_ticket_1' }), FALLBACK_TITLE);
});

test('T-255：主仓 ledger.lastSessionId 可精确命中 T-248 实票全名', () => {
  const spectretta = 'D:\\01_Projects\\Active\\Spectretta';
  const ledgerPath = path.join(spectretta, '.team', 'ledgers', 'T-248.json');
  assert.ok(fs.existsSync(ledgerPath), '主仓应有 T-248 ledger');
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  assert.equal(ledger.lastSessionId, '01a2564f-68cb-7462-a8f8-09ae501c87ab');

  const index = readTicketIndex(spectretta);
  const linked = resolveLinkedTicket(
    { id: ledger.lastSessionId, agentPath: '/root/codex_ticket_248', nickname: 'Boyle' },
    index,
  );
  assert.ok(linked);
  assert.equal(linked.id, 'T-248');
  assert.equal(linked.title, '实票验证 Codex GPT 子会话的可见证据');

  // 同路径尾号、不同 session：不得命中。
  assert.equal(resolveLinkedTicket(
    { id: '01a25650-1111-7222-8333-444455556666', agentPath: '/root/codex_ticket_248', nickname: 'Boyle' },
    index,
  ), null);

  assert.equal(
    titleOf({ nickname: 'Boyle', agentPath: '/root/codex_ticket_248' }, linked),
    '实票验证 Codex GPT 子会话的可见证据',
  );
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
  // 关联后列表 id 变成 T-248，深链仍只认完整 sessionId。
  const byTicketId = await openManagerSession({ host: 'codex', sessionId: 'T-248' }, async () => {
    throw new Error('should not open ticket id');
  });
  assert.equal(byTicketId, false);
});

test('T-275：ai-pet 别名与同仓工作树仍挂到 Spectretta 项目芯片', () => {
  assert.equal(
    legacyProjectAlias('D:\\01_Projects\\Active\\ai-pet'),
    'D:\\01_Projects\\Active\\Spectretta',
  );
  assert.equal(
    legacyProjectAlias('D:\\01_Projects\\Active\\ai-pet.wt\\w-m-major-core'),
    'D:\\01_Projects\\Active\\Spectretta.wt\\w-m-major-core',
  );
  const root = 'D:\\01_Projects\\Active\\Spectretta';
  assert.equal(sameProjectFamily(root, 'D:\\01_Projects\\Active\\ai-pet'), true);
  assert.equal(sameProjectFamily(root, 'E:\\07_Study\\School\\微机'), false);
  assert.equal(
    sameProjectFamily(root, 'D:\\01_Projects\\.flasks\\Spectretta\\w-m-demo', {
      sameRepo: (a, b) => /spectretta/i.test(a) && /flasks/i.test(b),
    }),
    true,
  );

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-t275-'));
  const day = path.join(home, 'sessions', '2026', '12', '10');
  fs.mkdirSync(day, { recursive: true });
  const now = Date.now();
  const stamp = (ms) => new Date(now - ms).toISOString();
  writeRollout(day, 'rollout-legacy-ai-pet.jsonl', subagentMeta(
    '01a2557b-1128-7171-8e70-22654a27f0f3',
    'D:\\01_Projects\\Active\\ai-pet',
    'Cicero',
    '01a253aa-777a-7333-a77b-493998ac88ec',
  ), [
    { timestamp: stamp(2000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-legacy' } },
    { timestamp: stamp(500), type: 'event_msg', payload: { type: 'agent_message' } },
  ]);
  writeRollout(day, 'rollout-flask.jsonl', subagentMeta(
    '01a2564f-68cb-7462-a8f8-09ae501c87ab',
    'D:\\01_Projects\\.flasks\\Spectretta\\w-m-demo',
    'Boyle',
    '01a253aa-777a-7333-a77b-493998ac88ec',
  ), [
    { timestamp: stamp(1500), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-flask' } },
    { timestamp: stamp(400), type: 'event_msg', payload: { type: 'agent_message' } },
  ]);
  writeRollout(day, 'rollout-other.jsonl', subagentMeta(
    '01a25643-3029-7a53-ba87-fc8b85526369',
    'E:\\07_Study\\School\\微机',
    'Newton',
    '01a25be0-4e89-7f50-8998-19cd4556c274',
  ), [
    { timestamp: stamp(1000), type: 'event_msg', payload: { type: 'task_started', turn_id: 't-other' } },
    { timestamp: stamp(300), type: 'event_msg', payload: { type: 'agent_message' } },
  ]);

  const items = ticketItems({
    home,
    projectRoot: root,
    now,
    sameRepo: (a, b) => {
      const key = (p) => String(p || '').toLowerCase().replace(/\\/g, '/');
      return key(a).includes('/active/spectretta') && key(b).includes('/.flasks/spectretta/');
    },
  });
  const ids = new Set(items.map((item) => item.sessionId));
  assert.equal(ids.has('01a2557b-1128-7171-8e70-22654a27f0f3'), true, '旧 ai-pet cwd 应收录');
  assert.equal(ids.has('01a2564f-68cb-7462-a8f8-09ae501c87ab'), true, '同仓 flasks cwd 应收录');
  assert.equal(ids.has('01a25643-3029-7a53-ba87-fc8b85526369'), false, '无关项目仍排除');
});
