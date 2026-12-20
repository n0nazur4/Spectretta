#!/usr/bin/env node
/**
 * team CLI — Phase A core + Phase B (sessions.json, confirm, claim/submit smoke)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addNode, loadBoard, saveBoard, treeLines, setState } from '../../src/board.mjs';
import { acquire, release, loadLeases } from '../../src/lease.mjs';
import { enqueue, runHead, loadQueue } from '../../src/gate.mjs';
import { buildStatusJson } from '../../src/status-json.mjs';
import { renderHumanStatus } from '../../src/status-view.mjs';
import { buildStatusBrief, renderStatusBrief } from '../../src/status-brief.mjs';
import {
  ensureEngagements,
  addDraft,
  engageOut,
  engageLeaseOwner,
  assertEngageLease,
  engageMarkInProgress,
  engageDeliver,
  engageAccept,
  engageReject,
  engageStampHandoff,
  engageMarkReturned,
  listEngages,
  getEngage,
} from '../../src/engage-schema.mjs';
import { writeSessionsManifest } from '../../src/sessions-from-board.mjs';
import { getTemplate, applyTakeoverTemplate, listTemplates } from '../../src/takeover-templates.mjs';
import { runLoop } from '../../src/run-loop.mjs';
import { planParallel, arrangeParallel } from '../../src/parallel.mjs';
import { openSessions } from '../../adapters/dsh/open-sessions.mjs';
import {
  createTicket,
  listTickets,
  assignTicket,
  reportTicket,
  askSponsor,
  appendNote,
  REPORT_KINDS,
} from '../../src/router.mjs';
import { dispatchTicket, rerouteTicket, relaunchTicket } from '../../src/ticket-dispatch.mjs';
import { handoffRouter } from '../../src/router-term.mjs';
import { routeHost, isQuotaError, loadHosts } from '../../src/host-router.mjs';
import { DEFAULT_HEADLESS } from '../../src/host-launch.mjs';
import { loadScores, formatScoreTable } from '../../src/host-scores.mjs';
import { gitLand, gitStatus } from '../../src/git-maint.mjs';
import { listFlasks, pruneFlasks } from '../../src/flasks.mjs';
import { drainInbox, peekInbox } from '../../src/inbox.mjs';
import {
  atlasStatus,
  checkAtlasImpact,
  readAtlasCodeContext,
  scanAtlas,
  setAtlasEntry,
} from '../../src/atlas.mjs';
import { clearHostCooldown, listCooldowns } from '../../src/circuit-breaker.mjs';
import { createFanoutGroup, listFanoutGroups, pickFanoutWinner } from '../../src/fanout.mjs';
import { summarizeTelemetry } from '../../src/telemetry.mjs';
import { waitForLiveWorkers } from '../../src/live-stream.mjs';
import { digestTicket } from '../../src/writeback.mjs';
import { syncSponsorHandoff } from '../../src/orchestrator.mjs';
import {
  intakeGoal,
  scanRepo,
  planModule,
  cancelModule,
  dispatchModules,
  decideFeasibility,
  decideRequest,
  decideAccept,
  registerAcceptanceManager,
  showDecision,
  setPolicy,
  deliverPack,
} from '../../src/orchestrator.mjs';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_GATE = 'node -e "process.exit(0)"';

function findRepo(cwd = process.cwd()) {
  let d = cwd;
  for (;;) {
    if (fs.existsSync(path.join(d, '.git')) || fs.existsSync(path.join(d, '.team'))) return d;
    const parent = path.dirname(d);
    if (parent === d) return cwd;
    d = parent;
  }
}

function teamDir(repo) {
  return path.join(repo, '.team');
}

function argVal(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : '';
}

function optVal(args, flag) {
  const i = args.indexOf(flag);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value == null || String(value).startsWith('--')) {
    const err = new Error(`${flag} 需要一个值`);
    err.code = 'BAD_DECISION';
    throw err;
  }
  return value;
}

function maxWipArg(args) {
  const raw = optVal(args, '--max-wip');
  if (raw === undefined) return 0;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1) {
    const err = new Error('--max-wip 必须是正整数');
    err.code = 'BAD_DECISION';
    throw err;
  }
  return limit;
}

function argAll(args, flag) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && args[i + 1] != null && !String(args[i + 1]).startsWith('--')) {
      out.push(args[i + 1]);
      i += 1;
    }
  }
  return out;
}

function refreshSessions(td) {
  return writeSessionsManifest(td);
}

function usage() {
  console.log(`team <command>
  init [--force]
  rules [--json]        # PM interaction rules as JSON (no project required)
  status [--brief] [--json]
  hosts [--task "文字"] [--scores]     # 宿主额度/排名与可选模型；--scores 历史成绩表
  plan "<goal>"                         # new-project stage L2s
  plan --mode takeover --template pintu ["goal"]
  takeover pintu [--goal "..."]         # alias of plan --mode takeover
  confirm              # sponsor confirms charter
  claim --node <id> --paths a,b [--owner <id>]
  submit --node <id> [--gate cmd]
  run [--once] [--auto] [--hook cmd] [--gate cmd] [--json] [--spawn] [--host dsh|cursor|both]
                           # claim→work hint/hook→submit/integrate; --spawn opens DSH/Cursor windows
  lease-acquire --owner <id> --paths a,b [--reason ...]
  lease-release --owner <id>
  integrate-enqueue --node <id> [--gate cmd]
  integrate-run
  sessions             # rewrite .team/sessions.json from board
  sessions open [--host dsh|cursor|both] [--dry-run] [--spawn] [--ids a,b]
                           # 物化工作包 + 拉宿主窗口（非「已建 DSH 子会话」）
  add --id <id> --title <t> --role L2_workstream|L3_executor --parent <id> [--write a,b]
  engage new|out|deliver|in|list|start|returned
  ticket create|list|assign|report|ask-sponsor|dispatch [--tier light|standard|deep] [--model <id>] [--dry-run]
  ticket dispatch / modules dispatch --host dot [--dot-mode standard|fast|persistent|fast-persistent]
  ticket dispatch --title "..." [--goal "..."] [--mode auto|subagent|headless|manual] [--model <id>]
                            # 默认 auto：原生子智能体 → 后台 CLI → 人工兜底；默认不开窗
                            # --model 显式指定 hosts.json 里的模型 id（优先于 --tier），只在提供该模型的宿主里选
  ticket relaunch --id T-001 [--mode ...] [--model <id>] [--dry-run]   # 同一宿主、同一工作树原地重启
  ticket reroute --id T-001 [--mode ...] [--model <id>] [--dry-run]    # 额度失败自动改派（同一模式顺序）
  router handoff [--host codex|zcode|cursor|dsh|claude|chatgpt]
  note --text "..." [--by manager]   # 追加到 .team/NOTES.md（Router 决策公告）
  parallel plan|arrange [--base dir] [--no-worktree] [--nodes a,b]
  intake --goal "..." [--accept "..."] [--non-goal "..."] [--verdict do|narrow|dont]
  scan
  modules plan --title "..." --deliverable "..." [--paths a,b] [--read file] [--deps a,b]
  modules list|dispatch [--mode auto|subagent|headless|manual] [--tier ...] [--model <id>] [--ids a,b] [--force]|cancel
                           # 默认只派依赖已 done/canceled 的模块；--ids 限定范围；--force 解除依赖门
                           # --max-wip N 设置待审上限；--force 显式越过 WIP 门
  decide feasibility|request|accept|manager|show|set
  decide manager --ticket T-001 [--session <Codex UUID>]
                           # set 也可写 Zcode / Codex 模型（原样保存，不拆 providerId/modelId）。
                           # 同一宿主的 Router 与 Worker 不能是同一个字符串。
                           #   --zcode-router <model> [--zcode-router-thought <level>]
                           #   --zcode-worker <model> [--zcode-worker-thought <level>]
                           #   --clear-zcode-router | --clear-zcode-worker
                           #   --codex-router <model> [--codex-router-thought <level>]
                           #   --codex-worker <model> [--codex-worker-thought <level>]
                           #   --clear-codex-router | --clear-codex-worker
                           # Codex 的 thought 记成 reasoning_effort。
  deliver pack
  git status
  git land --module <id> [--into main] [--gate cmd] [--message 一行] [--bounce]
  distill --module <id> [--into main] [--gate cmd] [--message 一行] [--bounce]   # Schlenk alias of git land
  siphon [--host codex|zcode|cursor|dsh|claude|antigravity]                      # Schlenk alias of router handoff
  flasks [list|prune] [--into main] [--dry-run] [--include-external] [--json]    # 集中反应瓶工作树查看与抽真空回收
  inbox [peek|drain] [--force] [--json]                                          # 防冲刷审批屏障与合并回调收件箱
  atlas scan|status|set|check|context                                            # 原生轻量代码图谱 .team/atlas.jsonl
  fanout [--slices a,b | --race N] [--max-wip N] [--force] | list | pick --group FO-001 --winner T-002
                                                                                   # 分片组保留各自成果，竞速组只接受 ready/done 胜者
  cooldowns [list|clear --host <id>] [--json]                                    # 宿主 429 熔断冷却状态与手动复位
  telemetry [--json]                                                             # 静默实验遥测统计（.team/telemetry.jsonl）
  wait [--ids w1,w2] [--timeout-sec 600]                                         # 等待后台无头 Worker 完成（防宿主 Job Object 强杀）
  project-upgrade --repo <path> [--pm-cli <cli>] [--dry-run] [--json]            # 已有项目双 CLI 非破坏升级（保留 legacy+D024/025）
  project-upgrade --repo <path> --rollback [--dry-run]                           # 回滚桥接，恢复 team.legacy.mjs
`);
}

/** team hosts [--task "文字"] [--scores]：额度/排名与每个宿主的可选模型；--scores 显示宿主×类别成绩表 */
function cmdHosts(repo, args) {
  const td = teamDir(repo);
  if (args.includes('--scores')) {
    const store = loadScores(td);
    if (args.includes('--json')) {
      console.log(JSON.stringify(store, null, 2));
      return;
    }
    console.log(formatScoreTable(store));
    return;
  }
  const text = argVal(args, '--task') || '';
  const tier = argVal(args, '--tier') || undefined;
  const model = argVal(args, '--model') || '';
  const cfg = loadHosts(td);
  const r = routeHost({ td, text, tier, model, templates: Object.fromEntries(Object.entries(cfg.hosts).map(([id, h]) => [id, h.headless || DEFAULT_HEADLESS[id]])) });
  if (args.includes('--json')) {
    console.log(JSON.stringify(r, null, 2));
    return;
  }
  console.log(`额度来源: ${r.quotaFile}`);
  console.log(`宿主档案: ${path.join(td, 'hosts.json')}（可编辑擅长标签、模型档与单价；hosts.<id>.models[] 配可选模型）`);
  console.log(`任务档: ${r.tier}（${r.tierInfo?.reason || ''}）${model ? `  指定模型: ${model}` : ''}`);
  for (const x of r.ranking) {
    const flag = x.eligible ? (x.host === r.host ? '★' : ' ') : '✕';
    const burn = x.burn?.runwayHours != null
      ? `  可撑${x.burn.runwayHours === Infinity ? '∞' : x.burn.runwayHours + 'h'}`
      : '';
    const reset = x.reset?.resetInMin != null ? `  ${x.reset.resetInMin}分后重置` : '';
    console.log(`${flag} ${x.host.padEnd(7)} 分${String(x.score).padStart(6)}  模型 ${x.modelLabel || x.model}（${x.modelTier}）  ${x.quota.note}${reset}${burn}  预估¥${x.costCny}`
      + (x.matched.length ? `  擅长[${x.matched.join('、')}]` : ''));
    for (const m of x.models || []) {
      const mark = m.id === x.model ? '◆' : ' ';
      const name = m.label && m.label !== m.id ? `${m.id}（${m.label}）` : m.id;
      const how = { 'model-placeholder': '模板传模型', args: 'models[].args', headless: 'models[].headless', none: '模板未带模型参数（模型不传给 CLI）' }[m.launch] || m.launch;
      console.log(`      ${mark} ${name}  ${m.tier}  ${m.state}  ${m.note}  渠道 ${m.provider || '未配置'}  ${how}`);
    }
  }
  if (text || model) console.log(`
${r.reason}`);
}

