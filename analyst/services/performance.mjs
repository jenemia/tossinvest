// 상담·추천 성적표(전진 검증): 이미 낸 판단이 그 뒤에 맞았는지 코드로만 채점한다. AI 는 부르지 않는다.
// 저장된 기록(합의 점수·위원 의견)은 바꾸지 않고, 결과도 저장하지 않는다. 열 때마다 야후 일봉으로 다시 계산한다.
//   · 기준가: 판단한 날(거래소 현지 날짜)의 종가. 휴장일이면 직전 거래일.
//   · 오늘 일봉은 장중 가격일 수 있어 쓰지 않는다. 하루가 지나야 확정한다.
//   · 초과수익(%p) = 종목 수익률 - 같은 기간 지수 수익률(한국 코스피, 미국 S&P500). 배당은 빼고 계산한다.

export const HORIZONS = [1, 3, 6, 12]; // 개월
export const MIN_IC = 20;     // 순위 상관을 보여주는 최소 표본
export const MIN_SAMPLE = 30; // 이보다 적으면 화면에 '참고만' 표시
const STALE_DAYS = 14;        // 찾은 종가가 이보다 오래되면 데이터 없음으로 본다
const PRICE_TTL = 6 * 3600_000;
const PARALLEL = 6;

const MARKETS = {
  KR: { tz: 'Asia/Seoul', bench: '^KS11', benchName: '코스피' },
  US: { tz: 'America/New_York', bench: '^GSPC', benchName: 'S&P500' },
};

export const localDate = (time, tz) => new Date(time).toLocaleDateString('sv-SE', { timeZone: tz });

// 'YYYY-MM-DD' + n개월. 없는 날짜는 그 달 말일(1/31 + 1개월 → 2/28)
export function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

// 야후 일봉 응답 → [{date, close}] (날짜 오름차순)
export function parseBars(json, tz) {
  const r = json?.chart?.result?.[0];
  const closes = r?.indicators?.quote?.[0]?.close || [];
  return (r?.timestamp || []).map((t, i) => ({ date: localDate(t * 1000, tz), close: closes[i] })).filter((b) => b.close > 0);
}

const days = (from, to) => (Date.parse(to) - Date.parse(from)) / 86400_000;

// date 이하의 마지막 종가. 너무 오래됐으면 null
export function closeOn(bars, date) {
  const bar = bars.findLast((b) => b.date <= date);
  return bar && days(bar.date, date) <= STALE_DAYS ? bar : null;
}

const pct = (from, to) => (to / from - 1) * 100;
const round = (v, n = 2) => +v.toFixed(n);

// 판단 하나를 기간별로 채점한다. today 는 거래소 현지 날짜.
//   status: done(채점됨) | pending(기간이 안 지남) | nodata(시세 없음)
export function evaluate(date, bars, benchBars, today) {
  const final = (list) => list.filter((b) => b.date < today);
  const stock = final(bars), bench = final(benchBars);
  const settled = date < today;
  const base = settled ? closeOn(stock, date) : null;
  const benchBase = base ? closeOn(bench, base.date) : null;
  const horizons = Object.fromEntries(HORIZONS.map((m) => {
    const due = addMonths(date, m);
    if (due >= today) return [m, { status: 'pending', due }];
    const exit = base && closeOn(stock, due);
    const benchExit = exit && closeOn(bench, exit.date);
    if (!exit || !benchBase || !benchExit || exit.date <= base.date) return [m, { status: 'nodata', due }];
    const ret = pct(base.close, exit.close), benchRet = pct(benchBase.close, benchExit.close);
    return [m, { status: 'done', due, date: exit.date, close: exit.close, ret: round(ret), benchRet: round(benchRet), excess: round(ret - benchRet) }];
  }));
  return { base: base ? { date: base.date, close: base.close } : null, horizons };
}

// 강세는 초과수익이 +, 약세는 - 여야 적중. 중립·기권은 채점하지 않는다(null).
export const isHit = (signal, excess) => (signal === 'bullish' ? excess > 0 : signal === 'bearish' ? excess < 0 : null);

const mean = (list) => (list.length ? round(list.reduce((s, v) => s + v, 0) / list.length) : null);

// 동점은 평균 순위
function ranks(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return values.map((v) => (sorted.indexOf(v) + sorted.lastIndexOf(v)) / 2);
}

// 스피어만 순위 상관. 한쪽이 모두 같으면 null
export function spearman(xs, ys) {
  if (xs.length < 2) return null;
  const a = ranks(xs), b = ranks(ys);
  const mid = (a.length - 1) / 2;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - mid) * (b[i] - mid); aa += (a[i] - mid) ** 2; bb += (b[i] - mid) ** 2;
  }
  return aa && bb ? round(ab / Math.sqrt(aa * bb), 3) : null;
}

// rows: [{signal, score, excess}]
function statsOf(rows) {
  const calls = rows.filter((r) => r.signal !== 'neutral');
  const hits = calls.filter((r) => isHit(r.signal, r.excess)).length;
  const group = (s) => { const list = rows.filter((r) => r.signal === s); return { n: list.length, meanExcess: mean(list.map((r) => r.excess)) }; };
  return {
    n: rows.length, calls: calls.length, hits, hitRate: calls.length ? round(hits / calls.length * 100, 1) : null,
    bullish: group('bullish'), neutral: group('neutral'), bearish: group('bearish'),
    ic: rows.length >= MIN_IC ? spearman(rows.map((r) => r.score), rows.map((r) => r.excess)) : null,
  };
}

