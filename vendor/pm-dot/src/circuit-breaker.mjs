import path from 'node:path';
import { atomicWriteJson, readJsonSafe, withStoreLock } from './store-lock.mjs';

export function cooldownsPath(td) {
  return path.join(td, 'host-cooldowns.json');
}

function readCooldowns(td) {
  const store = readJsonSafe(cooldownsPath(td), () => ({ version: 1, hosts: {} }));
  store.hosts = Object.assign(Object.create(null), store.hosts);
  return store;
}

function withHost(td, host, operation) {
  return withStoreLock(td, 'cooldowns', () => {
    const store = readCooldowns(td);
    const save = entry => {
      store.hosts[host] = entry;
      atomicWriteJson(cooldownsPath(td), store);
      return entry;
    };
    return operation(store.hosts[host], save);
  });
}

export function recordHostFailure(td, host, {
  reason = '429/quota', baseCooldownMs = 300000, maxCooldownMs = 1800000, now = Date.now(),
} = {}) {
  return withHost(td, host, (entry, save) => {
    const consecutiveFailures = (entry?.consecutiveFailures ?? 0) + 1;
    return save({
      state: 'open', consecutiveFailures,
      cooldownUntil: now + Math.min(maxCooldownMs, baseCooldownMs * (2 ** (consecutiveFailures - 1))),
      lastReason: reason, updatedAt: now, halfOpenProbeTicketId: null,
    });
  });
}

export function recordHostSuccess(td, host, { now = Date.now() } = {}) {
  return withHost(td, host, (_entry, save) => save({
    state: 'closed', consecutiveFailures: 0, cooldownUntil: 0,
    lastReason: '', updatedAt: now, halfOpenProbeTicketId: null,
  }));
}

function cooldownView(entry, now, ticketId) {
  if (entry?.state === 'open' && now < entry.cooldownUntil) {
    return {
      blocked: true, state: 'open', remainingSec: Math.ceil((entry.cooldownUntil - now) / 1000),
      reason: entry.lastReason || '429/quota',
    };
  }
  if (entry?.state === 'open' || entry?.state === 'half-open') {
    if (entry.halfOpenProbeTicketId && entry.halfOpenProbeTicketId !== ticketId) {
      return { blocked: true, state: 'half-open', remainingSec: 0, reason: '熔断半开探针运行中' };
    }
    return { blocked: false, state: 'half-open', remainingSec: 0, probe: true, reason: entry.lastReason || '' };
  }
  return { blocked: false, state: 'closed', remainingSec: 0, reason: '' };
}

export function checkHostCooldown(td, host, { now = Date.now(), ticketId = '' } = {}) {
  const entry = readCooldowns(td).hosts[host];
  if (entry?.state !== 'open' || now < entry.cooldownUntil) return cooldownView(entry, now, ticketId);

  return withHost(td, host, (current, save) => {
    const view = cooldownView(current, now, ticketId);
    if (current?.state === 'open' && view.state === 'half-open') {
      save({ ...current, state: 'half-open', updatedAt: now });
    }
    return view;
  });
}

export function claimHalfOpenProbe(td, host, ticketId, { now = Date.now() } = {}) {
  if (!ticketId) return false;
  return withHost(td, host, (entry, save) => {
    if (entry?.halfOpenProbeTicketId === ticketId) {
      save({ ...entry, state: 'half-open', halfOpenProbeTicketId: ticketId, updatedAt: now });
      return true;
    }
    if (!cooldownView(entry, now, ticketId).probe) return false;
    save({ ...entry, state: 'half-open', halfOpenProbeTicketId: ticketId, updatedAt: now });
    return true;
  });
}

/** 启动失败或非额度终态时释放本工单占用的半开探针，避免熔断卡死。 */
export function releaseHalfOpenProbe(td, host, ticketId, { now = Date.now() } = {}) {
  if (!ticketId) return false;
  return withHost(td, host, (entry, save) => {
    if (!entry || entry.halfOpenProbeTicketId !== ticketId) return false;
    save({
      ...entry,
      state: entry.state === 'closed' ? 'closed' : 'half-open',
      halfOpenProbeTicketId: null,
      updatedAt: now,
    });
    return true;
  });
}

export function listCooldowns(td, { now = Date.now() } = {}) {
  const { hosts } = readCooldowns(td);
  return Object.keys(hosts).sort().map(host => {
    const { consecutiveFailures, cooldownUntil, lastReason, halfOpenProbeTicketId } = hosts[host];
    const { state, blocked, remainingSec } = cooldownView(hosts[host], now, '');
    return { host, state, blocked, remainingSec, consecutiveFailures, cooldownUntil, lastReason, halfOpenProbeTicketId };
  });
}

export function clearHostCooldown(td, host) {
  recordHostSuccess(td, host);
  return { ok: true, host };
}
