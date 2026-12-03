// claude·토스·외부 요청 없이 도는 시험.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const dir = await mkdtemp(path.join(os.tmpdir(), 'watch-'));
process.env.WATCH_DATA_DIR = dir;
const { naverQuarters, withGrowth, rpoSeries } = await import('../metrics.mjs');
const { cleanCondition, evaluate, signalOf, plan, validWeights } = await import('../conditions.mjs');
const { parseCheck, parseConditions } = await import('../ai.mjs');
const { buildLines, isStated, keywords, unknownOf } = await import('../lines.mjs');
const { normalizeHolding } = await import('../toss.mjs');
const { createApprover, newProposal } = await import('../orders.mjs');
const { createService } = await import('../service.mjs');
const { DEFAULT_SETTINGS } = await import('../config.mjs');

const table = {
  trTitleList: ['2025.09.', '2025.12.', '2026.03.', '2026.06.', '2026.09.', '2026.12.'].map((t, i) => ({ title: t, key: String(i), isConsensus: i === 5 ? 'Y' : 'N' })),
  rowList: [['매출액', [100, 110, 120, 130, 150, 160]], ['영업이익', [20, 22, 30, 31, 33, 40]], ['영업이익률', [20, 20, 25, 23.8, 22, 25]]]
    .map(([title, v]) => ({ title, columns: Object.fromEntries(v.map((x, i) => [i, { value: x.toLocaleString('en-US') }])) })),
};
const data = { quarters: withGrowth(naverQuarters({ financeInfo: table })), backlog: null };
const cond = (o) => ({ id: o.id || 'c', enabled: true, order: true, member: '위원', text: '조건', side: 'reduce', metric: 'operatingMargin', op: '<=', value: 24, ...o });

test('분기 값과 증감률', () => {
  const q = data.quarters.at(-2);
  assert.equal(q.period, '2026.09');
  assert.equal(q.revenueYoY, 50);
  assert.equal(q.revenueQoQ, 15.38);
});

test('RPO 는 정정 공시의 값을 쓴다', () => {
  const s = rpoSeries({ units: { USD: [{ end: '2026-03-31', val: 2e6, filed: '2026-05-01' }, { end: '2026-03-31', val: 3e6, filed: '2026-06-01' }] } });
  assert.deepEqual(s, [{ period: '2026.03', value: 3 }]);
});

test('숫자 조건은 확정 실적만 보고, 지정 분기는 발표 전이면 판정하지 않는다', () => {
  assert.equal(evaluate(cond({}), data).met, true);
  assert.equal(evaluate(cond({ metric: 'revenue', op: '>=', value: 160, period: '2026.12' }), data).met, null);
});

test('조건 검증: 빈 값은 0 이 되지 않는다', () => {
  assert.equal(cleanCondition(cond({ value: '' })), null);
  assert.equal(cleanCondition(cond({ metric: 'stockPrice' })), null);
  assert.equal(validWeights({ reduce: '', base: 10, add: 15 }), null);
  assert.equal(validWeights({ reduce: 15, base: 10, add: 20 }), null);
});

test('자동 추출은 추적만 켜고, 출처 없는 AI 판정은 확인 불가', () => {
  const [c] = parseConditions(JSON.stringify({ conditions: [cond({ enabled: false })] }));
  assert.deepEqual([c.enabled, c.order], [true, undefined]);
  assert.equal(signalOf(buildLines([{ ...c, result: { met: true } }], data)).side, null);
  assert.equal(parseCheck('{"results":[{"id":"a","met":true,"evidence":"x","sources":[]}]}').get('a').met, null);
});

test('신호: 축소 하나면 축소, 추가는 전부 충족, 겹치면 충돌', () => {
  const line = (o) => ({ key: o.side, side: 'reduce', on: true, order: true, met: true, ...o });
  assert.equal(signalOf([line({})]).side, 'reduce');
  assert.equal(signalOf([line({ side: 'add' }), line({ side: 'add', key: 'd', met: false })]).side, null);
  assert.equal(signalOf([line({ side: 'add' }), line({})]).side, 'conflict');
  assert.equal(signalOf([line({ order: false })]).side, null);
  assert.equal(signalOf([line({ on: false })]).side, null);
});

