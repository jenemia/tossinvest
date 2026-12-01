// 토스증권 조회 전용 웹 서비스. tossctl 을 읽기 명령만 화이트리스트로 호출한다.
// 주문·변경 명령은 절대 호출하지 않는다(대시보드에서 실거래 불가).
// 종목 상담은 ai-hedge-fund 투자자 에이전트 구조(consult.mjs) → consults/ 에 저장.
// 종목 추천은 같은 에이전트가 코스피200에서 종목을 찾는다(recommend.mjs) → recommends/ 에 저장.
// 주식분석은 토스를 거치지 않는다: 네이버 금융·야후 파이낸스 데이터 + claude CLI(웹 검색만 허용) → reports/ 에 저장.
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { readFile, writeFile, readdir, mkdir, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConsultService } from './consult.mjs';
import { createRecommendService } from './recommend.mjs';
import { pdfName, printToPdf } from './pdf.mjs';
import { createPerformanceService } from './performance.mjs';
import { timeseriesUrl, usBalanceSheet } from './usfinance.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 4210);
const TOSSCTL = process.env.TOSSCTL || '/opt/homebrew/bin/tossctl';
const CLAUDE = process.env.CLAUDE || '/Users/you/.local/bin/claude';
const REPORT_MODEL = process.env.REPORT_MODEL || ''; // 비우면 claude 기본 모델
const REPORT_TIMEOUT_MS = Number(process.env.REPORT_TIMEOUT_MIN || 20) * 60_000;
// 리포트 도표 규칙: github.com/cathrynlavery/diagram-design 스킬(vendor 에 clone). 리포트 작성 claude 는 이 폴더만 Read 가능.
const DIAGRAM_SKILL = process.env.DIAGRAM_SKILL || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../vendor/diagram-design/skills/diagram-design');
// 종목 상담의 투자자 페르소나: github.com/virattt/ai-hedge-fund (vendor 에 clone, 프롬프트 텍스트만 읽음. 자동 업데이트하지 않는다)
const PERSONA_DIR = process.env.PERSONA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../vendor/ai-hedge-fund/hedge_fund/signals');
const MAX_RUNNING = 2;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const REPORT_DIR = path.join(ROOT, 'reports');
const CONSULT_DIR = path.join(ROOT, 'consults');
const RECOMMEND_DIR = path.join(ROOT, 'recommends');
const RECOMMEND_AUTO = process.env.RECOMMEND_AUTO !== 'off'; // 매달 말일 종목 추천 자동 발행

// id → [tossctl 인자, 캐시 초]
const QUERIES = {
  status:    [['auth', 'status'], 10],
  summary:   [['account', 'summary'], 30],
  positions: [['portfolio', 'positions'], 30],
  index:     [['market', 'index'], 60],
  fx:        [['market', 'fx'], 60],
  pending:   [['orders', 'list'], 30],
};

const cache = new Map();

function runTossctl(args) {
  return new Promise((resolve) => {
    execFile(TOSSCTL, [...args, '--output', 'json', '--lang', 'ko'], {
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, TOSSCTL_LANG: 'ko' },
    }, (err, stdout, stderr) => {
      const out = (stdout || '').trim();
      try {
        if (out) return resolve({ ok: true, data: JSON.parse(out) });
      } catch { /* JSON 아님 → 오류 처리 */ }
      const msg = (stderr || out || err?.message || '알 수 없는 오류').split('\n')[0].replace(/^Error:\s*/, '');
      resolve({ ok: false, error: msg });
    });
  });
}

// key 단위 캐시 + 동시 요청 합치기
async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit?.value && Date.now() - hit.at < ttl * 1000) return hit.value;
  if (hit?.pending) return hit.pending;
  const pending = fn().then((r) => {
    const value = { ...r, fetchedAt: new Date().toISOString() };
    cache.set(key, { at: Date.now(), value });
    return value;
  });
  cache.set(key, { ...(hit || { at: 0 }), pending });
  return pending;
}

const query = (id) => cached(id, QUERIES[id][1], () => runTossctl(QUERIES[id][0]));

// ───────── 주식분석 리포트 ─────────

const jobs = new Map(); // id → 리포트 객체(메모리 사본, 진행 중 상태 포함)
let running = 0;

