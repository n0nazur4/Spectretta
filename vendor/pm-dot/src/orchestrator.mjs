/**
 * Router orchestrator. One control plane (.team + tickets + ask-sponsor).
 * Gates: intake → feasibility → scan → modules plan → one confirm →
 * dispatch → decide accept → deliver.
 * The Router does not implement, and does not ingest worker logs or diffs.
 */
import fs from 'node:fs';
import { deliverableReadPath, regularFile, repoPath, scopeMatcher } from './aoci-context.mjs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { bindModuleBranch } from './git-maint.mjs';
import { resolveFlaskPath } from './flasks.mjs';
import { dispatchTicket } from './ticket-dispatch.mjs';
import { updateCodexModels } from './codex-models.mjs';
import { PM_WORKER_REL, updateZcodeModels } from './zcode-models.mjs';
import {
  assignTicket,
  dismissSponsorAsk,
  enqueueSponsorAsk,
  loadTickets,
  reopenTicket,
  reportTicket,
} from './router.mjs';
import { recordScore } from './host-scores.mjs';
import { readTicketTokens } from './workers-view.mjs';
import { assertOneLine, clipOneLine } from './writeback.mjs';
import {
  appendDecision,
  deriveModules,
  ensurePolicy,
  latestFeasibility,
  loadCharter,
  loadDecisions,
  loadGaps,
  loadModules,
  moduleIdFromTitle,
  mustEscalate,
  nextDecisionId,
  normalizePassLine,
  readPolicy,
  saveCharter,
  saveDecisions,
  saveGaps,
  saveModules,
} from './pm-files.mjs';

function nowIso() {
  return new Date().toISOString();
}

function gate(message) {
  const err = new Error(message);
  err.code = 'GATE';
  throw err;
}

function bad(message) {
  const err = new Error(message);
  err.code = 'BAD_DECISION';
  throw err;
}

function routerEnvelope(extra) {
  return { ok: true, role: 'router', routerMustNotImplement: true, ...extra };
}

function codexManagerTarget(sessionId) {
  if (typeof sessionId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sessionId)) return null;
  return { host: 'codex', sessionId: sessionId.toLowerCase() };
}

function managerRoutingTarget(value) {
  return value?.host === 'codex' ? codexManagerTarget(value.sessionId) : null;
}

export function registerAcceptanceManager(td, { ticketId, sessionId = process.env.CODEX_THREAD_ID } = {}) {
  if (!ticketId || !loadTickets(td).tickets.some((ticket) => ticket.id === ticketId)) {
    bad(`没有工单 ${ticketId || '（请提供 --ticket）'}`);
  }
  const managerTarget = codexManagerTarget(sessionId);
  if (!managerTarget) bad('请在管理员 Codex 会话执行，或用 --session 提供其会话 UUID');
  const data = loadModules(td);
  data.acceptanceManagers = { ...data.acceptanceManagers, [ticketId]: managerTarget };
  saveModules(td, data);
  return routerEnvelope({ action: 'decide.manager', ticketId, managerTarget });
}

function writeCharterMd(td, charter) {
  const acceptance = (charter.acceptance || []).map((a, i) => `${i + 1}. ${a}`).join('\n') || '（无）';
  const nonGoals = (charter.nonGoals || []).map((a) => `- ${a}`).join('\n') || '- （无）';
  const body = [
    '# 章程',
    '',
    `目标：${charter.goal || '（待填）'}`,
    '',
    '非目标：',
    nonGoals,
    '',
    '验收：',
    acceptance,
    '',
    charter.confirmed ? '确认：已确认（仅此一次）' : '确认：未确认。赞助人只确认一次：`team confirm`',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(td, 'CHARTER.md'), body, 'utf8');
}

export function intakeGoal(repo, td, opts = {}) {
  const charter = loadCharter(td);
  if (charter.confirmed && !opts.revise) {
    gate('章程已确认。要改目标请 team intake --revise（确认作废，仍只再确认一次）');
  }
  const goal = assertOneLine(opts.goal, 'goal', 400);
  if (!goal) bad('intake 需要 --goal');
  const acceptance = (opts.acceptance || []).map((a) => assertOneLine(a, 'acceptance'));
  const nonGoals = (opts.nonGoals || []).map((a) => assertOneLine(a, 'non-goal'));
  charter.title = assertOneLine(opts.title || path.basename(repo), 'title', 80) || path.basename(repo);
  charter.goal = goal;
  charter.acceptance = acceptance;
  charter.nonGoals = nonGoals;
  charter.confirmed = false;
  charter.intakeAt = nowIso();
  saveCharter(td, charter);
  writeCharterMd(td, charter);
  let feasibility = null;
  if (opts.verdict || opts.decide) {
    feasibility = decideFeasibility(td, opts);
  }
  return routerEnvelope({
    action: 'intake',
    confirmed: false,
    goal,
    acceptance,
    feasibility: feasibility
      ? { id: feasibility.id, verdict: feasibility.verdict, escalated: !!feasibility.escalated }
      : null,
    next: feasibility
      ? ['team scan', 'team modules plan', 'team confirm']
      : ['team decide feasibility', 'team scan', 'team modules plan', 'team confirm'],
  });
}

const SKIP_DIRS = new Set(['.git', '.team', 'node_modules', 'dist', 'coverage', '.cursor', '.next']);

function walkBrief(repo) {
  const top = [];
  let testFiles = 0;
  let files = 0;
  const maxFiles = 400;
  function walk(dir, depth) {
    if (files >= maxFiles || depth > 3) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (files >= maxFiles) return;
      if (ent.name.startsWith('.') && ent.name !== '.git') continue;
      if (SKIP_DIRS.has(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth === 0) top.push(ent.name);
        walk(abs, depth + 1);
      } else if (ent.isFile()) {
        files += 1;
        if (/\.(test|spec)\./.test(ent.name) || ent.name.includes('.test.')) testFiles += 1;
      }
    }
  }
  walk(repo, 0);
  return { top, files, testFiles };
}

