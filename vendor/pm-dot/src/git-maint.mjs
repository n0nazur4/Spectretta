/**
 * Router owns git. Workers edit leased paths and report; they do not push,
 * merge main, or write the commit message.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { classifyGate, isVerifiedGate, loadQueue, runGate } from './gate.mjs';
import { loadLeases, pathCovered, pruneExpired, release } from './lease.mjs';
import { listFlasks, toAsciiFlaskId, vacuumLandedBranch } from './flasks.mjs';
import { syncAtlasOnLand } from './atlas.mjs';
import { inspectTestTampering } from './anti-tamper.mjs';
import { loadBoard } from './board.mjs';
import { recordTelemetry } from './telemetry.mjs';
import {
  appendDecision,
  loadDecisions,
  loadModules,
  nextDecisionId,
  saveModules,
} from './pm-files.mjs';
import { enqueueSponsorAsk, loadTickets, reopenTicket } from './router.mjs';
import { assertOneLine, clipOneLine } from './writeback.mjs';

/** ahead + behind above this is too far from main for an automatic land. */
export const DIVERGE_LIMIT = 24;

function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
}

function isRepo(repo) {
  const r = git(repo, ['rev-parse', '--is-inside-work-tree']);
  return r.status === 0 && String(r.stdout || '').trim() === 'true';
}

function currentBranch(repo) {
  const r = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (r.status !== 0) return '';
  return String(r.stdout || '').trim();
}

function porcelainPath(line) {
  const body = line.slice(3);
  const arrow = body.lastIndexOf(' -> ');
  let p = (arrow >= 0 ? body.slice(arrow + 4) : body).trim();
  if (p.startsWith('"') && p.endsWith('"')) p = p.slice(1, -1);
  return p.replace(/\\/g, '/');
}

/** Product dirt only. `.team/` is the control plane, not a worker diff. */
function workPaths(repo) {
  const r = git(repo, ['status', '--porcelain', '-uall']);
  if (r.status !== 0) return [];
  const out = [];
  for (const line of String(r.stdout || '').split('\n')) {
    if (line.length < 4) continue;
    const p = porcelainPath(line);
    if (!p || p === '.team' || p.startsWith('.team/') || p.startsWith('.v2c/') || p.startsWith('.video_agent/')) continue;
    out.push(p);
  }
  return out;
}

function resolveBase(repo, base) {
  if (git(repo, ['rev-parse', '--verify', '--quiet', base]).status === 0) return base;
  if (base === 'main' && git(repo, ['rev-parse', '--verify', '--quiet', 'origin/main']).status === 0) {
    return 'origin/main';
  }
  return '';
}

function aheadBehind(repo, base, head) {
  const resolved = resolveBase(repo, base);
  if (!resolved) return null;
  if (git(repo, ['rev-parse', '--verify', '--quiet', head]).status !== 0) return null;
  const r = git(repo, ['rev-list', '--left-right', '--count', `${resolved}...${head}`]);
  if (r.status !== 0) return null;
  const [behind, ahead] = String(r.stdout || '').trim().split(/\s+/).map((n) => Number(n) || 0);
  return { ahead, behind, base: resolved };
}

/** One line: branch, dirty or clean, ahead/behind main. Never a diff. */
export function gitStatusLine(repo, { base = 'main' } = {}) {
  if (!isRepo(repo)) return '（无 git）';
  if (git(repo, ['rev-parse', '--verify', 'HEAD']).status !== 0) return '（无提交）';
  const branch = currentBranch(repo) || 'HEAD';
  const dirty = workPaths(repo).length > 0;
  const counts = aheadBehind(repo, base, branch === 'HEAD' ? 'HEAD' : branch);
  const state = dirty ? 'dirty' : 'clean';
  if (!counts) return clipOneLine(`${branch} · ${state} · no-base`);
  return clipOneLine(`${branch} · ${state} · ahead ${counts.ahead} behind ${counts.behind}`);
}

export function gitStatus(repo) {
  return {
    ok: true,
    role: 'router',
    action: 'git.status',
    line: gitStatusLine(repo),
  };
}

export function branchNameFor(moduleId) {
  return `team/${toAsciiFlaskId(moduleId || 'module')}`;
}

