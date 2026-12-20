'use strict';
const {DatabaseSync} = require('node:sqlite');
const {homedir} = require('node:os');
const {join} = require('node:path');
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const home = process.env.CODEX_HOME || join(homedir(), '.codex');
const databases = new Map();
function open(name) {
  if (!databases.has(name)) {
    const db = new DatabaseSync(join(home, name+'.sqlite'), {readOnly:true});
    db.exec('PRAGMA busy_timeout=300; PRAGMA query_only=ON');
    databases.set(name,db);
  }
  return databases.get(name);
}
function close() {
  for (const db of databases.values()) db.close();
  databases.clear();
}
function inspect(worker) {
  const unknown = {verification:'unknown'};
  if (!worker || !ID.test(worker)) return unknown;
  try {
    const row = open('state_5').prepare('SELECT model,reasoning_effort AS effort,model_provider AS provider FROM threads WHERE id=?').get(worker);
    if (!row) return unknown;
    const mismatch = (row.model && row.model !== 'gpt-6.3-astra') ||
      (row.effort && row.effort !== 'ultra') || (row.provider && row.provider !== 'openai');
    const verification = mismatch ? 'mismatch' : row.model && row.effort && row.provider ? 'metadata_match' : 'unknown';
    return {...row,verification};
  } catch { return unknown; }
}
// Restrict the view to the turn active at claim. A later turn may contain another job.
function activity(worker,claimedAt,boundTurn) {
  const result = inspect(worker);
  if (!worker || !ID.test(worker)) return result;
  try {
    const db=open('thread_history_1');
    const turn = boundTurn
      ? db.prepare('SELECT turn_id,status,started_at,completed_at FROM thread_turns WHERE thread_id=? AND turn_id=?').get(worker,boundTurn)
      : db.prepare('SELECT turn_id,status,started_at,completed_at FROM thread_turns WHERE thread_id=? AND started_at<=? AND (completed_at IS NULL OR completed_at>=?) ORDER BY rollout_ordinal DESC LIMIT 1')
        .get(worker,Math.floor(claimedAt/1000),Math.floor(claimedAt/1000));
    if (!turn) return result;
    // Do not read arguments, messages, reasoning or command output.
    const row=db.prepare("SELECT item_type AS kind, max(ifnull(created_at_ms,0),ifnull(completed_at_ms,0)) AS seen, CASE WHEN json_valid(item_json) THEN json_extract(item_json,'$.status') END AS status FROM thread_items WHERE thread_id=? AND turn_id=? AND item_type IN ('commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch','collabAgentToolCall','agentMessage','plan') AND max(ifnull(created_at_ms,0),ifnull(completed_at_ms,0))>=? ORDER BY seen DESC,rollout_ordinal DESC LIMIT 1").get(worker,turn.turn_id,claimedAt);
    return {...result,turnId:turn.turn_id,turnStatus:turn.status,lastStep:row?.kind,
      stepStatus:row?.status,lastActivityMs:Math.max(row?.seen||0,(turn.completed_at||0)*1000)||null};
  } catch { return result; }
}
module.exports={inspect,activity,close};