export function scanRepo(repo, td) {
  const brief = walkBrief(repo);
  const pkgPath = path.join(repo, 'package.json');
  let pkgName = '';
  if (fs.existsSync(pkgPath)) {
    try {
      pkgName = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).name || '';
    } catch {
      pkgName = '';
    }
  }
  const hasReadme = fs.readdirSync(repo).some((n) => /^readme(\.|$)/i.test(n));
  const charter = loadCharter(td);
  const gaps = [];
  if (!hasReadme) gaps.push({ id: 'scan-readme', note: '仓根没有 README' });
  if (!brief.testFiles) gaps.push({ id: 'scan-tests', note: '未发现测试文件' });
  if (!(charter.acceptance || []).length) gaps.push({ id: 'scan-acceptance', note: '章程还没有验收条目' });
  const summary = clipOneLine(
    `${pkgName || path.basename(repo)}：顶层 ${brief.top.slice(0, 8).join('、') || '（空）'}；文件约 ${brief.files}`,
    200,
  );
  const scan = {
    version: 1,
    scannedAt: nowIso(),
    summary,
    top: brief.top.slice(0, 24),
    fileCount: brief.files,
    testFiles: brief.testFiles,
    gaps,
  };
  fs.writeFileSync(path.join(td, 'scan.json'), JSON.stringify(scan, null, 2) + '\n', 'utf8');
  const arch = [
    '# 架构摘要',
    '',
    '> `team scan` 所写。长说明留在本文件，不要贴进 Router 聊天。',
    '',
    summary,
    '',
    '## 顶层',
    ...(brief.top.length ? brief.top.map((n) => `- ${n}`) : ['- （空）']),
    '',
    '## 缺口',
    ...(gaps.length ? gaps.map((g) => `- ${g.note}`) : ['- （无）']),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(td, 'ARCHITECTURE.md'), arch, 'utf8');
  return routerEnvelope({
    action: 'scan',
    summary,
    gaps: gaps.map((g) => g.note),
    wrote: ['.team/ARCHITECTURE.md', '.team/scan.json'],
  });
}

function resolveDeps(modules, tokens) {
  return tokens.map((token) => {
    const hit = modules.find((m) => m.id === token || m.title === token);
    return hit ? hit.id : token;
  });
}

function assertAcyclic(modules) {
  const ids = new Set(modules.map((m) => m.id));
  const visiting = new Set();
  const done = new Set();
  function visit(id) {
    if (!ids.has(id) || done.has(id)) return;
    if (visiting.has(id)) bad(`模块依赖成环：${id}`);
    visiting.add(id);
    const mod = modules.find((m) => m.id === id);
    for (const dep of mod?.deps || []) visit(dep);
    visiting.delete(id);
    done.add(id);
  }
  for (const m of modules) visit(m.id);
}

export function planModule(td, opts = {}) {
  const title = assertOneLine(opts.title, 'title', 80);
  if (!title) bad('modules plan 需要 --title');
  const deliverable = assertOneLine(opts.deliverable || '', 'deliverable');
  const paths = (opts.paths || []).map((value) => {
    const scope = assertOneLine(value, 'path', 512);
    if (!scope || !scopeMatcher(scope)) bad(`无效模块写集路径：${scope || '（空）'}`);
    return repoPath(scope, true);
  });
  const readPathInput = opts.readPath ? assertOneLine(opts.readPath, 'read path', 512) : '';
  const readPath = readPathInput ? repoPath(readPathInput) : '';
  if (readPathInput && (!readPath || (opts.repo && !regularFile(opts.repo, readPath)))) {
    bad(`无效模块读取路径或文件不存在：${readPathInput}`);
  }
  const data = loadModules(td);
  const id = opts.id ? assertOneLine(opts.id, 'id', 48) : moduleIdFromTitle(title);
  if (data.modules.some((m) => m.id === id)) bad(`模块已存在：${id}`);
  const deps = resolveDeps(data.modules, opts.deps || []);
  const mod = {
    id,
    title,
    deliverable,
    paths,
    readPath,
    deps,
    ticketId: null,
    workerId: null,
    sessionLabel: null,
    canceled: false,
  };
  data.modules.push(mod);
  assertAcyclic(data.modules);
  saveModules(td, data);
  return routerEnvelope({
    action: 'modules.plan',
    module: { id, title, deliverable, paths, readPath, deps, status: 'queued' },
  });
}

export function cancelModule(td, moduleId) {
  const data = loadModules(td);
  const mod = data.modules.find((m) => m.id === moduleId);
  if (!mod) bad(`没有模块 ${moduleId}`);
  mod.canceled = true;
  saveModules(td, data);
  if (mod.ticketId) {
    try {
      reportTicket(td, { ticketId: mod.ticketId, kind: 'dropped', conclusion: '取消模块' });
    } catch {
      /* ticket may already be ended */
    }
  }
  return routerEnvelope({ action: 'modules.cancel', id: moduleId, status: 'canceled' });
}