function cmdNote(repo, args) {
  const td = teamDir(repo);
  if (!fs.existsSync(td)) {
    console.error('no .team — run team init');
    process.exitCode = 2;
    return;
  }
  const note = appendNote(td, {
    text: argVal(args, '--text'),
    by: argVal(args, '--by') || 'manager',
  });
  console.log(JSON.stringify(note, null, 2));
}

function cmdTicket(repo, args) {
  const td = teamDir(repo);
  if (!fs.existsSync(td)) {
    console.error('no .team — run team init');
    process.exitCode = 2;
    return;
  }
  const sub = args[0];
  if (sub === 'create') {
    const ticket = createTicket(td, {
      title: argVal(args, '--title'),
      id: argVal(args, '--id') || undefined,
      nodeId: argVal(args, '--node') || undefined,
      goal: argVal(args, '--goal') || '',
      mandate: argVal(args, '--mandate') || undefined,
    });
    console.log(JSON.stringify(ticket, null, 2));
    return;
  }
  if (sub === 'list') {
    const status = argVal(args, '--status') || undefined;
    const listed = listTickets(td, { status });
    console.log(JSON.stringify({
      version: listed.version,
      count: listed.count,
      tickets: listed.tickets.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        writeback: digestTicket(t),
      })),
    }, null, 2));
    return;
  }
  if (sub === 'assign') {
    const ticket = assignTicket(td, {
      ticketId: argVal(args, '--id'),
      workerId: argVal(args, '--worker'),
      sessionLabel: argVal(args, '--session') || undefined,
    });
    console.log(JSON.stringify(ticket, null, 2));
    return;
  }
  if (sub === 'dispatch') {
    // Router one-shot: create + assign + materialize named Worker + handoff.
    const paths = (argVal(args, '--paths') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const proof = dispatchTicket(repo, td, {
      dotMode: argVal(args, '--dot-mode') || '',
      title: argVal(args, '--title'),
      goal: argVal(args, '--goal') || '',
      worker: argVal(args, '--worker') || undefined,
      session: argVal(args, '--session') || undefined,
      host: argVal(args, '--host') || 'generic',
      routerHost: argVal(args, '--router-host') || undefined,
      mode: argVal(args, '--mode') || '',
      parent: argVal(args, '--parent') || 'pm',
      paths,
      tier: argVal(args, '--tier') || undefined,
      model: argVal(args, '--model') || '',
      ticketId: argVal(args, '--id') || undefined,
      dryRun: args.includes('--dry-run'),
      spawn: args.includes('--spawn'),
      launch: args.includes('--launch'),
      codeRepo: argVal(args, '--code-repo') || undefined,
      seedTicketId: argVal(args, '--seed') || '',
      maxWip: maxWipArg(args),
      force: args.includes('--force'),
    });
    if (args.includes('--wait') && !args.includes('--dry-run') && proof.mode === 'headless' && proof.worker?.id) {
      const timeoutSec = Number(argVal(args, '--timeout-sec')) || 600;
      proof.waited = waitForLiveWorkers(td, { workerIds: [proof.worker.id], timeoutMs: timeoutSec * 1000 });
    }
    console.log(JSON.stringify(proof, null, 2));
    if (!proof.ok) process.exitCode = 2;
    return;
  }
  if (sub === 'relaunch' || sub === 'wake') {
    const r = relaunchTicket(repo, td, {
      ticketId: argVal(args, '--id'),
      dryRun: args.includes('--dry-run'),
      mode: argVal(args, '--mode') || '',
      model: argVal(args, '--model') || '',
      routerHost: argVal(args, '--router-host') || '',
      resume: sub === 'wake' || args.includes('--resume'),
      note: argVal(args, '--note') || '',
    });
    let waited = null;
    if (args.includes('--wait') && !args.includes('--dry-run') && r.ok && r.mode === 'headless') {
      const t = listTickets(td).tickets.find((x) => x.id === argVal(args, '--id'));
      const wid = t?.assignment?.workerId;
      const timeoutSec = Number(argVal(args, '--timeout-sec')) || 600;
      if (wid) waited = waitForLiveWorkers(td, { workerIds: [wid], timeoutMs: timeoutSec * 1000 });
    }
    console.log(JSON.stringify({
      ok: r.ok, action: r.action, mode: r.mode, host: r.host, model: r.model || '', cwd: r.cwd, log: r.log,
      command: r.command, reason: r.reason, sessionTitle: r.sessionTitle, promptFile: r.promptFile,
      briefFile: r.briefFile, subagent: r.subagent,
      ...(r.resumedSessionId ? { resumedSessionId: r.resumedSessionId } : {}),
      ...(waited ? { waited } : {}),
    }, null, 2));
    if (!r.ok) process.exitCode = 2;
    return;
  }
  if (sub === 'reroute') {
    const exclude = (argVal(args, '--exclude') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const proof = rerouteTicket(repo, td, {
      ticketId: argVal(args, '--id'),
      exclude,
      dryRun: args.includes('--dry-run'),
      spawn: args.includes('--spawn'),
      mode: argVal(args, '--mode') || '',
      model: argVal(args, '--model') || '',
      routerHost: argVal(args, '--router-host') || '',
    });
    console.log(JSON.stringify({ ok: true, ticket: proof.ticket.id, host: proof.host,
      mode: proof.mode, model: proof.model?.id || '', modeReason: proof.modeReason, subagent: proof.subagent,
      reason: proof.routing?.reason, humanNext: proof.humanNext }, null, 2));
    return;
  }
  if (sub === 'report') {
    const result = reportTicket(td, {
      dotEvent: args.includes('--dot-job') ? {
        id: argVal(args, '--dot-job'), seq: Number(argVal(args, '--dot-seq')),
        worker: argVal(args, '--dot-worker'), assigned: argVal(args, '--dot-assigned'),
        state: argVal(args, '--dot-state'), step: argVal(args, '--dot-step') || null,
      } : undefined,
      ticketId: argVal(args, '--id'),
      kind: argVal(args, '--kind'),
      summary: argVal(args, '--summary') || '',
      conclusion: argVal(args, '--conclusion') || '',
      gap: argVal(args, '--gap') || '',
      deliverable: argVal(args, '--deliverable') || '',
      stage: argVal(args, '--stage') || '',
      attention: argVal(args, '--attention') || null,
      atlas: argAll(args, '--atlas'),
      verified: argAll(args, '--verified'),
      deadEnds: argAll(args, '--dead-end'),
      nextSteps: argAll(args, '--next-step'),
      artifacts: argAll(args, '--artifact'),
      sessionId: argVal(args, '--session-id') || '',
      parentSessionId: argVal(args, '--parent-session-id') || '',
    });
    console.log(JSON.stringify({
      ok: true,
      role: 'router',
      routerMustNotImplement: true,
      writeback: digestTicket(result.ticket),
      sponsorInterrupt: false,
    }, null, 2));
    // 额度失败（403 / 额度不足 / rate limit）：自动改派到下一个可用宿主
    const kind = argVal(args, '--kind') || '';
    const text = `${argVal(args, '--gap') || ''} ${argVal(args, '--conclusion') || ''} ${argVal(args, '--summary') || ''}`;
    if (!result.ticket.execution?.dot && kind !== 'ready' && isQuotaError(text) && !args.includes('--no-reroute')) {
      try {
        const proof = rerouteTicket(repo, td, {
          ticketId: argVal(args, '--id'),
          dryRun: args.includes('--dry-run'),
          spawn: args.includes('--spawn'),
        });
        console.log(JSON.stringify({ rerouted: true, host: proof.host, mode: proof.mode,
          reason: proof.routing?.reason, humanNext: proof.humanNext }, null, 2));
      } catch (e) {
        console.log(JSON.stringify({ rerouted: false, error: e.message }, null, 2));
      }
    }
    return;
  }
  if (sub === 'ask-sponsor') {
    const peek = args.includes('--peek');
    const result = askSponsor(td, { flush: !peek, peek });
    if (args.includes('--json')) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(result.message);
      if (result.count) console.log(JSON.stringify({ count: result.count, action: result.action }, null, 2));
    }
    return;
  }
  console.error(`usage: team ticket create|list|assign|report|ask-sponsor|dispatch
  dispatch --title "..." [--goal "..."] [--worker id] [--session 名] [--host auto|codex|dsh|cursor]
           [--mode auto|subagent|headless|manual] [--router-host id] [--tier light|standard|deep] [--model <id>] [--dry-run] [--spawn]
           # --model 显式指定 hosts.json 里 hosts.<id>.models[] 的模型 id（优先于 --tier），只在提供该模型的宿主里选
  relaunch --id T-001 [--mode auto|subagent|headless|manual] [--model <id>] [--dry-run]
  reroute --id T-001 [--exclude host] [--mode ...] [--model <id>] [--dry-run]
  report --kind ${REPORT_KINDS.join('|')} [--conclusion 一行] [--gap 一行] [--deliverable 路径]
         [--session-id <id>] [--parent-session-id <id>]
  默认 auto：原生子智能体 → 后台 CLI → 人工兜底；默认不开窗，--spawn 才保留旧开窗行为。
  禁止回灌日志或 diff。--attention 不会打断赞助人。`);
  process.exitCode = 1;
}