/** Record the module branch, and create it when HEAD exists. */
export function bindModuleBranch(repo, mod) {
  const name = mod.branch || branchNameFor(mod.id);
  mod.branch = name;
  let created = false;
  if (isRepo(repo) && git(repo, ['rev-parse', '--verify', 'HEAD']).status === 0) {
    const exists = git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`]).status === 0;
    if (!exists) created = git(repo, ['branch', name, 'HEAD']).status === 0;
  }
  return { branch: name, created };
}

function latestAccept(td, moduleId) {
  const items = (loadDecisions(td).items || []).filter((d) => d.type === 'accept' && d.moduleId === moduleId);
  return items.length ? items[items.length - 1] : null;
}

function resolveGate(td, override) {
  const explicit = String(override || '').trim();
  if (explicit) return { cmd: explicit, source: 'override' };
  const cfg = path.join(td, 'config.json');
  if (fs.existsSync(cfg)) {
    try {
      const j = JSON.parse(fs.readFileSync(cfg, 'utf8'));
      if (j.gateCommand && String(j.gateCommand).trim()) {
        return { cmd: String(j.gateCommand).trim(), source: 'config' };
      }
    } catch {
      /* fall through to a verified history gate */
    }
  }
  const last = [...(loadQueue(td).items || [])].reverse().find((i) => i.gate && i.state === 'accepted');
  if (last?.gate && isVerifiedGate(last.gate)) return { cmd: last.gate, source: 'history' };
  return { cmd: String(last?.gate || '').trim(), source: 'default' };
}

function gateHistory(td, nodeId) {
  try {
    return (loadQueue(td).items || []).filter((item) => (
      item.nodeId === nodeId && item.state && item.state !== 'pending' && item.state !== 'running'
    ));
  } catch {
    return [];
  }
}

function recordGateCheck(td, payload) {
  recordTelemetry(td, { event: 'gate_check', ...payload });
}

function holdGate(td, mod, { refused, reason, gate, disposition = 'admin' }) {
  return landBase({
    moduleId: mod.id,
    refused,
    hint: clipOneLine(reason),
    disposition,
    gate,
    bounced: false,
  });
}

function leasePaths(td) {
  return pruneExpired(loadLeases(td)).leases.flatMap((l) => l.paths || []);
}

function landBase({ moduleId, refused, hint, disposition, gate = null, bounced = false }) {
  return {
    ok: false,
    role: 'router',
    action: 'git.land',
    moduleId,
    refused,
    hint,
    merged: false,
    disposition,
    bounced,
    escalated: false,
    interrupt: null,
    gate,
  };
}

function hold(td, mod, { refused, reason, bounce, gate = null }) {
  let bounced = false;
  if (bounce && mod.ticketId) {
    reopenTicket(td, {
      ticketId: mod.ticketId,
      conclusion: clipOneLine(`打回：${reason}`),
      gap: reason,
    });
    bounced = true;
  }
  return landBase({
    moduleId: mod.id,
    refused,
    hint: reason,
    disposition: bounced ? 'bounce' : 'admin',
    gate,
    bounced,
  });
}

function escalateIrreversible(td, mod) {
  const summary = '拒绝强推或删除历史';
  const item = {
    id: nextDecisionId(td),
    at: new Date().toISOString(),
    type: 'request',
    kind: 'irreversible',
    moduleId: mod?.id || null,
    ticketId: mod?.ticketId || null,
    summary,
    conclusion: summary,
    verdict: 'pending-sponsor',
    escalated: true,
  };
  appendDecision(td, item);
  enqueueSponsorAsk(td, {
    ticketId: mod?.ticketId || item.id,
    decisionId: item.id,
    moduleId: mod?.id || null,
    interrupt: 'decision-escalation',
    question: 'Git 不可逆（强推或删历史）须赞助人',
    summary,
  });
  return {
    ok: false,
    role: 'router',
    action: 'git.land',
    moduleId: mod?.id || null,
    refused: 'irreversible',
    hint: summary,
    merged: false,
    disposition: 'ask-sponsor',
    bounced: false,
    escalated: true,
    interrupt: 'decision-escalation',
    gate: null,
  };
}

function mergeBranch(repo, source, target, message) {
  if (source === target) return { ok: false, error: '源分支与目标相同' };
  if (currentBranch(repo) !== target) {
    const co = git(repo, ['checkout', target]);
    if (co.status !== 0) return { ok: false, error: co.stderr || co.stdout || '无法切到目标分支' };
  }
  const mg = git(repo, [
    '-c', 'user.email=team-admin@local',
    '-c', 'user.name=team-admin',
    'merge', '--no-ff', source, '-m', message,
  ]);
  if (mg.status !== 0) {
    git(repo, ['merge', '--abort']);
    return { ok: false, error: (mg.stderr || mg.stdout || '合入失败').slice(0, 300) };
  }
  const sha = git(repo, ['rev-parse', 'HEAD']);
  return { ok: true, sha: String(sha.stdout || '').trim() };
}

/**
 * Merge a module branch into the target only after decide accept = reached.
 * The existing gate runs first. Dirty trees, unleased paths, and a large
 * split from main stay with the admin (or bounce). Force-push / history
 * delete is not executed; it asks the sponsor.
 */
export function gitLand(repo, td, opts = {}) {
  const data = loadModules(td);
  const mod = opts.moduleId
    ? data.modules.find((m) => m.id === opts.moduleId || m.title === opts.moduleId)
    : null;
  if (opts.irreversible) {
    if (opts.moduleId && !mod) {
      const err = new Error(`没有模块 ${opts.moduleId}`);
      err.code = 'BAD_DECISION';
      throw err;
    }
    return escalateIrreversible(td, mod);
  }
  if (!mod) {
    const err = new Error(`没有模块 ${opts.moduleId || ''}`);
    err.code = 'BAD_DECISION';
    throw err;
  }

  const accept = latestAccept(td, mod.id);
  if (!accept || accept.verdict !== 'reached') {
    return landBase({
      moduleId: mod.id,
      refused: 'not-accepted',
      hint: 'decide accept 不是 reached，拒绝合入',
      disposition: 'reject',
    });
  }

  const paths = isRepo(repo) ? workPaths(repo) : [];
  const covered = leasePaths(td);
  const unleased = paths.filter((p) => !pathCovered(covered, p));
  if (unleased.length) {
    const reason = clipOneLine(`未租约路径 ${unleased[0]}${unleased.length > 1 ? ` 等${unleased.length}个` : ''}`);
    return hold(td, mod, { refused: 'unleased', reason, bounce: !!opts.bounce });
  }
  if (paths.length) {
    return hold(td, mod, {
      refused: 'dirty',
      reason: clipOneLine(`脏工作区 ${paths.length} 个路径`),
      bounce: !!opts.bounce,
    });
  }

  const primaryBranch = mod.branch || branchNameFor(mod.id);
  const linkedTicket = mod.ticketId ? (loadTickets(td).tickets || []).find((t) => t.id === mod.ticketId) : null;
  const activeWorkerId = linkedTicket?.assignment?.workerId || mod.workerId || '';
  const workerBranch = linkedTicket?.execution?.headless?.branch
    || linkedTicket?.execution?.subagent?.branch
    || (activeWorkerId ? branchNameFor(activeWorkerId) : '');
  const allFlasks = isRepo(repo) ? (listFlasks(repo).flasks || []) : [];
  // Prefer `workerBranch` (`team/w-<mod>`) when a real flask worktree is attached to it
  // or when the worker committed onto `team/w-<mod>` ahead of `team/<mod>`.
  let source = primaryBranch;
  if (workerBranch && workerBranch !== primaryBranch && isRepo(repo)) {
    const workerRefExists = git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${workerBranch}`]).status === 0;
    const workerHasFlask = allFlasks.some((f) => f.branch === workerBranch && f.exists);
    const workerAhead = workerRefExists && git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${primaryBranch}`]).status === 0
      ? Number(git(repo, ['rev-list', '--count', `${primaryBranch}..${workerBranch}`]).stdout.trim()) > 0
      : workerRefExists;
    if (workerHasFlask || workerAhead) {
      source = workerBranch;
    }
  }
  const target = opts.into || 'main';
  const limit = Number.isFinite(Number(opts.maxDiverge)) ? Number(opts.maxDiverge) : DIVERGE_LIMIT;
  const counts = isRepo(repo) ? aheadBehind(repo, target, source) : null;
  if (counts && counts.ahead + counts.behind > limit) {
    const reason = clipOneLine(`与 ${counts.base} 分叉 ahead ${counts.ahead} behind ${counts.behind}，超过 ${limit}`);
    return hold(td, mod, { refused: 'diverged', reason, bounce: !!opts.bounce });
  }
  if (!isRepo(repo)) {
    return hold(td, mod, { refused: 'no-git', reason: '没有 git 仓库', bounce: false });
  }
  if (git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${source}`]).status !== 0) {
    return hold(td, mod, { refused: 'no-branch', reason: `没有分支 ${source}`, bounce: !!opts.bounce });
  }
  if (git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${target}`]).status !== 0) {
    return hold(td, mod, { refused: 'no-target', reason: `没有目标分支 ${target}`, bounce: false });
  }

  // Check whether `source` is currently checked out in an attached flask worktree.
  // Git forbids `git checkout <source>` in the main repo while a worktree holds `<source>`,
  // so when a flask exists we validate cleanliness & run the gate directly inside the flask!
  const attachedFlask = listFlasks(repo).flasks?.find((f) => f.branch === source && f.exists) || null;
  if (attachedFlask && attachedFlask.dirty) {
    const reason = clipOneLine(`反应瓶工作树仍有 ${attachedFlask.dirtyCount} 个未提交文件`);
    return hold(td, mod, { refused: 'dirty', reason, bounce: !!opts.bounce });
  }

  let gateRepo = repo;
  if (attachedFlask) {
    gateRepo = attachedFlask.path;
  } else if (currentBranch(repo) !== source) {
    const co = git(repo, ['checkout', source]);
    if (co.status !== 0) {
      return hold(td, mod, { refused: 'no-branch', reason: `无法切到 ${source}`, bounce: !!opts.bounce });
    }
  }

  const host = linkedTicket?.assignment?.host || linkedTicket?.execution?.host || '';
  let gateSpec;
  let prior;
  try {
    gateSpec = resolveGate(td, opts.gate);
    prior = gateHistory(td, mod.id);
  } catch (e) {
    recordGateCheck(td, {
      moduleId: mod.id,
      ticketId: mod.ticketId || null,
      host,
      result: 'exception',
      verified: false,
      check: 'exception',
      attempt: 1,
      retry: false,
      firstPass: false,
    });
    return holdGate(td, mod, {
      refused: 'gate',
      reason: `合入前检查异常：${e?.message || 'gate 异常'}`,
      gate: 'exception',
    });
  }
  const attempt = prior.length + 1;
  const retry = prior.some((item) => item.state === 'failed' || item.state === 'unconfigured' || item.exception);
  const gateKind = classifyGate(gateSpec.cmd);
  const explicitCompat = gateSpec.source === 'override' || gateSpec.source === 'config';
  if (gateKind === 'unconfigured' || (gateKind === 'placeholder' && !explicitCompat)) {
    const fake = gateKind === 'placeholder';
    recordGateCheck(td, {
      moduleId: mod.id,
      ticketId: mod.ticketId || null,
      host,
      result: fake ? 'fake' : 'unchecked',
      verified: false,
      check: fake ? 'placeholder' : 'skipped',
      attempt,
      retry,
      firstPass: false,
      source: gateSpec.source,
    });
    return holdGate(td, mod, {
      refused: 'gate-unchecked',
      reason: fake ? '合入前仅占位门禁，假成功不合入' : '合入前未配置真实门禁，未验证不合入',
      gate: fake ? 'placeholder' : 'unconfigured',
    });
  }

  let item;
  try {
    item = runGate(td, gateRepo, mod.id, gateSpec.cmd);
  } catch (e) {
    if (e.code === 'QUEUE_BUSY') {
      return hold(td, mod, { refused: 'gate-busy', reason: '已有 gate 在排队', bounce: false });
    }
    recordGateCheck(td, {
      moduleId: mod.id,
      ticketId: mod.ticketId || null,
      host,
      result: 'exception',
      verified: false,
      check: 'exception',
      attempt,
      retry,
      firstPass: false,
      source: gateSpec.source,
    });
    return holdGate(td, mod, {
      refused: 'gate',
      reason: `合入前检查异常：${e?.message || 'gate 异常'}`,
      gate: 'exception',
    });
  }

  const exception = Boolean(item?.exception) || item?.check === 'exception';
  const accepted = item?.state === 'accepted';
  const verifiedPass = accepted && item?.verified === true;
  const fakePass = accepted && gateKind === 'placeholder';
  const passed = verifiedPass || fakePass;
  const result = exception
    ? 'exception'
    : (verifiedPass ? 'passed' : (fakePass ? 'fake' : (item?.state === 'unconfigured' ? 'unchecked' : 'failed')));
  recordGateCheck(td, {
    moduleId: mod.id,
    ticketId: mod.ticketId || null,
    host,
    result,
    verified: verifiedPass,
    check: item?.check || 'executed',
    attempt,
    retry,
    firstPass: attempt === 1 && verifiedPass,
    durationMs: item?.durationMs ?? null,
    exitCode: item?.exitCode ?? null,
    source: gateSpec.source,
  });
  if (!passed) {
    return holdGate(td, mod, {
      refused: result === 'unchecked' ? 'gate-unchecked' : 'gate',
      reason: exception
        ? `合入前检查异常：${item?.error || 'gate 异常'}`
        : (item?.error || (result === 'unchecked' ? '合入前未配置真实门禁，未验证不合入' : 'gate 未通过')),
      gate: exception ? 'exception' : (item?.state || 'failed'),
      disposition: exception || result === 'unchecked' ? 'admin' : 'reject',
    });
  }

  const message = assertOneLine(
    opts.message || `land ${mod.id}: ${accept.conclusion || '验收达到预期'}`,
    'message',
  );
  const preSha = String(git(repo, ['rev-parse', target]).stdout || '').trim();
  const merged = mergeBranch(repo, source, target, message);
  if (!merged.ok) {
    return hold(td, mod, {
      refused: 'merge',
      reason: clipOneLine(merged.error || '合入失败'),
      bounce: !!opts.bounce,
      gate: 'accepted',
    });
  }
  mod.branch = source;
  saveModules(td, data);

  let changedPaths = [];
  if (preSha && merged.sha) {
    const diffRes = git(repo, ['diff', '--name-only', `${preSha}..${merged.sha}`]);
    if (diffRes.status === 0 && diffRes.stdout) {
      changedPaths = String(diffRes.stdout)
        .split(/\r?\n/u)
        .map((s) => s.trim().replaceAll('\\', '/'))
        .filter((p) => p && p !== '.team' && !p.startsWith('.team/'));
    }
  }
  const atlas = syncAtlasOnLand(repo, td, {
    changedPaths,
    notes: linkedTicket?.atlasNotes || [],
  });
  const workerWriteSet = linkedTicket?.assignment?.workerId
    ? (loadBoard(td).nodes.find((n) => n.id === linkedTicket.assignment.workerId)?.writeSet || [])
    : [];
  const tamperAlerts = (preSha && merged.sha)
    ? inspectTestTampering(repo, preSha, merged.sha, { writeSet: workerWriteSet })
    : null;
  const landedHost = linkedTicket?.assignment?.host || linkedTicket?.execution?.host || '';
  recordTelemetry(td, {
    event: 'distill',
    moduleId: mod.id,
    ticketId: mod.ticketId || null,
    host: landedHost,
    firstPass: (linkedTicket?.hostHistory?.length || 1) <= 1 && !tamperAlerts?.tampered,
  });
  if (tamperAlerts?.tampered) {
    recordTelemetry(td, {
      event: 'tamper_alert',
      moduleId: mod.id,
      ticketId: mod.ticketId || null,
      host: landedHost,
      files: tamperAlerts.findings.map((f) => f.file),
    });
  }

  // Automatic Vacuum GC: once merged cleanly, release path lease and remove clean flask worktree
  release(td, mod.id);
  if (mod.workerId) release(td, mod.workerId);
  const vacuum = opts.keepFlask ? { removed: false, reason: 'keep-flask' } : vacuumLandedBranch(repo, source);
  if (!opts.keepFlask && primaryBranch !== source && primaryBranch.startsWith('team/')) {
    git(repo, ['branch', '-d', primaryBranch]);
  }

  return {
    ok: true,
    role: 'router',
    action: 'git.land',
    moduleId: mod.id,
    verdict: 'reached',
    merged: true,
    into: target,
    branch: source,
    sha: merged.sha,
    message,
    gate: 'accepted',
    vacuum,
    ...(atlas ? { atlas } : {}),
    ...(tamperAlerts?.tampered ? { tamperAlerts } : {}),
    disposition: 'landed',
    bounced: false,
    escalated: false,
    interrupt: null,
  };
}
