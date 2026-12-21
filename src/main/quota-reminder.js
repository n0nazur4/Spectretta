'use strict';

const { quotaWindows, windowUnavailable, remainingPercent } = require('../shared/usage');
const { inQuietHours, todayStr, upcomingResetEvents } = require('./notify');

const KIND = 'quota-plenty';
const MAX_PACKAGES = 3;

function packageRemaining(provider, snapshot, windows, now) {
  if (!provider.enabled || provider.type === 'zcode-plan' || !snapshot?.ok ||
      snapshot.stale || snapshot.error || snapshot.unconfigured || snapshot.expired || snapshot.estimated ||
      snapshot.exhausted || snapshot.isAvailable === false ||
      snapshot.extra?.isAvailable === false || snapshot.extra?.isQuotaExceeded === true) return null;

  if (!windows.length) return null;
  let minimum = 100;
  for (const window of windows) {
    const hasAmounts = Number.isFinite(window.remaining) && Number.isFinite(window.total) && window.total > 0;
    if (hasAmounts ? window.remaining > window.total : window.usedPercent < 0 || window.usedPercent > 100) return null;
    const left = remainingPercent(window);
    if (window.expired || window.estimated || window.unavailable || window.isAvailable === false ||
        (window.resetsAt > 0 && window.resetsAt * 1000 <= now) || windowUnavailable(window) ||
        !Number.isFinite(left) || left < 70) return null;
    minimum = Math.min(minimum, left);
  }
  return minimum;
}

function planQuotaReminder(samples, config, previous, now = Date.now()) {
  if (!config.resets || inQuietHours(config.quietHours, now)) return null;
  const day = todayStr(now);
  if (previous?.day >= day) return null;

  // Leave each package out of the digest while one of its windows qualifies for the reset notice.
  const candidates = samples.flatMap(({ provider, snapshot, preferred }) => {
    const windows = quotaWindows(provider, snapshot).filter(w => w.key !== 'mcp' &&
      !(provider.type === 'zhipu' && /\bMCP\b/i.test(w.label)));
    const left = packageRemaining(provider, snapshot, windows, now);
    if (left === null || upcomingResetEvents(provider, { ...snapshot, windows }, config, now).length) return [];
    return [{ id: provider.id, name: provider.name || provider.id, left, preferred }];
  });
  const lastShown = Array.isArray(previous?.lastShown) ? new Map(previous.lastShown) : new Map();
  candidates.sort((a, b) => (lastShown.get(a.id) || '').localeCompare(lastShown.get(b.id) || '') ||
    a.id.localeCompare(b.id));
  // Reserve one place for the focused tool and rotate all other places by least-recently-shown.
  const preferredIndex = candidates.findIndex(candidate => candidate.preferred);
  if (preferredIndex > 0) candidates.unshift(...candidates.splice(preferredIndex, 1));
  const visible = candidates.slice(0, MAX_PACKAGES);
  if (!visible.length) return null;
  for (const { id } of visible) lastShown.set(id, day);
  return {
    next: { day, lastShown: [...lastShown] },
    event: {
      kind: KIND,
      eventKey: KIND + ':' + day,
      title: '订阅额度充足',
      body: visible.map(({ name, left }) => name + ' 剩余 ' + Math.floor(left) + '%').join(' · '),
    },
  };
}

module.exports = { KIND, planQuotaReminder };
