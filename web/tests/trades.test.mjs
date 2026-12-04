import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { matchLots } from '../lots.mjs';
import { createTradeStore, toTrade } from '../trades.mjs';

let n = 0;
const t = (side, qty, price) => ({ id: String(++n), side, qty, price, date: `2026-01-${n}`, at: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString() });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('매도는 가장 싼 매수분부터 짝짓고 평균법 수익률도 남긴다', () => {
  const r = matchLots([t('buy', 10, 10000), t('buy', 10, 8000), t('buy', 10, 6000), t('sell', 10, 7500)]);
  const sell = r.rows.at(-1);
  near(sell.lotRate, 25);
  near(sell.averageRate, -6.25);
  near(r.averagePrice, 8000);
  near(r.lotAveragePrice, 9000);
  assert.equal(r.lowestPrice, 8000);
  assert.equal(r.quantity, 20);
  near(r.realized, 15000);
});

test('여러 매수분에 걸친 매도는 수량 가중하고, 일부 남은 수량을 유지한다', () => {
  const r = matchLots([t('buy', 4, 200), t('buy', 2, 100), t('sell', 3, 150)]);
  assert.deepEqual(r.rows.at(-1).matches.map((m) => [m.price, m.qty]), [[100, 2], [200, 1]]);
  near(r.rows.at(-1).lotRate, (150 / (400 / 3) - 1) * 100);
  assert.equal(r.lots[0].left, 3);
});

test('전량 매도 뒤 재매수는 평단가를 새로 시작하고, 매도 뒤에 산 것은 짝짓지 않는다', () => {
  const r = matchLots([t('buy', 1, 100), t('sell', 1, 120), t('buy', 1, 50)]);
  near(r.rows[1].lotRate, 20);
  assert.equal(r.averagePrice, 50);
});

test('매수 기록이 모자라면 남는 수량을 표시한다', () => {
  const r = matchLots([t('buy', 1, 100), t('sell', 3, 110)]);
  assert.equal(r.rows[1].unmatched, 2);
  const none = matchLots([t('sell', 1, 110)]).rows[0];
  assert.deepEqual([none.lotRate, none.averageRate, none.profit], [null, null, null]);
});

const order = (id, extra) => ({ id, symbol: 'A000001', name: '시험', market: 'kr', side: 'buy', filled_quantity: 2, average_execution_price: 100, order_date: '2026-01-01', submitted_at: '2026-01-01T09:00:00+09:00', ...extra });

test('미체결은 버리고 미국 주식은 달러 가격을 쓴다', () => {
  assert.equal(toTrade(order('a', { filled_quantity: undefined })), null);
  const us = toTrade(order('b', { symbol: 'AAPL', market: 'us', average_execution_price: 300000, raw: { averageExecutionPrice: { usd: 210.5 } } }));
  assert.deepEqual([us.price, us.currency], [210.5, 'USD']);
});

test('동기화를 반복해도 중복이 없고, 실패해도 저장한 기록은 남는다', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toss-trades-'));
  let reply = { ok: true, data: [order('a'), order('b', { side: 'sell', filled_quantity: 1 })] };
  const store = createTradeStore({ dir, run: async () => reply });
  await store.sync();
  await store.sync();
  assert.equal(JSON.parse(await readFile(path.join(dir, 'trades.json'), 'utf8')).length, 2);
  reply = { ok: false, error: 'no active session' };
  assert.equal((await store.sync()).ok, false);
  const d = await store.detail('000001', [{ symbol: 'A000001', quantity: 1, current_price: 130 }]);
  assert.deepEqual([d.quantity, d.heldQuantity, d.currentPrice], [1, 1, 130]);
  assert.equal((await store.detail('000001', null)).heldQuantity, null);
});

test('100건이 넘으면 다음 페이지까지 읽는다', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toss-trades-'));
  const pages = [Array.from({ length: 100 }, (_, i) => order(`p1-${i}`)), [order('p2')]];
  let calls = 0;
  const store = createTradeStore({ dir, run: async (args) => (calls++, { ok: true, data: pages[Number(args.at(-1)) - 1] }) });
  await store.sync();
  assert.equal(calls, 2);
  await store.sync();
  assert.equal(calls, 3); // 바뀐 것이 없으면 첫 페이지에서 멈춘다
});
