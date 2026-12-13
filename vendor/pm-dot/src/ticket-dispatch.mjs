import { dotChoice, dotPlan, registerDot, denyOtherLaunch } from './dot-dispatch.mjs';
/**
 * Router one-shot dispatch: create Ticket → assign Worker → materialize named
 * session pack → execute in the selected mode.
 *
 * 执行模式（--mode，默认 auto）：
 *   subagent  原生子智能体：只建工作树、写 brief JSON 与提示词文件，不启动外部进程
 *   headless  后台 CLI：按能力/额度路由，后台启动；失败按排名顺延
 *   manual    人工兜底：没有可后台宿主时才提示新开 Worker 会话
 *   auto      subagent → headless → manual
 *
 * 默认不打开任何可见窗口或终端；旧开窗行为只在显式 --spawn 时保留。
 *
 * 模型维度（--model <id>，不改变上面的模式顺序）：显式指定时只在提供该模型的宿主里选，
 * 优先于 --tier；选中模型记进派工凭证（proof.model）与工单（assignment.model / execution.model），
 * 后台启动时按 hosts.<id>.models[].headless > models[].args > 模板 {model} 传给宿主 CLI。
 */
import { loadHosts, inferTier, selectModel, selectDispatchMode, findHostModel } from './host-router.mjs';
import {
  launchWorker,
  launchSubagent,
  hasHeadlessCommand,
  workerBriefPath,
  workerSessionTitle,
  writeWorkerBrief,
} from './host-launch.mjs';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { addNode, loadBoard, saveBoard } from './board.mjs';
import { createTicket, assignTicket, reportTicket, loadTickets, mutateTicket } from './router.mjs';
import { writeSessionsManifest } from './sessions-from-board.mjs';
import { materializeSessionPacks, openHosts } from './spawn-hosts.mjs';
import { loadCodex } from './codex-models.mjs';
import { CODEX_FORK_TURNS, DO_NOT_FORK_TRANSCRIPT, DO_NOT_READ_SKILL, exclusiveSuffix, isRouterPack } from './exclusive-pack.mjs';
import { PM_WORKER_REL, PM_WORKER_TYPE, loadZcode, workerAgentExists } from './zcode-models.mjs';
import { takeoverLine } from '../adapters/aipet/handoff.mjs';
import { checkWipGate } from './anti-tamper.mjs';
import { checkHostCooldown, claimHalfOpenProbe, releaseHalfOpenProbe } from './circuit-breaker.mjs';
import { loadLedger, updateLedger } from './handoff-ledger.mjs';
import { loadLiveWorkers } from './live-stream.mjs';
import { recordTelemetry } from './telemetry.mjs';

const teamCli = fileURLToPath(new URL('../bin/team.mjs', import.meta.url));

function nowIso() {
  return new Date().toISOString();
}

function saveHeadlessLaunch(td, ticketId, codeRepo, launch) {
  mutateTicket(td, ticketId, (ticket) => {
    ticket.launch = {
      codeRepo,
      ok: launch.ok,
      log: launch.log || '',
      cwd: launch.cwd || '',
      sessionTitle: launch.sessionTitle,
    };
  });
}

/** 工单记录宿主、执行模式与工作树/日志，供 relaunch / reroute / status 使用。 */
function saveTicketExecution(td, ticketId, execution) {
  return mutateTicket(td, ticketId, (ticket) => {
    ticket.execution = execution;
    ticket.status = 'assigned';
    if (ticket.assignment) {
      ticket.assignment.status = 'running';
      ticket.assignment.host = execution.host;
      ticket.assignment.mode = execution.mode;
      if (execution.model) ticket.assignment.model = execution.model;
    }
    ticket.updatedAt = nowIso();
  });
}

