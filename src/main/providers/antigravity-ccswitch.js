'use strict';

// Provider adapter for the Antigravity quota snapshot that CC Switch already
// maintains in ~/.cc-switch/agy_accounts.json. Read-only: no agy CLI, no
// network requests. Snapshots older than 2 hours are flagged stale (CC Switch
// refreshes the Agy quota roughly hourly).

const os = require('node:os');
const { base } = require('./util');
const { antigravitySnapshot, STALE_MS } = require('../cc-switch-accounts');

function resolveHome(ctx, provider) {
  return (ctx && typeof ctx.home === 'string' && ctx.home)
    || (provider && typeof provider.home === 'string' && provider.home)
    || process.env.USERPROFILE
    || process.env.HOME
    || os.homedir();
}

function createProvider(opts = {}) {
  const readSnapshot = typeof opts.readSnapshot === 'function' ? opts.readSnapshot : antigravitySnapshot;
  const clock = typeof opts.clock === 'function' ? opts.clock : Date.now;
  const staleMs = Number.isFinite(opts.staleMs) ? opts.staleMs : STALE_MS;

  return async function fetchSnapshot(provider, ctx = {}) {
    const now = clock();
    const home = resolveHome(ctx, provider);
    let data;
    try {
      data = readSnapshot(home, { provider, now });
    } catch (_) {
      data = null;
    }
    const s = { ...base(provider), kind: 'window', source: 'ccswitch', at: now, stale: false };
    if (!data || typeof data !== 'object') {
      s.ok = false;
      s.unconfigured = true;
      s.error = 'Antigravity 额度快照不可用';
      s.extra = { reason: 'ccswitch-error' };
      return s;
    }
    s.accountKey = data.accountKey || null;
    s.accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const at = Number.isFinite(data.at) ? data.at : now;
    s.at = at;
    s.stale = now - at >= staleMs;
    s.extra = { ...(data.extra && typeof data.extra === 'object' ? data.extra : {}) };
    if (data.ok && Array.isArray(data.windows) && data.windows.length) {
      s.ok = true;
      s.windows = data.windows;
      s.stale = now - at >= staleMs;
      return s;
    }
    s.ok = false;
    s.unconfigured = true;
    s.error = data.error || 'Antigravity 额度快照不可用';
    s.extra.reason = s.extra.reason || 'ccswitch-unavailable';
    return s;
  };
}

const defaultProvider = createProvider();

module.exports = {
  type: 'antigravity-ccswitch',
  fetchSnapshot: defaultProvider,
  createProvider,
  STALE_MS,
};
