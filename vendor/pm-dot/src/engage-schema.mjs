/** Engagement protocol — draft→out→in_progress→delivered→accepted|rejected */
import fs from 'node:fs';
import path from 'node:path';
import { acquire, loadLeases, pruneExpired, release } from './lease.mjs';

export const ENGAGE_STATES = [
  'draft',
  'out',
  'in_progress',
  'delivered',
  'accepted',
  'rejected',
];

const TRANSITIONS = {
  draft: ['out'],
  out: ['in_progress', 'delivered'], // delivered may skip if vendor marks done offline
  in_progress: ['delivered'],
  delivered: ['accepted', 'rejected'],
  accepted: [],
  rejected: ['out'], // re-dispatch
};

const DISPATCH_NOTE = 'brief written';

export function engagementsPath(teamDir) {
  return path.join(teamDir, 'engagements.json');
}

export function ensureEngagements(teamDir) {
  const p = engagementsPath(teamDir);
  if (!fs.existsSync(p)) {
    fs.mkdirSync(teamDir, { recursive: true });
    fs.writeFileSync(
      p,
      JSON.stringify(
        { version: 1, items: [], note: 'Phase D: handoffVia=ai-pet; truth in this file' },
        null,
        2,
      ) + '\n',
    );
  }
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function saveEngagements(teamDir, data) {
  fs.mkdirSync(teamDir, { recursive: true });
  fs.writeFileSync(engagementsPath(teamDir), JSON.stringify(data, null, 2) + '\n');
}

function nextId(data) {
  let max = 0;
  for (const e of data.items || []) {
    const m = /^E-(\d+)$/.exec(e.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `E-${String(max + 1).padStart(3, '0')}`;
}

export function addDraft(teamDir, { id, title, writeSet, host, nodeId = null }) {
  const data = ensureEngagements(teamDir);
  const eid = id || nextId(data);
  if (data.items.some((x) => x.id === eid)) throw Object.assign(new Error(`dup engage ${eid}`), { code: 'DUP_ENGAGE' });
  const item = {
    id: eid,
    title: title || eid,
    writeSet: writeSet || [],
    host: host || 'generic',
    state: 'draft',
    handoffVia: 'ai-pet',
    nodeId,
    briefPath: null,
    history: [{ at: new Date().toISOString(), state: 'draft', note: 'created' }],
  };
  data.items.push(item);
  saveEngagements(teamDir, data);
  return item;
}

export function getEngage(teamDir, id) {
  const data = ensureEngagements(teamDir);
  const e = data.items.find((x) => x.id === id);
  if (!e) throw Object.assign(new Error(`missing engage ${id}`), { code: 'NO_ENGAGE' });
  return { data, e };
}

function transit(e, to, note = '') {
  const ok = TRANSITIONS[e.state] || [];
  if (!ok.includes(to)) {
    throw Object.assign(
      new Error(`illegal engage transition ${e.state} → ${to} (allow: ${ok.join('|') || 'none'})`),
      { code: 'BAD_ENGAGE_STATE' },
    );
  }
  e.state = to;
  e.history = e.history || [];
  e.history.push({ at: new Date().toISOString(), state: to, note });
}

export function engageOut(teamDir, id, { host, writeSet, briefDir } = {}) {
  const { data, e } = getEngage(teamDir, id);
  if (host) e.host = host;
  if (writeSet?.length) e.writeSet = writeSet;
  e.handoffVia = 'ai-pet';
  const dir = briefDir || path.join(teamDir, 'engagements', e.id);
  const briefPath = path.join(dir, 'BRIEF.md');
  const brief = [
    `# 外包 Brief · ${e.id}`,
    '',
    `> handoffVia: ai-pet · host: ${e.host} · state: out`,
    '',
    `## 标题`,
    e.title,
    '',
    `## 写集`,
    ...(e.writeSet || []).map((p) => `- \`${p}\``),
    '',
    `## 接包方`,
    `经 ai-pet 转接到 **${e.host}**。完成后回传，发包方执行 \`team engage deliver\` / \`team engage in\`。`,
    '',
  ].join('\n');
  transit(e, 'out', DISPATCH_NOTE);
  const ownerId = engageLeaseOwner(e);
  const lease = e.writeSet?.length
    ? acquire(teamDir, { ownerId, paths: e.writeSet, reason: `engage out ${id}` })
    : null;
  e.briefPath = briefPath.replace(/\\/g, '/');
  e.returnedAt = null;
  e.handoffFile = null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(briefPath, brief, 'utf8');
    saveEngagements(teamDir, data);
  } catch (error) {
    if (lease) release(teamDir, ownerId, lease.id);
    throw error;
  }
  return e;
}

export function engageLeaseOwner(e) {
  return `engage:${e.host}:${e.id}`;
}

export function assertEngageLease(teamDir, e) {
  if (!e.writeSet?.length) return;
  const { leases } = pruneExpired(loadLeases(teamDir));
  const held = new Set(leases
    .filter((lease) => lease.ownerId === engageLeaseOwner(e))
    .flatMap((lease) => lease.paths));
  if (e.writeSet.some((file) => !held.has(file))) {
    throw Object.assign(new Error(`missing active lease for engage ${e.id}`), { code: 'LEASE_CONFLICT' });
  }
}

/** After live HANDOFF succeeds: stamp file path so engage state matches IPC. */
export function engageStampHandoff(teamDir, id, { handoffFile, note = 'live handoff ok' } = {}) {
  const { data, e } = getEngage(teamDir, id);
  if (handoffFile) e.handoffFile = String(handoffFile).replace(/\\/g, '/');
  e.history = e.history || [];
  e.history.push({ at: new Date().toISOString(), state: e.state, note });
  saveEngagements(teamDir, data);
  return e;
}

/** Mark vendor returned (does not deliver); unlocks clear next-step for deliver/in. */
export function engageMarkReturned(teamDir, id, { note = '已交回' } = {}) {
  const { data, e } = getEngage(teamDir, id);
  e.returnedAt = new Date().toISOString();
  e.history = e.history || [];
  e.history.push({ at: e.returnedAt, state: e.state, note });
  saveEngagements(teamDir, data);
  return e;
}

/**
 * Consume pet/CLI return receipts: `.team/engagements/<id>/RETURNED.md`
 * → stamp returnedAt (does not change engage state; deliver/in still explicit).
 * Safe to call from status --json; idempotent when returnedAt already set.
 */
export function consumeReturnMarkers(teamDir, { note = 'RETURNED.md writeback' } = {}) {
  const data = ensureEngagements(teamDir);
  let changed = 0;
  const stamped = [];
  for (const e of data.items || []) {
    if (e.returnedAt) continue;
    if (!['out', 'in_progress', 'delivered'].includes(e.state)) continue;
    const marker = path.join(teamDir, 'engagements', e.id, 'RETURNED.md');
    const receipt = fs.statSync(marker, { throwIfNoEntry: false });
    if (!receipt?.isFile()) continue;
    // HANDOFF publication can add another 'out' entry. Use the actual dispatch.
    const dispatch = e.history?.findLast((entry) => entry.state === 'out' && entry.note === DISPATCH_NOTE);
    if (dispatch && receipt.mtimeMs < Date.parse(dispatch.at)) continue;
    e.returnedAt = new Date().toISOString();
    e.history = e.history || [];
    e.history.push({ at: e.returnedAt, state: e.state, note });
    changed += 1;
    stamped.push(e.id);
  }
  if (changed) saveEngagements(teamDir, data);
  return { changed, stamped, engagements: data };
}

export function engageMarkInProgress(teamDir, id) {
  const { data, e } = getEngage(teamDir, id);
  transit(e, 'in_progress', 'vendor working');
  assertEngageLease(teamDir, e);
  saveEngagements(teamDir, data);
  return e;
}

export function engageDeliver(teamDir, id, { note = '' } = {}) {
  const { data, e } = getEngage(teamDir, id);
  if (e.state === 'out') transit(e, 'delivered', note || 'delivered from out');
  else transit(e, 'delivered', note || 'delivered');
  saveEngagements(teamDir, data);
  return e;
}

export function engageAccept(teamDir, id, { note = 'accepted' } = {}) {
  const { data, e } = getEngage(teamDir, id);
  transit(e, 'accepted', note);
  saveEngagements(teamDir, data);
  return e;
}

export function engageReject(teamDir, id, { reason = 'rejected' } = {}) {
  const { data, e } = getEngage(teamDir, id);
  transit(e, 'rejected', reason);
  saveEngagements(teamDir, data);
  return e;
}

export function listEngages(teamDir) {
  return ensureEngagements(teamDir).items || [];
}