function sanitizeId(name) {
  return String(name || 'worker')
    .replace(/[<>:"/\\|?*\x00-\x1f\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'worker';
}

function needWorkerModel(hint, extra) {
  const err = new Error(`还没选执行模型。先 team decide set ${hint}，再派工。${extra}`);
  err.code = 'NEED_WORKER_MODEL';
  throw err;
}

function requireExecutionModel(repo, td, host) {
  if (host === 'codex') {
    const slot = loadCodex(td)?.worker;
    if (!slot?.model) {
      needWorkerModel(
        '--codex-worker <model>',
        '不要省略 model，不要用父会话模型。',
      );
    }
    return slot;
  }
  if (host === 'zcode') {
    const slot = loadZcode(td)?.worker;
    if (!slot?.model || !workerAgentExists(repo)) {
      needWorkerModel(
        '--zcode-worker <model>',
        '不要退回 general-purpose，不要继承父会话模型。',
      );
    }
    return slot;
  }
  return null;
}

function workerPromptHint({ ticketId, title, goal, sessionLabel, briefFile }) {
  return [
    `你是命名 Worker 会话「${sessionLabel}」（非 Router）。`,
    `已分派 Ticket ${ticketId}：${title}`,
    `先读取结构化工单 JSON：${briefFile}`,
    goal ? `目标/验收：${goal}` : '',
    '第一步：team status --json；只在租约路径内改文件并 report。',
    `在本工作树分支提交，提交信息以 "${ticketId}:" 开头。不要 push，不要合并到 main。`,
    `回写只许一行：team ticket report --id ${ticketId} --kind progress|ready --conclusion "结论" --gap "缺口" --deliverable 路径`,
    '禁止把实现过程、长日志、代码 diff 回写给 Router。禁止直聊赞助人。',
    '做完 report --kind ready。越界或加需求用 team decide request，不要 --attention 问赞助人。',
    DO_NOT_READ_SKILL,
    DO_NOT_FORK_TRANSCRIPT,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * 预演时也物化 Markdown 工作包，便于 Router 在派工前核对提交口径。
 * 版式与 spawn-hosts.mjs 的 materializeSessionPacks 保持一致（后者还会写 sessions 槽位）。
 */
function writeWorkPack(file, { title, id, role = 'L3_executor', promptHint, promptExtra, host = '' }) {
  const head = [
    `# ${title}`,
    '',
    `> project-team 工作包 · id=${id} · role=${role}`,
    '',
    promptHint || '',
    promptExtra ? `\n${promptExtra}\n` : '',
  ].join('\n');
  const closing = isRouterPack(role)
    ? '读 `.team/SESSIONS.md` 与 `team status`；勿让用户粘贴清单。'
    : exclusiveSuffix(head, { role, host });
  const prompt = [head.trimEnd(), closing, ''].filter((line, i, arr) => !(line === '' && arr[i - 1] === '')).join('\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, prompt, 'utf8');
}

function writeTicketHandoff({ repo, host, ticket, workerId, sessionLabel, promptFile }) {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const latest = path.join(home, '.handoff', 'latest.txt');
  const cache = path.join(home, '.handoff', 'cache');
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(path.dirname(latest), { recursive: true });

  const takeover = takeoverLine(host, sessionLabel);
  const meta = {
    host: host || 'generic',
    kind: 'ticket-dispatch',
    ticketId: ticket.id,
    workerId,
    sessionLabel,
    promptPath: String(promptFile).replace(/\\/g, '/'),
    takeover,
  };
  const body = [
    `# HANDOFF — Worker ${sessionLabel}`,
    `<!-- ai-pet-project:${JSON.stringify({ root: path.resolve(repo) })} -->`,
    `<!-- ai-pet-handoff:${JSON.stringify(meta)} -->`,
    '',
    `> project-team-pm ticket dispatch · host=${meta.host} · ticket=${ticket.id}`,
    '',
    '## Takeover',
    '',
    '```',
    takeover,
    '```',
    '',
    `## 请新开 Worker 会话粘贴`,
    '',
    `在宿主里**新开**名为「${sessionLabel}」的 Worker 会话（不要在 Router/$pm 会话里继续实现），`,
    `打开并粘贴：\`${meta.promptPath}\``,
    '',
    `Ticket：${ticket.id} — ${ticket.title}`,
    ticket.goal ? `Goal：${ticket.goal}` : '',
    '',
    'Router 只盯 status / ask-sponsor；实现由本 Worker 完成。',
    '',
  ]
    .filter((line, i, arr) => !(line === '' && arr[i - 1] === ''))
    .join('\n');

  const target = path.join(cache, `HANDOFF-TICKET-${sanitizeId(ticket.id)}.md`);
  fs.writeFileSync(target, body.replace(/\n{3,}/g, '\n\n'), 'utf8');
  fs.appendFileSync(latest, `${target}\n`, 'utf8');

  const local = path.join(repo, '.team', 'handoff', `TICKET-${sanitizeId(ticket.id)}.md`);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  fs.writeFileSync(local, body.replace(/\n{3,}/g, '\n\n'), 'utf8');

  return { handoffFile: target, localHandoff: local, latestPath: latest, meta, takeover };
}

function canOpenWindow(host) {
  return host === 'cursor' || host === 'dsh' || host === 'both';
}

function routerExtra({ ticket, workerId, host, mode, reason, routing, model }) {
  return [
    '## Router 派工（只读）',
    '',
    `- Ticket: ${ticket.id}`,
    `- Worker: ${workerId}`,
    `- Host: ${host}`,
    `- 执行模式: ${mode}`,
    ...(model?.id ? [`- 模型: ${model.id}${model.label && model.label !== model.id ? `（${model.label}）` : ''}`] : []),
    `- 模式理由: ${reason}`,
    ...(routing ? [`- 派工理由: ${routing.reason}`] : []),
    `- 派工时间: ${nowIso()}`,
    '',
    '本文件是 Worker 工作包。Router/$pm 会话禁止亲自执行本 Ticket。',
  ].join('\n');
}

/**
 * @param {string} repo
 * @param {string} td .team dir
 * @param {{
 *   title: string,
 *   goal?: string,
 *   worker?: string,
 *   session?: string,
 *   host?: string,
 *   routerHost?: string,
 *   mode?: 'auto'|'subagent'|'headless'|'manual',
 *   model?: string,
 *   parent?: string,
 *   paths?: string[],
 *   readPath?: string,
 *   ticketId?: string,
 *   dryRun?: boolean,
 *   spawn?: boolean,
 *   launch?: boolean,
 * }} opts
 */
function occupyHostProbe(td, host, ticketId, probeState) {
  if (!host || !ticketId) return { ok: true };
  const view = checkHostCooldown(td, host, { ticketId });
  if (view.blocked) return { ok: false, reason: view.reason || '宿主熔断冷却中' };
  if (view.probe || view.state === 'half-open') {
    if (!claimHalfOpenProbe(td, host, ticketId)) {
      return { ok: false, reason: '熔断半开探针运行中' };
    }
    probeState?.hosts.add(host);
  }
  return { ok: true, view };
}

function releaseOccupiedProbes(td, ticketId, probeState) {
  if (!ticketId || !probeState) return;
  for (const hostId of probeState.hosts) {
    try { releaseHalfOpenProbe(td, hostId, ticketId); } catch { /* ignore */ }
  }
  probeState.hosts.clear();
}

function dispatchTicketInner(repo, td, opts = {}) {
  const probeState = { ticketId: '', hosts: new Set() };
  try {
    return dispatchTicketCore(repo, td, opts, probeState);
  } catch (err) {
    releaseOccupiedProbes(td, probeState.ticketId, probeState);
    throw err;
  }
}

function dispatchTicketCore(repo, td, opts = {}, probeState = { ticketId: '', hosts: new Set() }) {
  const title = (opts.title || '').trim();
  if (!title) {
    const err = new Error('ticket dispatch requires --title');
    err.code = 'BAD_TICKET';
    throw err;
  }

  const preview = Boolean(opts.dryRun);
  const envNoProcess = process.env.TEAM_OPEN_DRY === '1';
  const noProcess = preview || envNoProcess;
  if (!preview && !opts.force && !opts.reuseTicket) {
    const wip = checkWipGate(td, { maxPendingReview: opts.maxWip });
    if (wip.blocked) {
      const err = new Error(wip.reason);
      err.code = 'WIP_LIMIT';
      throw err;
    }
  }
  const paths = Array.isArray(opts.paths) ? opts.paths.filter(Boolean) : [];
  const cfg = loadHosts(td);
  const explicitMode = String(opts.mode || '').trim().toLowerCase();
  const windowRequested = Boolean(opts.spawn);
  const text = `${title} ${opts.goal || ''}`;
  const requested = String(opts.host || 'generic').trim().toLowerCase();
  const modelId = String(opts.model || '').trim();
  // 宿主能否后台：--model 时看该模型自己的 headless 覆盖 / 模板
  const canBackground = (id, hostCfg) => hasHeadlessCommand(id, hostCfg, modelId ? findHostModel(hostCfg, modelId) : null);

  let selection;
  if (opts.dotMode && requested !== 'dot') throw new Error('--dot-mode 需要指定 --host dot');
  if (requested === 'dot') {
    selection = dotChoice(repo, opts, noProcess);
  } else if (windowRequested) {
    const spawnHost = ['cursor', 'dsh', 'both'].includes(requested) ? requested : 'dsh';
    selection = {
      mode: 'manual',
      host: spawnHost,
      routerHost: '',
      model: modelId ? findHostModel(cfg.hosts[spawnHost] || {}, modelId) : null,
      reason: '显式 --spawn：保留旧开窗行为',
      skipped: [],
      window: true,
    };
  } else {
    selection = selectDispatchMode({
      td,
      mode: explicitMode || (opts.launch ? 'headless' : 'auto'),
      host: opts.host || 'generic',
      routerHost: opts.routerHost || '',
      text,
      paths,
      exclude: opts.exclude || [],
      load: opts.load || {},
      quota: opts.quota,
      tier: opts.tier,
      model: modelId,
      background: canBackground,
    });
  }

  let host = selection.host;
  let routing = selection.routing || null;
  const initialHost = host;
  // pr #14：显式指定 codex / zcode 时必须先选 worker 模型才能派工，不继承父会话模型。
  // 只看请求的宿主：--host auto 由路由决定，不套用这条门禁。
  const workerSlot = requireExecutionModel(repo, td, requested);
  const initialMode = selection.mode;
  const tierInfo = routing?.tierInfo
    || (opts.tier ? { tier: opts.tier, reason: '显式指定', signals: [] } : inferTier({ text, paths }));
  const ranked = routing?.ranking.find((r) => r.host === host);
  // 路由结果带完整模型规格（models[].args / headless 也要传到启动命令）；非路由路径按宿主分档选
  const modelSpec = routing?.modelSpec
    ? { ...routing.modelSpec, effort: ranked?.effort || routing.modelSpec.effort || '' }
    : routing
      ? { id: routing.model, label: routing.modelLabel || '', tier: routing.tier, effort: ranked?.effort || '', provider: ranked?.modelProvider || '' }
      : selection.model
        ? { ...selection.model }
        : selectModel(cfg.hosts[host] || {}, tierInfo.tier, { modelId });
  const parentId = opts.parent || 'pm';

  // 改派（reroute）复用原工单，其余情况新建
  const ticket = opts.reuseTicket
    ? opts.reuseTicket
    : createTicket(td, {
      title,
      goal: opts.goal || '',
      id: opts.ticketId,
      mandate: 'router-dispatch',
      readPath: opts.readPath,
    });

  const board = loadBoard(td);
  const requestedWorkerId = sanitizeId(opts.worker || `w-${workerSessionTitle(opts.session, title)}`);
  let node = board.nodes.find((n) => n.id === requestedWorkerId);
  if (!node) {
    if (!board.nodes.some((n) => n.id === parentId)) {
      const err = new Error(`missing parent session node: ${parentId} (run team init/plan first)`);
      err.code = 'BAD_DISPATCH';
      throw err;
    }
    node = addNode(board, {
      id: requestedWorkerId,
      title: workerSessionTitle(opts.session, title),
      role: 'L3_executor',
      parentId,
      writeSet: paths,
      state: 'ready',
    });
    node.sessionLabel = workerSessionTitle(opts.session, title);
    saveBoard(td, board);
  } else {
    node.sessionLabel = workerSessionTitle(opts.session, title);
    node.title = workerSessionTitle(opts.session, title);
    if (paths.length) node.writeSet = [...paths];
    node.state = node.state === 'draft' ? 'ready' : node.state;
    saveBoard(td, board);
  }
  const workerId = node.id;
  const sessionLabel = node.sessionLabel || workerSessionTitle(opts.session, title);

  writeSessionsManifest(td);

  const assigned = assignTicket(td, {
    ticketId: ticket.id,
    workerId,
    sessionLabel,
  });

  // 记下宿主，供额度失败时改派排除
  mutateTicket(td, ticket.id, (t) => {
    if (t.assignment) {
      t.assignment.host = host;
      t.hostHistory = [...(t.hostHistory || []), host];
    }
    if (opts.seedTicketId) {
      t.seedTicketId = String(opts.seedTicketId);
    }
  });
  if (opts.seedTicketId) assigned.seedTicketId = String(opts.seedTicketId);
  probeState.ticketId = ticket.id;

  const promptHint = workerPromptHint({
    ticketId: ticket.id,
    title: ticket.title,
    goal: ticket.goal,
    sessionLabel,
    briefFile: workerBriefPath(td, assigned),
  });

  let registry = null;
  let pack = null;
  if (preview) {
    pack = {
      promptFile: path.join(repo, '.team', 'dsh-open', `${workerId}.md`),
      dshSlot: null,
      cursorWorkspace: null,
    };
  } else {
    registry = materializeSessionPacks(
      repo,
      [{ id: workerId, label: sessionLabel, role: 'L3_executor', promptHint }],
      { host, promptExtra: routerExtra({ ticket, workerId, host, mode: selection.mode, reason: selection.reason, routing, model: modelSpec }) },
    );
    pack = registry.sessions[0];
  }
  const promptFile = pack?.promptFile || path.join(repo, '.team', 'dsh-open', `${workerId}.md`);

  const brief = { ticket: assigned, writeSet: node.writeSet || [] };
  let mode = selection.mode;
  let modeReason = selection.reason;
  let subagent = null;
  let headless = null;
  let windowSpawn = null;
  const attempts = [];

  function runHeadlessChain(chosenRouting) {
    const order = (chosenRouting?.ranking || []).filter((r) => r.eligible);
    const failures = [];
    if (!order.length) {
      return { ok: false, failures: [{ host: chosenRouting?.host || host, reason: '没有可后台的宿主' }] };
    }
    for (const entry of order) {
      if (!preview) {
        const occupied = occupyHostProbe(td, entry.host, ticket.id, probeState);
        if (!occupied.ok) {
          failures.push({ host: entry.host, reason: occupied.reason });
          continue;
        }
      }
      let res;
      try {
        res = launchWorker({
          host: entry.host,
          hostCfg: cfg.hosts[entry.host] || {},
          links: cfg.worktreeLinks || [],
          ticketId: ticket.id,
          workerId,
          sessionLabel: assigned.assignment.sessionLabel,
          promptFile,
          brief,
          td,
          codeRepo: opts.codeRepo || repo,
          teamCli,
          dryRun: noProcess,
          preview,
          model: entry.modelSpec || { id: entry.model, tier: entry.modelTier, effort: entry.effort },
        });
      } catch (error) {
        if (!preview) {
          releaseHalfOpenProbe(td, entry.host, ticket.id);
          probeState.hosts.delete(entry.host);
        }
        throw error;
      }
      if (res.ok) return { ok: true, host: entry.host, res, failures };
      if (!preview) {
        releaseHalfOpenProbe(td, entry.host, ticket.id);
        probeState.hosts.delete(entry.host);
      }
      failures.push({ host: entry.host, reason: res.reason || '启动失败' });
    }
    return { ok: false, failures };
  }

  if (mode === 'subagent') {
    if (!preview) {
      const occupied = occupyHostProbe(td, host, ticket.id, probeState);
      if (!occupied.ok) {
        const err = new Error(`subagent 模式启动失败：${occupied.reason}`);
        err.code = 'BAD_DISPATCH';
        if (explicitMode === 'subagent') throw err;
        attempts.push({ host, reason: occupied.reason });
        mode = 'headless';
        modeReason = `subagent 半开探针不可用（${occupied.reason}），改用 headless`;
      }
    }
    let res = mode === 'subagent' ? launchSubagent({
      host,
      hostCfg: cfg.hosts[host] || {},
      links: cfg.worktreeLinks || [],
      ticketId: ticket.id,
      workerId,
      sessionLabel: assigned.assignment.sessionLabel,
      promptFile,
      brief,
      td,
      codeRepo: opts.codeRepo || repo,
      teamCli,
      dryRun: noProcess,
      preview,
      model: modelSpec,
    }) : { ok: false, reason: modeReason };
    if (res.ok) {
      subagent = res;
      modeReason = `原生子智能体：${selection.reason}`;
    } else if (mode === 'subagent') {
      if (!preview) {
        releaseHalfOpenProbe(td, host, ticket.id);
        probeState.hosts.delete(host);
      }
      attempts.push({ host, reason: res.reason || '子智能体工作树创建失败' });
      if (explicitMode === 'subagent') {
        const err = new Error(`subagent 模式启动失败：${res.reason}`);
        err.code = 'BAD_DISPATCH';
        throw err;
      }
      // 顺延：同宿主 headless（如果配置了），否则人工兜底。
      let fallback = null;
      if (hasHeadlessCommand(host, cfg.hosts[host], modelId ? findHostModel(cfg.hosts[host] || {}, modelId) : null)) {
        try {
          fallback = selectDispatchMode({
            td,
            mode: 'headless',
            host,
            routerHost: opts.routerHost || '',
            text,
            paths,
            exclude: opts.exclude || [],
            load: opts.load || {},
            quota: opts.quota,
            tier: opts.tier,
            model: modelId,
            background: canBackground,
          });
        } catch {
          fallback = null;
        }
      }
      if (fallback) {
        mode = 'headless';
        routing = fallback.routing;
        Object.assign(modelSpec, fallback.routing.modelSpec || {});
        modeReason = `subagent 不可用（${res.reason}），改用 headless`;
      } else {
        mode = 'manual';
        modeReason = `subagent 不可用（${res.reason}），没有可后台的宿主`;
      }
    }
  }

  if (mode === 'headless') {
    const chain = runHeadlessChain(routing);
    attempts.push(...chain.failures);
    if (chain.ok) {
      headless = { ...chain.res, attempts: [...attempts], selected: chain.host };
      host = chain.host;
      if (chain.host !== selection.host) {
        modeReason = `headless 按排名顺延到 ${chain.host}：${attempts.map((a) => `${a.host}(${a.reason})`).join('；')}`;
      } else {
        modeReason = `后台 CLI：${selection.reason}`;
      }
    } else if (explicitMode === 'headless') {
      const err = new Error(`headless 启动失败：${chain.failures.map((f) => `${f.host}(${f.reason})`).join('；')}`);
      err.code = 'BAD_DISPATCH';
      err.attempts = chain.failures;
      throw err;
    } else {
      mode = 'manual';
      modeReason = `没有可后台的宿主：${chain.failures.map((f) => `${f.host}(${f.reason})`).join('；')}`;
      host = selection.host || host;
    }
  }

  if (windowRequested) {
    mode = 'manual';
    modeReason = selection.reason;
    if (noProcess) {
      windowSpawn = { requested: true, opened: false, reason: preview ? 'dry-run' : 'TEAM_OPEN_DRY', host };
    } else if (canOpenWindow(host)) {
      const reg = registry || materializeSessionPacks(
        repo,
        [{ id: workerId, label: sessionLabel, role: 'L3_executor', promptHint }],
        { host, promptExtra: routerExtra({ ticket, workerId, host, mode, reason: modeReason, routing, model: finalModel }) },
      );
      const opened = openHosts(repo, reg, { host: host === 'both' ? 'both' : host, spawn: true });
      windowSpawn = { requested: true, opened: true, host, launches: opened.launches };
    } else {
      windowSpawn = { requested: true, opened: false, host, reason: `${host} 不能开窗` };
    }
  }

  // 最终宿主/模式/模型可能与初选不同（顺延或降级）：以后台/子智能体实际拿到的为准。
  const finalModel = headless?.model
    ? { ...modelSpec, id: headless.model, label: headless.modelLabel || modelSpec.label, tier: headless.tier || modelSpec.tier, effort: headless.effort || '', provider: headless.modelProvider || modelSpec.provider }
    : subagent?.model
      ? { ...modelSpec, id: subagent.model, label: subagent.modelLabel || modelSpec.label, provider: subagent.modelProvider || modelSpec.provider }
      : modelSpec;

  // 最终宿主/模式可能与初选不同（顺延或降级）：刷新工作包里的派工说明。
  if (!preview && (host !== initialHost || mode !== initialMode)) {
    registry = materializeSessionPacks(
      repo,
      [{ id: workerId, label: sessionLabel, role: 'L3_executor', promptHint }],
      { host, promptExtra: routerExtra({ ticket, workerId, host, mode, reason: modeReason, routing, model: finalModel }) },
    );
    pack = registry.sessions[0];
  }
  // --dry-run 的包此前只有路径；预演时也写出来，供 Router 核对提交与回写口径。
  if (preview) {
    writeWorkPack(promptFile, {
      title: sessionLabel,
      id: workerId,
      promptHint,
      host,
      promptExtra: routerExtra({ ticket, workerId, host, mode, reason: modeReason, routing, model: finalModel }),
    });
  }

  let dot = null, dotPack = null;
  if (mode === 'dot') {
    dotPack = launchSubagent({ host, ticketId: ticket.id, workerId, sessionLabel, promptFile, brief,
      td, codeRepo: opts.codeRepo || repo, teamCli, dryRun: noProcess, preview, model: finalModel, links: cfg.worktreeLinks || [] });
    dot = dotPlan(dotPack, selection.dotMode, noProcess);
  }
  let briefFile = dotPack?.briefFile || headless?.briefFile || subagent?.briefFile;
  if (!briefFile) {
    briefFile = preview
      ? workerBriefPath(td, assigned)
      : writeWorkerBrief({
        ...brief, td, host, cwd: subagent?.cwd || repo, promptFile, teamCli, model: finalModel,
      });
  }

  const handoff = preview || mode !== 'manual' || windowSpawn?.opened
    ? null
    : writeTicketHandoff({ repo, host, ticket: assigned, workerId, sessionLabel, promptFile });

  const execution = {
    mode,
    host,
    reason: modeReason,
    promptFile,
    briefFile,
    cwd: dotPack?.cwd || subagent?.cwd || headless?.cwd || repo,
    ...(dot ? { dot } : {}),
    codeRepo: opts.codeRepo || repo,
    model: finalModel.id || '',
    ...(finalModel.id ? { modelLabel: finalModel.label || '', modelTier: finalModel.tier || '', modelProvider: finalModel.provider || '' } : {}),
    at: nowIso(),
    ...(subagent ? { subagent: { promptFile: subagent.promptFile, cwd: subagent.cwd, branch: subagent.branch } } : {}),
    ...(headless ? { headless: { cwd: headless.cwd, branch: headless.branch, log: headless.log || '' } } : {}),
    ...(windowSpawn ? { window: { opened: windowSpawn.opened } } : {}),
  };
  if (!preview) {
    if (host) occupyHostProbe(td, host, ticket.id, probeState);
    if (headless) saveHeadlessLaunch(td, ticket.id, opts.codeRepo || repo, headless);
    saveTicketExecution(td, ticket.id, execution);
    recordTelemetry(td, {
      event: opts.reuseTicket ? 'reroute' : 'dispatch',
      ticketId: ticket.id,
      host,
      mode,
      model: finalModel.id || '',
    });
  }

  reportTicket(td, {
    ticketId: ticket.id,
    kind: 'note',
    summary: `Worker「${sessionLabel}」已派往 ${host}（${mode}）`.slice(0, 200),
  });

  const ticketLabel = `「${sessionLabel}」（${ticket.id}）`;
  // 模板没有 {model} 时选中的模型不会到达 CLI：管理员必须知道，否则会以为模型已生效
  const modelNotPassed = headless?.ok ? headless.modelNotPassed || null : null;
  const modelWarning = modelNotPassed
    ? `注意：${modelNotPassed.note}`
    : '';
  let humanNext;
  if (dot) {
    humanNext = registerDot(repo, ticket.id, teamCli, dot);
  } else if (subagent?.ok) {
    humanNext = `${ticketLabel}已备好 ${host} 原生子智能体工作包，Router 用 subagent 按 ${subagent.promptFile} 启动，无需开窗或人工粘贴。`;
  } else if (headless?.ok) {
    const start = preview ? '已预演后台派工' : '已提交后台启动';
    const naming = headless.sessionTitle?.status === 'pm-only' ? '。标题已记录在 PM' : '';
    humanNext = `${ticketLabel}${start}到 ${host}${naming}。${modelWarning}`;
  } else if (windowSpawn?.opened) {
    humanNext = `${ticketLabel}已请求 ${host} 打开 Worker 窗口。`;
  } else if (windowSpawn?.requested) {
    humanNext = `${ticketLabel}无法在 ${host} 开窗（${windowSpawn.reason || '宿主不支持'}）；降级人工：请在可用宿主新开同名 Worker 会话，粘贴工作包 ${promptFile} 中的指令。`;
  } else {
    humanNext = `${ticketLabel}降级人工（${modeReason}）：请在 ${host} 新开同名 Worker 会话，粘贴工作包 ${promptFile} 中的指令。`;
  }

  const currentTicket = preview
    ? assigned
    : loadTickets(td).tickets.find((item) => item.id === ticket.id) || assigned;

  const usePmWorker = host === 'zcode';
  if (usePmWorker) {
    humanNext += ` Agent 的 subagent_type 用 ${PM_WORKER_TYPE}，prompt 仍是该短包，不要 forkAssistant。`;
  }
  let codexSpawn = null;
  if (host === 'codex') {
    const slot = workerSlot?.model ? workerSlot : { model: finalModel.id };
    const effort = slot.reasoning_effort ? `、reasoning_effort ${slot.reasoning_effort}` : '';
    humanNext += ` spawn 必须带 fork_turns "${CODEX_FORK_TURNS}"、model ${slot.model}${effort}、message 该短包。禁止省略 model，禁止用父会话模型。`;
    codexSpawn = {
      fork_turns: CODEX_FORK_TURNS,
      model: slot.model,
      message: 'short-pack',
    };
    if (slot.reasoning_effort) codexSpawn.reasoning_effort = slot.reasoning_effort;
  }

  const proof = {
    ok: true,
    action: 'ticket.dispatch',
    role: 'router',
    routerMustNotImplement: true,
    ticket: currentTicket,
    worker: {
      id: workerId,
      sessionLabel,
      nodeId: workerId,
      promptFile,
      briefFile,
      dshSlot: pack?.dshSlot || null,
      cursorWorkspace: pack?.cursorWorkspace || null,
      ...(usePmWorker ? { subagentType: PM_WORKER_TYPE, agentFile: PM_WORKER_REL } : {}),
    },
    ...(usePmWorker
      ? {
          zcode: {
            subagentType: PM_WORKER_TYPE,
            prompt: 'short-pack',
            forkAssistant: false,
          },
        }
      : {}),
    ...(codexSpawn ? { codex: codexSpawn } : {}),
    /** 人类可读的 Markdown 工作包（预演也物化）；结构化工单 JSON 见 worker.briefFile */
    briefFile: promptFile,
    host,
    mode,
    modeReason,
    ...(dot ? { dot } : {}),
    modeSkipped: selection.skipped || [],
    routerHost: selection.routerHost || '',
    routing,
    tier: tierInfo,
    model: finalModel,
    /** 模型到达 CLI 的方式：model-placeholder / args / headless / none（仅 headless 模式有值） */
    modelVia: headless?.modelVia || '',
    /** 选中模型未传给命令行（模板没有 {model}）时的说明；null 表示模型已传、非 headless 模式或未选模型 */
    modelNotPassed,
    subagent: subagent
      ? {
        promptFile: subagent.promptFile,
        prompt: subagent.prompt,
        cwd: subagent.cwd,
        briefFile: subagent.briefFile,
        workerId: subagent.workerId,
        ticketId: ticket.id,
        host: subagent.host,
        branch: subagent.branch,
        model: subagent.model || '',
        modelLabel: subagent.modelLabel || '',
        next: subagent.next,
      }
      : null,
    headless,
    headlessAttempts: attempts,
    execution,
    dryRun: preview,
    noProcess,
    spawn: Boolean(windowSpawn?.opened),
    spawnProof: windowSpawn,
    launch: subagent
      ? { skipped: true, reason: 'subagent（不开窗）', host }
      : headless
        ? { skipped: false, reason: 'headless', host }
        : { skipped: true, reason: modeReason, host },
    handoff,
    needsPaste: mode === 'manual' && !windowSpawn?.opened,
    humanNext,
    routerDuty: [
      'team status --json',
      '回复不要粘贴整份 status JSON；看 .team/sponsor-handoff.json 的 seq 与 .team/handoff/SPONSOR-*.md',
      'team ticket ask-sponsor',
      '禁止亲自写业务文件 / 开仿真 / 逛淘宝采购落地',
    ],
  };

  if (!preview) {
    fs.writeFileSync(
      path.join(td, 'dispatch-proof.json'),
      JSON.stringify(proof, null, 2) + '\n',
      'utf8',
    );
  }
  return proof;
}

/** dry-run 快照：记下 .team 现有文件内容（日志与超过 1MB 的大文件只记名字），派工结束后原样还原。 */
function snapshotTeam(td) {
  const files = new Map();
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? path.join(rel, e.name) : e.name;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, r); continue; }
      let size = 0;
      try { size = fs.statSync(p).size; } catch { /* ignore */ }
      if (/\.log$/i.test(e.name) || size > 1_000_000) files.set(r, null);
      else files.set(r, fs.readFileSync(p));
    }
  };
  walk(td, '');
  return files;
}

function restoreTeam(td, snap) {
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? path.join(rel, e.name) : e.name;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, r); continue; }
      if (!snap.has(r)) { try { fs.rmSync(p, { force: true }); } catch { /* ignore */ } }
    }
  };
  walk(td, '');
  for (const [r, buf] of snap) {
    if (buf === null) continue;
    const p = path.join(td, r);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, buf);
  }
}

