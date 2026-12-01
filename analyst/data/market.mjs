// 외부 시세·재무 수집 (네이버 금융 + 야후 파이낸스, 토스 로그인 불필요).
import { timeseriesUrl, usBalanceSheet } from './usfinance.mjs';

const clip = (v, n = 6000) => { const s = JSON.stringify(v); return s.length > n ? s.slice(0, n) + '…(생략)' : s; };

// ───────── 외부 시세·재무 (네이버 금융 + 야후 파이낸스, 토스 로그인 불필요) ─────────
const UA = 'Mozilla/5.0 (Macintosh) stocks-dashboard';
async function getJSON(url) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

const isKR = (p) => p.nation === 'KOR' || /^\d{6}$/.test(p.symbol || '');

// 네이버 자동완성(한글 이름으로 미국 종목도 찾음) + 야후 검색으로 보강
async function searchStocks(q) {
  const [nv, yh] = await Promise.all([
    getJSON(`https://ac.stock.naver.com/ac?q=${encodeURIComponent(q)}&target=stock`),
    getJSON(`https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&lang=ko-KR`),
  ]);
  const out = [];
  for (const x of nv?.items || []) {
    if (!['KOR', 'USA'].includes(x.nationCode)) continue;
    out.push({ symbol: x.code, name: x.name, market: x.typeCode, nation: x.nationCode, reuters: x.reutersCode, source: '네이버' });
  }
  for (const x of yh?.quotes || []) {
    if (x.quoteType !== 'EQUITY') continue;
    const kr = x.symbol.match(/^(\d{6})\.(KS|KQ)$/);
    const us = /^[A-Z][A-Z.-]{0,6}$/.test(x.symbol) && !x.symbol.includes('.') ? x.symbol : null;
    if (!kr && !us) continue;
    const symbol = kr ? kr[1] : us;
    if (out.some((o) => o.symbol === symbol)) continue;
    out.push({ symbol, name: x.longname || x.shortname, market: kr ? (kr[2] === 'KS' ? 'KOSPI' : 'KOSDAQ') : x.exchDisp, nation: kr ? 'KOR' : 'USA', source: '야후' });
  }
  if (!nv && !yh) return { ok: false, error: '네이버·야후 검색에 연결할 수 없습니다' };
  return { ok: true, data: { results: out.slice(0, 10) } };
}

// 네이버 재무 표 → 텍스트 표
function financeTable(f) {
  const info = f?.financeInfo || f;
  const cols = info?.trTitleList, rows = info?.rowList;
  if (!cols || !rows) return '';
  const head = `| 항목 | ${cols.map((c) => c.title + (c.isConsensus === 'Y' ? '(추정)' : '')).join(' | ')} |`;
  const body = rows.map((r) => `| ${r.title} | ${cols.map((c) => r.columns?.[c.key]?.value ?? '-').join(' | ')} |`);
  return [head, `|${'---|'.repeat(cols.length + 1)}`, ...body].join('\n') + (info.unit ? `\n단위: ${info.unit}` : '');
}

const infoList = (arr) => (arr || []).map((x) => `${x.key}: ${x.value}${x.valueDesc ? ` (${x.valueDesc})` : ''}`).join(', ');