function topo(modules) {
  const ids = new Set(modules.map((m) => m.id));
  const indeg = new Map(modules.map((m) => [m.id, 0]));
  const out = new Map(modules.map((m) => [m.id, []]));
  for (const m of modules) {
    for (const dep of m.deps || []) {
      if (!ids.has(dep)) continue;
      indeg.set(m.id, indeg.get(m.id) + 1);
      out.get(dep).push(m.id);
    }
  }
  const queue = modules.filter((m) => indeg.get(m.id) === 0).map((m) => m.id);
  const ordered = [];
  while (queue.length) {
    const id = queue.shift();
    ordered.push(modules.find((m) => m.id === id));
    for (const next of out.get(id) || []) {
      indeg.set(next, indeg.get(next) - 1);
      if (indeg.get(next) === 0) queue.push(next);
    }
  }
  if (ordered.length !== modules.length) bad('模块依赖成环');
  return ordered;
}

export function dispatchModules(repo, td, opts = {}) {
  const charter = loadCharter(td);
  if (!charter.confirmed) gate('章程未确认，先一次 team confirm');
  const feas = latestFeasibility(td);
  if (!feas || !['do', 'narrow'].includes(feas.verdict)) {
    gate('可行性未通过，先 team decide feasibility');
  }
  const data = loadModules(td);
  const live = data.modules.filter((m) => !m.canceled);
  if (!live.length) bad('没有可派的模块');
  const wantIds = (opts.ids || []).filter(Boolean);
  if (wantIds.length) {
    const known = new Set(live.map((m) => m.id));
    const missing = wantIds.filter((id) => !known.has(id));
    if (missing.length) bad(`--ids 里的模块不存在或已取消：${missing.join(', ')}`);
  }
  // 依赖门：默认只派依赖已全部 done/canceled 的模块；--force 解除。
  const statusById = new Map(deriveModules(td).map((m) => [m.id, m.status]));
  const byId = new Map(data.modules.map((m) => [m.id, m]));
  const blocked = [];
  const ordered = topo(data.modules).filter((m) => !m.canceled).filter((m) => {
    if (wantIds.length && !wantIds.includes(m.id)) return false;
    if (opts.force) return true;
    const unmet = (m.deps || []).filter((depId) => {
      const dep = byId.get(depId);
      if (!dep || dep.canceled) return false;
      const st = statusById.get(depId);
      return st !== 'done' && st !== 'canceled';
    });
    if (unmet.length) { blocked.push({ moduleId: m.id, unmetDeps: unmet }); return false; }
    return true;
  });
  const dispatched = [];
  const managerTarget = opts.dryRun ? null : codexManagerTarget(opts.managerSessionId);
  const load = {};                       // --host auto：本批各宿主已分配数，并行打散
  for (const mod of ordered) {
    const bound = opts.dryRun ? { branch: mod.branch || '' } : bindModuleBranch(repo, mod);
    if (mod.ticketId) {
      dispatched.push({
        moduleId: mod.id,
        ticketId: mod.ticketId,
        branch: bound.branch,
        skipped: true,
      });
      continue;
    }
    const proof = dispatchTicket(repo, td, {
      dotMode: opts.dotMode,
      title: mod.title,
      goal: clipOneLine(mod.deliverable || charter.goal, 200),
      paths: mod.paths || [],
      readPath: mod.readPath || deliverableReadPath(mod.deliverable),
      worker: mod.workerId || `w-${mod.id}`,
      session: mod.title,
      host: opts.host || 'generic',
      routerHost: opts.routerHost,
      mode: opts.mode || (opts.launch ? 'headless' : 'auto'),
      parent: 'pm',
      tier: opts.tier,
      model: opts.model || '',
      dryRun: !!opts.dryRun,
      spawn: opts.spawn === true,
      load,
      quota: opts.quota,
      codeRepo: opts.codeRepo,
      maxWip: opts.maxWip,
    });
    load[proof.host] = (load[proof.host] || 0) + 1;
    mod.ticketId = proof.ticket.id;
    if (managerTarget) {
      data.acceptanceManagers = { ...data.acceptanceManagers, [mod.ticketId]: managerTarget };
    }
    mod.workerId = proof.worker.id;
    mod.sessionLabel = proof.worker.sessionLabel;
    dispatched.push({
      moduleId: mod.id,
      ticketId: proof.ticket.id,
      branch: bound.branch,
      sessionLabel: proof.worker.sessionLabel,
      workerId: proof.worker.id,
      promptFile: proof.worker.promptFile,
      briefFile: proof.worker.briefFile,
      humanNext: proof.humanNext,
      ...(proof.dot ? { dot: proof.dot } : {}),
      host: proof.host,
      mode: proof.mode,
      model: proof.model?.id || '',
      modeReason: proof.modeReason,
      subagent: proof.subagent,
      headless: proof.headless ? { ok: proof.headless.ok, cwd: proof.headless.cwd, log: proof.headless.log } : null,
      routing: proof.routing ? proof.routing.reason : undefined,
    });
  }
  if (!opts.dryRun) saveModules(td, data);
  return routerEnvelope({
    action: 'modules.dispatch',
    dispatched,
    ...(blocked.length ? { blocked } : {}),
    ...(wantIds.length ? { ids: wantIds } : {}),
  });
}

function decisionShell(td, extra) {
  const item = {
    id: nextDecisionId(td),
    at: nowIso(),
    escalated: false,
    ...extra,
  };
  appendDecision(td, item);
  return item;
}

