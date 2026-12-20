import path from 'node:path';
import { atomicWriteJson, readJsonSafe, withStoreLock } from './store-lock.mjs';
import { clipOneLine } from './writeback.mjs';

const metadataFields = ['lastHost', 'lastModel', 'lastSessionId', 'lastParentSessionId', 'failureReason'];
const listFields = ['verified', 'deadEnds', 'nextSteps', 'recentActions', 'artifacts'];

export function ledgerPath(td, ticketId) {
  if (typeof ticketId !== 'string' || !/^[a-z0-9_-][a-z0-9._-]*$/i.test(ticketId)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(ticketId)) {
    throw new TypeError('Invalid ledger ticket ID');
  }
  return path.join(td, 'ledgers', `${ticketId}.json`);
}

function asArray(value) {
  return Array.isArray(value) ? value : [value];
}

function cleanLines(value, limit = 200) {
  return asArray(value).filter(item => typeof item === 'string')
    .map(item => clipOneLine(item, limit)).filter(Boolean);
}

function parseArtifact(item) {
  let label = item?.label;
  let rawPath = item?.path;
  if (typeof item === 'string') {
    const separator = item.indexOf('::');
    label = separator < 0 ? '' : item.slice(0, separator);
    rawPath = separator < 0 ? item : item.slice(separator + 2);
  }
  if (typeof rawPath !== 'string') return null;
  const relative = rawPath.trim().replaceAll('\\', '/');
  if (!relative || relative.startsWith('/') || /[:\0]/.test(relative)
      || relative.split('/').includes('..')) return null;
  const normalized = path.posix.normalize(clipOneLine(relative, 200)).replace(/\/$/, '');
  if (!normalized || normalized === '.' || normalized.split('/').includes('..')) return null;
  return { label: clipOneLine(label, 200) || path.posix.basename(normalized), path: normalized };
}

export function parseLedgerFlags({ verified = [], deadEnds = [], nextSteps = [], artifacts = [] } = {}) {
  return {
    verified: cleanLines(verified),
    deadEnds: cleanLines(deadEnds),
    nextSteps: cleanLines(nextSteps),
    artifacts: asArray(artifacts).map(parseArtifact).filter(Boolean),
  };
}

export function loadLedger(td, ticketId) {
  const file = ledgerPath(td, ticketId);
  const empty = {
    ticketId, updatedAt: null, verified: [], deadEnds: [], nextSteps: [], recentActions: [],
    lastHost: '', lastModel: '', lastSessionId: '', lastParentSessionId: '', failureReason: '', artifacts: [],
  };
  let stored;
  try {
    stored = readJsonSafe(file, null);
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return empty;
    throw error;
  }
  if (stored?.ticketId !== ticketId) return empty;
  const normalized = { ...empty, ...stored };
  for (const field of metadataFields) {
    if (typeof normalized[field] !== 'string') normalized[field] = '';
  }
  for (const field of listFields) {
    if (!Array.isArray(normalized[field])) normalized[field] = [];
  }
  if (normalized.updatedAt !== null && typeof normalized.updatedAt !== 'string') return empty;
  return { ...normalized, ...parseLedgerFlags(normalized), recentActions: cleanLines(normalized.recentActions, 160) };
}

function mergeNewest(previous, additions, limit = 12) {
  const unique = new Map();
  for (const item of [...previous, ...additions]) {
    const key = item.path ?? item;
    unique.delete(key);
    unique.set(key, item);
  }
  return [...unique.values()].slice(-limit);
}

export function updateLedger(td, ticketId, patch = {}) {
  const file = ledgerPath(td, ticketId);
  return withStoreLock(td, `ledger-${ticketId}`, () => {
    const ledger = loadLedger(td, ticketId);
    for (const [field, additions] of Object.entries(parseLedgerFlags(patch))) {
      ledger[field] = mergeNewest(ledger[field], additions);
    }
    ledger.recentActions = mergeNewest(ledger.recentActions, cleanLines(patch.recentActions, 160), 10);
    for (const field of metadataFields) {
      if (typeof patch[field] === 'string') ledger[field] = clipOneLine(patch[field], 200) || ledger[field];
    }
    ledger.updatedAt = new Date().toISOString();
    return atomicWriteJson(file, ledger);
  });
}

export function buildHandoffContext(td, ticketId, { seedTicketId = '' } = {}) {
  const ledger = loadLedger(td, ticketId);
  const context = {};
  if (seedTicketId && seedTicketId !== ticketId) {
    const seed = loadLedger(td, seedTicketId);
    for (const field of ['verified', 'deadEnds', 'nextSteps', 'artifacts']) {
      ledger[field] = mergeNewest(seed[field], ledger[field]);
    }
    context.seededFrom = seedTicketId;
  }
  if (!ledger.failureReason && !ledger.lastHost && !ledger.lastSessionId
      && listFields.every(field => !ledger[field].length)) return null;
  for (const field of metadataFields) {
    if (ledger[field]) context[field] = ledger[field];
  }
  for (const field of listFields) context[field] = ledger[field];
  return context;
}

export function buildResumeCommand(host, { sessionId, cwd, prompt } = {}) {
  if (!sessionId) return null;
  switch (host) {
    case 'codex': return ['codex', 'exec', 'resume', '--json', sessionId, '-'];
    case 'claude': return ['claude', '-p', '--resume', sessionId, '--', prompt];
    case 'cursor': return ['cursor-agent', '-p', '--force', '--trust', '--output-format', 'stream-json',
      '--resume', sessionId, '--workspace', cwd, prompt];
    default: return null;
  }
}