// 리포트에 붙일 참고 데이터. 실패한 출처는 빼고, 하나도 없으면 빈 문자열(그래도 리포트는 웹 검색으로 만든다).
async function marketContext(input) {
  let p = { symbol: input.symbol, nation: input.nation, reuters: input.reuters, name: input.name };
  if (!p.symbol) { // 자동완성을 고르지 않고 이름만 입력한 경우
    const hit = (await searchStocks(input.query)).data?.results?.[0];
    if (hit) p = hit;
  }
  if (!p.symbol) return { text: '', pick: null };
  const parts = [];
  if (isKR(p)) {
    const c = p.symbol;
    const [integ, annual, quarter] = await Promise.all([
      getJSON(`https://m.stock.naver.com/api/stock/${c}/integration`),
      getJSON(`https://m.stock.naver.com/api/stock/${c}/finance/annual`),
      getJSON(`https://m.stock.naver.com/api/stock/${c}/finance/quarter`),
    ]);
    if (integ) {
      parts.push(`### 네이버 금융 지표 (${integ.stockName})\n${infoList(integ.totalInfos)}`);
      if (integ.consensusInfo) parts.push(`### 증권사 컨센서스\n${clip(integ.consensusInfo, 800)}`);
      if (integ.industryCompareInfo) parts.push(`### 동종 업종 비교\n${clip(integ.industryCompareInfo, 3000)}`);
      if (integ.researches?.length) parts.push(`### 최근 증권사 리포트 제목\n${integ.researches.slice(0, 8).map((r) => `- ${r.tit || r.title} (${r.bnm || r.brokerName || ''}, ${r.wdt || r.writeDate || ''})`).join('\n')}`);
    }
    if (annual) parts.push(`### 연간 실적 (네이버 금융)\n${financeTable(annual)}`);
    if (quarter) parts.push(`### 분기 실적 (네이버 금융)\n${financeTable(quarter)}`);
  } else {
    const rc = p.reuters || (await searchStocks(p.symbol)).data?.results?.find((x) => x.symbol === p.symbol && x.reuters)?.reuters;
    if (rc) {
      const [basic, integ, annual, quarter] = await Promise.all([
        getJSON(`https://api.stock.naver.com/stock/${rc}/basic`),
        getJSON(`https://api.stock.naver.com/stock/${rc}/integration`),
        getJSON(`https://api.stock.naver.com/stock/${rc}/finance/annual`),
        getJSON(`https://api.stock.naver.com/stock/${rc}/finance/quarter`),
      ]);
      if (basic) parts.push(`### 네이버 금융 지표 (${basic.stockName} / ${basic.stockNameEng})\n현재가: ${basic.closePrice} ${basic.currencyType?.code || ''} (${basic.localTradedAt || ''}), ${infoList(basic.stockItemTotalInfos)}`);
      if (integ?.consensusInfo) parts.push(`### 애널리스트 컨센서스 (recommMean 1=강력매도~5=강력매수)\n${clip(integ.consensusInfo, 800)}`);
      if (integ?.industryCompareInfo) parts.push(`### 동종 업종 비교\n${clip(integ.industryCompareInfo, 3000)}`);
      if (annual) parts.push(`### 연간 실적 (네이버 금융)\n${financeTable(annual)}`);
      if (quarter) parts.push(`### 분기 실적 (네이버 금융)\n${financeTable(quarter)}`);
    }
    // 네이버 해외 종목에는 부채비율·유동비율·FCF 가 없다
    const balance = usBalanceSheet(await getJSON(timeseriesUrl(p.symbol)));
    if (balance) parts.push(balance);
  }
  const ysym = isKR(p) ? `${p.symbol}.${/KOSDAQ/i.test(p.market || '') ? 'KQ' : 'KS'}` : p.symbol;
  const ch = (await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym)}?range=5y&interval=3mo`))?.chart?.result?.[0];
  if (ch?.meta) {
    const m = ch.meta;
    const closes = (ch.indicators?.quote?.[0]?.close || []).map((v, i) => [new Date(ch.timestamp[i] * 1000).toISOString().slice(0, 7), v == null ? '-' : +v.toFixed(2)]);
    parts.push(`### 야후 파이낸스 (${ysym})\n현재가 ${m.regularMarketPrice} ${m.currency} (${new Date(m.regularMarketTime * 1000).toISOString().slice(0, 10)}), 52주 ${m.fiftyTwoWeekLow}~${m.fiftyTwoWeekHigh}\n5년 분기말 종가: ${closes.map(([d, v]) => `${d} ${v}`).join(', ')}`);
  }
  return { text: parts.join('\n\n'), pick: p };
}

export { getJSON, searchStocks, financeTable, marketContext, isKR };