function cmdParallel(repo, args) {
  const td = teamDir(repo);
  const sub = args[0];
  if (sub === 'plan') {
    console.log(JSON.stringify(planParallel(td), null, 2));
    return;
  }
  if (sub === 'arrange') {
    const base = argVal(args, '--base') || undefined;
    const useWorktree = !args.includes('--no-worktree');
    const nodes = (argVal(args, '--nodes') || '').split(',').filter(Boolean);
    const proof = arrangeParallel(repo, td, {
      baseDir: base,
      useWorktree,
      nodeIds: nodes.length ? nodes : undefined,
    });
    console.log(JSON.stringify(proof, null, 2));
    return;
  }
  console.error('usage: team parallel plan|arrange [--base dir] [--no-worktree] [--nodes a,b]');
  process.exitCode = 1;
}

function cmdAdd(repo, args) {
  const td = teamDir(repo);
  const id = argVal(args, '--id');
  const title = argVal(args, '--title');
  const role = argVal(args, '--role');
  const parentId = argVal(args, '--parent') || null;
  const writeSet = (argVal(args, '--write') || '').split(',').filter(Boolean);
  if (!id || !title || !role) {
    console.error('usage: team add --id <id> --title <t> --role <role> --parent <id> [--write a,b]');
    process.exitCode = 1;
    return;
  }
  const board = loadBoard(td);
  addNode(board, { id, title, role, parentId, writeSet, state: 'ready' });
  saveBoard(td, board);
  const sess = refreshSessions(td);
  console.log(JSON.stringify({ added: id, sessions: sess.sessions.length }, null, 2));
}


function cmdInit(repo, args) {
  const td = teamDir(repo);
  if (fs.existsSync(td) && !args.includes('--force')) {
    console.log('.team already exists');
    refreshSessions(td);
    return;
  }
  fs.mkdirSync(td, { recursive: true });
  const board = { version: 2, nodes: [] };
  addNode(board, { id: 'pm', title: '决策者', role: 'L1_pm', state: 'ready' });
  saveBoard(td, board);
  ensureEngagements(td);
  fs.writeFileSync(
    path.join(td, 'charter.json'),
    JSON.stringify({ confirmed: false, title: path.basename(repo), goal: '' }, null, 2) + '\n',
  );
  fs.writeFileSync(
    path.join(td, 'CHARTER.md'),
    `# 章程\n\n目标：（待填）\n\n非目标：\n\n验收：\n`,
  );
  const sess = refreshSessions(td);
  console.log('initialized', td);
  console.log(`sessions.json: ${sess.sessions.length} labels`);
}

