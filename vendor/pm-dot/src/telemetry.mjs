import fs from 'node:fs';
import path from 'node:path';

const counters = new Map([
  ['dispatch', 'dispatches'], ['reroute', 'reroutes'], ['wake', 'wakes'], ['distill', 'distills'],
  ['cooldown_open', 'cooldownTrips'], ['tamper_alert', 'tamperAlerts'], ['gate_check', 'gateChecks'],
]);

function emptyStats() {
  return {
    totalEvents: 0, dispatches: 0, reroutes: 0, wakes: 0, distills: 0,
    firstPassDistills: 0, cooldownTrips: 0, tamperAlerts: 0,
    gateChecks: 0, gatePassed: 0, gateFailed: 0, gateExceptions: 0,
    gateUnchecked: 0, gateFakePasses: 0, gateRetries: 0,
    firstPassChecks: 0, firstAttemptChecks: 0, firstPassCheckRate: null,
    byHost: {},
  };
}

export function telemetryPath(td) {
  return path.join(td, 'telemetry.jsonl');
}

export function recordTelemetry(td, event) {
  try {
    fs.mkdirSync(td, { recursive: true });
    const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
    fs.appendFileSync(telemetryPath(td), line + '\n', 'utf8');
  } catch {}
}

export function summarizeTelemetry(td) {
  const stats = emptyStats();
  let contents;
  try {
    contents = fs.readFileSync(telemetryPath(td), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return stats;
    throw error;
  }

  const hosts = new Map();
  let firstAttemptPassed = 0;
  for (const line of contents.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
    stats.totalEvents += 1;
    const counter = counters.get(event.event);
    if (counter) stats[counter] += 1;
    if (counter === 'distills' && event.firstPass === true) stats.firstPassDistills += 1;

    if (event.event === 'gate_check') {
      const result = String(event.result || '');
      if (event.retry === true) stats.gateRetries += 1;
      if (result === 'passed' && event.verified !== false) {
        stats.gatePassed += 1;
        if (event.firstPass === true) stats.firstPassChecks += 1;
      } else if (result === 'failed') stats.gateFailed += 1;
      else if (result === 'exception') stats.gateExceptions += 1;
      else if (result === 'unchecked') stats.gateUnchecked += 1;
      else if (result === 'fake') stats.gateFakePasses += 1;

      if (event.attempt === 1 && (event.verified === true || result === 'failed' || result === 'exception')) {
        stats.firstAttemptChecks += 1;
        if (result === 'passed' && event.verified !== false) firstAttemptPassed += 1;
      }
    }

    if (event.host) {
      if (!hosts.has(event.host)) {
        hosts.set(event.host, { dispatches: 0, reroutes: 0, distills: 0, cooldownTrips: 0 });
      }
      const hostStats = hosts.get(event.host);
      if (Object.hasOwn(hostStats, counter)) hostStats[counter] += 1;
    }
  }
  stats.firstPassCheckRate = stats.firstAttemptChecks
    ? Number((firstAttemptPassed / stats.firstAttemptChecks).toFixed(3))
    : null;
  stats.byHost = Object.fromEntries(hosts);
  return stats;
}