/**
 * Router one-shot dispatch。只有 --dry-run 才真正不落盘：跑完把 .team 恢复原状，
 * 不建工作树、不启动进程、不写 ~/.handoff，只返回将要发生的派工凭证。
 * TEAM_OPEN_DRY=1 仅抑制进程/工作树（测试与排查用），状态照常落盘。
 */
export function dispatchTicket(repo, td, opts = {}) {
  const dry = Boolean(opts.dryRun);
  if (!dry) return dispatchTicketInner(repo, td, opts);
  const snap = snapshotTeam(td);
  try {
    const proof = dispatchTicketInner(repo, td, opts);
    // 预演物化的 Markdown 工作包与结构化工单不是 .team 状态：回滚时保留，供 Router 核对提交与回写口径。
    for (const file of [proof.worker?.promptFile, proof.worker?.briefFile]) {
      const rel = file ? path.relative(td, file) : '';
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) snap.set(rel, null);
    }
    return { ...proof, dryRun: true, dryRunNote: '预演：.team 状态已回滚，未创建工单、工作树或交接文件（工作包与结构化工单保留供核对）' };
  } finally {
    restoreTeam(td, snap);
  }
}

function workerWriteSet(td, ticket) {
  return loadBoard(td).nodes.find((node) => node.id === ticket.assignment?.workerId)?.writeSet || [];
}