function cmdStatus(repo, args) {
  const td = teamDir(repo);
  if (!fs.existsSync(td)) {
    console.error('no .team — run team init');
    process.exitCode = 1;
    return;
  }
  const snap = buildStatusJson(repo, td);
  syncSponsorHandoff(repo, td, snap);
  if (args.includes('--brief')) {
    const brief = buildStatusBrief(snap, listTickets(td).tickets);
    console.log(args.includes('--json') ? JSON.stringify(brief) : renderStatusBrief(brief));
    return;
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(snap, null, 2));
    return;
  }
  console.log(renderHumanStatus(snap, { board: loadBoard(td), teamDir: td }));
}

function aipetHandoffOut(repo, e, { live = false } = {}) {
  const hook = path.resolve(__dirname, '..', '..', 'adapters', 'aipet', 'handoff.mjs');
  if (!fs.existsSync(hook) || !e.briefPath) return null;
  const mode = live ? '--live' : '--dry-run';
  const r = spawnSync(
    process.execPath,
    [hook, 'out', '--brief', e.briefPath, '--host', e.host || 'generic', '--id', e.id, '--repo', repo, mode],
    { encoding: 'utf8', windowsHide: true },
  );
  return r.stdout?.trim() || r.stderr?.trim() || null;
}

function cmdEngage(repo, args) {
  const td = teamDir(repo);
  ensureEngagements(td);
  const sub = args[0];
  const rest = args.slice(1);

  if (sub === 'list' || !sub) {
    const items = listEngages(td);
    if (!items.length) { console.log('（无外包卡）'); return; }
    for (const e of items) {
      console.log(`${e.id}\t${e.state}\t${e.host}\t${e.title}\tvia=${e.handoffVia}`);
    }
    return;
  }

  if (sub === 'new') {
    const title = argVal(rest, '--title') || rest.find((a) => !a.startsWith('--')) || '';
    const host = argVal(rest, '--host') || argVal(rest, '--to') || 'generic';
    const writeSet = (argVal(rest, '--write') || argVal(rest, '--write-set') || '').split(',').filter(Boolean);
    const id = argVal(rest, '--id') || undefined;
    const item = addDraft(td, { id, title: title || '外包切片', writeSet, host });
    console.log(JSON.stringify(item, null, 2));
    return;
  }

  if (sub === 'out') {
    const id = argVal(rest, '--id') || rest.find((a) => /^E-/.test(a));
    if (!id) { console.error('usage: team engage out --id E-001 [--host x] [--write a,b] [--live]'); process.exitCode = 1; return; }
    const host = argVal(rest, '--host') || undefined;
    const writeSet = (argVal(rest, '--write') || argVal(rest, '--write-set') || '').split(',').filter(Boolean);
    const live = rest.includes('--live');
    const { e: existing } = getEngage(td, id);
    const resume = live && existing.state === 'out' && !existing.handoffFile
      && (!host || host === existing.host)
      && (!writeSet.length || JSON.stringify(writeSet) === JSON.stringify(existing.writeSet));
    let e = resume
      ? existing
      : engageOut(td, id, { host, writeSet: writeSet.length ? writeSet : undefined });
    if (resume) assertEngageLease(td, e);
    const hookRaw = aipetHandoffOut(repo, e, { live });
    let aipetHandoff = null;
    try {
      aipetHandoff = hookRaw ? JSON.parse(hookRaw) : null;
    } catch {
      aipetHandoff = { parseError: true, raw: hookRaw };
    }
    if (live) {
      const file = aipetHandoff?.ipc?.handoffFile;
      if (!file || !fs.existsSync(file)) {
        console.error('engage out --live failed: HANDOFF file missing; engage already out — re-run handoff or check adapters/aipet/handoff.mjs');
        process.exitCode = 2;
        console.log(JSON.stringify({ engage: e, aipetHandoff }, null, 2));
        return;
      }
      e = engageStampHandoff(td, id, { handoffFile: file, note: 'live handoff ok' });
    }
    console.log(JSON.stringify({ engage: e, aipetHandoff }, null, 2));
    return;
  }

  if (sub === 'returned') {
    const id = argVal(rest, '--id') || rest.find((a) => /^E-/.test(a));
    if (!id) { console.error('usage: team engage returned --id E-001'); process.exitCode = 1; return; }
    const e = engageMarkReturned(td, id);
    const nextSteps = [`team engage deliver --id ${id}`, `team engage in --id ${id}`];
    console.log(JSON.stringify({ engage: e, nextSteps, note: '已交回；下一步 deliver → in' }, null, 2));
    return;
  }

  if (sub === 'start') {
    const id = argVal(rest, '--id');
    const e = engageMarkInProgress(td, id);
    console.log(JSON.stringify(e, null, 2));
    return;
  }

  if (sub === 'deliver') {
    const id = argVal(rest, '--id');
    const e = engageDeliver(td, id, { note: argVal(rest, '--note') || '' });
    console.log(JSON.stringify(e, null, 2));
    return;
  }

  if (sub === 'in') {
    const id = argVal(rest, '--id');
    if (!id) { console.error('usage: team engage in --id E-001 [--gate cmd] [--integrate] [--reject --reason ...]'); process.exitCode = 1; return; }
    const { e } = getEngage(td, id);
    if (e.state !== 'delivered' && e.state !== 'out' && e.state !== 'in_progress') {
      // allow deliver then in in one step from out/in_progress
      if (e.state === 'draft') {
        console.error('engage still draft — out first');
        process.exitCode = 2;
        return;
      }
    }
    if (e.state === 'out' || e.state === 'in_progress') {
      engageDeliver(td, id, { note: 'auto-deliver on in' });
    }
    if (rest.includes('--reject')) {
      const reason = argVal(rest, '--reason') || 'rejected on in';
      const rej = engageReject(td, id, { reason });
      console.log(JSON.stringify(rej, null, 2));
      return;
    }
    const gate = argVal(rest, '--gate') || DEFAULT_GATE;
    const logFile = path.join(td, 'logs', `engage-${id}-${Date.now().toString(36)}.log`);
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const gr = spawnSync(gate, { shell: true, cwd: repo, encoding: 'utf8', windowsHide: true });
    fs.writeFileSync(logFile, `${gr.stdout || ''}\n${gr.stderr || ''}`, 'utf8');
    if (gr.status !== 0) {
      const rej = engageReject(td, id, { reason: `gate failed exit ${gr.status}` });
      console.log(JSON.stringify({ engage: rej, gateExit: gr.status, logFile }, null, 2));
      process.exitCode = 3;
      return;
    }
    const acc = engageAccept(td, id, { note: 'gate ok' });
    release(td, engageLeaseOwner(acc));
    if (rest.includes('--integrate') && acc.nodeId) {
      enqueue(td, acc.nodeId, gate);
      const item = runHead(td, repo);
      if (item?.state === 'accepted') {
        const board = loadBoard(td);
        try { setState(board, acc.nodeId, 'done'); saveBoard(td, board); } catch { /* */ }
      }
      console.log(JSON.stringify({ engage: acc, integrate: item }, null, 2));
      return;
    }
    console.log(JSON.stringify(acc, null, 2));
    return;
  }

  console.error('engage subcommands: new|out|start|deliver|in|list');
  process.exitCode = 1;
}