export function decideFeasibility(td, opts = {}) {
  ensurePolicy(td);
  const policy = readPolicy(td);
  const charter = loadCharter(td);
  let verdict = opts.verdict ? String(opts.verdict).trim() : '';
  let conclusion = opts.reason ? assertOneLine(opts.reason, 'conclusion') : '';
  const risk = opts.risk ? assertOneLine(opts.risk, 'risk') : '';
  if (!verdict) {
    if (!charter.goal) {
      verdict = 'dont';
      conclusion = conclusion || '没有可执行目标';
    } else if (!(charter.acceptance || []).length) {
      verdict = 'narrow';
      conclusion = conclusion || '验收不可复核，先补验收或缩小范围';
    } else {
      verdict = 'do';
      conclusion = conclusion || '目标与验收齐全，管理员按策略档拍板';
    }
  }
  if (!['do', 'narrow', 'dont'].includes(verdict)) bad('verdict 只能是 do|narrow|dont');
  if (!conclusion) {
    conclusion = verdict === 'do' ? '管理员决定做' : verdict === 'narrow' ? '管理员决定缩小范围' : '管理员决定不做';
  }
  const kinds = [];
  if (opts.irreversible) kinds.push('irreversible');
  if (opts.conflict) kinds.push('goal-conflict');
  const escalated = kinds.some((k) => mustEscalate(policy, k));
  const item = decisionShell(td, {
    type: 'feasibility',
    verdict: escalated ? 'pending-sponsor' : verdict,
    proposed: verdict,
    conclusion,
    risk,
    kinds,
    escalated,
    scope: opts.scope ? assertOneLine(opts.scope, 'scope') : '',
  });
  if (escalated) {
    enqueueSponsorAsk(td, {
      ticketId: 'goal',
      decisionId: item.id,
      interrupt: 'decision-escalation',
      question: clipOneLine(`可行性过线：${conclusion}`),
      summary: conclusion,
    });
  }
  return routerEnvelope({
    action: 'decide.feasibility',
    id: item.id,
    verdict: item.verdict,
    conclusion: item.conclusion,
    escalated,
    interrupt: escalated ? 'decision-escalation' : null,
  });
}

export function decideRequest(td, opts = {}) {
  const policy = ensurePolicy(td);
  if (opts.id) {
    const data = loadDecisions(td);
    const item = data.items.find((d) => d.id === opts.id);
    if (!item || item.type !== 'request') bad(`没有请求 ${opts.id}`);
    const verdict = String(opts.verdict || '').trim();
    if (!['approve', 'reject', 'reassign'].includes(verdict)) bad('verdict 只能是 approve|reject|reassign');
    if (item.escalated && !opts.sponsorOk) gate('过线事项须赞助人答复后加 --sponsor-ok');
    item.verdict = verdict;
    item.conclusion = assertOneLine(opts.reason || verdict, 'conclusion');
    item.closedAt = nowIso();
    if (verdict === 'reassign' && opts.moduleId) {
      /* session label recorded; worker re-dispatch is a later modules dispatch */
    }
    item.session = opts.session ? assertOneLine(opts.session, 'session', 80) : item.session || '';
    if (item.escalated) dismissSponsorAsk(td, { decisionId: item.id });
    saveDecisions(td, data);
    if (verdict === 'reassign' && item.ticketId && (opts.worker || opts.session)) {
      assignTicket(td, {
        ticketId: item.ticketId,
        workerId: opts.worker || item.workerId || 'w-reassign',
        sessionLabel: opts.session || opts.worker,
      });
    }
    return routerEnvelope({
      action: 'decide.request',
      id: item.id,
      verdict: item.verdict,
      conclusion: item.conclusion,
      escalated: false,
      interrupt: null,
    });
  }

  const kind = String(opts.kind || '').trim();
  const known = ['lease', 'out-of-scope', 'add-requirement', 'irreversible', 'goal-conflict'];
  if (!known.includes(kind)) bad(`kind 只能是 ${known.join('|')}`);
  const summary = assertOneLine(opts.summary, 'conclusion');
  if (!summary) bad('decide request 需要一行 --summary');
  const escalated = mustEscalate(policy, kind);
  const modules = loadModules(td).modules || [];
  const mod = modules.find((m) => m.id === opts.moduleId || m.title === opts.moduleId);
  const item = decisionShell(td, {
    type: 'request',
    kind,
    moduleId: mod?.id || opts.moduleId || null,
    ticketId: mod?.ticketId || null,
    summary,
    conclusion: summary,
    verdict: escalated ? 'pending-sponsor' : 'pending-admin',
    escalated,
    from: opts.from ? assertOneLine(opts.from, 'from', 80) : '',
  });
  if (escalated) {
    enqueueSponsorAsk(td, {
      ticketId: item.ticketId || item.id,
      decisionId: item.id,
      moduleId: item.moduleId,
      interrupt: 'decision-escalation',
      question: clipOneLine(`${kind} 过线：${summary}`),
      summary,
    });
  }
  if (!escalated && opts.verdict) {
    return decideRequest(td, { ...opts, id: item.id });
  }
  return routerEnvelope({
    action: 'decide.request',
    id: item.id,
    kind,
    verdict: item.verdict,
    conclusion: summary,
    escalated,
    interrupt: escalated ? 'decision-escalation' : null,
  });
}

