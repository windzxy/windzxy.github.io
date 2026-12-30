// HKO content changes and successful source checks are different clocks.
export const HKO_TTL = 6 * 60 * 60 * 1000;
function instant(value, now) {
  const time = typeof value === 'string' && /T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    ? Date.parse(value) : NaN;
  return Number.isFinite(time) && time <= now ? time : null;
}
export function classifyHkoSnapshot(data, now = Date.now()) {
  if (data == null) return 'pending';
  if (data.ok !== true || !Array.isArray(data.errors) || data.errors.length ||
      !Array.isArray(data.storms)) return 'degraded';
  const empty = data.status === 'no-active-system' && data.storms.length === 0;
  const active = data.status === 'active' && data.storms.length > 0;
  if (!empty && !active) return 'degraded';
  const check = instant(data.lastSuccessfulCheckAt, now);
  if (check == null || now - check > HKO_TTL) return 'stale';
  if (empty) return 'verified-empty';
  return data.storms.every(storm => {
    const bulletin = instant(storm?.bulletinTime, now);
    return bulletin != null && now - bulletin <= HKO_TTL;
  }) ? 'verified-active' : 'stale';
}

const TEXT = {
  'zh-HK': {
    pending:'正在讀取 HKO 颱風資料', empty:'HKO 最近檢查：暫無活躍熱帶氣旋',
    active:'HKO 氣旋資料已核實', stale:'HKO 氣旋資料可能過期',
    degraded:'HKO 資料暫不可用', retained:'路徑為上次資料，僅供參考',
    unknown:'未能確認目前氣旋狀態', check:'最後成功檢查', bulletin:'最早公告',
    unavailable:'時間未確認'
  },
  'zh-CN': {
    pending:'正在读取 HKO 台风资料', empty:'HKO 最近检查：暂无活跃热带气旋',
    active:'HKO 气旋资料已核实', stale:'HKO 气旋资料可能过期',
    degraded:'HKO 资料暂不可用', retained:'路径为上次资料，仅供参考',
    unknown:'无法确认当前气旋状态', check:'最后成功检查', bulletin:'最早公告',
    unavailable:'时间未确认'
  },
  en: {
    pending:'Reading HKO cyclone data', empty:'HKO last check: no active cyclones',
    active:'HKO cyclone snapshot verified', stale:'HKO cyclone data may be stale',
    degraded:'HKO data unavailable', retained:'Last-known tracks only',
    unknown:'Current cyclone status unconfirmed', check:'Last successful check', bulletin:'Oldest bulletin',
    unavailable:'Time unverified'
  }
};
const formatters = new Map();
export function hkoStatusView(data, language, now = Date.now()) {
  const lang = /^en/i.test(language) ? 'en' : /zh-CN|Hans/i.test(language) ? 'zh-CN' : 'zh-HK';
  const t = TEXT[lang];
  const state = classifyHkoSnapshot(data, now);
  const storms = Array.isArray(data?.storms) ? data.storms : [];
  const check = instant(data?.lastSuccessfulCheckAt, now);
  const bulletinTimes = storms.map(s => instant(s?.bulletinTime, now));
  const oldest = bulletinTimes.length && bulletinTimes.every(v => v != null) ? Math.min(...bulletinTimes) : null;
  if (!formatters.has(lang)) formatters.set(lang, new Intl.DateTimeFormat(lang === 'en' ? 'en-HK' : lang, {
    month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23', timeZone:'Asia/Hong_Kong'
  }));
  const fmt = time => time == null ? t.unavailable : formatters.get(lang).format(time) + ' HKT';
  let label = t.pending, detail = '';
  if (state !== 'pending') {
    label = state === 'verified-empty' ? t.empty : state === 'verified-active' ? t.active :
      (state === 'stale' ? t.stale : t.degraded) + ' · ' + (storms.length ? t.retained : t.unknown);
    detail = t.check + ': ' + fmt(check) + (storms.length ? ' · ' + t.bulletin + ': ' + fmt(oldest) : '');
  }
  return {state, label, detail};
}
