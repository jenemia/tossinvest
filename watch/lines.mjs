// 위원별 조건을 '같은 지표 한 줄'로 묶는다(순수 함수). 알림·주문은 이 줄 단위로 판단한다.
import { METRICS } from './metrics.mjs';
import { evaluate, needsAI } from './conditions.mjs';

export const TOPICS = { order: '수주', cashflow: '현금흐름', balance: '재무구조', newbiz: '신사업', etc: '기타' };
const OP_LABEL = { '>=': '이상', '<=': '이하', '>': '초과', '<': '미만' };

export const topicOf = (c) => (c.topic in TOPICS ? c.topic
  : /수주/.test(c.text) ? 'order' : /현금/.test(c.text) ? 'cashflow' : /재무|부채|유동/.test(c.text) ? 'balance'
    : /신사업|신제품|증설|이중연료/.test(c.text) ? 'newbiz' : 'etc');

export const keyOf = (c) => (c.metric === 'custom'
  ? `${c.side}|custom|${topicOf(c)}`
  : `${c.side}|${c.metric}|${c.period || 'now'}|${c.op?.startsWith('>') ? 'up' : 'down'}`);

// 위원이 직접 말한 기준값인가. "마진이 꺾이면"처럼 AI 가 현재값을 채운 것은 평균에 넣지 않는다.
export function isStated(c) {
  if (c.member === '직접 입력' || c.value === 0) return true;
  return new RegExp(`(?<![\\d.])${String(c.value).replace('.', '\\.')}(?![\\d.]|\\s*(분기|년|월))`).test(String(c.text).replace(/(\d),(?=\d{3})/g, '$1'));
}

// 자료를 찾지 못한 조건. 발표 전(pending)과 아직 판정 전은 아니다.
export const isUnknown = (c) => Boolean(c.result) && c.result.met === null && c.result.pending === false;

export function keywords(c, name = '') {
  if (c.result?.searches?.length) return c.result.searches;
  const words = c.text.replace(/(인지|는지|지)?\s*확인$/, '').trim();
  const subject = c.metric === 'custom' ? TOPICS[topicOf(c)] : METRICS[c.metric];
  return [`${name} ${words}`.trim(), `${name} ${subject === '기타' ? '분기 실적' : subject}`.trim()];
}

const group = (conditions) => {
  const map = new Map();
  for (const c of conditions) map.set(keyOf(c), [...(map.get(keyOf(c)) || []), c]);
  return map;
};

// 숫자 줄의 기준: 위원이 말한 값의 평균. 아무도 말하지 않았으면 전체 평균이고 '추정 기준'이다.
function threshold(list) {
  const stated = list.filter(isStated);
  const base = stated.length ? stated : list;
  const up = base[0].op.startsWith('>');
  const op = base.every((c) => c.op === base[0].op) ? base[0].op
    : base[0].side === 'reduce' ? (up ? '>' : '<') : (up ? '>=' : '<=');
  return { op, value: +(base.reduce((s, c) => s + c.value, 0) / base.length).toFixed(2), estimated: !stated.length };
}

// 줄의 기준이 바뀌었는지 비교하는 값(바뀌면 '주문 반영'을 끈다)
export function signatures(conditions) {
  return new Map([...group(conditions.filter((c) => c.enabled))].map(([key, list]) => {
    if (list[0].metric === 'custom') return [key, list.map((c) => c.text).sort().join('/')];
    const t = threshold(list);
    return [key, `${t.op}${t.value}`];
  }));
}

export function buildLines(conditions, data, { off = {}, order = {} } = {}) {
  const lines = [];
  for (const [key, list] of group(conditions.filter((c) => c.enabled && !isUnknown(c)))) {
    const first = list[0];
    const ai = needsAI(first, data || { quarters: [], backlog: null });
    const line = { key, side: first.side, metric: first.metric, ai, on: !off[key], order: Boolean(order[key]) && !off[key] };
    if (first.metric === 'custom') Object.assign(line, { topic: topicOf(first), label: TOPICS[topicOf(first)] });
    else {
      const t = threshold(list);
      const period = first.period || null;
      Object.assign(line, t, { period, label: `${METRICS[first.metric]} ${t.value.toLocaleString('ko-KR')} ${OP_LABEL[t.op]}${period ? ` (${period})` : ''}` });
    }
    if (ai) {
      // 판정할 수 있는 의견의 과반. 동수는 미충족.
      const judged = list.filter((c) => typeof c.result?.met === 'boolean');
      const yes = judged.filter((c) => c.result.met).length;
      Object.assign(line, { met: judged.length ? yes * 2 > judged.length : null, yes, judged: judged.length });
    } else {
      const r = data ? evaluate({ ...first, op: line.op, value: line.value }, data) : { met: null };
      Object.assign(line, { met: r.met, actual: r.actual ?? null, actualPeriod: r.period || null, note: r.note || null });
    }
    line.members = list.map((c) => ({
      id: c.id, member: c.member, text: c.text, op: c.op ?? null, value: c.value ?? null,
      stated: c.metric === 'custom' ? true : isStated(c), met: c.result?.met ?? null, result: c.result || null,
    }));
    lines.push(line);
  }
  return lines.sort((a, b) => a.side.localeCompare(b.side) || Number(a.ai) - Number(b.ai));
}

export const unknownOf = (conditions, name) => conditions.filter((c) => c.enabled && isUnknown(c))
  .map((c) => ({ id: c.id, side: c.side, member: c.member, text: c.text, note: c.result.note || null, searches: keywords(c, name) }));