function cmdPlan(repo, goal, { mode = 'new', template = null } = {}) {
  const td = teamDir(repo);
  if (!fs.existsSync(td)) cmdInit(repo, []);
  const board = loadBoard(td);
  const charter = JSON.parse(fs.readFileSync(path.join(td, 'charter.json'), 'utf8'));
  charter.title = path.basename(repo);
  charter.confirmed = false;

  if (mode === 'takeover') {
    const tpl = getTemplate(template || 'pintu');
    charter.goal = goal || tpl.defaultGoal;
    applyTakeoverTemplate(board, tpl, { addNode });
    // drop greenfield stage lines if present (takeover replaces planning stages)
    for (const id of ['ws-select', 'ws-req', 'ws-sched']) {
      const i = board.nodes.findIndex((n) => n.id === id);
      if (i >= 0) board.nodes.splice(i, 1);
    }
    saveBoard(td, board);
    fs.writeFileSync(path.join(td, 'charter.json'), JSON.stringify(charter, null, 2) + '\n');
    fs.writeFileSync(
      path.join(td, 'OWNERSHIP.json'),
      JSON.stringify(
        {
          version: 2,
          template: tpl.id,
          modules: Object.fromEntries(tpl.workstreams.map((w) => [w.id, w.writeSet])),
          note: '能力线写集；重叠不可并行 claim',
        },
        null,
        2,
      ) + '\n',
    );
    const sess = refreshSessions(td);
    console.log(`接管模板：${tpl.title}（${tpl.id}）`);
    console.log(treeLines(board));
    console.log(`已写 .team/sessions.json（${sess.sessions.length}）`);
    console.log('确认：team confirm');
    return;
  }

  charter.goal = goal;
  fs.writeFileSync(path.join(td, 'charter.json'), JSON.stringify(charter, null, 2) + '\n');
  const streams = [
    { id: 'ws-select', title: '选型', role: 'L2_workstream' },
    { id: 'ws-req', title: '需求分析', role: 'L2_workstream' },
    { id: 'ws-sched', title: '工期排期', role: 'L2_workstream' },
  ];
  for (const s of streams) {
    if (!board.nodes.some((n) => n.id === s.id)) {
      addNode(board, { ...s, parentId: 'pm', state: 'ready' });
    }
  }
  saveBoard(td, board);
  const sess = refreshSessions(td);
  console.log('已规划团队（待赞助人确认章程）:');
  console.log(treeLines(board));
  console.log(`已写 .team/sessions.json（${sess.sessions.length} 会话标签）— DSH 降级可读此清单`);
  console.log('确认：team confirm');
}

function cmdTakeover(repo, args) {
  const name = args[0] || argVal(args, '--template') || 'pintu';
  if (name === '--list' || args.includes('--list')) {
    console.log(listTemplates().join('\n'));
    return;
  }
  const goal = argVal(args, '--goal') || args.slice(1).filter((a) => !a.startsWith('--')).join(' ');
  return cmdPlan(repo, goal, { mode: 'takeover', template: name });
}

function cmdConfirm(repo) {
  const td = teamDir(repo);
  const p = path.join(td, 'charter.json');
  if (!fs.existsSync(p)) {
    console.error('no charter — run team init / plan');
    process.exitCode = 1;
    return;
  }
  const charter = JSON.parse(fs.readFileSync(p, 'utf8'));
  charter.confirmed = true;
  fs.writeFileSync(p, JSON.stringify(charter, null, 2) + '\n');
  console.log('章程已确认（charter.confirmed=true）');
}

/** Minimal claim: acquire lease + mark node in_progress */
function cmdClaim(repo, args) {
  const td = teamDir(repo);
  const nodeId = argVal(args, '--node');
  const paths = (argVal(args, '--paths') || '').split(',').filter(Boolean);
  const owner = argVal(args, '--owner') || nodeId;
  if (!nodeId || !paths.length) {
    console.error('usage: team claim --node <id> --paths a,b [--owner <id>]');
    process.exitCode = 1;
    return;
  }
  const board = loadBoard(td);
  const n = board.nodes.find((x) => x.id === nodeId);
  if (!n) {
    console.error(`missing node: ${nodeId}`);
    process.exitCode = 1;
    return;
  }
  const lease = acquire(td, { ownerId: owner, paths, reason: `claim ${nodeId}` });
  if (!n.writeSet?.length) n.writeSet = [...paths];
  setState(board, nodeId, 'in_progress');
  saveBoard(td, board);
  refreshSessions(td);
  console.log(JSON.stringify({ claimed: nodeId, lease }, null, 2));
}

/** Minimal submit: enqueue + run gate + mark done */
function cmdSubmit(repo, args) {
  const td = teamDir(repo);
  const nodeId = argVal(args, '--node');
  const gate = argVal(args, '--gate') || DEFAULT_GATE;
  if (!nodeId) {
    console.error('usage: team submit --node <id> [--gate cmd]');
    process.exitCode = 1;
    return;
  }
  const board = loadBoard(td);
  setState(board, nodeId, 'pending_integrate');
  saveBoard(td, board);
  enqueue(td, nodeId, gate);
  const item = runHead(td, repo);
  if (item?.state === 'accepted') {
    const b = loadBoard(td);
    setState(b, nodeId, 'done');
    saveBoard(td, b);
    release(td, nodeId);
    refreshSessions(td);
  }
  console.log(JSON.stringify(item, null, 2));
  if (item?.state !== 'accepted') process.exitCode = 3;
}

function cmdSessions(repo, args) {
  const td = teamDir(repo);
  const sub = args[0];
  if (sub === 'open') {
    const rest = args.slice(1);
    const host = argVal(rest, '--host') || 'both';
    const dryRun = rest.includes('--dry-run');
    const doSpawn = rest.includes('--spawn') || !dryRun;
    const ids = (argVal(rest, '--ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const proof = openSessions(repo, {
      host,
      dryRun,
      spawn: dryRun ? false : doSpawn,
      ids: ids.length ? ids : null,
    });
    console.log(JSON.stringify(proof, null, 2));
    if (!proof.ok) process.exitCode = 2;
    return;
  }
  const s = refreshSessions(td);
  console.log(JSON.stringify(s, null, 2));
}

function cmdRun(repo, args) {
  const td = teamDir(repo);
  const once = args.includes('--once');
  const auto = args.includes('--auto');
  const asJson = args.includes('--json');
  const doSpawn = args.includes('--spawn');
  const host = argVal(args, '--host') || 'both';
  const hook = argVal(args, '--hook');
  const gate = argVal(args, '--gate') || DEFAULT_GATE;
  const result = runLoop(repo, td, { once, auto, hook, gate, spawn: doSpawn, host });
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.ok) {
    if (result.reason === 'no_team') console.log('无 .team — 先 team init');
    else if (result.reason === 'charter_unconfirmed') console.log('章程未确认 — 赞助人执行: team confirm');
    else console.log(JSON.stringify(result, null, 2));
  } else {
    for (const s of result.steps) {
      if (s.action === 'claim' || s.action === 'claim_work_submit') {
        console.log(`claimed ${s.nodeId} paths=${(s.paths || []).join(',')}`);
        if (s.files?.hintFile) console.log(`  work hint: ${s.files.hintFile}`);
        if (s.submit) console.log(`  submit → ${s.submit.state}`);
      } else if (s.action === 'work' || s.action === 'work_submit') {
        console.log(`work ${s.nodeId}${s.submit ? ` → submit ${s.submit.state}` : ' (packet refreshed)'}`);
      } else if (s.action === 'integrate') {
        console.log(`integrate ${s.nodeId} → ${s.result?.state}`);
      } else if (s.action === 'idle') {
        console.log('idle — 无待执行节点');
      } else if (s.action === 'blocked' || s.action === 'claim_skip') {
        console.log(`${s.action}: ${s.note || s.nodeId || ''} ${s.holder || ''}`);
      } else if (s.action?.includes('hook_failed')) {
        console.log(`hook failed on ${s.nodeId}: ${(s.hook?.stderr || s.hook?.stdout || '').slice(0, 200)}`);
      } else {
        console.log(`${s.action}: ${s.nodeId || s.note || ''}`);
      }
    }
    console.log(`advanced=${result.advanced} remaining=${result.remaining} leases=${result.leases}`);
  }
  if (!result.ok) process.exitCode = 2;
  else if (result.steps.some((s) => String(s.action).includes('hook_failed') || s.submit?.state === 'failed')) {
    process.exitCode = 3;
  }
}

function requireTeam(repo) {
  const td = teamDir(repo);
  if (!fs.existsSync(td)) {
    console.error('no .team — run team init');
    process.exitCode = 2;
    return null;
  }
  return td;
}

