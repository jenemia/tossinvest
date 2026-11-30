// 코스피200 전 종목의 핵심 지표를 모아 한 줄짜리 표로 만든다(네이버 금융 + 야후 파이낸스, 로그인 불필요).
// 비공식 API라 구조가 바뀌면 이 파일만 고치면 된다.

const MEMBERS_URL = (page) => `https://m.stock.naver.com/api/index/KPI200/enrollStocks?page=${page}`; // 한 쪽에 20개
const MAX_PAGES = 15;
const MIN_MEMBERS = 180; // 이보다 적게 받으면 목록이 잘린 것으로 본다
const WORKERS = 8;

// "1,113조 1,314억", "5.99배", "-9.2%", "+2,554,942" → 숫자. "-"·"N/A" → null
export function num(v) {
  const s = String(v ?? '').trim();
  const m = s.match(/^[+-]?\d[\d,]*(\.\d+)?/);
  return m ? Number(m[0].replace(/,/g, '')) : null;
}
// 시총 문자열 → 억원
export function eok(v) {
  const s = String(v ?? '').replace(/,/g, '');
  const jo = s.match(/(\d+)\s*조/), rest = s.match(/(\d+)\s*억/);
  return jo || rest ? Number(jo?.[1] || 0) * 10_000 + Number(rest?.[1] || 0) : null;
}

// 증감률(%). 적자가 끼면 비율이 뜻을 잃으므로 글자로 쓴다.
export function growth(now, before) {
  if (now == null || before == null) return null;
  if (before <= 0) return now > 0 ? '흑전' : '적지';
  if (now < 0) return '적전';
  return +(((now - before) / before) * 100).toFixed(1);
}

// 네이버 재무 응답 → { periods: [{key, estimate}], get(항목, key) }
function finance(raw) {
  const info = raw?.financeInfo;
  const periods = (info?.trTitleList || []).map((c) => ({ key: c.key, estimate: c.isConsensus === 'Y' }));
  const get = (title, key) => num(info?.rowList?.find((r) => r.title === title)?.columns?.[key]?.value);
  return { periods, get };
}

export function buildRow(stock, { integration, annual, quarter, closes }) {
  const info = Object.fromEntries((integration?.totalInfos || []).map((x) => [x.code, x.value]));
  const y = finance(annual), q = finance(quarter);

  const years = y.periods.filter((p) => !p.estimate).map((p) => p.key);
  const [prevYear, lastYear] = [years.at(-2), years.at(-1)];
  const nextYear = y.periods.find((p) => p.estimate)?.key;
  const lastQ = q.periods.filter((p) => !p.estimate).at(-1)?.key;
  const yearAgoQ = lastQ && `${Number(lastQ.slice(0, 4)) - 1}${lastQ.slice(4)}`;
  const at = (title, key) => (key ? y.get(title, key) : null);

  const price = closes.at(-1) ?? num(info.lastClosePrice);
  const ret = (days) => (closes.length > days ? +((price / closes.at(-days - 1) - 1) * 100).toFixed(1) : null);
  const high = closes.length ? Math.max(...closes.slice(-252)) : null;
  const target = num(integration?.consensusInfo?.priceTargetMean);
  const marketCap = eok(info.marketValue);
  // 최근 5거래일 외국인+기관 순매수 금액(억원)을 시총 대비 %로
  const flows = (integration?.dealTrendInfos || []).slice(0, 5);
  const bought = flows.reduce((s, d) => s + ((num(d.foreignerPureBuyQuant) || 0) + (num(d.organPureBuyQuant) || 0)) * (num(d.closePrice) || 0), 0) / 1e8;

  return {
    symbol: stock.itemCode,
    name: stock.stockName,
    price,
    marketCap,
    per: num(info.per),
    forwardPer: num(info.cnsPer),
    pbr: num(info.pbr),
    dividendYield: num(info.dividendYieldRatio),
    roe: at('ROE', lastYear),
    debtRatio: at('부채비율', lastYear),
    operatingMargin: at('영업이익률', lastYear),
    revenueGrowth: growth(at('매출액', lastYear), at('매출액', prevYear)),
    opGrowth: growth(at('영업이익', lastYear), at('영업이익', prevYear)),
    opOutlook: growth(at('영업이익', nextYear), at('영업이익', lastYear)),
    opQuarter: lastQ ? growth(q.get('영업이익', lastQ), q.get('영업이익', yearAgoQ)) : null,
    return3m: ret(63),
    return6m: ret(126),
    return12m: ret(252),
    fromHigh: high ? +((price / high - 1) * 100).toFixed(1) : null,
    targetUpside: target && price ? +((target / price - 1) * 100).toFixed(1) : null,
    netBuy5d: flows.length && marketCap ? +((bought / marketCap) * 100).toFixed(2) : null,
  };
}

