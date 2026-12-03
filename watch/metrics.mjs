// 분기 실적 수집. 숫자 조건은 여기서 만든 값으로 코드가 판정한다(AI 가 계산하지 않음).
// 단위: 한국 = 억원, 미국 = 백만 USD, 비율 = %.
import { getJSON, searchStocks } from '../analyst/data/market.mjs';
import { timeseriesUrl } from '../analyst/data/usfinance.mjs';

export const METRICS = {
  revenue: '매출액', operatingProfit: '영업이익', netIncome: '순이익',
  operatingMargin: '영업이익률(%)', debtRatio: '부채비율(%)',
  revenueYoY: '매출 전년 동기 대비(%)', opYoY: '영업이익 전년 동기 대비(%)',
  revenueQoQ: '매출 전분기 대비(%)', opQoQ: '영업이익 전분기 대비(%)',
  backlogQoQ: '수주잔고 전분기 대비(%)', custom: '그 밖의 조건(AI 확인)',
};

const num = (v) => {
  const s = String(v ?? '').replace(/,/g, '').trim();
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
};
const periodOf = (title) => String(title).replace(/\.$/, '').split('.').slice(0, 2).join('.'); // "2026.09."·"2026.10.25" → 2026.09
export const monthIndex = (p) => Number(p.slice(0, 4)) * 12 + Number(p.slice(5, 7));

export function naverQuarters(json) {
  const info = json?.financeInfo || json;
  if (!info?.trTitleList || !info?.rowList) return [];
  const row = (title, key) => num(info.rowList.find((r) => r.title === title)?.columns?.[key]?.value);
  return info.trTitleList.map((c) => {
    const revenue = row('매출액', c.key);
    const operatingProfit = row('영업이익', c.key) ?? row('EBIT', c.key); // 미국 표에는 영업이익 대신 EBIT 만 있다
    return {
      period: periodOf(c.title), estimate: c.isConsensus === 'Y', revenue, operatingProfit,
      netIncome: row('당기순이익', c.key),
      operatingMargin: row('영업이익률', c.key) ?? (revenue > 0 && operatingProfit != null ? +(operatingProfit / revenue * 100).toFixed(2) : null),
      debtRatio: row('부채비율', c.key),
    };
  }).sort((a, b) => a.period.localeCompare(b.period));
}

// 전분기·전년 동기 증감. 기준값이 0 이하면 증감률이 의미 없어 비운다.
export function withGrowth(quarters) {
  const change = (now, prev) => (now == null || prev == null || prev <= 0 ? null : +((now / prev - 1) * 100).toFixed(2));
  return quarters.map((q) => {
    const at = (months) => quarters.find((x) => { const d = monthIndex(q.period) - monthIndex(x.period); return d >= months - 1 && d <= months + 1; });
    const prev = at(3), year = at(12);
    return { ...q,
      revenueQoQ: change(q.revenue, prev?.revenue), opQoQ: change(q.operatingProfit, prev?.operatingProfit),
      revenueYoY: change(q.revenue, year?.revenue), opYoY: change(q.operatingProfit, year?.operatingProfit),
    };
  });
}

function usDebtRatios(json) {
  const series = (type) => new Map((json?.timeseries?.result?.find((r) => r.meta?.type?.[0] === type)?.[type] || [])
    .filter((x) => x?.reportedValue).map((x) => [periodOf(x.asOfDate.replace(/-/g, '.')), x.reportedValue.raw]));
  const debt = series('quarterlyTotalLiabilitiesNetMinorityInterest'), equity = series('quarterlyStockholdersEquity');
  return new Map([...debt].filter(([p]) => equity.get(p) > 0).map(([p, v]) => [p, +(v / equity.get(p) * 100).toFixed(2)]));
}

// SEC 잔여 계약액(RPO). 공시하지 않는 회사는 null. SEC 에는 개인 연락처를 보내지 않는다.
const SEC_UA = { 'user-agent': 'tosswatch-research-client' };
let cikMap;
async function secJSON(url) {
  try {
    const r = await fetch(url, { headers: SEC_UA, signal: AbortSignal.timeout(15_000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
export function rpoSeries(json) {
  const byEnd = new Map(); // 정정 공시가 있으면 나중에 낸 값
  for (const x of [...(json?.units?.USD || [])].sort((a, b) => a.filed.localeCompare(b.filed))) byEnd.set(x.end, x.val);
  return [...byEnd].sort(([a], [b]) => a.localeCompare(b)).map(([end, val]) => ({ period: periodOf(end.replace(/-/g, '.')), value: val / 1e6 }));
}
async function usBacklog(symbol) {
  cikMap ||= await secJSON('https://www.sec.gov/files/company_tickers.json');
  const hit = Object.values(cikMap || {}).find((x) => x.ticker === symbol.replace('.', '-'));
  if (!hit) return null;
  const s = rpoSeries(await secJSON(`https://data.sec.gov/api/xbrl/companyconcept/CIK${String(hit.cik_str).padStart(10, '0')}/us-gaap/RevenueRemainingPerformanceObligation.json`));
  const last = s.at(-1), prev = s.at(-2);
  if (!last || !prev || !(prev.value > 0)) return null;
  const gap = monthIndex(last.period) - monthIndex(prev.period);
  const stale = monthIndex(new Date().toISOString().slice(0, 7).replace('-', '.')) - monthIndex(last.period);
  if (gap > 4 || stale > 7) return null; // 분기 연속이 아니거나 오래된 값은 쓰지 않는다
  return { period: last.period, value: +((last.value / prev.value - 1) * 100).toFixed(2), amount: last.value };
}

// → { quarters, backlog } . 데이터가 없으면(ETF 등) quarters 는 빈 배열.
export async function fetchMetrics({ symbol, market }) {
  if (market === 'kr') {
    return { quarters: withGrowth(naverQuarters(await getJSON(`https://m.stock.naver.com/api/stock/${symbol}/finance/quarter`))), backlog: null };
  }
  const rc = (await searchStocks(symbol)).data?.results?.find((x) => x.symbol === symbol && x.reuters)?.reuters;
  const [fin, ts, backlog] = await Promise.all([
    rc ? getJSON(`https://api.stock.naver.com/stock/${rc}/finance/quarter`) : null,
    getJSON(timeseriesUrl(symbol)),
    usBacklog(symbol),
  ]);
  const debt = usDebtRatios(ts);
  return { quarters: withGrowth(naverQuarters(fin)).map((q) => ({ ...q, debtRatio: q.debtRatio ?? debt.get(q.period) ?? null })), backlog };
}
