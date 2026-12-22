'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { baseline, evaluate, dataLines, alertLines, reportableAlerts } = require('../src/main/call-quality');

const STYLE_SET = new Set(['A', 'B', 'C', 'P', 'S']);

function charWidth(text) {
  let width = 0;
  for (const ch of String(text)) width += ch.codePointAt(0) >= 0x2e80 ? 1 : 0.5;
  return width;
}

function makeRow(over) {
  return {
    app_type: 'codex',
    input_tokens: 1000,
    output_tokens: 100,
    cache_read_tokens: 950,
    cache_creation_tokens: 0,
    input_token_semantics: 1,
    first_token_ms: 7000,
    status_code: 200,
    created_at: 1700000000,
    session_id: 's1',
    ...over,
  };
}

function makeBaseline(over) {
  const baseFx = {
    cacheHitRate: 0.95,
    firstTokenP50Ms: 7500,
  };
  return {
    global: { ...baseFx },
    byApp: {
      codex: { ...baseFx },
      zcode: { cacheHitRate: 0.5, firstTokenP50Ms: 1000 },
    },
    ...over,
  };
}

test('baseline: 按 app_type 求缓存命中率与首字 p50 中位数', () => {
  const rows = [];
  for (let i = 0; i < 30; i += 1) rows.push(makeRow({ app_type: 'codex' }));
  for (let i = 0; i < 10; i += 1) {
    rows.push(makeRow({
      app_type: 'zcode',
      input_tokens: 500,
      cache_read_tokens: 500,
      input_token_semantics: 2,
      first_token_ms: 1000,
    }));
  }
  const base = baseline(rows);
  assert.ok(base);
  assert.equal(base.global.cacheSamples, 40);
  assert.equal(base.global.firstTokenSamples, 40);
  assert.ok(Math.abs(base.global.cacheHitRate - 0.8375) < 1e-9);
  assert.equal(base.global.firstTokenP50Ms, 7000);

  const codex = base.byApp.codex;
  assert.ok(Math.abs(codex.cacheHitRate - 0.95) < 1e-9);
  assert.equal(codex.firstTokenP50Ms, 7000);
  assert.equal(codex.cacheFallback, false);
  assert.equal(codex.firstTokenFallback, false);

  // zcode 只有 10 行有效样本，回退到全局基线。
  const zcode = base.byApp.zcode;
  assert.equal(zcode.cacheSamples, 10);
  assert.equal(zcode.cacheFallback, true);
  assert.equal(zcode.firstTokenFallback, true);
  assert.ok(Math.abs(zcode.cacheHitRate - 0.8375) < 1e-9);
  assert.equal(zcode.firstTokenP50Ms, 7000);
});

test('baseline: 样本不足 30 回退全局，全局也不足则指标为 null', () => {
  const small = [];
  for (let i = 0; i < 20; i += 1) small.push(makeRow());
  const base = baseline(small);
  assert.equal(base.global.cacheHitRate, null);
  assert.equal(base.global.firstTokenP50Ms, null);
  assert.equal(base.byApp.codex.cacheHitRate, null);
  assert.equal(base.byApp.codex.firstTokenP50Ms, null);
  assert.equal(base.byApp.codex.cacheFallback, true);

  // 两个指标各自看有效行：缓存 30 行够，首字采样只有 10 行不够。
  const mixed = [];
  for (let i = 0; i < 30; i += 1) mixed.push(makeRow({ first_token_ms: i < 10 ? 7000 : 0 }));
  const baseMixed = baseline(mixed);
  assert.ok(Math.abs(baseMixed.byApp.codex.cacheHitRate - 0.95) < 1e-9);
  assert.equal(baseMixed.byApp.codex.cacheFallback, false);
  assert.equal(baseMixed.byApp.codex.firstTokenP50Ms, null);
  assert.equal(baseMixed.byApp.codex.firstTokenFallback, true);
});

