// 실행: node --test web/tests/*.test.mjs  (claude·외부 요청 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, closeOn, evaluate, isHit, spearman, markDuplicates, summarize, toTargets, createPerformanceService } from '../services/performance.mjs';

const bar = (date, close) => ({ date, close });
const stock = [bar('2026-01-02', 100), bar('2026-01-30', 105), bar('2026-02-02', 110), bar('2026-02-27', 120)];
const bench = [bar('2026-01-02', 200), bar('2026-01-30', 205), bar('2026-02-02', 210), bar('2026-02-27', 220)];

test('개월 더하기는 없는 날짜를 말일로 맞춘다', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-11-30', 3), '2027-02-28');
  assert.equal(addMonths('2026-12-15', 12), '2027-12-15');
});

test('휴장일은 직전 거래일 종가, 너무 오래된 종가는 쓰지 않는다', () => {
  assert.equal(closeOn(stock, '2026-02-01').date, '2026-01-30');
  assert.equal(closeOn(stock, '2026-01-01'), null);
  assert.equal(closeOn(stock, '2026-06-01'), null);
});

test('초과수익은 같은 날짜의 지수 수익률을 뺀 값이다', () => {
  // 1/3(토) 판단 → 기준 1/2, 1개월 뒤 2/3 → 2/2 종가
  const r = evaluate('2026-01-03', stock, bench, '2026-03-01');
  assert.deepEqual(r.base, { date: '2026-01-02', close: 100 });
  assert.deepEqual(r.horizons[1], { status: 'done', due: '2026-02-03', date: '2026-02-02', close: 110, ret: 10, benchRet: 5, excess: 5 });
  assert.equal(r.horizons[3].status, 'pending');
});

test('기간이 안 지났으면 대기, 오늘 일봉은 장중일 수 있어 쓰지 않는다', () => {
  const sameDay = evaluate('2026-02-02', stock, bench, '2026-02-02');
  assert.equal(sameDay.base, null);
  assert.equal(sameDay.horizons[1].status, 'pending');
  assert.equal(evaluate('2026-01-02', stock, bench, '2026-02-02').horizons[1].status, 'pending'); // 만기일 당일
});

test('시세가 없으면 데이터 없음', () => {
  assert.equal(evaluate('2026-01-02', [], bench, '2026-03-01').horizons[1].status, 'nodata');
  assert.equal(evaluate('2026-01-02', stock, [], '2026-03-01').horizons[1].status, 'nodata');
});

test('적중 판정과 순위 상관', () => {
  assert.equal(isHit('bullish', 1), true);
  assert.equal(isHit('bearish', 1), false);
  assert.equal(isHit('neutral', 1), null);
  assert.equal(spearman([1, 2, 3], [10, 20, 30]), 1);
  assert.equal(spearman([1, 2, 3], [30, 20, 10]), -1);
  assert.equal(spearman([1, 1, 1], [1, 2, 3]), null);
});

const item = (over) => ({
  source: 'consult', symbol: 'A', date: '2026-01-02', createdAt: '2026-01-02T00:00:00Z', stance: 'bullish', score: 0.5, opinions: [],
  horizons: Object.fromEntries([1, 3, 6, 12].map((m) => [m, m === 1 ? { status: 'done', due: '2026-02-02', excess: 4 } : { status: 'pending', due: addMonths('2026-01-02', m) }])),
  ...over,
});

test('요약: 중립은 적중률에서 빼고, 기권한 위원은 세지 않고, 같은 날 같은 종목은 최근 것만 센다', () => {
  const opinions = [
    { id: 'a', label: '가', signal: 'bearish' },
    { id: 'b', label: '나', abstained: true },
  ];
  const items = markDuplicates([
    item({ opinions }),
    item({ createdAt: '2026-01-01T23:00:00Z', stance: 'bearish' }),
    item({ symbol: 'B', stance: 'neutral', opinions }),
    item({ source: 'recommend' }),
  ]);
  assert.deepEqual(items.map((x) => x.duplicate), [false, true, false, false]);
  const s = summarize(items)[1];
  assert.equal(s.all.n, 3);
  assert.equal(s.all.calls, 2);
  assert.equal(s.all.hitRate, 100);
  assert.equal(s.all.neutral.n, 1);
  assert.equal(s.all.ic, null); // 표본 20건 미만
  assert.equal(s.consult.n, 2);
  assert.deepEqual(s.agents.map((a) => [a.id, a.calls, a.meanEdge]), [['a', 2, -4], ['b', 0, null]]);
  assert.equal(summarize(items)[3].pending, 3);
  assert.equal(summarize(items)[3].nextDue, '2026-04-02');
});

const consensus = { stance: 'bullish', score: 0.4 };

test('채점 대상: 거래소 현지 날짜와 야후 티커, 합의가 없거나 미완료인 추천은 뺀다', () => {
  const targets = toTargets([
    { id: '1', symbol: 'BRK.B', title: '버크셔', input: { nation: 'USA' }, createdAt: '2026-11-30T02:00:00Z', consensus },
    { id: '2', symbol: '035720', title: '코스닥주', input: { nation: 'KOR', market: 'KOSDAQ' }, createdAt: '2026-11-30T16:00:00Z', consensus },
    { id: '3', symbol: 'X', input: {}, createdAt: '2026-11-30T02:00:00Z', consensus: null },
  ], [
    { id: 'r', status: 'done', createdAt: '2026-11-30T09:00:00Z', candidates: [{ symbol: '005930', name: '삼성전자', consensus }, { symbol: '000660', consensus: null }] },
    { id: 'e', status: 'error', createdAt: '2026-11-30T09:00:00Z', candidates: [{ symbol: '005930', consensus }] },
  ]);
  assert.deepEqual(targets.map((t) => [t.ysym, t.date]), [['BRK-B', '2026-11-29'], ['035720.KQ', '2026-12-01'], ['005930.KS', '2026-11-30']]);
});

test('서비스: 같은 시세는 한 번만 받고, 실패한 시세는 다시 받는다', async () => {
  const calls = [];
  let down = true;
  const getJSON = async (url) => {
    calls.push(url);
    if (down) return null;
    const stamps = ['2026-01-02', '2026-02-02'].map((d) => Date.parse(`${d}T06:00:00Z`) / 1000);
    return { chart: { result: [{ timestamp: stamps, indicators: { quote: [{ close: url.includes('KS11') ? [200, 210] : [100, 120] }] } }] } };
  };
  const record = { id: '1', symbol: '005930', title: '삼성전자', input: { nation: 'KOR' }, createdAt: '2026-01-02T01:00:00Z', consensus, opinions: [] };
  const service = createPerformanceService({ getJSON, listConsults: async () => [record], listRecommends: async () => [], now: () => Date.parse('2026-03-01T00:00:00Z') });
  assert.equal((await service.report()).body.data.items[0].horizons[1].status, 'nodata');
  down = false;
  assert.equal((await service.report()).body.data.items[0].horizons[1].excess, 15);
  await service.report();
  assert.equal(calls.length, 4); // 실패 2번 + 성공 2번
});
