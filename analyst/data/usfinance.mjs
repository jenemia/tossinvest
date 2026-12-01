// 미국 종목의 재무 건전성·현금흐름: 네이버 금융에 없는 부채비율·유동비율·FCF 를 야후 파이낸스 재무 시계열에서 가져온다.
// 비율은 LLM 이 계산하지 않도록 여기서 만든다. 계산할 수 없는 값은 "-" 로 두고 이유를 주석으로 붙인다.
import { pathToFileURL } from 'node:url';

const FIELDS = ['TotalDebt', 'StockholdersEquity', 'TotalLiabilitiesNetMinorityInterest', 'CurrentAssets', 'CurrentLiabilities',
  'CashCashEquivalentsAndShortTermInvestments', 'OperatingCashFlow', 'CapitalExpenditure', 'FreeCashFlow'];
const TYPES = [...['annual', 'quarterly'].flatMap((p) => FIELDS.map((f) => p + f)), 'trailingFreeCashFlow', 'trailingMarketCap'];

// 야후 티커는 클래스 구분에 '-' 를 쓴다(BRK.B → BRK-B)
export function timeseriesUrl(symbol, now = Date.now()) {
  const s = encodeURIComponent(symbol.replace(/\./g, '-'));
  const from = Math.floor(now / 1000) - 6 * 365 * 86400;
  return `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${s}?symbol=${s}&type=${TYPES.join(',')}&period1=${from}&period2=${Math.floor(now / 1000)}`;
}

// { 항목: Map(기준일 → {v, currency}) }
function parseSeries(json) {
  const out = {};
  for (const r of json?.timeseries?.result || []) {
    const type = r.meta?.type?.[0];
    const rows = (r[type] || []).filter((x) => Number.isFinite(x?.reportedValue?.raw));
    if (rows.length) out[type] = new Map(rows.map((x) => [x.asOfDate, { v: x.reportedValue.raw, currency: x.currencyCode }]));
  }
  return out;
}

const latest = (series) => {
  const date = series && [...series.keys()].sort().at(-1);
  return date ? { date, ...series.get(date) } : null;
};

const millions = (v) => (v == null ? '-' : Math.round(v / 1e6).toLocaleString('en-US'));
const percent = (v) => (v == null ? '-' : `${(v * 100).toFixed(1)}%`);
const ratio = (a, b) => (a == null || b == null || b <= 0 ? null : a / b);
// 자기자본이 0 이하면 부채비율은 의미가 없다
const leverage = (debt, equity) => (equity != null && equity <= 0 ? '자본잠식' : percent(ratio(debt, equity)));

function table(series, period, title, count) {
  const dates = [...new Set(FIELDS.flatMap((f) => [...(series[period + f]?.keys() || [])]))].sort().slice(-count);
  if (!dates.length) return '';
  const at = (field, d) => series[period + field]?.get(d)?.v ?? null;
  const rows = [
    ['부채비율 (총부채/자기자본)', (d) => leverage(at('TotalLiabilitiesNetMinorityInterest', d), at('StockholdersEquity', d))],
    ['D/E (총차입금/자기자본)', (d) => leverage(at('TotalDebt', d), at('StockholdersEquity', d))],
    ['유동비율 (유동자산/유동부채)', (d) => percent(ratio(at('CurrentAssets', d), at('CurrentLiabilities', d)))],
    ['총차입금', (d) => millions(at('TotalDebt', d))],
    ['현금·단기투자', (d) => millions(at('CashCashEquivalentsAndShortTermInvestments', d))],
    ['자기자본', (d) => millions(at('StockholdersEquity', d))],
    ['영업현금흐름', (d) => millions(at('OperatingCashFlow', d))],
    ['설비투자(CAPEX)', (d) => millions(at('CapitalExpenditure', d))],
    ['잉여현금흐름(FCF)', (d) => millions(at('FreeCashFlow', d))],
  ];
  return [`#### ${title}`, `| 항목 | ${dates.join(' | ')} |`, `|${'---|'.repeat(dates.length + 1)}`,
    ...rows.map(([label, value]) => `| ${label} | ${dates.map(value).join(' | ')} |`)].join('\n');
}

// 야후 응답 → 프롬프트에 붙일 텍스트. 재무 데이터가 없으면 빈 문자열.
export function usBalanceSheet(json) {
  const series = parseSeries(json);
  const tables = [table(series, 'annual', '연간', 4), table(series, 'quarterly', '분기 (3개월)', 5)].filter(Boolean);
  if (!tables.length) return '';
  const currency = FIELDS.flatMap((f) => [latest(series[`annual${f}`]), latest(series[`quarterly${f}`])]).find((x) => x?.currency)?.currency;

  const notes = [`단위: 백만 ${currency || '(통화 확인 불가)'}, 비율은 %. 날짜는 야후가 월말로 맞춘 결산 기준일. CAPEX 는 지출이라 음수.`];
  const fcf = latest(series.trailingFreeCashFlow);
  const cap = latest(series.trailingMarketCap);
  if (fcf) {
    const comparable = cap && cap.currency === fcf.currency;
    notes.push(`최근 12개월 FCF (${fcf.date} 기준): ${millions(fcf.v)}${comparable ? ` · FCF 수익률 ${percent(ratio(fcf.v, cap.v))} (시가총액 ${millions(cap.v)}, ${cap.date})` : ' · FCF 수익률은 시가총액과 통화가 달라 계산하지 않음'}`);
  }
  const annualFcf = [...(series.annualFreeCashFlow || [])].sort(([a], [b]) => a.localeCompare(b));
  const growth = annualFcf.slice(1).map(([date, x], i) => {
    const prev = annualFcf[i][1].v;
    return `${date} ${prev > 0 && x.v > 0 ? percent(x.v / prev - 1) : '계산 불가(FCF 0 이하 포함)'}`;
  });
  if (growth.length) notes.push(`연간 FCF 성장률: ${growth.join(', ')}`);
  if (!series.annualCurrentAssets && !series.quarterlyCurrentAssets) {
    notes.push('주의: 유동·비유동을 구분하지 않는 재무제표(은행·보험 등)라 유동비율이 없다. 금융업의 부채비율·FCF 는 일반 기업과 같은 기준으로 해석하지 않는다.');
  }
  return `### 재무 건전성·현금흐름 (야후 파이낸스)\n${notes.join('\n')}\n\n${tables.join('\n\n')}`;
}

// 단독 실행: node web/usfinance.mjs AAPL [MSFT …]  (.claude/skills/us-stock-financials 스킬이 쓴다)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const symbols = process.argv.slice(2).map((s) => s.toUpperCase());
  if (!symbols.length) {
    console.error('사용법: node web/usfinance.mjs <미국 티커> [티커…]');
    process.exit(1);
  }
  for (const symbol of symbols) {
    let text = '', error = '데이터 없음(티커 확인)';
    try {
      const r = await fetch(timeseriesUrl(symbol), { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) stocks-dashboard' }, signal: AbortSignal.timeout(15_000) });
      if (r.ok) text = usBalanceSheet(await r.json());
      else error = `야후 응답 HTTP ${r.status}`;
    } catch (e) {
      error = `조회 실패: ${e.message}`;
    }
    if (text) console.log(`## ${symbol}\n${text}\n`);
    else { console.error(`## ${symbol}: ${error}`); process.exitCode = 1; }
  }
}
