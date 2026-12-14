// LLM 실행 진입점. 이름은 예전 그대로(runClaude) 두고, 실제 CLI 는 LLM_PROVIDER 로 고른다(core/llm.mjs).
// Entry point kept under its historical name; the actual CLI is chosen by LLM_PROVIDER (see core/llm.mjs).
import { cfg } from '../config.mjs';
import { createRunner } from './llm.mjs';

const runner = createRunner({ maxProcs: cfg.MAX_PROCS, timeoutMs: cfg.TIMEOUT_MS });

// options.tools: 쓸 수 있는 도구(빈 배열이면 도구 없음). options.allowed: 허용 규칙(claude 전용, 기본은 tools 그대로).
export const runClaude = runner.run;
export const runLLM = runner.run;
export const claudeLoad = runner.stats;
