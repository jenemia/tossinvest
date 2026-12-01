// 실행: node --test web/tests/*.test.mjs  (claude·외부 요청 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, readdir, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compare, pickBaseline, agentChange, monthOf } from '../services/recommend-diff.mjs';
import { dueMonth, shouldPublish } from '../services/recommend-schedule.mjs';
import { createRecommendService } from '../services/recommend.mjs';

const at = (iso) => new Date(`${iso}+09:00`);

test('말일 18시부터 그 달, 다음 달 7일까지는 밀린 발행', () => {
  assert.equal(dueMonth(at('2026-11-30T17:59:00')), null);
  assert.equal(dueMonth(at('2026-11-30T18:00:00')), '2026-11');
  assert.equal(dueMonth(at('2026-12-07T23:00:00')), '2026-11');
  assert.equal(dueMonth(at('2026-12-08T00:00:00')), null);
  assert.equal(dueMonth(at('2026-12-30T20:00:00')), null);
  assert.equal(dueMonth(at('2026-12-31T20:00:00')), '2026-12');
  assert.equal(dueMonth(at('2027-01-01T09:00:00')), '2026-12');
  assert.equal(dueMonth(at('2027-02-28T18:30:00')), '2027-02');
  assert.equal(dueMonth(at('2028-02-28T18:30:00')), null); // 윤년
});

test('성공한 달은 다시 만들지 않고, 실패는 1시간 간격으로 3번까지', () => {
  const now = at('2026-11-30T20:00:00');
  const state = { month: '2026-11', attempts: 1, lastAt: at('2026-11-30T19:30:00').toISOString(), done: false };
  assert.equal(shouldPublish(null, '2026-11', now), true);
  assert.equal(shouldPublish(state, '2026-12', now), true);
  assert.equal(shouldPublish(state, '2026-11', now), false);
  assert.equal(shouldPublish(state, '2026-11', at('2026-11-30T20:30:00')), true);
  assert.equal(shouldPublish({ ...state, attempts: 3 }, '2026-11', at('2026-12-01T09:00:00')), false);
  assert.equal(shouldPublish({ ...state, done: true }, '2026-11', at('2026-12-01T09:00:00')), false);
});

test('비교 기준은 앞선 달 중 가장 최근 달, 정기 발행 우선', () => {
  const rec = (id, createdAt, extra = {}) => ({ id, createdAt, status: 'done', ...extra });
  const list = [
    rec('oct', '2026-10-31T09:10:00.000Z', { monthly: '2026-10' }),
    rec('nov-monthly', '2026-11-30T09:00:00.000Z', { monthly: '2026-11' }),
    rec('nov-manual-later', '2026-11-30T10:00:00.000Z'),
    rec('nov-failed', '2026-11-30T11:00:00.000Z', { status: 'error' }),
    rec('dec-manual', '2026-12-10T01:00:00.000Z'),
  ];
  assert.equal(pickBaseline(list, '2026-12').id, 'nov-monthly');
  assert.equal(pickBaseline(list, '2026-11').id, 'oct');
  assert.equal(pickBaseline(list, '2026-10'), null);
  // 12월 초에 밀려 만든 11월분은 11월로 센다
  assert.equal(pickBaseline([rec('late', '2026-12-02T01:00:00.000Z', { monthly: '2026-11' })], '2026-12').id, 'late');
  assert.equal(monthOf('2026-11-30T15:30:00.000Z'), '2026-12'); // 한국 시간 기준
});

const op = (id, signal) => ({ id, label: id, signal, confidence: 60, reasoning: 'r' });
function stock(symbol, signals, { recommended = false, price = 100 } = {}) {
  const count = (k) => signals.filter((s) => s === k).length;
  const stance = count('bullish') >= 3 ? 'bullish' : count('bearish') >= 3 ? 'bearish' : 'neutral';
  return {
    symbol, name: symbol, recommended, rank: recommended ? 1 : null, metrics: { symbol, price },
    consensus: { stance, score: 0.1, bullish: count('bullish'), neutral: count('neutral'), bearish: count('bearish') },
    opinions: signals.map((s, i) => op(`a${i}`, s)),
  };
}
const B = ['bullish', 'bullish', 'bullish'], N = ['neutral', 'neutral', 'neutral'], S = ['bearish', 'bearish', 'bearish'];

