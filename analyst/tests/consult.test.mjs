// 실행: node --test web/tests/*.test.mjs  (claude·외부 요청 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createConsultService, AGENTS, parseRoute } from '../services/consult.mjs';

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

// 추가 질문: claude 대신 호출을 기록하는 가짜를 쓴다
async function askable(failFor, routeReply = '') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'consult-'));
  const personaDir = await mkdtemp(path.join(os.tmpdir(), 'persona-'));
  for (const [id] of AGENTS.filter(([id]) => id !== 'sacerdote')) {
    await writeFile(path.join(personaDir, `${id}.py`), `def get_system_prompt(self) -> str:\n        return """persona:${id}"""`);
  }
  const c = record(1, 'AAPL', {
    target: '애플 (AAPL)', context: '자료', dataAt: '2026-01-01', consensus: { stance: 'neutral', score: 0 },
    opinions: [
      { id: 'buffett', label: '워런 버핏', signal: 'neutral', confidence: 50, reasoning: '버핏 의견' },
      { id: 'graham', label: '벤저민 그레이엄', abstained: true, reasoning: '실패' },
      { id: 'lynch', label: '피터 린치', signal: 'bullish', confidence: 70, reasoning: '린치 의견' },
    ],
    messages: [{ role: 'user', text: '첫 질문' }, { role: 'assistant', text: '첫 답' }],
  });
  await writeFile(path.join(dir, `${c.id}.json`), JSON.stringify(c));
  const calls = [];
  const service = createConsultService({ dir, personaDir, runClaude: async (prompt, options) => {
    calls.push({ prompt, ...options });
    const id = options.system?.match(/persona:(\w+)/)?.[1] || 'chair';
    if (/위원만 고른다/.test(prompt)) return failFor === 'route' ? { ok: false, error: '시간 초과' } : { ok: true, text: routeReply };
    return id === failFor ? { ok: false, error: '시간 초과' } : { ok: true, text: `${id} 답` };
  } });
  const settled = async () => {
    for (let i = 0; i < 200; i++) {
      const { data } = (await service.get(c.id)).body;
      if (data.status !== 'running') return data;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('답변이 끝나지 않았습니다');
  };
  return { id: c.id, service, calls, settled };
}

test('대상을 안 고르면 의장만 답한다', async () => {
  const s = await askable();
  assert.equal((await s.service.ask(s.id, '더 살까요?')).code, 200);
  const data = await s.settled();
  assert.deepEqual(data.messages.slice(2).map((m) => [m.speaker, m.text]), [[undefined, '더 살까요?'], [undefined, 'chair 답']]);
  assert.equal(s.calls.length, 1);
});

test('고른 위원만 자기 페르소나와 말투로, 도구 없이 답한다', async () => {
  const s = await askable();
  await s.service.ask(s.id, '더 살까요?', ['lynch', 'buffett', 'lynch']);
  const data = await s.settled();
  assert.deepEqual(data.messages[2].to, ['buffett', 'lynch']);
  assert.deepEqual(data.messages.slice(3).map((m) => m.speaker), ['buffett', 'lynch']);
  assert.equal(s.calls.length, 2);
  for (const call of s.calls) {
    assert.deepEqual(call.tools, []);
    assert.match(call.system, /Korean speaking style/);
  }
  assert.match(s.calls[1].prompt, /린치 의견/);
  assert.doesNotMatch(s.calls[1].prompt, /버핏 의견|buffett 답/);
});

test('의장을 함께 고르면 위원 답변을 본 뒤 마지막에 답하고, 실패한 답은 넘기지 않는다', async () => {
  const s = await askable('lynch');
  await s.service.ask(s.id, '더 살까요?', ['chair', 'buffett', 'lynch']);
  const data = await s.settled();
  assert.deepEqual(data.messages.slice(3).map((m) => [m.speaker, Boolean(m.error)]), [['buffett', false], ['lynch', true], [undefined, false]]);
  assert.match(s.calls.at(-1).prompt, /\[답변 · 워런 버핏\] buffett 답/);
  assert.doesNotMatch(s.calls.at(-1).prompt, /시간 초과/);
});

test('의견이 없는 위원이나 모르는 대상은 거절한다', async () => {
  const s = await askable();
  for (const to of [['graham'], ['munger'], ['nobody']]) assert.equal((await s.service.ask(s.id, '질문', to)).code, 400);
  assert.equal(s.calls.length, 0);
});

test('와룡선생이 고른 위원에게만 넘기고, 이유를 기록하고, 마지막에 종합한다', async () => {
  const s = await askable(undefined, '앞말 {"members": ["lynch", "graham", "nobody", "lynch", "buffett"], "reason": "가격과 성장을 맞세우겠소."} 뒷말');
  assert.equal((await s.service.ask(s.id, '지금 살까요?', ['auto', 'buffett'])).code, 200);
  const data = await s.settled();
  const asked = data.messages[2];
  assert.deepEqual(asked.to, ['buffett', 'lynch', 'chair']); // 의견이 없는 그레이엄·모르는 id·중복은 빠지고 화면 순서
  assert.equal(asked.routing.reason, '가격과 성장을 맞세우겠소.');
  assert.deepEqual(data.messages.slice(3).map((m) => m.speaker), ['buffett', 'lynch', undefined]);
  assert.match(s.calls.at(-1).prompt, /와룡선생/);
  assert.match(s.calls.at(-1).prompt, /\[답변 · 워런 버핏\] buffett 답/);
  assert.match(s.calls[0].prompt, /버핏.*neutral 50/s);
  assert.doesNotMatch(s.calls[0].prompt, /^- graham /m); // 위원 목록에는 의견을 낸 위원만 있다
});

test('와룡선생이 위원이 필요 없다고 하면 직접 답하고, 고르기에 실패해도 직접 답한다', async () => {
  const none = await askable(undefined, '{"members": [], "reason": "용어 풀이면 족하오."}');
  await none.service.ask(none.id, 'PER이 뭐죠?', ['auto']);
  const a = await none.settled();
  assert.deepEqual(a.messages[2].to, ['chair']);
  assert.deepEqual(a.messages.slice(3).map((m) => m.speaker), [undefined]);

  const broken = await askable('route');
  await broken.service.ask(broken.id, '질문', ['auto']);
  const b = await broken.settled();
  assert.equal(b.status, 'done');
  assert.equal(b.messages[2].routing.failed, true);
  assert.deepEqual(b.messages.slice(3).map((m) => [m.speaker, Boolean(m.error)]), [[undefined, false]]);
});

test('parseRoute: 최대 4명, 질문받을 수 있는 위원만', () => {
  const ids = ['buffett', 'graham', 'munger', 'lynch', 'druckenmiller'];
  assert.deepEqual(parseRoute('{"members": ["druckenmiller", "lynch", "munger", "graham", "buffett"]}', ids).members, ['buffett', 'graham', 'munger', 'lynch']);
  assert.throws(() => parseRoute('{"reason": "x"}', ids));
});
