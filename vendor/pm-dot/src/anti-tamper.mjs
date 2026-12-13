import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathCovered } from './lease.mjs';
import { loadTickets } from './router.mjs';
import { readJsonSafe } from './store-lock.mjs';

const testFile = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)scripts\/test-[^/]+\.js$/iu;
const skipMarker = /\.skip\s*\(|\b(?:xit|xtest)\s*\(|\bskip:\s*true\b|@pytest\.mark\.skip\b/u;
const assertionOrTest = /\b(?:test|it|assert\.\w+|expect)\b/u;

export function isTestFile(rel) {
  return testFile.test(rel);
}

function gitDiff(repo, args) {
  return execFileSync('git', ['-C', repo, '--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', ...args], {
    encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  });
}

export function inspectTestTampering(repo, baseRef, headRef, { writeSet = [] } = {}) {
  const range = `${baseRef}..${headRef}`;
  const files = gitDiff(repo, ['--name-only', '-z', '--end-of-options', range, '--']).split('\0').filter(isTestFile);
  const findings = [];
  for (const file of files) {
    const patch = gitDiff(repo, ['--unified=0', '--end-of-options', range, '--', file]);
    let inHunk = false;
    let hasSkip = false;
    let added = 0;
    let removed = 0;
    for (const line of patch.split('\n')) {
      if (line.startsWith('@@ ')) inHunk = true;
      if (!inHunk) continue;
      if (line.startsWith('+')) {
        if (skipMarker.test(line)) hasSkip = true;
        if (assertionOrTest.test(line)) added++;
      } else if (line.startsWith('-') && assertionOrTest.test(line)) {
        removed++;
      }
    }
    const reasons = [];
    if (hasSkip) reasons.push('新增跳过测试的标记');
    if (removed > added) reasons.push(`测试或断言行净减少 ${removed - added} 行`);
    if (writeSet.length && !pathCovered(writeSet, file)) reasons.push('测试文件超出 writeSet 范围');
    if (reasons.length) findings.push({ file, reasons });
  }
  const tampered = findings.length > 0;
  return { tampered, findings, summary: tampered ? `发现 ${findings.length} 个测试文件疑似被篡改` : '' };
}

export function checkWipGate(td, { maxPendingReview = 0 } = {}) {
  const limit = Number(maxPendingReview || readJsonSafe(path.join(td, 'decision.json'), {}).maxPendingReview);
  if (!Number.isFinite(limit) || limit <= 0) return { blocked: false, count: 0, limit: 0, reason: '' };
  const { pending } = readJsonSafe(path.join(td, 'ask-sponsor.json'), {});
  const ready = loadTickets(td).tickets.filter(ticket => ticket.status === 'ready').length;
  const count = ready + (Array.isArray(pending) ? pending.length : 0);
  const blocked = count >= limit;
  const reason = blocked ? `待验收/待审批在制品已达上限（${count}/${limit}），请先验收蒸馏后再派新反应瓶` : '';
  return { blocked, count, limit, reason };
}
