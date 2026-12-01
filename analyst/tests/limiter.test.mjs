import test from 'node:test';
import assert from 'node:assert/strict';
import { createLimiter } from '../core/limiter.mjs';

const tick = () => new Promise((r) => setImmediate(r));

test('동시 실행 수를 넘기지 않고 먼저 온 순서대로 실행한다', async () => {
  const lim = createLimiter(2);
  const started = [], gates = [];
  const job = (n) => lim.run(() => new Promise((resolve) => { started.push(n); gates.push(resolve); }));
  const all = [1, 2, 3, 4].map(job);
  await tick();
  assert.deepEqual(started, [1, 2]);
  assert.deepEqual(lim.stats(), { active: 2, queued: 2, max: 2 });
  gates[0]();
  await tick();
  assert.deepEqual(started, [1, 2, 3]);
  gates[1](); gates[2]();
  await tick();
  assert.deepEqual(started, [1, 2, 3, 4]);
  gates[3]();
  await Promise.all(all);
  assert.deepEqual(lim.stats(), { active: 0, queued: 0, max: 2 });
});

test('작업이 실패해도 자리를 돌려준다', async () => {
  const lim = createLimiter(1);
  await assert.rejects(lim.run(async () => { throw new Error('x'); }));
  assert.equal(await lim.run(async () => 'ok'), 'ok');
  assert.equal(lim.stats().active, 0);
});