/**
 * 改派：把工单交给下一个可用宿主（排除历史上用过的宿主），复用原 Ticket。
 * Worker 回写额度失败（403 / 额度不足）时由 ticket report 自动调用；沿用同一模式选择顺序。
 */
export function rerouteTicket(repo, td, { ticketId, exclude = [], dryRun = false, spawn = false, quota, mode = '', routerHost = '', launch, model = '' } = {}) {
  const store = loadTickets(td);
  const t = store.tickets.find((x) => x.id === ticketId);
  denyOtherLaunch(t);
  if (!t) {
    const err = new Error(`ticket not found: ${ticketId}`);
    err.code = 'BAD_TICKET';
    throw err;
  }
  const tried = [...new Set([...(t.hostHistory || []), ...exclude])];
  // 沿用工单记录的模型；它只存在于已用过的宿主时不强求（额度失败改派优先换宿主），显式 --model 仍然严格。
  const recorded = String(model || t.execution?.model || t.assignment?.model || '').trim();
  const cfg = loadHosts(td);
  const keptModel = model || (recorded && Object.entries(cfg.hosts).some(([id, h]) => !tried.includes(id) && findHostModel(h, recorded)) ? recorded : '');
  return dispatchTicket(repo, td, {
    title: t.title,
    goal: t.goal,
    host: 'auto',
    exclude: tried,
    reuseTicket: t,
    worker: `${t.assignment?.workerId || 'w-' + t.id}-r${tried.length}`,
    session: t.assignment?.sessionLabel || t.title,
    paths: workerWriteSet(td, t),
    dryRun,
    spawn,
    quota,
    mode: mode || (launch ? 'headless' : 'auto'),
    routerHost,
    model: keptModel,
    codeRepo: t.execution?.codeRepo || t.launch?.codeRepo,
  });
}