// 표의 열: [행의 키, claude 에게 보여주는 머리글]
const COLUMNS = [
  ['symbol', 'code'], ['name', 'name'], ['marketCap', '시총(억)'], ['per', 'PER'], ['forwardPer', '추정PER'], ['pbr', 'PBR'],
  ['dividendYield', '배당%'], ['roe', 'ROE%'], ['debtRatio', '부채비율%'], ['operatingMargin', '영업이익률%'],
  ['revenueGrowth', '매출증감%'], ['opGrowth', '영업익증감%'], ['opOutlook', '영업익전망%'], ['opQuarter', '분기영업익YoY%'],
  ['return3m', '3개월%'], ['return6m', '6개월%'], ['return12m', '12개월%'], ['fromHigh', '52주고점대비%'],
  ['targetUpside', '목표가여력%'], ['netBuy5d', '외인기관5일%'],
];

export const tableText = (rows) => [COLUMNS.map((c) => c[1]), ...rows.map((r) => COLUMNS.map(([k]) => r[k] ?? '-'))]
  .map((cells) => cells.join('|')).join('\n');

export const COLUMN_NOTES = `- 값은 원화·퍼센트다. "-"는 데이터 없음, 흑전=흑자전환, 적전=적자전환, 적지=적자지속.
- ROE·부채비율·영업이익률·매출증감·영업익증감: 최근 확정 연간 실적(증감은 직전 연도 대비).
- 영업익전망: 증권사 컨센서스의 다음 연간 영업이익이 최근 확정 연간보다 얼마나 큰가(추정치).
- 분기영업익YoY: 최근 확정 분기의 전년 같은 분기 대비.
- 3·6·12개월: 주가 수익률(63·126·252거래일). 52주고점대비: 52주 최고 종가에서 떨어진 폭.
- 목표가여력: 증권사 평균 목표가가 현재가보다 높은 비율.
- 외인기관5일: 최근 5거래일 외국인+기관 순매수 금액의 시가총액 대비 비율.`;

async function pool(items, size, work) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i]); }
  }));
  return out;
}

async function members(getJSON) {
  const seen = new Map();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const list = await getJSON(MEMBERS_URL(page));
    if (!Array.isArray(list)) throw new Error(`코스피200 구성 종목을 가져오지 못했습니다(${page}쪽)`);
    if (!list.length) break;
    for (const s of list) seen.set(s.itemCode, s);
  }
  if (seen.size < MIN_MEMBERS) throw new Error(`코스피200 구성 종목이 ${seen.size}개만 확인되었습니다`);
  return [...seen.values()];
}

// 반환: { rows, total, skipped: [이름] , details: Map(code → {annual, quarter}) }
export async function collectKospi200(getJSON, onProgress = () => {}) {
  // 요청이 많아 실패가 섞일 수 있으므로 한 번 더 시도한다
  const get = async (url) => (await getJSON(url)) ?? (await new Promise((r) => setTimeout(r, 1500)), getJSON(url));
  const list = await members(get);
  const details = new Map();
  let done = 0;
  const rows = await pool(list, WORKERS, async (s) => {
    const base = `https://m.stock.naver.com/api/stock/${s.itemCode}`;
    const [integration, annual, quarter, chart] = await Promise.all([
      get(`${base}/integration`),
      get(`${base}/finance/annual`),
      get(`${base}/finance/quarter`),
      get(`https://query1.finance.yahoo.com/v8/finance/chart/${s.itemCode}.KS?range=2y&interval=1d`),
    ]);
    onProgress(++done, list.length);
    const closes = (chart?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || []).filter((v) => v != null);
    // 지표·실적·주가 중 하나라도 없으면 비교가 불공평하므로 뺀다
    if (!integration || !annual || !closes.length) return null;
    details.set(s.itemCode, { annual, quarter });
    return buildRow(s, { integration, annual, quarter, closes });
  });
  const skipped = list.filter((_, i) => !rows[i]).map((s) => s.stockName);
  const ok = rows.filter(Boolean);
  if (ok.length < list.length * 0.8) throw new Error(`종목 데이터를 ${ok.length}/${list.length}개만 가져왔습니다. 잠시 뒤 다시 시도하세요.`);
  return { rows: ok, total: list.length, skipped, details };
}
