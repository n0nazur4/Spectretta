'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const handoffApi = require('../src/main/handoff-api');
const toolRegistry = require('../src/main/tool-registry');
const sessionReader = require('../src/main/session-reader');
const launcher = require('../src/main/launcher');

function tempRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipet-agy-handoff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function seedAntigravity(root, { id, title, workspace, user, at }) {
  const dbFile = path.join(root, 'conversation_summaries.db');
  const brainLog = path.join(root, 'brain', id, '.system_generated', 'logs');
  fs.mkdirSync(brainLog, { recursive: true });
  const db = new DatabaseSync(dbFile);
  try {
    db.exec(`create table conversation_summaries (
      conversation_id text primary key, title text, preview text, step_count integer,
      last_modified_time text, workspace_uris text, status text, source text, project_id text,
      agent_name text, parent_conversation_id text, nesting_depth integer, battle_id text,
      winning_conversation_id text, not_fully_idle numeric, killed numeric,
      last_user_input_time text, last_user_input_step_index integer, app_data_dir text,
      raw_summary blob, group_id text
    )`);
    const uri = 'file:///' + workspace.replace(/\\/g, '/').replace(/^([a-zA-Z]):/, (_, d) => d + '%3A');
    db.prepare(`insert into conversation_summaries (
      conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status, source,
      project_id, agent_name, parent_conversation_id, nesting_depth, battle_id, winning_conversation_id,
      not_fully_idle, killed, last_user_input_time, last_user_input_step_index, app_data_dir, group_id
    ) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, title, user, 2, new Date(at).toISOString(), JSON.stringify([uri]), 'CASCADE_RUN_STATUS_IDLE', '',
      '', '', '', 0, '', '', 0, 0, new Date(at).toISOString(), 0, 'antigravity', ''
    );
  } finally { db.close(); }
  fs.writeFileSync(path.join(brainLog, 'transcript.jsonl'), [
    JSON.stringify({
      step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE',
      created_at: new Date(at).toISOString(),
      content: `<USER_REQUEST>\n${user}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nok\n</ADDITIONAL_METADATA>`,
    }),
    JSON.stringify({
      step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE',
      created_at: new Date(at + 1000).toISOString(), content: '先核对工作区再继续。',
    }),
  ].join('\n'), 'utf8');
  return dbFile;
}

test('T-266 tool-registry 将 Antigravity 标为可读转接来源', () => {
  const defs = toolRegistry.definitions({ agents: [{ id: 'antigravity', name: 'Antigravity', sessionDb: 'C:\\x\\conversation_summaries.db' }] });
  const agy = defs.find((t) => t.id === 'antigravity');
  assert.equal(agy.transcript, 'antigravity');
  assert.equal(handoffApi.KINDS.antigravity, 'antigravity');
});

test('T-266 Antigravity 会话列表读出标题、工作区与用户原话', (t) => {
  const root = tempRoot(t);
  const workspace = path.join(root, 'project');
  fs.mkdirSync(workspace, { recursive: true });
  const at = Date.now() - 60e3;
  const id = '11111111-1111-1111-1111-111111111111';
  const dbFile = seedAntigravity(root, { id, title: '外壳核实', workspace, user: '新版机械外壳请核实', at });

  const list = handoffApi.recentSessions('antigravity', [dbFile], 3);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, '外壳核实');
  assert.equal(list[0].project, path.basename(workspace));
  assert.match(list[0].file, /^antigravity:/);
  assert.match(list[0].file, new RegExp('#' + id + '$'));

  const projects = handoffApi.projectSessions('antigravity', [dbFile], 3);
  assert.equal(projects[0].project, workspace);
  assert.equal(projects[0].title, '外壳核实');
  assert.equal(projects[0].at, Date.parse(new Date(at).toISOString()));

  const parsed = handoffApi.parseTranscript(handoffApi.readTranscript(list[0].file), 'antigravity');
  assert.deepEqual(parsed.user, ['新版机械外壳请核实']);
  assert.equal(parsed.cwd, workspace);
  assert.ok(parsed.items.some((x) => x.role === 'ai' && /工作区/.test(x.t)));
});

test('T-266 session-reader 解析 antigravity 引用的项目与尾部消息', (t) => {
  const root = tempRoot(t);
  const workspace = path.join(root, 'desk');
  fs.mkdirSync(workspace, { recursive: true });
  const id = '22222222-2222-2222-2222-222222222222';
  const dbFile = seedAntigravity(root, { id, title: '课设', workspace, user: '继续改原理图', at: Date.now() - 120e3 });
  const ref = `antigravity:${dbFile}#${id}`;
  const session = sessionReader.readSession(ref);
  assert.equal(session.project, workspace);
  assert.equal(session.title, '课设');
  assert.equal(session.indexed, true);
  assert.ok(session.messages.some((m) => m.role === 'user' && m.text === '继续改原理图'));
});

test('T-266 launcher 将 Antigravity.exe 视为可带工作区的应用', () => {
  assert.equal(launcher.supportsWorkspace({ kind: 'app', target: 'C:\\Programs\\Antigravity\\Antigravity.exe' }), true);
  assert.equal(launcher.supportsWorkspace({ kind: 'app', target: 'C:\\Programs\\Notepad\\notepad.exe' }), false);
});