const reportFile = (id) => path.join(REPORT_DIR, `${id}.json`);
const saveReport = (r) => writeFile(reportFile(r.id), JSON.stringify(r, null, 2));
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

const DIAGRAM_PROMPT = `
## 도표 (diagram-design 스킬 규칙을 따른다)
본문에 SVG 도표 4~6개를 넣어 숫자를 한눈에 보이게 한다. 도표 디자인은 Read 도구로 아래 스킬 문서를 먼저 읽고 그 규칙(철학·안티패턴·타이포·4px 격자·복잡도 예산·접근성 SVG 계약)을 지킨다.
- 반드시 읽을 것: ${DIAGRAM_SKILL}/SKILL.md, ${DIAGRAM_SKILL}/references/style-guide.md(특히 Korean labels), ${DIAGRAM_SKILL}/references/output-spec.md, ${DIAGRAM_SKILL}/references/layout-budget.md
- 고른 유형의 문서도 읽는다: type-bar.md(막대·덤벨), type-line.md(추이·슬로프그래프), type-waterfall.md(이익 브리지), type-treemap.md(매출 구성), type-radar.md(경쟁우위 점수), type-scatter.md(동종사 비교 버블). 필요하면 ${DIAGRAM_SKILL}/assets/example-<유형>.html 예시를 참고한다.
- 권장 배치(데이터가 있을 때만, 표로 충분하면 그리지 않는다):
  · 2. 매출 구성 → 트리맵 또는 가로 막대(부문 비중)
  · 3. 수익성 → 5년 마진 추이 선 그래프(매출총이익률·영업이익률·순이익률)
  · 5. 잉여현금흐름 → 영업현금흐름→CAPEX→FCF→배당·자사주 워터폴
  · 6. 경쟁 우위 → 4개 항목 점수 레이더 또는 막대
  · 8. 밸류에이션 → 현재 vs 5년 평균 vs 동종사 덤벨 차트
  · 9. 시나리오 → 약세 목표가·현재가·강세 목표가 가격 범위 도표
- 대화형 확인 단계(스타일 가이드 게이트, "Confirm before drawing")는 생략한다. 사용자는 응답할 수 없다. 스킨은 아래 토큰을 쓴다(기본 코랄 대신):
  paper #ffffff, paper-2 #f4f5f7, ink #191f28, muted #6b7684, soft #8b95a1, rule #e5e8eb, accent #3182f6(초점 1~2개), 상승·증가 #f04452, 하락·감소 #3182f6.
- 글꼴: 한글 텍스트는 font-family="'Pretendard','Apple SD Gothic Neo','Noto Sans KR',sans-serif", 숫자·단위 보조 라벨은 "'SF Mono','Menlo',monospace". 외부 글꼴 링크는 쓰지 않는다(이미지로 렌더링되어 불러올 수 없음). 한글은 12px 이상.
- 형식: 도표 하나마다 \`\`\`svg 코드 블록 하나에 <svg> 요소 하나만 넣는다. xmlns="http://www.w3.org/2000/svg", viewBox="0 0 960 H"(H는 내용에 맞게 360~600), role="img", aria-labelledby, 첫 자식 <title>(id는 "fig-N-title"), <desc>(id "fig-N-desc"). 배경 rect(paper)를 깐다. <script>, <foreignObject>, <style>, 외부 href·이미지·글꼴 금지 — 속성으로만 스타일링한다.
- 도표 바로 아래 줄에 "*그림 N. 제목 — 출처·기준 시점*" 캡션을 쓴다. 도표의 숫자는 본문·표와 반드시 일치해야 한다.
`;