function cmdIntake(repo, args) {
  if (!requireTeam(repo)) return;
  const result = intakeGoal(repo, teamDir(repo), {
    goal: argVal(args, '--goal'),
    title: argVal(args, '--title') || '',
    acceptance: argAll(args, '--accept'),
    nonGoals: argAll(args, '--non-goal'),
    revise: args.includes('--revise'),
    verdict: argVal(args, '--verdict') || '',
    reason: argVal(args, '--reason') || '',
    risk: argVal(args, '--risk') || '',
    scope: argVal(args, '--scope') || '',
    irreversible: args.includes('--irreversible'),
    conflict: args.includes('--conflict'),
    decide: args.includes('--decide') || !!argVal(args, '--verdict'),
  });
  console.log(JSON.stringify(result, null, 2));
}

function cmdScan(repo) {
  if (!requireTeam(repo)) return;
  console.log(JSON.stringify(scanRepo(repo, teamDir(repo)), null, 2));
}

function cmdModules(repo, args) {
  if (!requireTeam(repo)) return;
  const sub = args[0];
  if (sub === 'plan') {
    const deps = (argVal(args, '--deps') || '').split(',').map((s) => s.trim()).filter(Boolean);
    console.log(JSON.stringify(planModule(teamDir(repo), {
      id: argVal(args, '--id') || '',
      title: argVal(args, '--title'),
      deliverable: argVal(args, '--deliverable') || '',
      paths: (argVal(args, '--paths') || '').split(',').map((s) => s.trim()).filter(Boolean),
      readPath: argVal(args, '--read') || '',
      repo,
      deps,
    }), null, 2));
    return;
  }
  if (sub === 'list') {
    const snap = buildStatusJson(repo, teamDir(repo));
    console.log(JSON.stringify({
      parent: snap.board.parent,
      modules: snap.modules,
    }, null, 2));
    return;
  }
  if (sub === 'dispatch') {
    const td = teamDir(repo);
    const out = dispatchModules(repo, td, {
      dotMode: argVal(args, '--dot-mode') || '',
      host: argVal(args, '--host') || 'generic',
      routerHost: argVal(args, '--router-host') || undefined,
      mode: argVal(args, '--mode') || '',
      tier: argVal(args, '--tier') || undefined,
      model: argVal(args, '--model') || '',
      dryRun: args.includes('--dry-run'),
      spawn: args.includes('--spawn'),
      launch: args.includes('--launch'),
      codeRepo: argVal(args, '--code-repo') || undefined,
      ids: (argVal(args, '--ids') || '').split(',').map((s) => s.trim()).filter(Boolean),
      force: args.includes('--force'),
      maxWip: maxWipArg(args),
      managerSessionId: process.env.CODEX_THREAD_ID,
    });
    if (args.includes('--wait') && !args.includes('--dry-run')) {
      const headlessIds = (out.dispatched || []).filter((d) => d.mode === 'headless' && d.workerId).map((d) => d.workerId);
      if (headlessIds.length) {
        const timeoutSec = Number(argVal(args, '--timeout-sec')) || 600;
        out.waited = waitForLiveWorkers(td, { workerIds: headlessIds, timeoutMs: timeoutSec * 1000 });
      }
    }
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (sub === 'cancel') {
    console.log(JSON.stringify(cancelModule(teamDir(repo), argVal(args, '--id')), null, 2));
    return;
  }
  console.error('usage: team modules plan|list|dispatch|cancel');
  process.exitCode = 1;
}

function cmdDecide(repo, args) {
  if (!requireTeam(repo)) return;
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === 'feasibility') {
    console.log(JSON.stringify(decideFeasibility(teamDir(repo), {
      verdict: argVal(rest, '--verdict') || '',
      reason: argVal(rest, '--reason') || '',
      risk: argVal(rest, '--risk') || '',
      scope: argVal(rest, '--scope') || '',
      irreversible: rest.includes('--irreversible'),
      conflict: rest.includes('--conflict'),
    }), null, 2));
    return;
  }
  if (sub === 'request') {
    console.log(JSON.stringify(decideRequest(teamDir(repo), {
      id: argVal(rest, '--id') || '',
      moduleId: argVal(rest, '--module') || '',
      kind: argVal(rest, '--kind') || '',
      summary: argVal(rest, '--summary') || '',
      from: argVal(rest, '--from') || '',
      verdict: argVal(rest, '--verdict') || '',
      reason: argVal(rest, '--reason') || '',
      worker: argVal(rest, '--worker') || '',
      session: argVal(rest, '--session') || '',
      sponsorOk: rest.includes('--sponsor-ok'),
    }), null, 2));
    return;
  }
  if (sub === 'accept') {
    console.log(JSON.stringify(decideAccept(repo, teamDir(repo), {
      moduleId: argVal(rest, '--module') || '',
      met: argAll(rest, '--met'),
      missing: argAll(rest, '--missing'),
      conclusion: argVal(rest, '--conclusion') || '',
      deliverable: argVal(rest, '--deliverable') || '',
      ticketId: argVal(rest, '--ticket') || '',
      host: argVal(rest, '--host') || '',
      score: argVal(rest, '--score'),
      fixups: argVal(rest, '--fixups'),
      managerSessionId: process.env.CODEX_THREAD_ID,
    }), null, 2));
    return;
  }
  if (sub === 'manager') {
    console.log(JSON.stringify(registerAcceptanceManager(teamDir(repo), {
      ticketId: argVal(rest, '--ticket'),
      sessionId: argVal(rest, '--session') || undefined,
    }), null, 2));
    return;
  }
  if (sub === 'show') {
    console.log(JSON.stringify(showDecision(teamDir(repo)), null, 2));
    return;
  }
  if (sub === 'set') {
    console.log(JSON.stringify(setPolicy(teamDir(repo), {
      passLine: argVal(rest, '--pass-line'),
      mustAsk: argVal(rest, '--must-ask') || '',
      threshold: argVal(rest, '--threshold') || '',
      profile: argVal(rest, '--profile') || '',
      zcodeRouterModel: optVal(rest, '--zcode-router'),
      zcodeRouterThought: optVal(rest, '--zcode-router-thought'),
      zcodeWorkerModel: optVal(rest, '--zcode-worker'),
      zcodeWorkerThought: optVal(rest, '--zcode-worker-thought'),
      clearZcodeRouter: rest.includes('--clear-zcode-router'),
      clearZcodeWorker: rest.includes('--clear-zcode-worker'),
      codexRouterModel: optVal(rest, '--codex-router'),
      codexRouterThought: optVal(rest, '--codex-router-thought'),
      codexWorkerModel: optVal(rest, '--codex-worker'),
      codexWorkerThought: optVal(rest, '--codex-worker-thought'),
      clearCodexRouter: rest.includes('--clear-codex-router'),
      clearCodexWorker: rest.includes('--clear-codex-worker'),
    }), null, 2));
    return;
  }
  console.error('usage: team decide feasibility|request|accept|manager|show|set');
  console.error('  set [--pass-line n] [--threshold name] [--zcode-router <model>] [--zcode-router-thought <level>] [--zcode-worker <model>] [--zcode-worker-thought <level>] [--clear-zcode-router] [--clear-zcode-worker] [--codex-router <model>] [--codex-router-thought <level>] [--codex-worker <model>] [--codex-worker-thought <level>] [--clear-codex-router] [--clear-codex-worker]');
  process.exitCode = 1;
}

function cmdGit(repo, args) {
  const td = requireTeam(repo);
  if (!td) return;
  const sub = args[0];
  if (sub === 'status') {
    console.log(JSON.stringify(gitStatus(repo), null, 2));
    return;
  }
  if (sub === 'land') {
    const rest = args.slice(1);
    const irreversible = ['--force', '--force-push', '--rewrite', '--delete-history', '--reset-hard']
      .some((flag) => rest.includes(flag));
    const maxRaw = argVal(rest, '--max-diverge');
    const result = gitLand(repo, td, {
      moduleId: argVal(rest, '--module') || '',
      into: argVal(rest, '--into') || '',
      gate: argVal(rest, '--gate') || '',
      message: argVal(rest, '--message') || '',
      bounce: rest.includes('--bounce'),
      keepFlask: rest.includes('--keep-flask'),
      irreversible,
      maxDiverge: maxRaw === '' ? undefined : Number(maxRaw),
    });
    console.log(JSON.stringify(result, null, 2));
    if (!result.merged) process.exitCode = 1;
    return;
  }
  console.error('usage: team git status | team git land --module <id> [--into main] [--gate cmd] [--message 一行] [--bounce]');
  process.exitCode = 1;
}