test('유지·신규·전환·순위 밖·판단 불가를 구분한다', () => {
  const rec = { recommended: true };
  const baseline = { id: 'p', createdAt: '2026-11-30T09:00:00.000Z', monthly: '2026-11', candidates: [
    stock('keep', B, rec), stock('toBear', B, rec), stock('toNeutral', B, rec), stock('outranked', B, rec), stock('gone', B, rec), stock('wasCandidate', N),
  ] };
  const now = [stock('keep', B, { ...rec, price: 110 }), stock('toBear', S), stock('toNeutral', N), stock('outranked', B), stock('wasCandidate', B, rec), stock('fresh', B, rec)];
  const { items } = compare(baseline, now);
  const by = Object.fromEntries(items.map((x) => [x.symbol, x]));
  assert.deepEqual(Object.fromEntries(items.map((x) => [x.symbol, x.status])), {
    keep: 'kept', wasCandidate: 'new', fresh: 'new', toBear: 'bearish', toNeutral: 'neutral', outranked: 'outranked', gone: 'unknown',
  });
  assert.equal(by.keep.priceChange, 10);
  assert.equal(by.fresh.before, null);
  assert.equal(by.wasCandidate.before.recommended, false);
  assert.equal(by.gone.after, null);
  assert.equal(by.toBear.agents[0].change, 'reversed');
});

test('위원별 변화', () => {
  assert.equal(agentChange(op('a', 'neutral'), op('a', 'bullish')), 'up');
  assert.equal(agentChange(op('a', 'neutral'), op('a', 'bearish')), 'down');
  assert.equal(agentChange(op('a', 'bearish'), op('a', 'bullish')), 'reversed');
  assert.equal(agentChange(op('a', 'bullish'), op('a', 'bullish')), 'same');
  assert.equal(agentChange(undefined, op('a', 'bullish')), null);
  assert.equal(agentChange({ abstained: true }, op('a', 'bullish')), null);
});

// 외부 요청이 실패하는 서비스: 정기 발행의 시도 기록만 확인한다
async function brokenService() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rc-'));
  const personaDir = path.join(dir, 'personas');
  const service = createRecommendService({ dir, personaDir, getJSON: async () => null, financeTable: () => '', runClaude: async () => ({ ok: false, error: 'x' }) });
  await service.init();
  return { dir, service };
}

test('정기 발행: 기간 밖에는 만들지 않고, 실패하면 1시간 뒤 다시, 3번까지', async () => {
  const { dir, service } = await brokenService();
  assert.equal(await service.publishIfDue(at('2026-11-29T18:00:00')), null);
  for (const [i, time] of ['18:00', '19:00', '20:00'].entries()) {
    const job = await service.publishIfDue(at(`2026-11-30T${time}:00`));
    assert.equal((await job.done).status, 'error');
    assert.equal(JSON.parse(await readFile(path.join(dir, 'monthly.state'), 'utf8')).attempts, i + 1);
    assert.equal(await service.publishIfDue(at(`2026-11-30T${time}:30`)), null);
  }
  assert.equal(await service.publishIfDue(at('2026-11-30T22:00:00')), null);
});

test('정기 발행: 성공한 달은 기록을 지워도 다시 만들지 않는다', async () => {
  const { dir, service } = await brokenService();
  await writeFile(path.join(dir, 'monthly.state'), JSON.stringify({ month: '2026-11', attempts: 1, lastAt: '2026-11-30T09:00:00.000Z', done: true }));
  for (const f of (await readdir(dir)).filter((x) => x.endsWith('.json'))) await unlink(path.join(dir, f));
  assert.equal(await service.publishIfDue(at('2026-12-01T09:00:00')), null);
});
