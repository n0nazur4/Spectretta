'use strict';

// The trend producer supplies hourly ratios, medians, totals and missing values.
// Each tile shows its latest measured bucket, which can differ between metrics.
const monitorCharts = (() => {
  const number = new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 4 });
  const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const date = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const percent = (n) => number.format(n * 100) + '%';
  const metrics = [
    ['cacheHitRate', '缓存命中率', percent, 1],
    ['firstTokenP50Ms', '首字延迟 · P50', (n) => number.format(n / 1000) + ' s'],
    ['errorRate', '错误率', percent, 1],
    ['requests', '请求量', (n) => number.format(n) + ' 次'],
    ['totalTokens', 'Tokens 用量', (n) => number.format(n)],
    ['totalCostUsd', '费用 · USD', (n) => '$' + number.format(n)],
  ];

  function period(bucket) {
    return date.format(bucket.startMs) + '–' + time.format(bucket.endMs);
  }

  function tile(buckets, start, end, [key, label, format, fixedMax]) {
    const present = (b) => b.requests > 0 && Number.isFinite(b[key]);
    const samples = buckets.filter(present);
    const last = samples.at(-1);
    if (!last) return `<figure><figcaption>${label}</figcaption><b>—</b><p class="missing">此指标暂无样本</p></figure>`;
    const max = fixedMax || Math.max(...samples.map((b) => b[key])) || 1;
    let previousEnd = null;
    let d = '';
    const dots = [];
    for (const b of buckets) {
      if (!present(b)) { previousEnd = null; continue; }
      const x = (3 + 134 * ((b.startMs + b.endMs) / 2 - start) / (end - start)).toFixed(2);
      const y = (27 - 24 * b[key] / max).toFixed(2);
      d += (previousEnd === b.startMs ? 'L' : 'M') + x + ' ' + y;
      dots.push(`<circle cx="${x}" cy="${y}" r="1.6"><title>${period(b)} · ${format(b[key])}</title></circle>`);
      previousEnd = b.endMs;
    }
    return `<figure><figcaption>${label}</figcaption><b>${format(last[key])}</b>
      <svg viewBox="0 0 140 30" preserveAspectRatio="none" role="img" aria-label="${label} 24 小时趋势">
        <path class="grid" d="M0 27H140"/><path class="trend" d="${d}"/>${dots.join('')}</svg>
      <small title="最近有此指标的样本时段">${period(last)}</small></figure>`;
  }
  return { date, time, percent, metrics, tile, period };
})();