// 위원별: 판단대로 했을 때의 초과수익(약세는 부호를 뒤집는다)
function agentStats(items, month) {
  const by = new Map();
  for (const it of items) {
    const h = it.horizons[month];
    for (const o of it.opinions) {
      if (!by.has(o.id)) by.set(o.id, { id: o.id, label: o.label, edges: [], hits: 0 });
      if (h.status !== 'done' || o.abstained || o.signal === 'neutral') continue;
      const a = by.get(o.id);
      a.edges.push(o.signal === 'bullish' ? h.excess : -h.excess);
      if (isHit(o.signal, h.excess)) a.hits++;
    }
  }
  return [...by.values()].map(({ id, label, edges, hits }) => ({
    id, label, calls: edges.length, hits, hitRate: edges.length ? round(hits / edges.length * 100, 1) : null, meanEdge: mean(edges),
  }));
}

// 같은 날 같은 종목을 다시 판단한 기록은 표본이 부풀지 않게 가장 최근 것만 센다(출처별)
export function markDuplicates(items) {
  const seen = new Set();
  for (const it of [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const key = `${it.source}:${it.symbol}:${it.date}`;
    it.duplicate = seen.has(key);
    seen.add(key);
  }
  return items;
}

export function summarize(items) {
  const counted = items.filter((it) => !it.duplicate);
  return Object.fromEntries(HORIZONS.map((m) => {
    const rows = (list) => list.filter((it) => it.horizons[m].status === 'done').map((it) => ({ signal: it.stance, score: it.score, excess: it.horizons[m].excess }));
    const pending = counted.filter((it) => it.horizons[m].status === 'pending');
    return [m, {
      all: statsOf(rows(counted)),
      consult: statsOf(rows(counted.filter((it) => it.source === 'consult'))),
      recommend: statsOf(rows(counted.filter((it) => it.source === 'recommend'))),
      agents: agentStats(counted, m),
      pending: pending.length,
      nextDue: pending.map((it) => it.horizons[m].due).sort()[0] || null,
      nodata: counted.filter((it) => it.horizons[m].status === 'nodata').length,
    }];
  }));
}

const marketOf = (symbol, nation) => (nation === 'KOR' || /^\d{6}$/.test(symbol) ? 'KR' : 'US');
// 야후 티커: 한국은 .KS/.KQ, 미국 클래스 주식은 '.' 대신 '-'
const yahooSymbol = (symbol, market, board) => (market === 'KR' ? `${symbol}.${/KOSDAQ/i.test(board || '') ? 'KQ' : 'KS'}` : symbol.replace(/\./g, '-'));

// 저장된 상담·추천 기록 → 채점 대상
export function toTargets(consults, recommends) {
  const target = (source, id, symbol, name, nation, board, createdAt, consensus, opinions) => {
    const market = marketOf(symbol, nation);
    return {
      source, id, symbol, name, market, ysym: yahooSymbol(symbol, market, board), createdAt,
      date: localDate(createdAt, MARKETS[market].tz), stance: consensus.stance, score: consensus.score,
      opinions: (opinions || []).map(({ id: agent, label, signal, abstained }) => ({ id: agent, label, signal, abstained })),
    };
  };
  return [
    ...consults.filter((c) => c.consensus && c.symbol)
      .map((c) => target('consult', c.id, c.symbol, c.title, c.input?.nation, `${c.input?.market || ''} ${c.target || ''}`, c.createdAt, c.consensus, c.opinions)),
    // 코스피200 후보는 모두 KOSPI
    ...recommends.filter((r) => r.status === 'done').flatMap((r) => r.candidates.filter((x) => x.consensus)
      .map((x) => target('recommend', r.id, x.symbol, x.name, 'KOR', 'KOSPI', r.createdAt, x.consensus, x.opinions))),
  ];
}

export function createPerformanceService({ getJSON, listConsults, listRecommends, now = () => Date.now() }) {
  const prices = new Map(); // 야후 티커 → {at, day, pending}

  // 같은 종목은 한동안 다시 받지 않는다. 실패는 기억하지 않는다. 날짜가 바뀌면 새로 받는다.
  function barsOf(ysym, tz) {
    const day = localDate(now(), tz);
    const hit = prices.get(ysym);
    if (hit && hit.day === day && now() - hit.at < PRICE_TTL) return hit.pending;
    const pending = getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym)}?range=5y&interval=1d`)
      .then((j) => {
        const bars = parseBars(j, tz);
        if (!bars.length) prices.delete(ysym);
        return bars;
      });
    prices.set(ysym, { at: now(), day, pending });
    return pending;
  }

  return {
    async report() {
      const targets = toTargets(await listConsults(), await listRecommends());
      const wanted = new Map();
      for (const t of targets) {
        const { tz, bench } = MARKETS[t.market];
        wanted.set(t.ysym, tz);
        wanted.set(bench, tz);
      }
      const bars = new Map();
      const queue = [...wanted];
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) bars.set(next[0], await barsOf(...next));
      }));
      const items = markDuplicates(targets.map((t) => {
        const { tz, bench, benchName } = MARKETS[t.market];
        return { ...t, benchName, ...evaluate(t.date, bars.get(t.ysym), bars.get(bench), localDate(now(), tz)) };
      }));
      return { code: 200, body: { ok: true, data: { horizons: HORIZONS, minSample: MIN_SAMPLE, minIc: MIN_IC, summary: summarize(items), items } } };
    },
  };
}