test('같은 지표는 한 줄, 위원이 말한 값만 평균', () => {
  const list = [
    cond({ id: 'a', op: '<', value: 24, text: '영업이익률이 24% 아래로 밀리면' }),
    cond({ id: 'b', op: '<', value: 28.52, text: '3분기 수준의 마진이 꺾이면' }),
    cond({ id: 'c', op: '<', value: 20, text: '이익률 20% 미만' }),
  ];
  const [line, ...rest] = buildLines(list, data);
  assert.equal(rest.length, 0);
  assert.deepEqual([line.value, line.op, line.estimated, line.members.length], [22, '<', false, 3]);
  const [guess] = buildLines([list[1]], data);
  assert.deepEqual([guess.value, guess.estimated], [28.52, true]);
  assert.equal(isStated({ value: 3, text: '3분기 수준' }), false);
  assert.equal(isStated({ value: 1783, text: '매출 1,783억 이상' }), true);
});

test('서술 조건은 주제별 과반(동수는 미충족), 못 찾은 것은 따로', () => {
  const c = (id, result, text = '수주가 주는지 확인') => cond({ id, metric: 'custom', text, result });
  const found = { met: true, pending: false }, not = { met: false, pending: false };
  const list = [c('a', found), c('b', not), c('c', { met: null, pending: false }, '수주 단가 확인'), c('d', { met: null, pending: true }, '현금흐름 확인')];
  const lines = buildLines(list, data);
  assert.deepEqual(lines.map((l) => [l.topic, l.met]), [['order', false], ['cashflow', null]]);
  assert.deepEqual(unknownOf(list, '시험').map((x) => x.id), ['c']);
  assert.deepEqual(keywords(list[2], '시험'), ['시험 수주 단가', '시험 수주']);
});

test('비중 계산: 내림, 반대 방향 주문 없음', () => {
  const base = { weights: { reduce: 5, base: 10, add: 15 }, priceKrw: 10_000, totalKrw: 1_000_000 };
  assert.deepEqual(plan({ ...base, side: 'reduce', quantity: 10 }), { side: 'sell', qty: 5, currentPct: 10, targetPct: 5 });
  assert.equal(plan({ ...base, side: 'add', quantity: 10 }).qty, 5);
  assert.equal(plan({ ...base, side: 'reduce', quantity: 2 }), null);
  assert.equal(plan({ ...base, side: 'add', quantity: 20 }), null);
});

test('한국 종목코드의 A 접두어를 뗀다', () => {
  assert.equal(normalizeHolding({ symbol: 'A071970', market_type: 'KR_STOCK' }).symbol, '071970');
  assert.equal(normalizeHolding({ symbol: 'AAPL', market_type: 'US_STOCK' }).symbol, 'AAPL');
});

const holding = { symbol: '071970', name: '시험', market: 'kr', quantity: 10, priceKrw: 10_000, priceUsd: null, valueKrw: 100_000 };
function setup({ settings = {}, allowLive = false, preview = { mutation_ready: true, confirm_token: 't' }, price = 10_000, place, swing = [] } = {}) {
  const calls = [];
  const proposals = [newProposal({ holding, plan: { side: 'sell', qty: 5, currentPct: 10, targetPct: 5 }, price: 10_000, signal: { hit: [] }, hours: 24 })];
  const toss = {
    holdings: async () => [holding], quote: async () => ({ last: price }), pending: async () => [],
    preview: async () => preview, place: place || (async (o) => { calls.push(o); return {}; }),
  };
  const approve = createApprover({ toss, loadSettings: async () => ({ ...DEFAULT_SETTINGS, ...settings }), save: async () => {}, proposals: () => proposals, swing: async () => swing, allowLive });
  return { approve, p: proposals[0], calls };
}

test('모의 모드는 주문을 보내지 않고, 같은 제안은 한 번만', async () => {
  const { approve, p, calls } = setup();
  assert.equal((await approve(p.id)).ok, true);
  assert.equal(p.status, 'simulated');
  assert.equal((await approve(p.id)).ok, false);
  assert.equal(calls.length, 0);
});

test('실주문은 환경변수와 tossctl 허용이 모두 필요하다', async () => {
  for (const o of [{ allowLive: false }, { allowLive: true, preview: { mutation_ready: false, confirm_token: 't' } }]) {
    const { approve, p, calls } = setup({ settings: { mode: 'live' }, ...o });
    assert.equal((await approve(p.id)).ok, false);
    assert.equal(calls.length, 0);
    assert.equal(p.status, 'pending');
  }
  const { approve, p, calls } = setup({ settings: { mode: 'live' }, allowLive: true });
  await approve(p.id);
  assert.equal(p.status, 'sent');
  assert.equal(calls.length, 1);
});

