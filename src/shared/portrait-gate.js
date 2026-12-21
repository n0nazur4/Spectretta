'use strict';

const HARNESS_AT = 3;

function modelId(model) {
  if (typeof model !== 'string') return '';
  const id = model.replace(/\s*\[[^\]]*\]\s*$/, '').trim().toLowerCase();
  return /^(?:cursor[-_ ])?(?:auto|default|fast[-_ ]?model|smart[-_ ]?model|auto[-_ ]?model|default[-_ ]?model|gfmodel)$/.test(id) ? '' : id;
}

function useHarnessPortrait(models) {
  if (!Array.isArray(models)) return false;
  return new Set(models.map(modelId).filter(Boolean)).size >= HARNESS_AT;
}

module.exports = { HARNESS_AT, useHarnessPortrait };