test('baseline: 首字 p50 偶数样本取中间两数均值，无采样行不计入', () => {
  const rows = [];
  for (let i = 0; i < 30; i += 1) {
    rows.push(makeRow({ first_token_ms: i < 15 ? 1000 : i < 30 ? 3000 : null }));
  }
  const base = baseline(rows);
  assert.equal(base.byApp.codex.firstTokenSamples, 30);
  assert.equal(base.byApp.codex.firstTokenP50Ms, 2000);
});

test('baseline: 三种输入 token 口径分别计算命中率，0 口径标 inferred', () => {
  const rows = [];
  for (let i = 0; i < 30; i += 1) {
    rows.push(makeRow({ app_type: 's1', input_tokens: 1000, cache_read_tokens: 950, input_token_semantics: 1 }));
    rows.push(makeRow({ app_type: 's2', input_tokens: 50, cache_read_tokens: 950, input_token_semantics: 2 }));
    rows.push(makeRow({ app_type: 's0', input_tokens: 50, cache_read_tokens: 950, input_token_semantics: 0 }));
  }
  const base = baseline(rows);
  assert.ok(Math.abs(base.byApp.s1.cacheHitRate - 0.95) < 1e-9);
  assert.ok(Math.abs(base.byApp.s2.cacheHitRate - 0.95) < 1e-9);
  assert.ok(Math.abs(base.byApp.s0.cacheHitRate - 0.95) < 1e-9);
  assert.equal(base.byApp.s1.cacheInferred, false);
  assert.equal(base.byApp.s2.cacheInferred, false);
  assert.equal(base.byApp.s0.cacheInferred, true);
  assert.equal(base.global.cacheInferred, true);
});

test('baseline: 按 app_type + model 分桶，样本不足退工具基线再退全局', () => {
  const rows = [];
  for (let i = 0; i < 30; i += 1) {
    rows.push(makeRow({ app_type: 'codex', model: 'gpt-6.2-sol', first_token_ms: 5000 }));
    rows.push(makeRow({ app_type: 'codex', model: 'gpt-6.3-astra', first_token_ms: 12000 }));
  }
  for (let i = 0; i < 10; i += 1) {
    rows.push(makeRow({ app_type: 'codex', model: 'gpt-sol2', first_token_ms: 20000 }));
  }
  const base = baseline(rows);
  // 工具基线 p50：70 个值里 30×5000 + 30×12000 + 10×20000，中位落在 12000。
  assert.equal(base.byApp.codex.firstTokenP50Ms, 12000);
  assert.equal(base.byApp.codex.firstTokenSource, 'app');

  const sol = base.byModel.codex['gpt-6.2-sol'];
  assert.equal(sol.firstTokenP50Ms, 5000);
  assert.equal(sol.firstTokenSource, 'model');
  assert.equal(sol.firstTokenFallback, false);

  const astra = base.byModel.codex['gpt-6.3-astra'];
  assert.equal(astra.firstTokenP50Ms, 12000);
  assert.equal(astra.firstTokenSource, 'model');

  // 只有 10 个样本的模型退到工具基线 12000（不是它自己的 20000）。
  const sol2 = base.byModel.codex['gpt-sol2'];
  assert.equal(sol2.firstTokenSamples, 10);
  assert.equal(sol2.firstTokenP50Ms, 12000);
  assert.equal(sol2.firstTokenFallback, true);
  assert.equal(sol2.firstTokenSource, 'app');

  // evaluate 传 model 时优先用模型基线。
  const sess = { appType: 'codex', requests: 8, errors: 0, firstTokenSamples: 8, firstTokenP50Ms: 40000 };
  const solHit = evaluate({ ...sess, model: 'gpt-6.2-sol' }, base);
  assert.equal(solHit.alerts.length, 1);
  assert.equal(solHit.alerts[0].thresholdMs, 20000);
  assert.equal(solHit.metrics.baselineFirstTokenP50Ms, 5000);
  assert.equal(solHit.metrics.baselineFirstTokenSource, 'model');

  // astra 基线 12000，阈值 48000，40 秒不判。
  const astraMiss = evaluate({ ...sess, model: 'gpt-6.3-astra' }, base);
  assert.deepEqual(astraMiss.alerts, []);
  assert.equal(astraMiss.metrics.baselineFirstTokenP50Ms, 12000);

  // 样本不足的模型退到工具基线 12000，阈值 48000：50 秒报警（若误用自身 20000 则阈值 80000 不报）。
  const slowSess = { ...sess, firstTokenP50Ms: 50000 };
  const sol2Hit = evaluate({ ...slowSess, model: 'gpt-sol2' }, base);
  assert.equal(sol2Hit.alerts.length, 1);
  assert.equal(sol2Hit.alerts[0].thresholdMs, 48000);
  assert.equal(sol2Hit.metrics.baselineFirstTokenSource, 'app');

  // 未给 model 或未知 model 只用工具基线。
  const noModel = evaluate(slowSess, base);
  assert.equal(noModel.alerts.length, 1);
  assert.equal(noModel.metrics.baselineFirstTokenSource, 'app');
  const unknownModel = evaluate({ ...slowSess, model: 'gpt-unknown' }, base);
  assert.equal(unknownModel.alerts.length, 1);
  assert.equal(unknownModel.metrics.baselineFirstTokenSource, 'app');

  // 工具有效样本不足时退全局：zcode 只有 5 行，模型也退到全局。
  const fallbackRows = [];
  for (let i = 0; i < 30; i += 1) fallbackRows.push(makeRow({ app_type: 'codex', model: 'a', first_token_ms: 7000 }));
  for (let i = 0; i < 5; i += 1) fallbackRows.push(makeRow({ app_type: 'zcode', model: 'z', first_token_ms: 1000 }));
  const base2 = baseline(fallbackRows);
  assert.equal(base2.byModel.zcode.z.firstTokenP50Ms, 7000);
  assert.equal(base2.byModel.zcode.z.firstTokenSource, 'global');
  assert.equal(base2.byModel.zcode.z.firstTokenFallback, true);
});

