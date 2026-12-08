'use strict';
(function (root) {
  // 中转站计费口径：new-api 类数据源，或 Gemini CLI 走中转站时（快照里带 relay 标记）
  const isRelay = (p, s) => !!(p && (p.type === 'newapi' || p.type === 'openai'
    || p.adapter === 'ccswitch-usage' || (s && s.relay === true)
    || (p.type === 'gemini' && (p.auth === 'relay' || !!p.baseUrl))));
  // 数据源域名：卡片/气泡都要说清「累计已用」是哪个站给的，避免把中转站当成官方账户。
  function providerHostname(provider) {
    try {
      const url = new URL(provider && provider.baseUrl);
      return ['http:', 'https:'].includes(url.protocol) ? url.hostname : '';
    } catch (_) { return ''; }
  }
  function relayMetric(snapshot, ledger, now = new Date()) {
    const s = snapshot || {}, currency = s.currency || 'USD';
    if (Number.isFinite(s.balance)) return { kind: 'balance', label: '余额', value: s.balance, currency, hint: s.extra && s.extra.mode === 'token' ? '令牌剩余额度' : '账户余额' };
    // 不限额中转站只给累计消耗，没有剩余余额；显示 usedTotal 比「不可查询」更接近真相。
    if (Number.isFinite(s.usedTotal)) return { kind: 'used', label: '累计已用', value: s.usedTotal, currency, hint: '该站不提供剩余余额' };
    // 本地 ledger 只覆盖桌宠运行时的余额/累计差额，不能代表完整自然日。
    // billing usage 还可能忽略日期参数；禁止拿观测值或累计值冒充今日用量。
    return { kind: 'unknown', label: '账户余额', value: null, currency, hint: '需配置系统访问令牌＋用户 ID；API Key 无法查询账户余额' };
  }
  // 五态分类：有效零走正常展示（红色已用百分比），其余四态从错误文本归类，气泡与面板共用一套口径。
  function errorKind(error) {
    const e = String(error || '');
    if (/401|403|令牌|凭证|登录|unauthorized|forbidden/i.test(e)) return { kind: 'auth', label: '凭证失效', advice: '去设置里重新填 Key 或重新登录' };
    if (/429|rate.?limit|限流|throttl/i.test(e)) return { kind: 'rate', label: '限流', advice: '被限流，稍后自动重试' };
    if (/无额度字段|缺字段|无可用数据|日志已过期/i.test(e)) return { kind: 'missing', label: '数据不可用', advice: '这个额度源连不上，去设置里核对地址和 Key' };
    if (/HTTP 0|fetch|network|ERR_|timeout|timed?.?out|aborted|ECONN|reset|HTTP 5\d\d/i.test(e)) return { kind: 'network', label: '网络失败', advice: '检查网络/代理后点刷新' };
    return { kind: 'unknown', label: '获取失败', advice: '这个额度源连不上，去设置里核对地址和 Key' };
  }
  // 「陈旧」不等于「刷新失败」：额度快照只是按数据时间变旧时，面板/气泡/设置
  // 统一说清截至时间；只有刷新真的失败（无数据或带错误）才写失败、沿用最近值。
  function snapshotClock(at) {
    const d = new Date(Number(at));
    if (!Number.isFinite(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function staleNote(snapshot, provider) {
    const s = snapshot || {};
    if (!s.stale) return null;
    if (!s.ok || s.error) return `刷新失败（${errorKind(s.error).label}），沿用最近值`;
    const clock = snapshotClock(s.at);
    const name = (provider && (provider.name || provider.label)) || '额度';
    return clock
      ? `额度快照截至 ${clock}，${name} 下次取数后自动更新`
      : `${name} 额度是最近一次快照，下次取数后自动更新`;
  }
  const usage = { isRelay, relayMetric, providerHostname, errorKind, staleNote, snapshotClock };
  if (typeof module === 'object' && module.exports) module.exports = usage;
  else root.PetUsage = usage;
})(typeof globalThis === 'object' ? globalThis : this);
