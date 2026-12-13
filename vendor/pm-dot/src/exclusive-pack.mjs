/**
 * Short exclusive worker context (schemes A–C).
 *
 * Shared file is the materialized pack. The parent transcript is not.
 * This module does not call spawn_agent, forkAssistant, or
 * forkStableConversationAtMessage. Codex and Zcode only get a delivery
 * sentence for the APIs those hosts already have. Cursor, DSH, and Claude
 * share the same footer and get no extra spawn API.
 */

export const DO_NOT_READ_SKILL = '不要读 UNIVERSAL.md，也不要读 SKILL.md。';

export const DO_NOT_FORK_TRANSCRIPT = '不要 fork，也不要复制父会话转录。';

/** Required Codex spawn_agent value. The host default "all" copies the parent transcript. */
export const CODEX_FORK_TURNS = 'none';

export const CODEX_DELIVERY_NOTE =
  `Codex 交付：spawn_agent 必须传 fork_turns: "${CODEX_FORK_TURNS}"，并且必须传管理员选定的 worker model。禁止省略 model，禁止用父会话模型。缺省 all 会带上父对话，不要用 all。message 就是本工作包正文。`;

export const ZCODE_DELIVERY_NOTE =
  'Zcode 交付：把本工作包作为 Agent 工具的 prompt（新会话 / executeTurn）。不要 forkAssistant，不要 forkStableConversationAtMessage。';

export function isRouterPack(role) {
  return role === 'L1_pm';
}

/** @param {string} [host] */
export function hostDeliveryNote(host) {
  const name = String(host || '').toLowerCase();
  if (name === 'codex') return CODEX_DELIVERY_NOTE;
  if (name === 'zcode') return ZCODE_DELIVERY_NOTE;
  return '';
}

/**
 * Lines still missing from a worker pack. Router packs get nothing here.
 * @param {string} existingText
 * @param {{ role?: string, host?: string }} [opts]
 */
export function exclusiveSuffix(existingText, { role, host } = {}) {
  if (isRouterPack(role)) return '';
  const text = String(existingText || '');
  const lines = [];
  if (!text.includes(DO_NOT_READ_SKILL)) lines.push(DO_NOT_READ_SKILL);
  if (!text.includes(DO_NOT_FORK_TRANSCRIPT)) lines.push(DO_NOT_FORK_TRANSCRIPT);
  const note = hostDeliveryNote(host);
  if (note && !text.includes(note)) lines.push(note);
  return lines.join('\n');
}
