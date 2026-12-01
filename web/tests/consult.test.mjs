// 실행: node --test web/tests/*.test.mjs  (claude·외부 요청 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createConsultService } from '../consult.mjs';

// day 가 클수록 나중에 요청한 상담
const record = (day, symbol, extra = {}) => ({
  id: `${20260000000000 + day}-aaaaaa`, symbol, title: symbol || '검색어', input: { symbol }, status: 'done',
  createdAt: new Date(Date.UTC(2026, 0, day)).toISOString(), consensus: { stance: 'neutral' }, opinions: [], messages: [], ...extra,
});

async function serviceWith(records) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'consult-'));
  await Promise.all(records.map((c) => writeFile(path.join(dir, `${c.id}.json`), JSON.stringify(c))));
  const service = createConsultService({ dir });
  return {
    ...service,
    items: async () => (await service.list()).body.data,
    history: async (c) => (await service.get(c.id)).body.data.history,
  };
}

test('같은 종목은 한 항목이고, 최근 요청한 상담이 대표가 되어 맨 위에 온다', async () => {
  const old = record(1, 'AAPL'), other = record(2, '000660'), recent = record(3, 'AAPL', { consensus: { stance: 'bullish' } });
  const s = await serviceWith([old, other, recent]);
  const items = await s.items();
  assert.deepEqual(items.map((x) => x.id), [recent.id, other.id]);
  assert.deepEqual(items[0].ids, [recent.id, old.id]);
  assert.equal(items[0].stance, 'bullish');
  assert.deepEqual((await s.history(old)).map((h) => h.id), [recent.id, old.id]);
  assert.deepEqual((await s.history(other)).map((h) => h.id), [other.id]);
});

test('확인 전 상담은 입력한 종목코드로 묶고, 종목코드가 없으면 묶지 않는다', async () => {
  const s = await serviceWith([
    record(1, 'AAPL'),
    record(2, undefined, { input: { symbol: 'AAPL' }, status: 'error' }),
    record(3, undefined, { input: { query: '가' } }),
    record(4, undefined, { input: { query: '가' } }),
  ]);
  const items = await s.items();
  assert.deepEqual(items.map((x) => x.ids.length), [1, 1, 2]);
  assert.equal(items[2].status, 'error');
});

test('과거 상담이 답변 중이면 항목도 답변 중이다', async () => {
  const s = await serviceWith([record(1, 'AAPL', { status: 'running' }), record(2, 'AAPL')]);
  assert.equal((await s.items())[0].status, 'running');
});

test('대표 상담을 지우면 남은 상담이 대표가 된다', async () => {
  const old = record(1, 'AAPL'), other = record(2, '000660'), recent = record(3, 'AAPL');
  const s = await serviceWith([old, other, recent]);
  await s.remove(recent.id);
  assert.deepEqual((await s.items()).map((x) => x.id), [other.id, old.id]);
  assert.deepEqual((await s.history(old)).map((h) => h.id), [old.id]);
});

test('100종목 제한은 묶은 뒤에 적용해 과거 날짜가 빠지지 않는다', async () => {
  const many = Array.from({ length: 101 }, (_, i) => record(i + 2, `S${i}`));
  const s = await serviceWith([record(1, 'S100'), ...many]);
  const items = await s.items();
  assert.equal(items.length, 100);
  assert.equal(items[0].ids.length, 2);
});