test('evaluate: 缓存命中率偏低报警（比基线低 25 个百分点且总量 >= 2 万）', () => {
  const session = {
    appType: 'codex',
    requests: 10,
    errors: 0,
    inputTokens: 30000,
    cacheReadTokens: 18600,
    inputTokenSemantics: 2,
    firstTokenSamples: 0,
    firstTokenP50Ms: null,
  };
  const result = evaluate(session, makeBaseline());
  assert.equal(result.alerts.length, 1);
  const alert = result.alerts[0];
  assert.equal(alert.kind, 'cache-hit-low');
  assert.equal(alert.appType, 'codex');
  assert.ok(Math.abs(alert.sessionRate - 18600 / 48600) < 1e-9);
  assert.equal(alert.baselineRate, 0.95);
  assert.equal(alert.wastedTokens, 27570);
});

test('evaluate: 缓存命中率低但小请求或差距不足 25 个百分点不判', () => {
  const small = evaluate({
    appType: 'codex',
    requests: 3,
    errors: 0,
    inputTokens: 10000,
    cacheReadTokens: 1000,
    inputTokenSemantics: 2,
    firstTokenSamples: 0,
  }, makeBaseline());
  assert.deepEqual(small.alerts, []);

  // 命中率 71% vs 基线 95%，差 24 个百分点，不报警。
  const near = evaluate({
    appType: 'codex',
    requests: 10,
    errors: 0,
    inputTokens: 29000,
    cacheReadTokens: 71000,
    inputTokenSemantics: 2,
    firstTokenSamples: 0,
  }, makeBaseline());
  assert.deepEqual(near.alerts, []);

  // 正好差 25 个百分点：命中率 70%。
  const edge = evaluate({
    appType: 'codex',
    requests: 10,
    errors: 0,
    inputTokens: 30000,
    cacheReadTokens: 70000,
    inputTokenSemantics: 2,
    firstTokenSamples: 0,
  }, makeBaseline());
  assert.equal(edge.alerts.length, 1);
  assert.equal(edge.alerts[0].kind, 'cache-hit-low');
});