function buildPrompt({ query: q, symbol, name, market, notes }, ctx) {
  const today = new Date().toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' });
  const target = [name, symbol && `(${symbol})`, market && `· ${market}`].filter(Boolean).join(' ') || q;
  return `당신은 글로벌 투자은행에서 20년 경력을 쌓은 시니어 주식 리서치 애널리스트다. 2조 달러 이상을 운용하는 자산운용 부문의 기관투자자에게 보내는 리서치 노트를 쓴다.

분석 대상: ${target}
사용자 입력: ${q}
${notes ? `사용자의 관심사·질문(본문에서 반드시 직접 답할 것): ${notes}\n` : ''}오늘 날짜: ${today}

## 작업 방법
- 아래 참고 데이터(네이버 금융·야후 파이낸스)를 출발점으로 삼고, 빠진 항목은 WebSearch·WebFetch로 직접 찾는다(구글 검색, 야후 파이낸스, 네이버 금융, 한국 종목은 DART 공시·사업보고서·IR·증권사 리포트, 미국 종목은 SEC 10-K/10-Q·실적 발표·IR 자료). 참고 데이터와 웹 자료가 다르면 더 최신이고 공식적인 쪽을 쓴다.
- 숫자마다 기준 시점(예: FY2025, 2026년 3분기, 2026-11-21 종가)을 밝힌다. 찾지 못한 값은 지어내지 말고 "확인 불가"로 쓴다. 추정치는 "추정"이라고 표시한다.
- 입력이 모호하면 가장 유력한 상장 종목 하나로 정하고 본문 첫머리에 어떤 종목으로 판단했는지 밝힌다.
- 리포트에 특정 금융회사의 이름·로고·소속을 쓰지 않는다. 작성자는 "AI 리서치"로만 표기한다.
- 통화는 해당 종목의 거래 통화를 쓴다(한국 원, 미국 달러).
${ctx ? `\n## 참고 데이터 (서버가 네이버 금융·야후 파이낸스에서 방금 가져옴)\n${ctx}\n` : ''}
## 분석 항목 (모두 다룰 것)
1. 사업 모델: 회사가 돈을 버는 방식을 쉽게
2. 매출 구성: 부문별 비중(%)과 성장 추세
3. 수익성: 매출총이익률·영업이익률·순이익률 5년 추이(표)
4. 재무 건전성: 부채비율(D/E), 유동비율, 현금 대 총부채
5. 잉여현금흐름: FCF 수익률, FCF 성장률, 자본 배분 우선순위
6. 경쟁 우위: 가격 결정력·브랜드·전환 비용·네트워크 효과를 각 1~10점으로(표, 근거 포함)
7. 경영진: 자본 배분 이력, 내부자 지분, 보상 구조의 주주 이해 일치
8. 밸류에이션: 현재 P/E, P/S, EV/EBITDA를 5년 평균·동종 업계와 비교(표, 비교 대상 기업 명시)
9. 강세·약세 시나리오: 각각의 12개월 목표주가와 근거
10. 결론: 매수/보유/회피 중 하나와 확신도를 한 문단으로

## 출력 형식 (이 형식만 출력, 앞뒤 인사말 금지)
맨 처음에 아래 JSON을 \`\`\`json 코드 블록 하나로 쓴다. 값은 숫자 또는 문자열, 모르면 null.
\`\`\`json
{"name":"회사명(한국어)","ticker":"티커 또는 종목코드","exchange":"KOSPI|KOSDAQ|NASDAQ|NYSE 등","currency":"KRW|USD","price":현재가,"price_date":"YYYY-MM-DD","market_cap":"시가총액(단위 포함 문자열)","rating":"매수|보유|회피","conviction":"높음|중간|낮음","bull_target":강세목표가,"bear_target":약세목표가,"pe":현재PER,"ev_ebitda":현재EV/EBITDA,"dividend_yield":"배당수익률 문자열","one_line":"투자 의견 한 줄 요약"}
\`\`\`
${DIAGRAM_PROMPT}
그 다음 한국어 마크다운 본문을 쓴다. 섹션 제목은 "## 1. 사업 모델"처럼 위 10개 항목 순서를 따르고, 맨 앞에 "## 핵심 요약"(3~5개 불릿), 맨 끝에 "## 출처"(제목과 URL 목록)를 둔다. 표는 마크다운 표로 쓴다.
마지막 줄: "> 이 리포트는 AI가 공개 자료로 작성한 참고용 분석이며 투자 권유가 아닙니다."`;
}

function parseReport(text) {
  const m = text.match(/```json\s*([\s\S]*?)```/);
  let summary = null;
  if (m) { try { summary = JSON.parse(m[1]); } catch { /* 요약 없이 본문만 */ } }
  const body = (m ? text.slice(text.indexOf(m[0]) + m[0].length) : text).trim();
  return { summary, body };
}

