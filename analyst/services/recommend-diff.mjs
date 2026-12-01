// 직전 달 추천과 이번 추천의 비교. 상태(유지·신규·전환)는 모두 코드가 판정하고, claude 는 이유 설명만 쓴다.

// 'YYYY-MM' (한국 시간)
export const monthOf = (date) => new Date(date).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 7);
// 기록이 속한 달. 정기 발행은 밀려서 다음 달 초에 만들어져도 원래 달로 센다.
export const periodOf = (c) => c.monthly || monthOf(c.createdAt);

// 비교 기준: 이번보다 앞선 달 중 가장 최근 달의 완료 기록. 그 달에 정기 발행이 있으면 그것, 없으면 마지막 수동 실행.
export function pickBaseline(records, month) {
  return records.filter((c) => c.status === 'done' && periodOf(c) < month)
    .sort((a, b) => periodOf(b).localeCompare(periodOf(a)) || Boolean(b.monthly) - Boolean(a.monthly) || b.createdAt.localeCompare(a.createdAt))[0] || null;
}

export const STATUS = {
  kept: '추천 유지', new: '신규 추천', bearish: '약세 전환', neutral: '중립 전환', outranked: '강세 유지·순위 밖', unknown: '판단 불가',
};

const LEVEL = { bearish: -1, neutral: 0, bullish: 1 };
// 위원 한 명의 변화: same | reversed(강세↔약세) | up | down | null(한쪽 의견 없음)
export function agentChange(before, after) {
  if (!before || !after || before.abstained || after.abstained) return null;
  const d = LEVEL[after.signal] - LEVEL[before.signal];
  return d === 0 ? 'same' : Math.abs(d) === 2 ? 'reversed' : d > 0 ? 'up' : 'down';
}

const view = (x) => x && { recommended: x.recommended, rank: x.rank, consensus: x.consensus };
const opinionOf = (o) => (o ? { signal: o.signal, confidence: o.confidence, reasoning: o.reasoning, abstained: o.abstained } : null);

// 지난 추천에서 빠진 이유
function droppedStatus(now) {
  const k = now?.consensus;
  if (!k || k.bullish + k.neutral + k.bearish < 3) return 'unknown';
  return k.stance === 'bullish' ? 'outranked' : k.stance;
}

function item(status, before, after) {
  const x = after || before;
  const prices = [before?.metrics?.price, after?.metrics?.price];
  return {
    symbol: x.symbol,
    name: x.name,
    status,
    before: view(before) || null, // null = 지난번에는 후보도 아니었음
    after: view(after) || null,   // null = 이번에는 판단하지 못함
    priceChange: prices[0] && prices[1] ? +((prices[1] / prices[0] - 1) * 100).toFixed(1) : null,
    agents: x.opinions.map(({ id, label }) => {
      const a = before?.opinions.find((o) => o.id === id), b = after?.opinions.find((o) => o.id === id);
      return { id, label, before: opinionOf(a), after: opinionOf(b), change: agentChange(a, b) };
    }),
  };
}

// 이번 추천 종목(유지·신규) 다음에 지난 추천에서 빠진 종목 순서
export function compare(baseline, candidates) {
  const before = new Map(baseline.candidates.map((x) => [x.symbol, x]));
  const after = new Map(candidates.map((x) => [x.symbol, x]));
  const current = candidates.filter((x) => x.recommended)
    .map((x) => item(before.get(x.symbol)?.recommended ? 'kept' : 'new', before.get(x.symbol), x));
  const dropped = baseline.candidates.filter((x) => x.recommended && !after.get(x.symbol)?.recommended)
    .map((x) => item(droppedStatus(after.get(x.symbol)), x, after.get(x.symbol)));
  return {
    baseline: { id: baseline.id, period: periodOf(baseline), monthly: Boolean(baseline.monthly), createdAt: baseline.createdAt },
    items: [...current, ...dropped],
  };
}