test('evaluate: 首字偏慢报警（超过基线 4 倍且超过 10 秒、采样 >= 8）', () => {
  const session = {
    appType: 'codex',
    requests: 8,
    errors: 0,
    firstTokenSamples: 8,
    firstTokenP50Ms: 32000,
  };
  const result = evaluate(session, makeBaseline());
  assert.equal(result.alerts.length, 1);
  const alert = result.alerts[0];
  assert.equal(alert.kind, 'first-token-slow');
  assert.equal(alert.sessionP50Ms, 32000);
  assert.equal(alert.baselineP50Ms, 7500);
  assert.equal(alert.thresholdMs, 30000);
  assert.equal(alert.samples, 8);
});

test('evaluate: 首字未达倍率/绝对值/采样数门槛均不判', () => {
  // 基线 7.5 秒、阈值 30 秒：正好 30 秒不算超过。
  const atLimit = evaluate({ appType: 'codex', requests: 8, errors: 0, firstTokenSamples: 8, firstTokenP50Ms: 30000 }, makeBaseline());
  assert.deepEqual(atLimit.alerts, []);

  // 基线 1 秒时阈值仍是 10 秒（绝对值下限）：4 秒超过 4 倍但没到 10 秒，不判。
  const fastBase = makeBaseline({ byApp: { zcode: { cacheHitRate: 0.5, firstTokenP50Ms: 1000 } } });
  const underAbs = evaluate({ appType: 'zcode', requests: 8, errors: 0, firstTokenSamples: 8, firstTokenP50Ms: 4000 }, fastBase);
  assert.deepEqual(underAbs.alerts, []);
  const overAbs = evaluate({ appType: 'zcode', requests: 8, errors: 0, firstTokenSamples: 8, firstTokenP50Ms: 11000 }, fastBase);
  assert.equal(overAbs.alerts.length, 1);
  assert.equal(overAbs.alerts[0].thresholdMs, 10000);

  // 采样不足 8 个不判。
  const fewSamples = evaluate({ appType: 'codex', requests: 8, errors: 0, firstTokenSamples: 7, firstTokenP50Ms: 40000 }, makeBaseline());
  assert.deepEqual(fewSamples.alerts, []);
});

test('evaluate: opts.firstTokenP50Ms 可直接给首字阈值', () => {
  const base = makeBaseline();
  const hit = evaluate({ appType: 'codex', requests: 8, errors: 0, firstTokenSamples: 8, firstTokenP50Ms: 6000 }, base, { firstTokenP50Ms: 5000 });
  assert.equal(hit.alerts.length, 1);
  assert.equal(hit.alerts[0].thresholdMs, 5000);

  const miss = evaluate({ appType: 'codex', requests: 8, errors: 0, firstTokenSamples: 8, firstTokenP50Ms: 4000 }, base, { firstTokenP50Ms: 5000 });
  assert.deepEqual(miss.alerts, []);

  // 没有基线时也能按阈值判。
  const noBase = evaluate({ appType: 'codex', requests: 8, errors: 0, firstTokenSamples: 8, firstTokenP50Ms: 6000 }, null, { firstTokenP50Ms: 5000 });
  assert.equal(noBase.alerts.length, 1);
});

test('evaluate: 错误率超过 20% 且请求数 >= 5 才判', () => {
  const hit = evaluate({ appType: 'codex', requests: 10, errors: 3 }, makeBaseline());
  assert.equal(hit.alerts.length, 1);
  assert.equal(hit.alerts[0].kind, 'error-rate-high');
  assert.equal(hit.alerts[0].errors, 3);
  assert.equal(hit.alerts[0].requests, 10);
  assert.ok(Math.abs(hit.alerts[0].errorRate - 0.3) < 1e-9);

  const exact = evaluate({ appType: 'codex', requests: 10, errors: 2 }, makeBaseline());
  assert.deepEqual(exact.alerts, []);

  const tooFew = evaluate({ appType: 'codex', requests: 4, errors: 4 }, makeBaseline());
  assert.deepEqual(tooFew.alerts, []);
});

