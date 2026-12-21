'use strict';

const { useHarnessPortrait } = require('../shared/portrait-gate');

const SAMPLE_MS = 5000;
const SETTLE_MS = 10000;
const ACTIVE_MS = 5 * 60000;
const SESSION_LIMIT = 12;

function isFresh(at, now) {
  return Number.isFinite(at) && at > 0 && at <= now + 5000 && now - at <= ACTIVE_MS;
}

// Each harness has its own clock and state. A project or database change starts a fresh observation.
function createPortraitSessions() {
  const observations = new Map();
  return {
    choose(harness, scope, read, modelPortrait, harnessPortrait, now = Date.now()) {
      let state = observations.get(harness);
      if (!state || state.scope !== scope || now < state.sampled) {
        state = { scope, sampled: -Infinity, harnessPortrait: false, pendingAt: null };
        observations.set(harness, state);
      }
      if (now - state.sampled < SAMPLE_MS) {
        if (state.harnessPortrait) return state.held ||= harnessPortrait || modelPortrait;
        if (modelPortrait) state.lastModel = modelPortrait;
        return modelPortrait;
      }
      // A machine suspend or a long gap in observation cannot confirm a pending switch.
      if (now - state.sampled > SETTLE_MS) state.pendingAt = null;
      state.sampled = now;
      let next = false;
      try { next = useHarnessPortrait(read(now)); } catch (_) { /* unavailable */ }
      if (state.harnessPortrait === next) {
        state.pendingAt = null;
      } else {
        if (state.pendingAt == null) state.pendingAt = now;
        if (now - state.pendingAt >= SETTLE_MS) {
          state.harnessPortrait = next;
          state.held = next ? (harnessPortrait || state.lastModel || modelPortrait) : null;
          state.pendingAt = null;
        }
      }
      if (modelPortrait) state.lastModel = modelPortrait;
      return state.harnessPortrait ? (state.held ||= harnessPortrait || modelPortrait) : modelPortrait;
    },
  };
}

module.exports = { createPortraitSessions, isFresh, ACTIVE_MS, SESSION_LIMIT, SAMPLE_MS, SETTLE_MS };
