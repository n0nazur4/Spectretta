'use strict';

const { NETWORK_APPS } = require('./monitor-window');

const FAULT_WINDOW_MS = 5 * 60000;
const COOLDOWN_MS = 10 * 60000;
const REARM_MS = 30 * 60000;
const NETWORK_FAULT_KINDS = new Set(['eof', 'tls', 'refused', 'timeout', 'connection']);
const FAULT_KINDS = new Set(['eof', 'tls', 'refused', 'region', 'forbidden', 'rate', 'timeout', 'upstream', 'connection']);

function observations(snapshot, active, now, kinds = FAULT_KINDS) {
  const rows = [];
  for (const service of snapshot?.services || []) {
    if (!NETWORK_APPS.has(service.appType) || !active.includes(service.appType)) continue;
    const success = service.lastRequestSuccessAt;
    const successAt = Number.isFinite(success) && success <= now ? success : 0;
    let count = 0, faultAt = 0, reason = '';
    const cutoff = Math.max(now - FAULT_WINDOW_MS, successAt);
    for (const event of snapshot.events || []) {
      if (event.appType !== service.appType || !kinds.has(event.kind) ||
          !Number.isFinite(event.at) || event.at <= cutoff || event.at > now) continue;
      // If a minute bucket spans a real success or our time window, only its latest failure is certain.
      count += Number.isInteger(event.count) && event.count > 0 && event.firstAt > cutoff ? event.count : 1;
      if (event.at > faultAt) { faultAt = event.at; reason = event.label; }
    }
    rows.push({ appType: service.appType, label: service.label, count, faultAt, reason, successAt });
  }
  return rows;
}

// Only real request success can resolve a request incident. TLS probes enrich the dashboard.
function createNetworkWatch({ read, activeApps, canAlert, notify, now = Date.now, history = {}, persist = () => {} }) {
  const incidents = { ...history.incidents };
  let lastAlertAt = Number(history.lastAlertAt) || 0;
  let lastProbeAt = Number(history.lastProbeAt) || 0;
  let busy = false, closed = false;
  const save = () => persist({ incidents: { ...incidents }, lastAlertAt, lastProbeAt });
  const observe = snapshot => observations(snapshot, activeApps(now()), now());

  function changes(rows) {
    const failures = [], recoveries = [];
    for (const row of rows) {
      const incident = incidents[row.appType];
      if (incident && row.successAt > incident && !row.faultAt) recoveries.push(row);
      else if (row.count >= 2 && (!incident || row.successAt > incident || row.faultAt - incident >= REARM_MS)) failures.push(row);
      else if (incident && row.faultAt > incident && row.successAt <= incident) {
        incidents[row.appType] = row.faultAt;
        save();
      }
    }
    return { failures, recoveries };
  }

  async function tick() {
    if (busy || closed) return;
    busy = true;
    try {
      const snapshot = await read({ probe: false });
      if (closed || !canAlert()) return;
      let { failures, recoveries } = changes(observe(snapshot));
      const cooldown = failures.length ? COOLDOWN_MS : 60000;
      if (lastAlertAt && now() - lastAlertAt < cooldown) return;
      const networkFailures = observations(snapshot, activeApps(now()), now(), NETWORK_FAULT_KINDS).filter(row => row.count >= 2 && failures.some(failure => failure.appType === row.appType));
      if (failures.length && (!lastProbeAt || now() - lastProbeAt >= COOLDOWN_MS)) {
        const target = failures[0].appType;
        lastProbeAt = now();
        save();
        // A failed or inconclusive probe never erases already observed log failures.
        try {
          const checks = [read({ probe: true, appType: target })];
          if (networkFailures.length) checks.push(read({ compare: 'quick', appType: networkFailures[0].appType }));
          await Promise.all(checks);
        } catch (_) { /* passive evidence still applies */ }
        if (closed || !canAlert()) return;
        const fresh = await read({ probe: false });
        if (closed || !canAlert()) return;
        ({ failures, recoveries } = changes(observe(fresh)));
      }
      if (!failures.length && !recoveries.length) return;
      notify({ failures, recoveries });
      for (const row of failures) incidents[row.appType] = row.faultAt;
      for (const row of recoveries) delete incidents[row.appType];
      lastAlertAt = now();
      save();
    } finally { busy = false; }
  }
  return { tick, close: () => { closed = true; } };
}

module.exports = { createNetworkWatch };