test('evaluate: 三种缓存口径计算一致，0 口径标 inferred 但不报警', () => {
  const base = makeBaseline();
  const s1 = evaluate({
    appType: 'codex', requests: 5, errors: 0,
    inputTokens: 20000, cacheReadTokens: 10000, inputTokenSemantics: 1,
  }, base);
  assert.ok(Math.abs(s1.metrics.cacheHitRate - 0.5) < 1e-9);
  assert.equal(s1.metrics.totalTokens, 20000);
  assert.equal(s1.metrics.inferred, false);
  assert.equal(s1.alerts.length, 1);
  // wasted = (0.95 - 0.5) × 20000（semantics=1 总量就是 inputTokens）。
  assert.equal(s1.alerts[0].wastedTokens, 9000);

  const s2 = evaluate({
    appType: 'codex', requests: 5, errors: 0,
    inputTokens: 10000, cacheReadTokens: 10000, inputTokenSemantics: 2,
  }, base);
  assert.ok(Math.abs(s2.metrics.cacheHitRate - 0.5) < 1e-9);
  assert.equal(s2.metrics.totalTokens, 20000);
  assert.equal(s2.metrics.inferred, false);
  assert.equal(s2.alerts.length, 1);
  assert.equal(s2.alerts[0].wastedTokens, 9000);

  const s0 = evaluate({
    appType: 'codex', requests: 5, errors: 0,
    inputTokens: 10000, cacheReadTokens: 10000, inputTokenSemantics: 0,
  }, base);
  assert.ok(Math.abs(s0.metrics.cacheHitRate - 0.5) < 1e-9);
  assert.equal(s0.metrics.inferred, true);
  assert.equal(s0.metrics.totalTokens, 20000);
  assert.deepEqual(s0.alerts, []);

  const zeroDenom = evaluate({
    appType: 'codex', requests: 5, errors: 0,
    inputTokens: 0, cacheReadTokens: 0, inputTokenSemantics: 2,
  }, base);
  assert.equal(zeroDenom.metrics.cacheHitRate, null);
  assert.deepEqual(zeroDenom.alerts, []);
});

test('evaluate: 缓存规则最小样本 5 个，少于 5 不判', () => {
  const base = makeBaseline();
  const few = evaluate({
    appType: 'codex',
    requests: 10,
    cacheSamples: 4,
    errors: 0,
    inputTokens: 10000,
    cacheReadTokens: 10000,
    inputTokenSemantics: 2,
  }, base);
  assert.deepEqual(few.alerts, []);

  const enough = evaluate({
    appType: 'codex',
    requests: 10,
    cacheSamples: 5,
    errors: 0,
    inputTokens: 10000,
    cacheReadTokens: 10000,
    inputTokenSemantics: 2,
  }, base);
  assert.equal(enough.alerts.length, 1);
  assert.equal(enough.alerts[0].kind, 'cache-hit-low');
});

test('evaluate: semantics=1 时总提示词量只算 inputTokens，不重复加缓存读', () => {
  const base = makeBaseline();
  // 命中率 66.7% 比基线低 28 个百分点，但总量 15000 < 20000，不判。
  const small = evaluate({
    appType: 'codex',
    requests: 10,
    cacheSamples: 10,
    errors: 0,
    inputTokens: 15000,
    cacheReadTokens: 10000,
    inputTokenSemantics: 1,
  }, base);
  assert.equal(small.metrics.cacheHitRate, 10000 / 15000);
  assert.equal(small.metrics.totalTokens, 15000);
  assert.deepEqual(small.alerts, []);

  // 总量 20000 达标，wasted = gap × 20000。
  const hit = evaluate({
    appType: 'codex',
    requests: 10,
    cacheSamples: 10,
    errors: 0,
    inputTokens: 20000,
    cacheReadTokens: 10000,
    inputTokenSemantics: 1,
  }, base);
  assert.equal(hit.metrics.totalTokens, 20000);
  assert.equal(hit.alerts.length, 1);
  assert.equal(hit.alerts[0].totalTokens, 20000);
  assert.equal(hit.alerts[0].wastedTokens, 9000);
});

