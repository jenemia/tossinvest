// LLM CLI 어댑터: 명령 조립과 출력 해석만 확인한다(실제 CLI 는 부르지 않음, 마지막 시험은 가짜 명령).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildInvocation, createRunner, llmConfig, parseOutput, splitArgs } from '../core/llm.mjs';

test('기본은 claude 이고 예전 환경변수(CLAUDE·REPORT_MODEL)도 읽는다', () => {
  assert.deepEqual(llmConfig({}), { provider: 'claude', bin: 'claude', model: '', command: '', extraArgs: [] });
  const c = llmConfig({ CLAUDE: '/x/claude', REPORT_MODEL: 'sonnet' });
  assert.equal(c.bin, '/x/claude');
  assert.equal(c.model, 'sonnet');
  assert.equal(llmConfig({ LLM_PROVIDER: 'codex', CLAUDE: '/x/claude' }).bin, 'codex');
  assert.throws(() => llmConfig({ LLM_PROVIDER: 'gpt' }), /알 수 없는/);
});

test('따옴표를 지원해 인자를 나눈다', () => {
  assert.deepEqual(splitArgs(`ollama run "qwen3:8b" --opt 'a b' ""`), ['ollama', 'run', 'qwen3:8b', '--opt', 'a b', '']);
  assert.throws(() => splitArgs('a "b'), /따옴표/);
});

test('claude: 도구·허용 규칙·시스템 프롬프트·모델을 그대로 넘긴다', () => {
  const inv = buildInvocation(llmConfig({ LLM_MODEL: 'sonnet' }), 'Q', { tools: ['WebSearch', 'Read'], allowed: ['WebSearch', 'Read(/s/**)'], addDir: '/s', system: 'S' });
  assert.equal(inv.bin, 'claude');
  assert.equal(inv.stdin, null);
  assert.deepEqual(inv.args, ['-p', 'Q', '--output-format', 'json', '--no-session-persistence', '--tools', 'WebSearch,Read',
    '--setting-sources', '', '--strict-mcp-config', '--allowedTools', 'WebSearch', 'Read(/s/**)', '--add-dir', '/s', '--system-prompt', 'S', '--model', 'sonnet']);
});

test('codex: 읽기 전용, 웹 도구가 있을 때만 검색, 프롬프트는 표준입력', () => {
  const cfg = llmConfig({ LLM_PROVIDER: 'codex', LLM_EXTRA_ARGS: '-c x=1' });
  const plain = buildInvocation(cfg, 'Q', { system: 'S' });
  assert.deepEqual(plain.args, ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '-c', 'x=1', '-']);
  assert.equal(plain.stdin, 'S\n\n---\n\nQ');
  assert.ok(buildInvocation(cfg, 'Q', { tools: ['WebFetch'] }).args.includes('--search'));
});

test('gemini·command: 시스템 프롬프트를 본문 앞에 붙인다', () => {
  const g = buildInvocation(llmConfig({ LLM_PROVIDER: 'gemini', LLM_MODEL: 'flash' }), 'Q', { system: 'S' });
  assert.deepEqual(g.args.slice(0, 6), ['--output-format', 'json', '--approval-mode', 'default', '--model', 'flash']);
  assert.equal(g.stdin, 'S\n\n---\n\nQ');
  const c = buildInvocation(llmConfig({ LLM_PROVIDER: 'command', LLM_COMMAND: 'ollama run qwen3' }), 'Q');
  assert.deepEqual([c.bin, ...c.args], ['ollama', 'run', 'qwen3']);
  assert.throws(() => buildInvocation(llmConfig({ LLM_PROVIDER: 'command' }), 'Q'), /LLM_COMMAND/);
});

test('출력 해석: 공급자마다 답·비용·오류를 꺼낸다', () => {
  assert.deepEqual(parseOutput('claude', { code: 0, stdout: '{"result":"A","total_cost_usd":0.1}' }), { ok: true, text: 'A', cost: 0.1 });
  assert.deepEqual(parseOutput('claude', { code: 1, stdout: '{"is_error":true,"result":"한도"}' }), { ok: false, error: '한도' });
  assert.deepEqual(parseOutput('gemini', { code: 0, stdout: '{"response":"B","stats":{}}' }), { ok: true, text: 'B' });
  assert.deepEqual(parseOutput('gemini', { code: 1, stdout: '{"error":{"message":"quota"}}' }), { ok: false, error: 'quota' });
  assert.deepEqual(parseOutput('codex', { code: 0, stdout: ' C \n' }), { ok: true, text: 'C' });
  assert.deepEqual(parseOutput('codex', { code: 2, stdout: '', stderr: 'not logged in\nmore' }), { ok: false, error: 'not logged in' });
  assert.deepEqual(parseOutput('command', { code: 0, stdout: '' }), { ok: false, error: '응답 생성 실패' });
  assert.equal(parseOutput('claude', { signal: 'SIGTERM' }).error, '시간 초과로 중단했습니다');
});

test('command 공급자를 실제로 실행하면 표준입력으로 프롬프트를 받는다', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'llm-'));
  const bin = path.join(dir, 'echo-llm');
  await writeFile(bin, '#!/bin/sh\nprintf "got:"; cat\n', { mode: 0o755 });
  const runner = createRunner({ env: { LLM_PROVIDER: 'command', LLM_COMMAND: bin, PATH: process.env.PATH }, maxProcs: 1 });
  assert.deepEqual(await runner.run('Q', { system: 'S' }), { ok: true, text: 'got:S\n\n---\n\nQ' });
  assert.deepEqual(runner.stats(), { provider: 'command', active: 0, queued: 0, max: 1 });
  const missing = createRunner({ env: { LLM_PROVIDER: 'command', LLM_COMMAND: path.join(dir, 'none') } });
  assert.match((await missing.run('Q')).error, /command 실행 실패/);
});
