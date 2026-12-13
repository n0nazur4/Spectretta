/**
 * Codex model record inside `.team/decision.json` (`codex.router` / `codex.worker`).
 *
 * Strings are stored whole. Spawn passes the worker `model` through.
 * Optional thought is stored as `reasoning_effort` — that is the spawn field.
 * This module does not call the host spawn tool.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  readModelPair,
  rejectClearAndSet,
  rejectSameModel,
  resolveSlot,
} from './zcode-models.mjs';

const THOUGHT = 'reasoning_effort';

export function readCodex(rawCodex) {
  return readModelPair(rawCodex, THOUGHT);
}

export function loadCodex(td) {
  const file = path.join(td, 'decision.json');
  if (!fs.existsSync(file)) return null;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return readCodex(raw.codex);
}

/**
 * Merge router/worker flags into the stored codex object.
 * Does not write a second config file.
 * @returns {object|null}
 */
export function updateCodexModels(rawCodex, opts = {}) {
  rejectClearAndSet(opts.clearCodexRouter, opts.codexRouterModel, opts.codexRouterThought, 'Codex Router');
  rejectClearAndSet(opts.clearCodexWorker, opts.codexWorkerModel, opts.codexWorkerThought, 'Codex Worker');

  const current = readCodex(rawCodex) || {};
  const router = resolveSlot(current.router, {
    clear: !!opts.clearCodexRouter,
    model: opts.codexRouterModel,
    thought: opts.codexRouterThought,
    thoughtKey: THOUGHT,
    label: 'Codex Router',
  });
  const worker = resolveSlot(current.worker, {
    clear: !!opts.clearCodexWorker,
    model: opts.codexWorkerModel,
    thought: opts.codexWorkerThought,
    thoughtKey: THOUGHT,
    label: 'Codex Worker',
  });

  const touched = !!opts.clearCodexRouter
    || opts.codexRouterModel != null
    || opts.codexRouterThought != null
    || !!opts.clearCodexWorker
    || opts.codexWorkerModel != null
    || opts.codexWorkerThought != null;
  if (touched) rejectSameModel(router, worker, 'Codex');

  const stored = {};
  if (router) stored.router = router;
  if (worker) stored.worker = worker;
  return Object.keys(stored).length ? stored : null;
}