test('evaluate: 三条规则同时命中时全部标出，按规则顺序（缓存、首字、错误率）', () => {
  const all = evaluate({
    appType: 'codex',
    requests: 10,
    errors: 10,
    inputTokens: 20000,
    cacheReadTokens: 0,
    inputTokenSemantics: 2,
    firstTokenSamples: 8,
    firstTokenP50Ms: 40000,
  }, makeBaseline());
  assert.deepEqual(all.alerts.map((alert) => alert.kind), ['cache-hit-low', 'first-token-slow', 'error-rate-high']);
  assert.deepEqual(Object.values(all.eligible), [true, true, true]);
  for (const alert of all.alerts) assert.equal(Object.hasOwn(alert, 'severity'), false, '告警不再带 severity');

  const normal = evaluate({
    appType: 'codex',
    requests: 10,
    errors: 0,
    inputTokens: 1000,
    cacheReadTokens: 19000,
    inputTokenSemantics: 2,
    firstTokenSamples: 8,
    firstTokenP50Ms: 7500,
  }, makeBaseline());
  assert.deepEqual(normal.alerts, []);
  assert.deepEqual(Object.keys(normal).sort(), ['alerts', 'eligible', 'metrics']);

  const cacheOnly = evaluate({
    appType: 'codex',
    requests: 10,
    errors: 0,
    inputTokens: 20000,
    cacheReadTokens: 0,
    inputTokenSemantics: 2,
  }, makeBaseline());
  assert.equal(cacheOnly.alerts.length, 1);
  assert.equal(cacheOnly.alerts[0].kind, 'cache-hit-low');
});

test('evaluate: 无基线时缓存与首字不判，错误率仍可判', () => {
  const result = evaluate({ appType: 'codex', requests: 10, errors: 4, inputTokens: 50000, cacheReadTokens: 0 }, null);
  assert.equal(result.alerts.length, 1);
  assert.equal(result.alerts[0].kind, 'error-rate-high');
  assert.equal(result.metrics.baselineCacheHitRate, null);
});

function dataFor(session, baselineObj = makeBaseline(), opts = {}) {
  const result = evaluate({ model: 'gpt-5', ...session }, baselineObj);
  if (opts.costUsd !== undefined) result.metrics.costUsd = opts.costUsd;
  return dataLines(result, { appType: session.appType || 'codex', relay: opts.relay === true });
}

test('dataLines: 正常轮次三行纯数据、无评价词与宽度限制', () => {
  const out = dataFor({
    appType: 'codex', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 95000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 5000, errorRate: 0,
  });
  assert.deepEqual(out, [
    { t: 'Codex 缓存命中 95%', s: 'A' },
    { t: '首字 5秒', s: 'P' },
    { t: '错误率 0% · 这轮 10 次', s: 'C' },
  ]);
  for (const line of out) {
    assert.ok(STYLE_SET.has(line.s));
    assert.equal(line.c, undefined, '正常轮次不标红');
    assert.ok(charWidth(line.t) <= 24, `${line.t} 宽度 ${charWidth(line.t)}`);
  }
  assert.doesNotMatch(JSON.stringify(out), /少赚|回暖|检查线路|偏|约/);
});

test('dataLines: 推断命中率写「约」且不判偏低；没有首字采样写「首字 无采样」', () => {
  const inferred = dataFor({
    appType: 'codex', requests: 10, errors: 0,
    inputTokens: 40000, cacheReadTokens: 20000, inputTokenSemantics: 0,
    firstTokenSamples: 0, firstTokenP50Ms: null, errorRate: 0,
  });
  assert.equal(inferred[0].t, 'Codex 缓存命中约 33%');
  assert.equal(inferred[0].c, undefined);
  assert.equal(inferred[1].t, '首字 无采样');
  assert.equal(inferred[1].c, undefined);
});