test('가격 급변·한도·스윙 보유·긴급 정지는 거절', async () => {
  for (const o of [{ price: 10_500 }, { settings: { maxOrderKrw: 1000 } }, { swing: ['071970'] }]) {
    const { approve, p } = setup(o);
    assert.equal((await approve(p.id)).ok, false);
  }
  await writeFile(path.join(dir, 'STOP'), '');
  const { approve, p } = setup();
  assert.match((await approve(p.id)).error, /긴급 정지/);
  await (await import('node:fs/promises')).unlink(path.join(dir, 'STOP'));
});

test('전송 실패는 결과 확인 필요로 남기고 다시 보내지 않는다', async () => {
  const { approve, p } = setup({ settings: { mode: 'live' }, allowLive: true, place: async () => { throw new Error('timeout'); } });
  await approve(p.id);
  assert.equal(p.status, 'unknown');
  assert.equal((await approve(p.id)).ok, false);
});

test('충족 알림과 제안은 한 번만 만든다', async () => {
  const notes = [];
  const service = createService({
    toss: { holdings: async () => [holding], summary: async () => ({ total_asset_amount: 1_000_000 }) },
    metrics: async () => data, notify: async (n) => notes.push(n), analyst: async () => ({ data: [] }),
  });
  await service.init();
  await service.update('071970', { weights: { reduce: 5, base: 10, add: 15 }, conditions: [cond({})] });
  await service.setOrder('071970', 'reduce|operatingMargin|now|down', true);
  await service.run();
  await service.run();
  assert.equal(notes.length, 3); // 조건 충족 1 + 월간 점검 1 + 승인 대기 1
  assert.equal(service.detail('071970').alerts.length, 3);
  assert.equal(service.detail('000000').alerts.length, 0);
  assert.equal(service.state().proposals.filter((p) => p.status === 'pending').length, 1);
});

test('웹 확인은 달마다 한 번, 한 종목의 조건을 묶어서', async () => {
  const calls = [];
  const service = createService({
    toss: { holdings: async () => [{ ...holding, symbol: '000001' }], summary: async () => ({ total_asset_amount: 1_000_000 }) },
    metrics: async () => data, notify: async () => {}, analyst: async () => ({ data: [] }),
    check: async (_, list) => { calls.push(list.length); return new Map(list.map((c) => [c.id, { met: null, pending: true, ai: true }])); },
  });
  await service.init();
  await service.update('000001', { conditions: [cond({ metric: 'custom', text: '가' }), cond({ metric: 'custom', text: '나' })] });
  await service.run(new Date('2026-12-03T10:00:00Z'));
  await service.run(new Date('2026-12-31T10:00:00Z'));
  await service.run(new Date('2027-01-01T10:00:00Z'));
  assert.deepEqual(calls, [2, 2]);
});

test('축소 조건은 기준값과 같으면 충족이 아니다', () => {
  const [c] = parseConditions(JSON.stringify({ conditions: [cond({ op: '<=', value: 22 })] }));
  assert.equal(c.op, '<');
  assert.equal(evaluate(c, data).met, false);
});

test('알림을 끄면 확인·주문이 멈추고, 새 종목만 바로 확인한다', async () => {
  const calls = [];
  let held = [];
  const service = createService({
    toss: { holdings: async () => held, summary: async () => ({ total_asset_amount: 1_000_000 }) },
    metrics: async () => data, notify: async () => {}, analyst: async () => ({ data: [] }),
    check: async (_, list) => { calls.push(list.length); return new Map(list.map((c) => [c.id, { met: null, pending: false, ai: true }])); },
  });
  await service.init();
  await service.update('000002', { conditions: [cond({ metric: 'custom', text: '현금흐름 확인' })] });
  held = [{ ...holding, symbol: '000002' }];
  await service.setAlert('000002', 'reduce|custom|cashflow', false);
  assert.deepEqual((await service.refresh()).checked, ['000002']);
  assert.equal(calls.length, 0);
  await assert.rejects(service.setOrder('000002', 'reduce|custom|cashflow', true));
  assert.deepEqual((await service.refresh()).checked, []);
  await service.setAlert('000002', 'reduce|custom|cashflow', true);
  await service.run(new Date('2026-12-03T10:00:00Z'));
  await service.run(new Date('2027-01-05T10:00:00Z')); // 못 찾은 조건은 다시 확인하지 않는다
  assert.deepEqual(calls, [1]);
  assert.equal(service.detail('000002').unknown.length, 1);
});
