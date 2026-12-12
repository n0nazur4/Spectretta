'use strict';

const { observedAt, quotaSnapshot } = require('../shared/usage');

// Only derive view state. Ledger, notification and reset tracking keep the original observations.
function quotaView(providers, saved, rates, intervalSec, now = Date.now()) {
  const snapshots = {}, usageRates = {};
  for (const provider of providers) {
    const { id } = provider;
    const snapshot = quotaSnapshot(provider, saved[id], intervalSec, now);
    if (!snapshot) continue;
    snapshots[id] = snapshot;
    if (!snapshot.ok || snapshot.stale || !observedAt(snapshot) || !rates[id]) continue;
    usageRates[id] = rates[id];
  }
  return { snapshots, usageRates };
}

function ratesByHost(radar, rates) {
  const byHost = {};
  for (const host of Array.isArray(radar?.hosts) ? radar.hosts : []) {
    if (host?.provider && rates[host.provider]) byHost[host.host] = rates[host.provider];
  }
  return byHost;
}

module.exports = { quotaView, ratesByHost };