test('dataLines: 三种标记（偏低 / 偏慢 / 偏高）有无与警示色', () => {
  const cacheLow = dataFor({
    appType: 'codex', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 50000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 5000, errorRate: 0,
  });
  assert.equal(cacheLow[0].t, 'Codex 缓存命中 50% · 偏低');
  assert.equal(cacheLow[0].c, '#e0433f');
  assert.equal(cacheLow[1].c, undefined);
  assert.equal(cacheLow[2].c, undefined);

  const firstSlow = dataFor({
    appType: 'codex', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 95000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 40000, errorRate: 0,
  });
  assert.equal(firstSlow[1].t, '首字 40秒 · 偏慢');
  assert.equal(firstSlow[1].c, '#e0433f');
  assert.equal(firstSlow[0].c, undefined);
  assert.equal(firstSlow[2].c, undefined);

  const errorHigh = dataFor({
    appType: 'codex', requests: 10, errors: 4,
    inputTokens: 100000, cacheReadTokens: 95000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 5000, errorRate: 0.4,
  });
  assert.equal(errorHigh[2].t, '错误率 40% · 偏高 · 这轮 10 次');
  assert.equal(errorHigh[2].c, '#e0433f');
  assert.equal(errorHigh[0].c, undefined);
  assert.equal(errorHigh[1].c, undefined);
});

test('dataLines: 中转费用行仅在 relay 为真且费用大于 0 时出现', () => {
  const session = {
    appType: 'codex', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 95000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 5000, errorRate: 0,
  };
  assert.equal(dataFor(session, makeBaseline(), { relay: true, costUsd: 0.0123 })[2].t,
    '错误率 0% · 这轮 10 次 · 约 $0.0123');
  assert.equal(dataFor(session, makeBaseline(), { relay: false, costUsd: 0.0123 })[2].t,
    '错误率 0% · 这轮 10 次');
  assert.equal(dataFor(session, makeBaseline(), { relay: true, costUsd: 0 })[2].t,
    '错误率 0% · 这轮 10 次');
  for (const out of [
    dataFor(session, makeBaseline(), { relay: true, costUsd: 0.0123 }),
    dataFor(session, makeBaseline(), { relay: false, costUsd: 0.0123 }),
  ]) {
    for (const line of out) assert.ok(charWidth(line.t) <= 24, line.t);
  }
});

test('dataLines: 第三行放不下从后往前省略；超长工具名仍保留标记且不超过 24 宽', () => {
  const packed = dataFor({
    appType: 'codex', requests: 123456789, errors: 123456789,
    inputTokens: 100000, cacheReadTokens: 95000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 5000, errorRate: 0.99,
  }, makeBaseline(), { relay: true, costUsd: 123456.78 });
  assert.ok(charWidth(packed[2].t) <= 24, packed[2].t);
  assert.match(packed[2].t, /^错误率 \d+%/);
  assert.doesNotMatch(packed[2].t, /约 \$/, '费用行超出宽度时先省略');

  const longName = dataFor({
    appType: 'some-really-long-tool-name', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 50000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 40000, errorRate: 0,
  }, { global: { cacheHitRate: 0.95, firstTokenP50Ms: 7500 }, byApp: {}, byModel: {} });
  for (const line of longName) assert.ok(charWidth(line.t) <= 24, `${line.t} 宽度 ${charWidth(line.t)}`);
  assert.match(longName[0].t, / · 偏低$/);
  assert.doesNotMatch(longName[0].t, /平时/, '即使提供基线也不展示历史对照');
  assert.equal(longName[0].c, '#e0433f');
  assert.match(longName[1].t, / · 偏慢$/);
  assert.equal(longName[1].c, '#e0433f');
});