function criterionMet(repo, criterion, metFlags, extraRoots = []) {
  if (metFlags.some((m) => m && (criterion === m || criterion.includes(m) || m.includes(criterion)))) return true;
  const looksPath = /[\\/]|\.\w+$/.test(criterion);
  if (looksPath) {
    const roots = [repo, ...extraRoots].filter(Boolean);
    const existsInAny = (relPath) => roots.some((r) => fs.existsSync(path.join(r, relPath)));
    const rel = criterion.replace(/^\.\//, '');
    if (existsInAny(rel)) return true;
    // 交付物常写成「路径 + 路径」或「路径（说明）」：逐个拆开，要求所有像路径的片段都存在（主仓或模块反应瓶工作树内）。
    const parts = splitDeliverable(criterion);
    if (parts.length > 1) {
      const pathLike = parts.filter((p) => /[\\/]|\.\w+$/.test(p));
      if (pathLike.length && pathLike.every((p) => existsInAny(p.replace(/^\.\//, '')))) return true;
    }
  }
  return false;
}

/** 把「a.md + b/」「a.md、b.md」这类复合交付物拆成候选路径；纯说明文字不算路径。 */
function splitDeliverable(value) {
  return String(value || '')
    .split(/\s*(?:\+|、|;|；|，|,)\s*/u)
    .map((s) => s.replace(/（[^）]*）$|\([^)]*\)$/u, '').trim())
    .filter(Boolean);
}

/** --score 1-5 手动覆盖验收评分；未给返回 null。 */
function parseAcceptScore(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 5) bad('--score 须为 1-5');
  return n;
}

/** --fixups N 管理员补修次数；未给返回 0。 */
function parseFixups(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) bad('--fixups 须为非负整数');
  return n;
}

function ticketForAccept(td, mod, opts) {
  const store = loadTickets(td);
  const id = opts.ticketId || mod.ticketId;
  if (id) return store.tickets.find((t) => t.id === id) || null;
  // 模块没有 ticketId（如 ticket dispatch 直接建的工单）：按标题回退找最近一张在办的工单
  const matches = store.tickets.filter((t) => (
    t.title === mod.title && t.assignment && !['done', 'ended'].includes(t.status)
  ));
  return matches.at(-1) || null;
}

/**
 * 记一次验收评分：宿主取工单当前宿主，类别按标题/目标关键词归类，
 * 耗时取「派工 assignedAt → 最后一次回写」，token 取 Worker 日志（workers-view 同一套解析）。
 */
function scoreAccept(td, mod, ticket, opts, verdict) {
  const host = String(opts.host || ticket?.assignment?.host || (ticket?.hostHistory || []).at(-1) || '').trim();
  if (!host || host === 'generic') return { skipped: true, reason: '工单没有具体宿主记录' };
  const task = `${ticket?.title || mod.title || ''} ${ticket?.goal || ''}`.trim();
  const reports = ticket?.reports || [];
  const writeback = [...reports].reverse().find((r) => ['ready', 'blocked', 'failed', 'done'].includes(r.kind))
    || reports.at(-1);
  const start = Date.parse(ticket?.assignment?.assignedAt || '');
  const end = Date.parse(writeback?.at || '');
  const durationMs = Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
  let tokensUsed = null;
  try {
    tokensUsed = ticket ? readTicketTokens(td, ticket) : null;
  } catch {
    tokensUsed = null;
  }
  try {
    return recordScore(td, {
      host,
      task,
      verdict,
      score: opts.score,
      fixups: opts.fixups,
      rerouted: (ticket?.hostHistory || []).length > 1,
      durationMs,
      tokensUsed,
      ticketId: ticket?.id || null,
      moduleId: mod.id,
    });
  } catch (e) {
    return { skipped: true, reason: e.message };
  }
}

function scoringSummary(s) {
  if (!s || s.skipped) return { skipped: true, reason: s?.reason || '无评分' };
  return {
    host: s.entry.host,
    category: s.category.id,
    categoryLabel: s.category.label,
    score: s.entry.score,
    verdict: s.entry.verdict,
    manual: s.entry.manual,
    fixups: s.entry.fixups,
    rerouted: s.entry.rerouted,
    durationMs: s.entry.durationMs,
    tokensUsed: s.entry.tokensUsed,
    samples: s.history.n,
    good: s.history.good,
    smoothed: Math.round(s.smoothed * 100) / 100,
  };
}

export function decideAccept(repo, td, opts = {}) {
  ensurePolicy(td);
  const policy = readPolicy(td);
  parseAcceptScore(opts.score);
  parseFixups(opts.fixups);
  const data = loadModules(td);
  let mod = data.modules.find((m) => m.id === opts.moduleId || m.title === opts.moduleId)
    || (opts.ticketId && !opts.moduleId ? data.modules.find((m) => m.ticketId === opts.ticketId) : null);
  // 直接派的工单（ticket dispatch）没有模块：按单号验收时自动登记一个模块，评分与看板照常
  let ticketLevel = false;
  if (!mod && opts.ticketId && !opts.moduleId) {
    const t = loadTickets(td).tickets.find((x) => x.id === opts.ticketId);
    if (!t) bad(`没有工单 ${opts.ticketId}`);
    mod = { id: `m-${t.id}`, parentId: data.modules[0]?.parentId || 'goal', title: t.title,
      deliverable: opts.deliverable || '', deps: [], status: 'for-review', ticketId: t.id,
      workerId: t.assignment?.workerId || '' };
    data.modules.push(mod);
    saveModules(td, data);
    ticketLevel = true;
  } else if (mod && opts.ticketId && !opts.moduleId) {
    ticketLevel = true;
  }
  if (!mod) bad(`没有模块 ${opts.moduleId || ''}`);
  const ticket = ticketForAccept(td, mod, opts);
  const flaskRoots = [
    ticket?.execution?.cwd,
    ticket?.execution?.headless?.cwd,
    ticket?.execution?.subagent?.cwd,
    ticket?.launch?.cwd,
    mod.workerId ? resolveFlaskPath(repo, mod.workerId).cwd : '',
  ].filter(Boolean);
  const charter = loadCharter(td);
  const criteria = charter.acceptance || [];
  const met = (opts.met || []).map((m) => assertOneLine(m, 'met'));
  const missing = (opts.missing || []).map((m) => assertOneLine(m, 'missing'));
  const threshold = policy.acceptanceThreshold || 'all-criteria';
  let unmet = [];
  if (ticketLevel) {
    // 工单级验收：以管理员给出的 --met 为准（工单目标本身就是验收条件）
    unmet = met.length ? [] : ['未给出验收依据（--met）'];
  } else if (threshold === 'deliverable-only') {
    // --deliverable 是管理员当场指认的交付路径，优先于建模块时写的标签（标签可能是复合串或说明文字）
    const label = opts.deliverable || mod.deliverable || '';
    const ok = (label && criterionMet(repo, label, met.length ? met : [label], flaskRoots)) || met.includes(label);
    if (!ok) unmet = [label || '无交付物'];
  } else if (threshold === 'any-criterion') {
    const any = criteria.some((c) => criterionMet(repo, c, met, flaskRoots));
    if (!any) unmet = criteria.length ? [criteria[0]] : ['无验收条目'];
  } else if (!criteria.length) {
    unmet = ['intake 没有验收条目'];
  } else {
    unmet = criteria.filter((c) => !criterionMet(repo, c, met));
  }
  for (const m of missing) if (!unmet.includes(m)) unmet.push(m);
  const deliverable = assertOneLine(opts.deliverable || mod.deliverable || '', 'deliverable');
  const gapLine = unmet.length
    ? clipOneLine(unmet.length > 1 ? `${unmet[0]} 等${unmet.length}项` : unmet[0])
    : '';

  if (unmet.length) {
    const gaps = loadGaps(td);
    const gap = {
      id: `G-${String(gaps.items.length + 1).padStart(3, '0')}`,
      moduleId: mod.id,
      acceptance: clipOneLine(unmet[0]),
      note: gapLine,
      status: 'open',
    };
    gaps.items.push(gap);
    saveGaps(td, gaps);
    const conclusion = assertOneLine(opts.conclusion || clipOneLine(`未达预期：${gapLine}`), 'conclusion');
    const scoring = scoreAccept(td, mod, ticket, opts, 'gap');
    const managerTarget = codexManagerTarget(opts.managerSessionId);
    const item = decisionShell(td, {
      type: 'accept',
      moduleId: mod.id,
      ticketId: mod.ticketId || null,
      verdict: 'gap',
      conclusion,
      gap: gapLine,
      deliverable,
      escalated: true,
      ...(managerTarget ? { managerTarget } : {}),
      scoring: scoringSummary(scoring),
    });
    gap.decisionId = item.id;
    saveGaps(td, gaps);
    if (mod.ticketId) reopenTicket(td, { ticketId: mod.ticketId, conclusion, gap: gapLine });
    enqueueSponsorAsk(td, {
      ticketId: mod.ticketId || mod.id,
      decisionId: item.id,
      moduleId: mod.id,
      interrupt: 'accept-gap',
      question: clipOneLine(`验收未达预期：${gapLine}`),
      summary: gapLine,
    });
    return routerEnvelope({
      action: 'decide.accept',
      id: item.id,
      moduleId: mod.id,
      verdict: 'gap',
      conclusion,
      gap: gapLine,
      escalated: true,
      interrupt: 'accept-gap',
      scoring: scoringSummary(scoring),
    });
  }

  const conclusion = assertOneLine(opts.conclusion || '验收达到预期', 'conclusion');
  const scoring = scoreAccept(td, mod, ticket, opts, 'reached');
  const item = decisionShell(td, {
    type: 'accept',
    moduleId: mod.id,
    ticketId: mod.ticketId || null,
    verdict: 'reached',
    conclusion,
    gap: '',
    deliverable,
    escalated: false,
    scoring: scoringSummary(scoring),
  });
  const gaps = loadGaps(td);
  let gapTouched = false;
  for (const g of gaps.items) {
    if (g.moduleId === mod.id && g.status === 'open') {
      g.status = 'closed';
      gapTouched = true;
    }
  }
  if (gapTouched) saveGaps(td, gaps);
  dismissSponsorAsk(td, { moduleId: mod.id });
  if (mod.ticketId) {
    reportTicket(td, {
      ticketId: mod.ticketId,
      kind: 'done',
      conclusion,
      deliverable,
    });
  }
  return routerEnvelope({
    action: 'decide.accept',
    id: item.id,
    moduleId: mod.id,
    verdict: 'reached',
    conclusion,
    gap: '',
    deliverable,
    escalated: false,
    interrupt: null,
    scoring: scoringSummary(scoring),
  });
}

export function showDecision(td) {
  const policy = readPolicy(td);
  const feas = latestFeasibility(td);
  const open = (loadDecisions(td).items || []).filter((d) => (
    d.verdict === 'pending-admin' || d.verdict === 'pending-sponsor'
  )).map((d) => ({
    id: d.id,
    type: d.type,
    verdict: d.verdict,
    conclusion: clipOneLine(d.conclusion || d.summary || ''),
  }));
  return routerEnvelope({
    action: 'decide.show',
    profile: policy.profile,
    passLine: policy.passLine,
    mustAsk: policy.mustAsk,
    acceptanceThreshold: policy.acceptanceThreshold,
    feasibility: feas ? { verdict: feas.verdict, conclusion: clipOneLine(feas.conclusion || '') } : null,
    open,
  });
}

export function setPolicy(td, opts = {}) {
  const policy = ensurePolicy(td);
  if (opts.passLine != null && opts.passLine !== '') policy.passLine = normalizePassLine(opts.passLine);
  if (opts.mustAsk) policy.mustAsk = String(opts.mustAsk).split(',').map((s) => s.trim()).filter(Boolean);
  if (opts.threshold) {
    const ok = ['all-criteria', 'any-criterion', 'deliverable-only'];
    if (!ok.includes(opts.threshold)) bad(`threshold 只能是 ${ok.join('|')}`);
    policy.acceptanceThreshold = opts.threshold;
  }
  if (opts.profile) policy.profile = assertOneLine(opts.profile, 'profile', 40);
  const repo = path.dirname(td);
  const codex = updateCodexModels(policy.codex, opts);
  const zcode = updateZcodeModels(repo, policy.zcode, opts);
  const file = {
    version: 1,
    profile: policy.profile,
    passLine: policy.passLine,
    mustAsk: policy.mustAsk,
    acceptanceThreshold: policy.acceptanceThreshold,
    severity: policy.severity,
  };
  if (zcode) file.zcode = zcode;
  if (codex) file.codex = codex;
  fs.writeFileSync(path.join(td, 'decision.json'), JSON.stringify(file, null, 2) + '\n', 'utf8');
  return routerEnvelope({
    action: 'decide.set',
    profile: file.profile,
    passLine: file.passLine,
    mustAsk: file.mustAsk,
    acceptanceThreshold: file.acceptanceThreshold,
    zcode: file.zcode || null,
    codex: file.codex || null,
    hotSwitch: false,
    workerAgent: file.zcode?.worker ? PM_WORKER_REL : null,
  });
}

function existingRel(repo, rel) {
  if (!rel || /[\r\n]/.test(rel)) return null;
  const clean = rel.replace(/^\.\//, '').replace(/\\/g, '/');
  if (clean.includes('**') || clean.endsWith('/')) return null;
  if (fs.existsSync(path.join(repo, clean))) return clean;
  return null;
}

export function deliverPack(repo, td) {
  const modules = deriveModules(td).filter((m) => m.status === 'done');
  const decisions = loadDecisions(td).items || [];
  const paths = [];
  for (const m of modules) {
    const hit = existingRel(repo, m.deliverable);
    if (hit) paths.push(hit);
    const accepts = decisions.filter((d) => d.type === 'accept' && d.moduleId === m.id && d.verdict === 'reached');
    const last = accepts.length ? accepts[accepts.length - 1] : null;
    const extra = existingRel(repo, last?.deliverable);
    if (extra && !paths.includes(extra)) paths.push(extra);
  }
  let branch = '';
  const git = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo, encoding: 'utf8' });
  if (git.status === 0) branch = clipOneLine(git.stdout, 80);
  let prs = [];
  const gh = spawnSync('gh', ['pr', 'view', '--json', 'number,url,title'], {
    cwd: repo,
    encoding: 'utf8',
    timeout: 5000,
  });
  if (gh.status === 0 && gh.stdout) {
    try {
      const j = JSON.parse(gh.stdout);
      if (j && j.url) prs = [{ number: j.number, url: j.url, title: clipOneLine(j.title, 120) }];
    } catch {
      prs = [];
    }
  }
  const lines = [
    '# 交付包',
    '',
    '> 只列路径和 PR。没有 diff，没有实现日志。',
    '',
    branch ? `分支：${branch}` : '分支：（无）',
    '',
    '## 模块',
    ...(modules.length
      ? modules.map((m) => `- ${m.id} ${m.title} → ${m.deliverable || '（无路径）'}`)
      : ['- （没有 reached 的模块）']),
    '',
    '## 路径',
    ...(paths.length ? paths.map((p) => `- ${p}`) : ['- （无已存在路径）']),
    '',
    '## PR',
    ...(prs.length ? prs.map((p) => `- #${p.number} ${p.url}`) : ['- （无）']),
    '',
  ];
  fs.writeFileSync(path.join(td, 'DELIVER.md'), lines.join('\n'), 'utf8');
  if (!paths.includes('.team/DELIVER.md')) paths.push('.team/DELIVER.md');
  return routerEnvelope({
    action: 'deliver.pack',
    modules: modules.map((m) => ({ id: m.id, title: m.title, deliverable: m.deliverable, status: m.status })),
    paths,
    prs,
    branch,
  });
}

function petHandoffEnabled() {
  if (process.env.TEAM_SPONSOR_HANDOFF === '1') return true;
  if (process.env.TEAM_SPONSOR_HANDOFF === '0') return false;
  if (process.env.npm_lifecycle_event === 'test') return false;
  return true;
}

function interruptKey(queue) {
  const rows = (queue || [])
    .filter((p) => p.source !== 'engage')
    .map((p) => ({
      kind: p.kind,
      id: p.id,
      summary: p.summary || '',
      interrupt: p.interrupt || '',
      ...(p.managerTarget ? { managerTarget: p.managerTarget } : {}),
    }));
  rows.sort((a, b) => String(a.id).localeCompare(String(b.id)) || String(a.kind).localeCompare(String(b.kind)));
  return JSON.stringify(rows);
}

function readCursor(td) {
  const file = path.join(td, 'sponsor-handoff.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeSponsorFile(repo, td, kind, body, seq) {
  const localDir = path.join(td, 'handoff');
  fs.mkdirSync(localDir, { recursive: true });
  const localName = `SPONSOR-${kind}-${seq}.md`;
  const local = path.join(localDir, localName);
  fs.writeFileSync(local, body, 'utf8');
  let handoffFile = null;
  if (petHandoffEnabled()) {
    const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
    const cache = path.join(home, '.handoff', 'cache');
    fs.mkdirSync(cache, { recursive: true });
    const repoKey = createHash('sha256').update(path.resolve(repo)).digest('hex').slice(0, 16);
    handoffFile = path.join(cache, `HANDOFF-SPONSOR-${repoKey}-${kind}-${seq}.md`);
    fs.writeFileSync(handoffFile, body, 'utf8');
    const latest = path.join(home, '.handoff', 'latest.txt');
    fs.mkdirSync(path.dirname(latest), { recursive: true });
    fs.appendFileSync(latest, `${handoffFile}\n`, 'utf8');
  }
  return { local, handoffFile };
}

function sponsorEvents(kind, rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.managerTarget?.sessionId || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map((group) => ({
    kind,
    lines: group.map((row) => row.line),
    managerTarget: group[0].managerTarget,
    ticketId: group.length === 1 ? group[0].ticketId : null,
  }));
}

/**
 * Pet HANDOFF only on sponsor interrupts, review/done entry, or engage return.
 * Progress polls write nothing.
 */
export function syncSponsorHandoff(repo, td, snap) {
  const prev = readCursor(td);
  const events = [];
  const managers = loadModules(td).acceptanceManagers || {};
  let gateQueue = (snap.personQueue || []).filter((p) => p.source !== 'engage');
  if (gateQueue.some((p) => p.interrupt === 'accept-gap')) {
    const decisions = new Map((loadDecisions(td).items || []).map((item) => [item.id, item]));
    gateQueue = gateQueue.map((p) => {
      if (p.interrupt !== 'accept-gap') return p;
      const decision = decisions.get(p.id);
      if (decision?.type !== 'accept' || decision.verdict !== 'gap') return p;
      const ticketId = decision.ticketId;
      const managerTarget = managerRoutingTarget(decision.managerTarget) || managerRoutingTarget(managers[ticketId]);
      return { ...p, managerTarget };
    });
  }
  const qk = interruptKey(gateQueue);
  if (gateQueue.length && (!prev || qk !== prev.interruptKey)) {
    events.push(...sponsorEvents('sponsor-gate', gateQueue.slice(0, 8).map((p) => ({
      line: `- ${p.interrupt || p.kind}: ${clipOneLine(p.summary || p.question || p.id)}`,
      managerTarget: p.managerTarget,
      ticketId: p.interrupt === 'accept-gap' && /^T-\d+$/.test(p.ticketId || '') ? p.ticketId : null,
    }))));
  }
  const seen = prev?.moduleStatus || {};
  const reviewTargets = {};
  const ready = [];
  for (const m of snap.modules || []) {
    const before = Object.prototype.hasOwnProperty.call(seen, m.id) ? seen[m.id] : null;
    const inReview = m.status === 'for-review';
    const managerTarget = inReview ? managerRoutingTarget(managers[m.ticketId]) : null;
    if (managerTarget) reviewTargets[m.id] = managerTarget.sessionId;
    const changedTarget = managerTarget && prev?.reviewTargets?.[m.id] !== managerTarget.sessionId;
    if ((inReview || m.status === 'done') && (before !== m.status || changedTarget)) {
      ready.push({
        line: `- ${m.id} ${m.status} ${clipOneLine(m.deliverable || m.title)}`,
        managerTarget,
        ticketId: inReview ? m.ticketId : null,
      });
    }
  }
  const moduleTickets = new Set((snap.modules || []).map((m) => m.ticketId));
  for (const row of snap.writebacks || []) {
    if (row.stage !== 'for-review' || moduleTickets.has(row.ticketId)) continue;
    const managerTarget = managerRoutingTarget(managers[row.ticketId]);
    if (!managerTarget) continue;
    reviewTargets[row.ticketId] = managerTarget.sessionId;
    if (prev?.reviewTargets?.[row.ticketId] !== managerTarget.sessionId) {
      ready.push({
        line: `- ${row.ticketId} for-review ${clipOneLine(row.deliverable || row.conclusion)}`,
        managerTarget,
        ticketId: row.ticketId,
      });
    }
  }
  events.push(...sponsorEvents('deliverable-ready', ready));
  const returned = [];
  const prevRet = prev?.returnedAt || {};
  for (const e of snap.engagements || []) {
    if (!e.returnedAt) continue;
    if (prevRet[e.id] !== e.returnedAt) returned.push(e);
  }
  if (returned.length) {
    events.push({
      kind: 'returned',
      lines: returned.map((e) => `- ${e.id} ${clipOneLine(e.title || '')}`),
    });
  }
  const nextCursor = {
    interruptKey: qk,
    moduleStatus: Object.fromEntries((snap.modules || []).map((m) => [m.id, m.status])),
    reviewTargets,
    returnedAt: Object.fromEntries((snap.engagements || []).filter((e) => e.returnedAt).map((e) => [e.id, e.returnedAt])),
    seq: prev?.seq || 0,
  };
  const wrote = [];
  for (const ev of events) {
    nextCursor.seq += 1;
    const meta = { host: 'sponsor', kind: ev.kind, repo: path.resolve(repo) };
    if (ev.managerTarget) meta.managerTarget = ev.managerTarget;
    if (ev.ticketId) meta.ticketId = ev.ticketId;
    const body = [
      `# HANDOFF — ${ev.kind}`,
      `<!-- ai-pet-handoff:${JSON.stringify(meta)} -->`,
      '',
      ...ev.lines,
      '',
    ].join('\n');
    wrote.push({ kind: ev.kind, ...writeSponsorFile(repo, td, ev.kind, body, nextCursor.seq) });
  }
  fs.writeFileSync(path.join(td, 'sponsor-handoff.json'), JSON.stringify(nextCursor, null, 2) + '\n', 'utf8');
  return { wrote };
}

export function decisionSnapshot(td) {
  const policy = readPolicy(td);
  const feas = latestFeasibility(td);
  const items = loadDecisions(td).items || [];
  return {
    profile: policy.profile,
    passLine: policy.passLine,
    mustAsk: policy.mustAsk,
    acceptanceThreshold: policy.acceptanceThreshold,
    feasibility: feas
      ? { verdict: feas.verdict, conclusion: clipOneLine(feas.conclusion || '') }
      : null,
    open: items
      .filter((d) => d.verdict === 'pending-admin' || d.verdict === 'pending-sponsor')
      .map((d) => ({
        id: d.id,
        type: d.type,
        kind: d.kind || d.type,
        verdict: d.verdict,
        conclusion: clipOneLine(d.conclusion || d.summary || ''),
      })),
  };
}