function cmdRouter(repo, args) {
  const td = requireTeam(repo);
  if (!td) return;
  const sub = args[0];
  if (sub === 'handoff') {
    const proof = handoffRouter(repo, td, { host: argVal(args, '--host') || '' });
    console.log(JSON.stringify(proof, null, 2));
    return;
  }
  console.error('usage: team router handoff [--host codex|zcode|cursor|dsh|claude|chatgpt]');
  process.exitCode = 1;
}

function cmdFlasks(repo, args) {
  const sub = args[0] && !args[0].startsWith('--') ? args[0] : 'list';
  if (sub === 'list') {
    const res = listFlasks(repo);
    if (args.includes('--json')) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (!res.ok) {
      console.error(res.reason || '非 git 仓库');
      process.exitCode = 1;
      return;
    }
    console.log(`主仓库：${res.mainRepo}`);
    console.log(`集中反应瓶架：${res.flasksRoot}`);
    if (!res.flasks.length) {
      console.log('当前无挂载的反应瓶工作树。');
      return;
    }
    for (const f of res.flasks) {
      const flag = !f.exists ? 'missing' : (f.dirty ? `dirty(${f.dirtyCount})` : 'clean');
      console.log(`  [${f.kind}] ${f.branch} · ${flag} · ${f.path}`);
    }
    return;
  }
  if (sub === 'prune' || sub === 'clean') {
    const res = pruneFlasks(repo, {
      into: argVal(args, '--into') || 'main',
      dryRun: args.includes('--dry-run'),
      includeExternal: args.includes('--include-external'),
    });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }
  console.error('usage: schlenk flasks [list|prune] [--into main] [--dry-run] [--include-external] [--json]');
  process.exitCode = 1;
}