/**
 * 原地重启：同一宿主、同一工作树（保留已有改动）重新拉起 Worker，提示其接着做。
 * subagent 模式不启动进程，只重新返回子智能体启动参数。
 * 模型默认沿用工单记录的模型（execution.model / assignment.model），--model <id> 可显式换。
 */
export function relaunchTicket(repo, td, { ticketId, dryRun = false, mode = '', routerHost = '', model = '', resume = false, note = '' } = {}) {
  const store = loadTickets(td);
  const t = store.tickets.find((x) => x.id === ticketId);
  denyOtherLaunch(t);
  if (!t || !t.assignment) {
    const err = new Error(`ticket not assigned: ${ticketId}`);
    err.code = 'BAD_TICKET';
    throw err;
  }
  const recordedMode = t.execution?.mode || 'headless';
  const want = String(mode || recordedMode).trim().toLowerCase();
  const host = t.execution?.host || t.assignment.host || (t.hostHistory || []).at(-1);
  const cfg = loadHosts(td);
  const hostCfg = cfg.hosts[host] || {};
  const workerId = t.assignment.workerId;
  const promptFile = path.join(td, 'dsh-open', `${workerId}.md`);
  const writeSet = workerWriteSet(td, t);
  const tierInfo = inferTier({ text: `${t.title} ${t.goal || ''}`, paths: [] });
  // TEAM_OPEN_DRY 只抑制进程/工作树（与 dispatch 一致），状态照常落盘
  const noProcess = process.env.TEAM_OPEN_DRY === '1';
  const modelId = String(model || '').trim();
  // 记录的模型在当前宿主上不存在（如 hosts.json 改过）时回到按难度分档，不让重启卡死。
  const recorded = String(t.execution?.model || t.assignment?.model || '').trim();
  const keepRecorded = !modelId && recorded && findHostModel(hostCfg, recorded);
  const selected = selectModel(hostCfg, t.assignment.tier || tierInfo.tier, { modelId: modelId || (keepRecorded ? recorded : '') });
  const codeRepo = t.execution?.codeRepo || t.launch?.codeRepo || repo;
  if (!dryRun && note) {
    try { updateLedger(td, ticketId, { nextSteps: [note] }); } catch { /* non-fatal */ }
  }
  const brief = { ticket: t, writeSet };
  const resumeSessionId = resume
    ? (loadLedger(td, ticketId).lastSessionId || loadLiveWorkers(td).workers?.[workerId]?.sessionId || '')
    : '';
  const probeState = { ticketId, hosts: new Set() };
  if (!dryRun) {
    const occupied = occupyHostProbe(td, host, ticketId, probeState);
    if (!occupied.ok) {
      const err = new Error(`${resume ? 'wake' : 'relaunch'} blocked: ${occupied.reason}`);
      err.code = 'BAD_DISPATCH';
      throw err;
    }
  }

  try {
  if (want === 'subagent') {
    const res = launchSubagent({
      host,
      hostCfg,
      links: cfg.worktreeLinks || [],
      ticketId,
      workerId,
      sessionLabel: t.assignment.sessionLabel || t.title,
      promptFile,
      brief,
      td,
      codeRepo,
      teamCli,
      model: selected,
      dryRun: noProcess,
      preview: Boolean(dryRun),
    });
    if (!dryRun && res.ok) {
      saveTicketExecution(td, ticketId, {
        mode: 'subagent',
        host,
        model: res.model || selected.id || '',
        ...(res.model ? { modelLabel: res.modelLabel || '', modelProvider: res.modelProvider || '' } : {}),
        reason: `relaunch（${routerHost || 'hosts.json'}）`,
        promptFile,
        briefFile: res.briefFile,
        codeRepo,
        at: nowIso(),
        subagent: { promptFile: res.promptFile, cwd: res.cwd, branch: res.branch },
      });
    }
    if (!dryRun) reportTicket(td, { ticketId, kind: 'note', summary: `relaunch subagent in ${res.cwd || '?'}`.slice(0, 200) });
    return {
      ...res,
      action: 'ticket.relaunch',
      mode: 'subagent',
      host,
      model: res.model || selected.id || '',
      promptFile: res.promptFile,
      briefFile: res.briefFile,
      subagent: {
        promptFile: res.promptFile,
        prompt: res.prompt,
        cwd: res.cwd,
        briefFile: res.briefFile,
        workerId,
        ticketId,
        next: res.next,
      },
      sessionTitle: { title: workerSessionTitle(t.assignment.sessionLabel, ticketId), via: 'pm', status: 'planned' },
      ...(resume ? { degraded: true, degradeReason: 'subagent-resume-unsupported', resumed: false } : {}),
    };
  }

  const res = launchWorker({
    host,
    hostCfg,
    model: selected,
    ticketId,
    workerId,
    sessionLabel: t.assignment.sessionLabel || t.title,
    promptFile,
    td,
    brief,
    codeRepo,
    teamCli,
    dryRun: noProcess,
    preview: Boolean(dryRun),
    links: cfg.worktreeLinks || [],
    resumeSessionId,
    resumeNote: note,
  });
  if (!dryRun && !res.ok) {
    releaseOccupiedProbes(td, ticketId, probeState);
  }
  const degraded = Boolean(resume) && (!resumeSessionId || !res.resumedSessionId);
  const degradeReason = !resume ? ''
    : !resumeSessionId ? 'missing-session'
      : (res.resumeFallback || (res.resumedSessionId ? '' : 'resume-unavailable'));
  if (!dryRun && res.ok) {
    saveHeadlessLaunch(td, ticketId, codeRepo, res);
    saveTicketExecution(td, ticketId, {
      mode: 'headless',
      host,
      model: res.model || selected.id || '',
      ...(res.model ? { modelLabel: res.modelLabel || '', modelTier: res.tier || '', modelProvider: res.modelProvider || '' } : {}),
      reason: resume ? 'wake' : 'relaunch',
      promptFile,
      briefFile: res.briefFile,
      codeRepo,
      at: nowIso(),
      headless: { cwd: res.cwd, branch: res.branch, log: res.log || '' },
    });
    reportTicket(td, { ticketId, kind: 'note', summary: `${resume ? 'wake' : 'relaunch'} ${host} in ${res.cwd || '?'}`.slice(0, 200) });
    recordTelemetry(td, {
      event: resume ? 'wake' : 'relaunch',
      ticketId,
      host,
      model: res.model || selected.id || '',
      resumed: Boolean(res.resumedSessionId),
      degraded,
    });
  }
  return {
    ...res,
    action: resume ? 'ticket.wake' : 'ticket.relaunch',
    mode: 'headless',
    host,
    resumed: Boolean(res.resumedSessionId),
    ...(degraded ? { degraded: true, degradeReason } : {}),
  };
  } catch (err) {
    if (!dryRun) releaseOccupiedProbes(td, ticketId, probeState);
    throw err;
  }
}
