import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBusiness, businessText } from '../services/consult-business.mjs';
import { AGENTS, loadPersonas } from '../services/consult.mjs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const reply = (investments) => `조사 결과\n${JSON.stringify({ summary: '반도체를 판다', segments: [{ name: '메모리' }, {}], investments, risks: ['수요 둔화', ''] })}`;

test('출처 링크가 없는 투자는 버리고, http·https 가 아닌 링크는 지운다', () => {
  const b = parseBusiness(reply([
    { title: '증설', sources: [{ url: 'javascript:alert(1)' }, { url: 'https://example.com/ir' }] },
    { title: '출처 없음', sources: [] },
    { title: '나쁜 링크', sources: [{ url: 'file:///etc/passwd' }] },
  ]));
  assert.deepEqual(b.investments.map((x) => x.title), ['증설']);
  assert.deepEqual(b.investments[0].sources, [{ title: 'example.com', url: 'https://example.com/ir' }]);
  assert.equal(b.segments.length, 1);
  assert.deepEqual(b.risks, ['수요 둔화']);
  assert.deepEqual(b.limits, []);
});

test('요약이 없거나 JSON 이 아니면 실패', () => {
  assert.throws(() => parseBusiness('{"investments": []}'));
  assert.throws(() => parseBusiness('찾지 못했습니다'));
});

test('프롬프트용 글: 조사가 없거나 실패하면 비우고, 투자가 없으면 없다고 쓴다', () => {
  assert.equal(businessText(undefined), '');
  assert.equal(businessText({ error: '시간 초과' }), '');
  assert.match(businessText(parseBusiness(reply([]))), /출처를 확인한 투자 내용이 없다/);
});

test('직접 쓴 위원은 personas/ 에서, 나머지는 vendor 폴더에서 읽는다', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ps-'));
  for (const [id] of AGENTS.filter(([id]) => id !== 'sacerdote')) {
    await writeFile(path.join(dir, `${id}.py`), `def get_system_prompt(self) -> str:\n        return """${id}"""`);
  }
  const personas = await loadPersonas(dir);
  assert.equal(personas.length, 6);
  assert.match(personas.find((p) => p.id === 'sacerdote').system, /S-curve/);
});