function cmdInbox(repo, args) {
  const td = requireTeam(repo);
  if (!td) return;
  const sub = args[0] && !args[0].startsWith('--') ? args[0] : 'peek';
  const snap = buildStatusJson(repo, td);
  if (sub === 'peek') {
    const res = peekInbox(td, { personQueue: snap.personQueue });
    if (args.includes('--json')) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      if (res.barrier.note) console.log(res.barrier.note);
      if (!res.items.length) console.log('收件箱为空。');
      for (const item of res.items) {
        console.log(`  [${item.kind}] ${item.ticketId} ${item.title} · ${item.conclusion || item.gap}`);
      }
    }
    return;
  }
  if (sub === 'drain') {
    const res = drainInbox(td, {
      personQueue: snap.personQueue,
      force: args.includes('--force'),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.error('usage: schlenk inbox [peek|drain] [--force] [--json]');
  process.exitCode = 1;
}

function cmdDeliver(repo, args) {
  const td = teamDir(repo);
  if (!fs.existsSync(td)) {
    console.error('no .team — run team init');
    process.exitCode = 1;
    return;
  }
  if (args[0] !== 'pack') {
    console.error('usage: team deliver pack');
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify(deliverPack(repo, td), null, 2));
}

function cmdAtlas(repo, args) {
  const td = requireTeam(repo);
  if (!td) return;
  const sub = args[0] && !args[0].startsWith('--') ? args[0] : 'status';
  const rest = args[0] && !args[0].startsWith('--') ? args.slice(1) : args;
  const asJson = rest.includes('--json');

  if (sub === 'scan') {
    const paths = (argVal(rest, '--paths') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const res = scanAtlas(repo, td, { paths });
    if (asJson) console.log(JSON.stringify(res, null, 2));
    else console.log(`Atlas 扫描完成：总计 ${res.total} 个源码文件（鲜活语义 ${res.freshSemantic} / 过期 ${res.staleSemantic} / 仅骨架 ${res.skeletonOnly}）。`);
    return;
  }
  if (sub === 'status') {
    const res = atlasStatus(repo, td);
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else if (!res.exists) {
      console.log('尚未建立 .team/atlas.jsonl（可运行 slk atlas scan 零成本扫描静态骨架）。');
    } else {
      console.log(`Atlas 状态：共 ${res.total} 条（鲜活语义 ${res.freshSemantic} / 语义过期 ${res.staleSemantic} / 待补语义骨架 ${res.skeletonOnly} / 磁盘缺失 ${res.missingOnDisk}）`);
    }
    return;
  }
  if (sub === 'set') {
    const relPath = argVal(rest, '--path');
    const F = rest.includes('--f') ? argVal(rest, '--f') : undefined;
    const S = rest.includes('--s') ? argVal(rest, '--s') : undefined;
    const R = rest.includes('--r') ? argVal(rest, '--r').split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const A = rest.includes('--a') ? argVal(rest, '--a').split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const res = setAtlasEntry(repo, td, { path: relPath, F, S, R, A });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (sub === 'check') {
    const paths = (argVal(rest, '--paths') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const res = checkAtlasImpact(repo, td, {
      changedPaths: paths,
      branch: argVal(rest, '--branch') || '',
      base: argVal(rest, '--into') || 'main',
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (sub === 'context') {
    const paths = (argVal(rest, '--paths') || '').split(',').map((s) => s.trim()).filter(Boolean);
    const res = readAtlasCodeContext(repo, td, paths, argVal(rest, '--read') || null);
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.error('usage: schlenk atlas scan|status|set|check|context [--json]');
  process.exitCode = 1;
}

function cmdFanout(repo, args) {
  const td = requireTeam(repo);
  if (!td) return;
  const sub = args[0] && !args[0].startsWith('--') ? args[0] : 'run';
  if (sub === 'list') {
    console.log(JSON.stringify(listFanoutGroups(td), null, 2));
    return;
  }
  if (sub === 'pick') {
    const rest = args.slice(1);
    const res = pickFanoutWinner(repo, td, {
      groupId: argVal(rest, '--group'),
      winnerTicketId: argVal(rest, '--winner'),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const rest = sub === 'run' && args[0] === 'run' ? args.slice(1) : args;
  const title = argVal(rest, '--title');
  const goal = argVal(rest, '--goal') || '';
  const slices = (argVal(rest, '--slices') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const raceN = Number(argVal(rest, '--race')) || 0;
  if (!title || (!slices.length && raceN < 2)) {
    console.error('usage: schlenk fanout --title "..." [--goal "..."] (--slices "a,b" | --race 2) [--host auto] [--mode auto|headless|subagent] [--dry-run] [--wait]');
    process.exitCode = 1;
    return;
  }
  const mode = slices.length ? 'shard' : 'race';
  const items = slices.length
    ? slices.map((slice, idx) => ({ idx: idx + 1, slice, paths: [slice] }))
    : Array.from({ length: raceN }, (_, idx) => ({
      idx: idx + 1,
      slice: `race-${idx + 1}`,
      paths: (argVal(rest, '--paths') || '').split(',').map((s) => s.trim()).filter(Boolean),
    }));

  const host = argVal(rest, '--host') || 'auto';
  const dispatchMode = argVal(rest, '--mode') || '';
  const dryRun = rest.includes('--dry-run');
  const seedTicketId = argVal(rest, '--seed') || '';
  const entries = [];
  const load = {};
  const usedRaceHosts = [];
  const headlessWorkerIds = [];

  for (const item of items) {
    const baseOpts = {
      title: `${title} [${item.slice}]`,
      goal: mode === 'shard' ? `${goal ? goal + ' ' : ''}本分片目标：${item.slice}`.trim() : goal,
      worker: `w-fo-${Date.now().toString(36).slice(-4)}-${item.idx}`,
      session: `${title}-${item.slice}`,
      host,
      load,
      mode: dispatchMode,
      paths: item.paths,
      seedTicketId,
      dryRun,
      force: rest.includes('--force'),
      maxWip: maxWipArg(rest),
      codeRepo: argVal(rest, '--code-repo') || undefined,
    };
    let proof;
    if (mode === 'race' && host === 'auto' && usedRaceHosts.length) {
      proof = dispatchTicket(repo, td, { ...baseOpts, exclude: [...usedRaceHosts] });
    } else {
      proof = dispatchTicket(repo, td, baseOpts);
    }
    if (proof.host) {
      load[proof.host] = (load[proof.host] || 0) + 1;
      if (mode === 'race') usedRaceHosts.push(proof.host);
    }
    if (proof.mode === 'headless' && proof.worker?.id) headlessWorkerIds.push(proof.worker.id);
    entries.push({
      ticketId: proof.ticket.id,
      workerId: proof.worker.id,
      host: proof.host,
      mode: proof.mode,
      slice: item.slice,
      branch: proof.headless?.branch || proof.subagent?.branch || '',
      cwd: proof.headless?.cwd || proof.subagent?.cwd || '',
    });
  }

  const group = dryRun ? { id: 'FO-DRY', mode, title, goal, status: 'dry-run', entries } : createFanoutGroup(td, { mode, title, goal, entries });
  let waited = null;
  if (rest.includes('--wait') && !dryRun && headlessWorkerIds.length) {
    const timeoutSec = Number(argVal(rest, '--timeout-sec')) || 600;
    waited = waitForLiveWorkers(td, { workerIds: headlessWorkerIds, timeoutMs: timeoutSec * 1000 });
  }
  console.log(JSON.stringify({ ok: true, group, ...(waited ? { waited } : {}) }, null, 2));
}

function cmdCooldowns(repo, args) {
  const td = requireTeam(repo);
  if (!td) return;
  const sub = args[0] && !args[0].startsWith('--') ? args[0] : 'list';
  if (sub === 'clear') {
    const host = argVal(args.slice(1), '--host');
    if (!host) {
      console.error('usage: schlenk cooldowns clear --host <id>');
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(clearHostCooldown(td, host), null, 2));
    return;
  }
  console.log(JSON.stringify({ ok: true, cooldowns: listCooldowns(td) }, null, 2));
}

function cmdTelemetry(repo) {
  const td = requireTeam(repo);
  if (!td) return;
  console.log(JSON.stringify({ ok: true, telemetry: summarizeTelemetry(td) }, null, 2));
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  try {
    if (!cmd || cmd === '-h' || cmd === '--help') return usage();
    // 任何位置带 -h/--help 都只打印用法：绝不因为误带 --help 而执行 confirm / intake / dispatch 等写操作。
    if (args.includes('-h') || args.includes('--help')) return usage();
    if (cmd === 'rules') {
      const rules = JSON.parse(fs.readFileSync(new URL('../pm-rules.json', import.meta.url), 'utf8'));
      console.log(JSON.stringify(rules));
      return;
    }
    const repo = findRepo();
    if (cmd === 'init') return cmdInit(repo, args.slice(1));
    if (cmd === 'status') return cmdStatus(repo, args.slice(1));
    if (cmd === 'plan') {
      const rest = args.slice(1);
      const mode = argVal(rest, '--mode') || 'new';
      const template = argVal(rest, '--template') || null;
      const goalParts = [];
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i] === '--mode' || rest[i] === '--template') { i += 1; continue; }
        goalParts.push(rest[i]);
      }
      const goal = goalParts.join(' ').replace(/^["']|["']$/g, '');
      if (mode !== 'takeover' && !goal) {
        console.error('usage: team plan "<goal>" | team plan --mode takeover --template pintu');
        process.exitCode = 1;
        return;
      }
      return cmdPlan(repo, goal, { mode, template });
    }
    if (cmd === 'takeover') return cmdTakeover(repo, args.slice(1));
    if (cmd === 'confirm') return cmdConfirm(repo);
    if (cmd === 'add') return cmdAdd(repo, args);
    if (cmd === 'claim') return cmdClaim(repo, args);
    if (cmd === 'submit') return cmdSubmit(repo, args);
    if (cmd === 'run') return cmdRun(repo, args.slice(1));
    if (cmd === 'sessions') return cmdSessions(repo, args.slice(1));
    if (cmd === 'lease-acquire') {
      const owner = argVal(args, '--owner');
      const paths = (argVal(args, '--paths') || '').split(',').filter(Boolean);
      const reason = argVal(args, '--reason') || '';
      const lease = acquire(teamDir(repo), { ownerId: owner, paths, reason });
      console.log(JSON.stringify(lease, null, 2));
      return;
    }
    if (cmd === 'lease-release') {
      release(teamDir(repo), argVal(args, '--owner'));
      console.log('released');
      return;
    }
    if (cmd === 'integrate-enqueue') {
      const item = enqueue(teamDir(repo), argVal(args, '--node'), argVal(args, '--gate') || DEFAULT_GATE);
      console.log(JSON.stringify(item, null, 2));
      return;
    }
    if (cmd === 'integrate-run') {
      const item = runHead(teamDir(repo), repo);
      console.log(JSON.stringify(item, null, 2));
      if (item?.state === 'accepted') {
        const board = loadBoard(teamDir(repo));
        try {
          setState(board, item.nodeId, 'done');
          saveBoard(teamDir(repo), board);
          refreshSessions(teamDir(repo));
        } catch { /* synthetic */ }
      }
      return;
    }
    if (cmd === 'engage') return cmdEngage(repo, args.slice(1));
    if (cmd === 'hosts') return cmdHosts(repo, args.slice(1));
    if (cmd === 'ticket') return cmdTicket(repo, args.slice(1));
    if (cmd === 'note') return cmdNote(repo, args.slice(1));
    if (cmd === 'parallel') return cmdParallel(repo, args.slice(1));
    if (cmd === 'intake') return cmdIntake(repo, args.slice(1));
    if (cmd === 'scan') return cmdScan(repo);
    if (cmd === 'modules') return cmdModules(repo, args.slice(1));
    if (cmd === 'decide') return cmdDecide(repo, args.slice(1));
    if (cmd === 'deliver') return cmdDeliver(repo, args.slice(1));
    if (cmd === 'router') return cmdRouter(repo, args.slice(1));
    if (cmd === 'siphon') return cmdRouter(repo, ['handoff', ...args.slice(1)]);
    if (cmd === 'git') return cmdGit(repo, args.slice(1));
    if (cmd === 'distill') return cmdGit(repo, ['land', ...args.slice(1)]);
    if (cmd === 'flasks' || cmd === 'wt') return cmdFlasks(repo, args.slice(1));
    if (cmd === 'inbox') return cmdInbox(repo, args.slice(1));
    if (cmd === 'atlas') return cmdAtlas(repo, args.slice(1));
    if (cmd === 'fanout') return cmdFanout(repo, args.slice(1));
    if (cmd === 'cooldowns') return cmdCooldowns(repo, args.slice(1));
    if (cmd === 'telemetry') return cmdTelemetry(repo, args.slice(1));
    if (cmd === 'wait') {
      const td = requireTeam(repo);
      if (!td) return;
      const rest = args.slice(1);
      const ids = (argVal(rest, '--ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const timeoutSec = Number(argVal(rest, '--timeout-sec')) || 600;
      const res = waitForLiveWorkers(td, { workerIds: ids.length ? ids : null, timeoutMs: timeoutSec * 1000 });
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exitCode = 1;
      return;
    }
    if (cmd === 'project-upgrade' || cmd === 'upgrade-project') {
      const upgradeCli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../adapters/project-upgrade.mjs');
      const r = spawnSync(process.execPath, [upgradeCli, ...args.slice(1)], { stdio: 'inherit', cwd: process.cwd() });
      process.exitCode = r.status ?? 1;
      return;
    }
    usage();
    process.exitCode = 1;
  } catch (e) {
    console.error(e.message || e);
    process.exitCode = e.code === 'LEASE_CONFLICT' || e.code === 'BAD_ENGAGE_STATE' ? 3 : 1;
  }
}

main();