// tools: 쓸 수 있는 내장 도구(빈 배열이면 도구 없음). allowed: 허용 규칙(기본은 tools 그대로).
function runClaude(prompt, { tools = [], allowed = tools, addDir, system, cwd = REPORT_DIR } = {}) {
  return new Promise((resolve) => {
    const args = ['-p', prompt, '--output-format', 'json', '--no-session-persistence',
      '--tools', tools.join(','), '--setting-sources', '', '--strict-mcp-config'];
    if (allowed.length) args.push('--allowedTools', ...allowed);
    if (addDir) args.push('--add-dir', addDir);
    if (system) args.push('--system-prompt', system);
    if (REPORT_MODEL) args.push('--model', REPORT_MODEL);
    const child = spawn(CLAUDE, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), REPORT_TIMEOUT_MS);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.is_error || !j.result) return resolve({ ok: false, error: j.result || j.subtype || '응답 생성 실패' });
        return resolve({ ok: true, text: j.result, cost: j.total_cost_usd });
      } catch {
        resolve({ ok: false, error: signal ? '시간 초과로 중단했습니다' : (err || out || `claude 종료 코드 ${code}`).split('\n')[0] });
      }
    });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: `claude 실행 실패: ${e.message}` }); });
  });
}

// 도표 스킬 저장소를 하루 한 번 최신으로(리포트를 만들 때 확인). 실패해도 기존 사본으로 진행.
let skillPulledAt = 0;
function updateDiagramSkill() {
  if (Date.now() - skillPulledAt < 24 * 3600_000) return Promise.resolve();
  skillPulledAt = Date.now();
  const repo = path.resolve(DIAGRAM_SKILL, '../..');
  return new Promise((resolve) => execFile('/usr/bin/git', ['-C', repo, 'pull', '--ff-only', '--quiet'], { timeout: 30_000 }, (err) => {
    if (err) console.log(`diagram-design 업데이트 실패: ${err.message.split('\n')[0]}`);
    resolve();
  }));
}

async function createReport(input) {
  const id = new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' + randomBytes(3).toString('hex');
  const report = {
    id, status: 'running', input,
    title: input.name || input.symbol || input.query,
    createdAt: new Date().toISOString(),
  };
  jobs.set(id, report);
  running++;
  saveReport(report).catch(() => {});
  (async () => {
    try {
      const [ctx] = await Promise.all([marketContext(input), updateDiagramSkill()]);
      if (ctx.pick) report.resolved = ctx.pick;
      report.dataSources = ctx.text ? [...new Set(ctx.text.match(/네이버 금융|야후 파이낸스/g))] : [];
      const r = await runClaude(buildPrompt({ ...input, ...(ctx.pick && !input.symbol ? { symbol: ctx.pick.symbol, name: ctx.pick.name, market: ctx.pick.market } : {}) }, ctx.text), {
        tools: ['WebSearch', 'WebFetch', 'Read'], allowed: ['WebSearch', 'WebFetch', `Read(/${DIAGRAM_SKILL}/**)`], addDir: DIAGRAM_SKILL,
      });
      if (r.ok) Object.assign(report, { status: 'done', ...parseReport(r.text), cost: r.cost });
      else Object.assign(report, { status: 'error', error: r.error });
    } catch (e) {
      Object.assign(report, { status: 'error', error: e.message });
    } finally {
      report.finishedAt = new Date().toISOString();
      if (report.summary?.name) report.title = report.summary.name;
      running--;
      await saveReport(report).catch(() => {});
    }
  })();
  return report;
}

async function loadReport(id) {
  if (jobs.has(id)) return jobs.get(id);
  try { return JSON.parse(await readFile(reportFile(id), 'utf8')); } catch { return null; }
}

async function listReports() {
  const files = (await readdir(REPORT_DIR).catch(() => [])).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 100);
  const items = await Promise.all(files.map((f) => loadReport(f.slice(0, -5))));
  return items.filter(Boolean).map((r) => ({
    id: r.id, title: r.title, status: r.status, createdAt: r.createdAt,
    ticker: r.summary?.ticker || r.input?.symbol, rating: r.summary?.rating,
  }));
}

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (d) => { s += d; if (s.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } });
  });
}

const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const stockInput = (b) => ({ query: str(b.query, 60), symbol: str(b.symbol, 20), name: str(b.name, 60), market: str(b.market, 30), nation: str(b.nation, 3), reuters: str(b.reuters, 20) });