test('dataLines: 命中率或错误率缺失时不带百分号', () => {
  const out = dataLines({
    alerts: [],
    metrics: { appType: 'codex', cacheHitRate: null, errorRate: null, firstTokenP50Ms: null, requests: 7 },
  }, { appType: 'codex', relay: false });
  assert.equal(out[0].t, 'Codex 缓存命中 —');
  assert.equal(out[1].t, '首字 无采样');
  assert.equal(out[2].t, '错误率 — · 这轮 7 次');
});

test('dataLines: 已有基线时也只展示当轮数值与标记', () => {
  const out = dataFor({
    appType: 'codex', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 50000, inputTokenSemantics: 1,
    firstTokenSamples: 10, firstTokenP50Ms: 5000, errorRate: 0,
  });
  assert.equal(out[0].t, 'Codex 缓存命中 50% · 偏低');
  assert.equal(out[0].c, '#e0433f');
  assert.ok(charWidth(out[0].t) <= 24);
});

test('dataLines: 基线缺失时第一行省略「 · 平时 …」', () => {
  const result = evaluate({
    model: 'gpt-5', appType: 'codex', requests: 10, errors: 0,
    inputTokens: 100000, cacheReadTokens: 80000, inputTokenSemantics: 1,
    firstTokenSamples: 0, firstTokenP50Ms: null, errorRate: 0,
  }, null);
  assert.equal(result.metrics.baselineCacheHitRate, null);
  const out = dataLines(result, { appType: 'codex', relay: false });
  assert.equal(out[0].t, 'Codex 缓存命中 80%');
  assert.doesNotMatch(out[0].t, /平时/);
});

test('dataLines: 最宽第一行 MiniMax Code + 约 + 100% + 平时 100% + 偏低 不超过 24 且不截半截', () => {
  const out = dataLines({
    alerts: [{ kind: 'cache-hit-low' }],
    metrics: {
      appType: 'mcode', cacheHitRate: 1, baselineCacheHitRate: 1, inferred: true,
      firstTokenP50Ms: 1000, baselineFirstTokenP50Ms: 1000, requests: 10, errorRate: 0,
    },
  }, { appType: 'mcode', relay: false });
  // 名义最宽整行（含平时与偏低）已超过 24：整段省略「 · 平时 …」，不截成半截。
  assert.ok(charWidth('MiniMax Code 缓存命中约 100% · 平时约 100% · 偏低') > 24);
  assert.equal(out[0].t, 'MiniMax Code 缓存命中约 100% · 偏低');
  assert.ok(charWidth(out[0].t) <= 24, '宽度 ' + charWidth(out[0].t));
  assert.equal(out[0].c, '#e0433f');
  assert.doesNotMatch(out[0].t, /平时|平…|…/);
});


test('主动提醒只列当轮异常，同工具同类冷却 30 分钟，每工具 24 小时最多四次', () => {
  const now = Date.UTC(2026, 11, 22, 12);
  const minute = 60_000;
  const cache = { kind: 'cache-hit-low', sessionRate: 0.6, baselineRate: 0.95 };
  const slow = { kind: 'first-token-slow', sessionP50Ms: 20_000, baselineP50Ms: 1000 };
  const error = { kind: 'error-rate-high', errorRate: 0.4 };
  assert.deepEqual(alertLines('codex', [cache, slow, error]).map((line) => line.t), [
    'Codex 缓存命中 60% · 偏低', '首字 20秒 · 偏慢', '错误率 40% · 偏高',
  ]);
  const last = { appType: 'codex', kinds: [cache.kind, slow.kind], at: now - 29 * minute };
  assert.deepEqual(reportableAlerts('codex', [cache, slow, error], [last], now), [error]);
  assert.deepEqual(reportableAlerts('zcode', [cache], [last], now), [cache]);
  assert.deepEqual(reportableAlerts('codex', [cache], [last], now + minute), [cache]);
  const history = [31, 70, 420, 1420].map((ago) => ({ ...last, at: now - ago * minute }));
  assert.deepEqual(reportableAlerts('codex', [error], history, now), []);
  assert.deepEqual(reportableAlerts('codex', [error], history, now + 20 * minute), [error]);
});
