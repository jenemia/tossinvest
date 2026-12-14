// 주식분석 리포트: 네이버 금융·야후 데이터 + claude CLI(웹 검색만 허용). 상담·추천과 같은 서비스 형태({code, body} 반환).
import { execFile } from 'node:child_process';
import { readFile, writeFile, readdir, mkdir, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const diagramPrompt = (DIAGRAM_SKILL) => `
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

function buildPrompt({ query: q, symbol, name, market, notes }, ctx, diagramSkill) {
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
${diagramPrompt(diagramSkill)}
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

export function createReportService({ dir, marketContext, runClaude, diagramSkill, maxRunning = 2 }) {
  const jobs = new Map(); // id → 리포트 객체(메모리 사본, 진행 중 상태 포함)
  let running = 0;
  const file = (id) => path.join(dir, `${id}.json`);
  const save = (r) => writeFile(file(r.id), JSON.stringify(r, null, 2));

  // 도표 스킬 저장소를 하루 한 번 최신으로(리포트를 만들 때 확인). 실패해도 기존 사본으로 진행.
  let skillPulledAt = 0;
  function updateDiagramSkill() {
    if (Date.now() - skillPulledAt < 24 * 3600_000) return Promise.resolve();
    skillPulledAt = Date.now();
    const repo = path.resolve(diagramSkill, '../..');
    return new Promise((resolve) => execFile(process.env.GIT || 'git', ['-C', repo, 'pull', '--ff-only', '--quiet'], { timeout: 30_000 }, (err) => {
      if (err) console.log(`diagram-design 업데이트 실패: ${err.message.split('\n')[0]}`);
      resolve();
    }));
  }

  async function load(id) {
    if (jobs.has(id)) return jobs.get(id);
    try { return JSON.parse(await readFile(file(id), 'utf8')); } catch { return null; }
  }

  async function run(report, input) {
    try {
      const [ctx] = await Promise.all([marketContext(input), updateDiagramSkill()]);
      if (ctx.pick) report.resolved = ctx.pick;
      report.dataSources = ctx.text ? [...new Set(ctx.text.match(/네이버 금융|야후 파이낸스/g))] : [];
      const target = { ...input, ...(ctx.pick && !input.symbol ? { symbol: ctx.pick.symbol, name: ctx.pick.name, market: ctx.pick.market } : {}) };
      const r = await runClaude(buildPrompt(target, ctx.text, diagramSkill), {
        tools: ['WebSearch', 'WebFetch', 'Read'], allowed: ['WebSearch', 'WebFetch', `Read(/${diagramSkill}/**)`], addDir: diagramSkill, cwd: dir,
      });
      if (r.ok) Object.assign(report, { status: 'done', ...parseReport(r.text), cost: r.cost });
      else Object.assign(report, { status: 'error', error: r.error });
    } catch (e) {
      Object.assign(report, { status: 'error', error: e.message });
    } finally {
      report.finishedAt = new Date().toISOString();
      if (report.summary?.name) report.title = report.summary.name;
      running--;
      await save(report).catch(() => {});
    }
  }

  return {
    // 재시작으로 끊긴 진행 중 리포트는 오류로 정리
    async init() {
      await mkdir(dir, { recursive: true });
      for (const f of (await readdir(dir)).filter((x) => x.endsWith('.json'))) {
        const r = await load(f.slice(0, -5));
        if (r?.status === 'running') { r.status = 'error'; r.error = '서버 재시작으로 중단되었습니다'; await save(r); }
      }
    },

    async create(input) {
      if (running >= maxRunning) return { code: 429, body: { ok: false, error: `이미 ${running}개 리포트를 만드는 중입니다. 끝난 뒤 다시 시도하세요.` } };
      const id = new Date().toISOString().replace(/\D/g, '').slice(0, 14) + '-' + randomBytes(3).toString('hex');
      const report = { id, status: 'running', input, title: input.name || input.symbol || input.query, createdAt: new Date().toISOString() };
      jobs.set(id, report);
      running++;
      save(report).catch(() => {});
      run(report, input);
      return { code: 200, body: { ok: true, id } };
    },

    async get(id) {
      const r = await load(id);
      return r ? { code: 200, body: { ok: true, data: r } } : { code: 404, body: { ok: false, error: '리포트를 찾을 수 없습니다' } };
    },

    async list() {
      const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json')).sort().reverse().slice(0, 100);
      const items = await Promise.all(files.map((f) => load(f.slice(0, -5))));
      return { code: 200, body: { ok: true, data: items.filter(Boolean).map((r) => ({
        id: r.id, title: r.title, status: r.status, createdAt: r.createdAt,
        ticker: r.summary?.ticker || r.input?.symbol, rating: r.summary?.rating,
      })) } };
    },

    async remove(id) {
      const r = await load(id);
      if (!r) return { code: 404, body: { ok: false, error: '리포트를 찾을 수 없습니다' } };
      if (r.status === 'running') return { code: 409, body: { ok: false, error: '작성 중인 리포트는 끝난 뒤 삭제할 수 있습니다' } };
      await unlink(file(r.id)).catch(() => {});
      jobs.delete(r.id);
      return { code: 200, body: { ok: true } };
    },
  };
}