// ───────── 종목 상담 (consult.mjs) ─────────
const consults = createConsultService({
  dir: CONSULT_DIR, personaDir: PERSONA_DIR, marketContext,
  runClaude: (prompt, opts) => runClaude(prompt, { ...opts, cwd: CONSULT_DIR }),
});

// POST /api/consults, POST /api/consults/:id/messages, GET·DELETE /api/consults[/:id]
async function handleConsults(req, res, id, isMessage) {
  const send = ({ code, body }) => json(res, code, body);
  if (req.method === 'POST' && (!id || isMessage)) {
    let b;
    try { b = await readBody(req, 16384); } catch { return json(res, 400, { ok: false, error: '잘못된 요청' }); }
    const question = str(b.question, 2000);
    if (isMessage) return question ? send(await consults.ask(id, question, b.to)) : json(res, 400, { ok: false, error: '질문을 입력하세요' });
    const input = stockInput(b);
    if (!input.query && !input.symbol) return json(res, 400, { ok: false, error: '종목을 입력하세요' });
    return send(await consults.create(input, question || '지금 이 종목을 어떻게 보나요?'));
  }
  if (req.method === 'GET' && !isMessage) return send(await (id ? consults.get(id) : consults.list()));
  if (req.method === 'DELETE' && id && !isMessage) return send(await consults.remove(id));
  res.writeHead(405).end();
}

// ───────── 종목 추천 (recommend.mjs) ─────────
const recommends = createRecommendService({
  dir: RECOMMEND_DIR, personaDir: PERSONA_DIR, getJSON, financeTable,
  runClaude: (prompt, opts) => runClaude(prompt, { ...opts, cwd: RECOMMEND_DIR }),
});

// POST /api/recommends, GET·DELETE /api/recommends[/:id]
async function handleRecommends(req, res, id) {
  const send = ({ code, body }) => json(res, code, body);
  // 본문은 쓰지 않지만 JSON 요청만 받는다(다른 사이트의 단순 POST 로 실행되지 않게)
  if (req.method === 'POST' && !id) {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 415, { ok: false, error: '잘못된 요청' });
    return send(await recommends.create());
  }
  if (req.method === 'GET') return send(await (id ? recommends.get(id) : recommends.list()));
  if (req.method === 'DELETE' && id) return send(await recommends.remove(id));
  res.writeHead(405).end();
}

// ───────── 상담·추천 성적표 (performance.mjs) ─────────
const scoreboard = createPerformanceService({ getJSON, listConsults: consults.records, listRecommends: recommends.records });

// ───────── 상담·추천 PDF (pdf.mjs) ─────────
let printing = 0; // Chrome 을 동시에 많이 띄우지 않는다

// GET /api/consults/:id/pdf, GET /api/recommends/:id/pdf
async function handlePdf(res, kind, id) {
  const { code, body } = await (kind === 'consults' ? consults : recommends).get(id);
  if (!body.ok) return json(res, code, body);
  const c = body.data;
  const ready = kind === 'consults' ? c.status !== 'running' && c.consensus : c.status === 'done';
  if (!ready) return json(res, 409, { ok: false, error: '결과가 완성된 뒤에 PDF 를 받을 수 있습니다' });
  if (printing >= MAX_RUNNING) return json(res, 429, { ok: false, error: '다른 PDF 를 만드는 중입니다. 잠시 뒤 다시 시도하세요.' });
  const tab = kind === 'consults' ? 'consult' : 'recommend';
  const name = kind === 'consults' ? pdfName(['종목상담', c.title, c.symbol], c.createdAt)
    : pdfName(['종목추천', c.monthly && `${c.monthly}_정기`], c.createdAt);
  printing++;
  try {
    const buf = await printToPdf(`http://${HOST}:${PORT}/?print=1#${tab}/${c.id}`);
    res.writeHead(200, {
      'content-type': 'application/pdf', 'cache-control': 'no-store', 'content-length': buf.length,
      'content-disposition': `attachment; filename="${tab}-${c.id}.pdf"; filename*=UTF-8''${encodeURIComponent(name)}`,
    }).end(buf);
  } catch (e) {
    console.log(`PDF 생성 실패(${tab}/${c.id}): ${e.message.split('\n')[0]}`);
    json(res, 500, { ok: false, error: 'PDF 를 만들지 못했습니다. 서버 로그를 확인하세요.' });
  } finally {
    printing--;
  }
}

