// 조건 판정과 비중 계산(순수 함수).
import { METRICS, monthIndex } from './metrics.mjs';

const OPS = { '>=': (a, b) => a >= b, '<=': (a, b) => a <= b };
export const needsAI = (c, data) => c.metric === 'custom' || (c.metric === 'backlogQoQ' && !data.backlog);

// AI 응답·화면 입력 공통 검증. 틀린 항목은 null.
export function cleanCondition(c) {
  const side = c?.side, metric = c?.metric;
  if (!['add', 'reduce'].includes(side) || !(metric in METRICS)) return null;
  const text = String(c.text || '').trim().slice(0, 300);
  const out = { side, metric, text, member: String(c.member || '직접 입력').slice(0, 40), enabled: c.enabled === true };
  if (metric === 'custom') return text ? out : null;
  const value = c.value === '' || c.value == null ? NaN : Number(c.value);
  if (!(c.op in OPS) || !Number.isFinite(value)) return null;
  const period = /^\d{4}\.\d{2}$/.test(c.period || '') ? c.period : null;
  return { ...out, op: c.op, value, period };
}

// 숫자 조건 판정 → { met: true|false|null, actual, period, note }
// period 가 있으면 그 분기가 확정 실적으로 나온 뒤에만 판정한다. since 는 조건을 만들 때의 최신 확정 분기다.
export function evaluate(c, data) {
  if (c.metric === 'backlogQoQ') {
    const b = data.backlog;
    if (!b) return { met: null, note: '수주잔고 숫자 없음' };
    return { met: OPS[c.op](b.value, c.value), actual: b.value, period: b.period, note: `SEC 잔여 계약액(RPO) ${Math.round(b.amount ?? 0).toLocaleString('en-US')} 백만 USD` };
  }
  const actuals = data.quarters.filter((q) => !q.estimate && q.revenue != null);
  const q = c.period ? actuals.find((x) => Math.abs(monthIndex(x.period) - monthIndex(c.period)) <= 1) : actuals.at(-1);
  if (!q) return { met: null, note: c.period ? `${c.period} 실적 발표 전` : '확정 실적 없음' };
  const actual = q[c.metric];
  if (actual == null) return { met: null, period: q.period, note: '해당 지표 값 없음' };
  return { met: OPS[c.op](actual, c.value), actual, period: q.period };
}

// 축소 조건이 하나라도 충족 → 축소. 확인한 추가 조건이 전부 충족 → 추가. 둘 다면 충돌(주문 제안 없음).
export function signalOf(conditions) {
  const on = conditions.filter((c) => c.enabled);
  const reduce = on.filter((c) => c.side === 'reduce' && c.result?.met === true);
  const adds = on.filter((c) => c.side === 'add');
  const add = adds.length && adds.every((c) => c.result?.met === true) ? adds : [];
  const side = reduce.length && add.length ? 'conflict' : reduce.length ? 'reduce' : add.length ? 'add' : null;
  const hit = [...reduce, ...add];
  return { side, hit, key: side ? `${side}:${hit.map((c) => `${c.id}@${c.result.period || ''}`).sort().join(',')}` : '' };
}

export function validWeights(w) {
  const v = ['reduce', 'base', 'add'].map((k) => (w?.[k] === '' || w?.[k] == null ? NaN : Number(w[k])));
  if (!v.every((x) => Number.isFinite(x) && x >= 0 && x <= 100) || !(v[0] <= v[1] && v[1] <= v[2])) return null;
  return { reduce: v[0], base: v[1], add: v[2] };
}

// 목표 비중까지의 주문. 축소 신호로는 사지 않고, 추가 신호로는 팔지 않는다. 수량은 내림.
export function plan({ side, weights, quantity, priceKrw, totalKrw }) {
  if (!['reduce', 'add'].includes(side) || !weights || !(priceKrw > 0) || !(totalKrw > 0)) return null;
  const target = weights[side];
  const current = quantity * priceKrw / totalKrw * 100;
  const gap = (target - current) / 100 * totalKrw;
  if (side === 'reduce' ? gap >= 0 : gap <= 0) return null;
  const qty = side === 'reduce' && target === 0 ? Math.floor(quantity) : Math.min(Math.floor(Math.abs(gap) / priceKrw), side === 'reduce' ? Math.floor(quantity) : Infinity);
  if (qty < 1) return null;
  return { side: side === 'reduce' ? 'sell' : 'buy', qty, currentPct: +current.toFixed(1), targetPct: target };
}
