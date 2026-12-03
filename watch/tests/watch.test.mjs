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
const cond = (o) => ({ id: o.id || 'c', enabled: true, member: '위원', text: '조건', side: 'reduce', metric: 'operatingMargin', op: '<=', value: 24, ...o });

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

test('AI 초안은 꺼진 상태, 출처 없는 AI 판정은 확인 불가', () => {
  assert.equal(parseConditions(JSON.stringify({ conditions: [cond({ enabled: true })] }))[0].enabled, false);
  assert.equal(parseCheck('{"met":true,"evidence":"x","sources":[]}').met, null);
});

test('신호: 축소 하나면 축소, 추가는 전부 충족, 겹치면 충돌', () => {
  const yes = { result: { met: true } }, no = { result: { met: false } };
  assert.equal(signalOf([cond({ ...yes })]).side, 'reduce');
  assert.equal(signalOf([cond({ side: 'add', ...yes }), cond({ side: 'add', id: 'd', ...no })]).side, null);
  assert.equal(signalOf([cond({ side: 'add', ...yes }), cond({ id: 'd', ...yes })]).side, 'conflict');
  assert.equal(signalOf([cond({ enabled: false, ...yes })]).side, null);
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
    metrics: async () => data, notify: async (n) => notes.push(n),
  });
  await service.init();
  await service.update('071970', { weights: { reduce: 5, base: 10, add: 15 }, conditions: [cond({})] });
  await service.run();
  await service.run();
  assert.equal(notes.length, 2); // 조건 충족 1 + 승인 대기 1
  assert.equal(service.detail('071970').alerts.length, 2);
  assert.equal(service.detail('000000').alerts.length, 0);
  assert.equal(service.state().proposals.filter((p) => p.status === 'pending').length, 1);
});