// ───────── HTTP ─────────

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const json = (res, code, v) => res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(v));

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');

  const pm = url.pathname.match(/^\/api\/(consults|recommends)\/([\w-]+)\/pdf$/);
  if (pm && req.method === 'GET') return handlePdf(res, pm[1], pm[2]);

  const cm = url.pathname.match(/^\/api\/consults(?:\/([\w-]+)(\/messages)?)?$/);
  if (cm) return handleConsults(req, res, cm[1], Boolean(cm[2]));

  const rc = url.pathname.match(/^\/api\/recommends(?:\/([\w-]+))?$/);
  if (rc) return handleRecommends(req, res, rc[1]);

  if (url.pathname === '/api/reports' && req.method === 'POST') {
    let b;
    try { b = await readBody(req); } catch { return json(res, 400, { ok: false, error: '잘못된 요청' }); }
    const input = { ...stockInput(b), notes: str(b.notes, 2000) };
    if (!input.query && !input.symbol) return json(res, 400, { ok: false, error: '종목을 입력하세요' });
    if (running >= MAX_RUNNING) return json(res, 429, { ok: false, error: `이미 ${running}개 리포트를 만드는 중입니다. 끝난 뒤 다시 시도하세요.` });
    const r = await createReport(input);
    return json(res, 200, { ok: true, id: r.id });
  }

  const dm = url.pathname.match(/^\/api\/reports\/([\w-]+)$/);
  if (dm && req.method === 'DELETE') {
    const r = await loadReport(dm[1]);
    if (!r) return json(res, 404, { ok: false, error: '리포트를 찾을 수 없습니다' });
    if (r.status === 'running') return json(res, 409, { ok: false, error: '작성 중인 리포트는 끝난 뒤 삭제할 수 있습니다' });
    await unlink(reportFile(r.id)).catch(() => {});
    jobs.delete(r.id);
    return json(res, 200, { ok: true });
  }

  if (req.method !== 'GET') { res.writeHead(405).end(); return; }

  if (url.pathname === '/api/performance') {
    const { code, body } = await scoreboard.report();
    return json(res, code, body);
  }

  if (url.pathname === '/api/reports') return json(res, 200, { ok: true, data: await listReports() });
  const rm = url.pathname.match(/^\/api\/reports\/([\w-]+)$/);
  if (rm) {
    const r = await loadReport(rm[1]);
    return r ? json(res, 200, { ok: true, data: r }) : json(res, 404, { ok: false, error: '리포트를 찾을 수 없습니다' });
  }

  if (url.pathname === '/api/search') {
    const q = str(url.searchParams.get('q'), 40);
    if (!q) return json(res, 200, { ok: true, data: { results: [] } });
    return json(res, 200, await cached(`search:${q}`, 300, () => searchStocks(q)));
  }

  const m = url.pathname.match(/^\/api\/([a-z]+)$/);
  if (m) {
    if (!QUERIES[m[1]]) { res.writeHead(404).end(); return; }
    if (url.searchParams.has('fresh')) cache.delete(m[1]);
    return json(res, 200, await query(m[1]));
  }

  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403).end(); return; }
  try {
    const buf = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }).end(buf);
  } catch {
    res.writeHead(404).end('not found');
  }
});

// 재시작으로 끊긴 진행 중 리포트는 오류로 정리
await mkdir(REPORT_DIR, { recursive: true });
for (const r of await Promise.all((await readdir(REPORT_DIR)).filter((f) => f.endsWith('.json')).map((f) => loadReport(f.slice(0, -5))))) {
  if (r?.status === 'running') { r.status = 'error'; r.error = '서버 재시작으로 중단되었습니다'; await saveReport(r); }
}

await consults.init();
await recommends.init();

server.listen(PORT, HOST, () => {
  console.log(`tossinvest web: http://${HOST}:${PORT}/`);
  if (!RECOMMEND_AUTO) return;
  // 포트를 잡은 서버만 일정을 확인한다. 10분마다라서 18:00~18:10 사이에 시작한다.
  const check = () => recommends.publishIfDue().catch((e) => console.log(`정기 추천 확인 실패: ${e.message}`));
  check();
  setInterval(check, 10 * 60_000);
});
