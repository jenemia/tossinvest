// LLM CLI 어댑터. 상담·추천·리포트·조건 감시가 모두 이 함수를 거친다.
// LLM CLI adapter layer: every consult / recommend / report / watch call goes through runLLM().
//
// 지원하는 CLI (LLM_PROVIDER):
//   claude  — Anthropic Claude Code (`claude -p`). 기본값. 운영에서 검증된 경로.
//   codex   — OpenAI Codex CLI (`codex exec`). 실험적.
//   gemini  — Google Gemini CLI (`gemini -p`). 실험적.
//   command — 표준입력으로 프롬프트를 받아 표준출력에 답을 쓰는 아무 명령 (예: `ollama run qwen3`). 실험적.
//
// 환경변수: LLM_PROVIDER, LLM_BIN(실행 파일), LLM_MODEL, LLM_COMMAND(command 전용), LLM_EXTRA_ARGS.
// 예전 이름 CLAUDE(실행 파일)·REPORT_MODEL(모델)도 그대로 읽는다.
import { spawn } from 'node:child_process';
import { createLimiter } from './limiter.mjs';

export const PROVIDERS = ['claude', 'codex', 'gemini', 'command'];
const WEB_TOOLS = new Set(['WebSearch', 'WebFetch']);

// 따옴표를 지원하는 간단한 인자 분리(셸은 쓰지 않는다).
export function splitArgs(s = '') {
  const out = [];
  let cur = '', quote = null, has = false;
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (/\s/.test(ch)) { if (has || cur) out.push(cur); cur = ''; has = false; continue; }
    cur += ch;
  }
  if (quote) throw new Error(`닫히지 않은 따옴표: ${s}`);
  if (has || cur) out.push(cur);
  return out;
}

export function llmConfig(env = process.env) {
  const provider = (env.LLM_PROVIDER || 'claude').toLowerCase();
  if (!PROVIDERS.includes(provider)) throw new Error(`알 수 없는 LLM_PROVIDER: ${provider} (가능: ${PROVIDERS.join(', ')})`);
  return {
    provider,
    bin: env.LLM_BIN || (provider === 'claude' ? env.CLAUDE : '') || provider,
    model: env.LLM_MODEL || env.REPORT_MODEL || '',
    command: env.LLM_COMMAND || '',
    extraArgs: splitArgs(env.LLM_EXTRA_ARGS || ''),
  };
}

// 시스템 프롬프트를 따로 받지 않는 CLI 에는 본문 앞에 붙인다.
const inline = (prompt, system) => (system ? `${system}\n\n---\n\n${prompt}` : prompt);

// 실행할 명령을 만든다. 실제로 실행하지 않으므로 시험하기 쉽다.
// tools: 'WebSearch' 'WebFetch' 'Read' 중 필요한 것. 빈 배열이면 도구 없이 답만 받는다.
export function buildInvocation(cfg, prompt, { tools = [], allowed = tools, addDir, system } = {}) {
  const web = tools.some((t) => WEB_TOOLS.has(t));
  switch (cfg.provider) {
    case 'claude': {
      const args = ['-p', prompt, '--output-format', 'json', '--no-session-persistence',
        '--tools', tools.join(','), '--setting-sources', '', '--strict-mcp-config'];
      if (allowed.length) args.push('--allowedTools', ...allowed);
      if (addDir) args.push('--add-dir', addDir);
      if (system) args.push('--system-prompt', system);
      if (cfg.model) args.push('--model', cfg.model);
      return { bin: cfg.bin, args: [...args, ...cfg.extraArgs], stdin: null };
    }
    case 'codex': {
      // 읽기 전용 샌드박스. 웹 검색이 필요할 때만 실시간 검색을 켠다. 프롬프트는 표준입력('-')으로 준다.
      const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only'];
      if (web) args.push('--search');
      if (addDir) args.push('--cd', addDir);
      if (cfg.model) args.push('--model', cfg.model);
      return { bin: cfg.bin, args: [...args, ...cfg.extraArgs, '-'], stdin: inline(prompt, system) };
    }
    case 'gemini': {
      // 헤드리스 모드. 승인이 필요한 도구(파일 쓰기·셸)는 실행되지 않는 기본 승인 모드를 쓴다.
      const args = ['--output-format', 'json', '--approval-mode', 'default'];
      if (addDir) args.push('--include-directories', addDir);
      if (cfg.model) args.push('--model', cfg.model);
      // -p 는 표준입력 뒤에 덧붙는다. 긴 프롬프트는 표준입력으로 보내고 -p 에는 짧은 지시만 둔다.
      return { bin: cfg.bin, args: [...args, ...cfg.extraArgs, '-p', '위 내용에 답하세요.'], stdin: inline(prompt, system) };
    }
    case 'command': {
      const [bin, ...args] = splitArgs(cfg.command);
      if (!bin) throw new Error('LLM_PROVIDER=command 이면 LLM_COMMAND 가 필요합니다 (예: "ollama run qwen3")');
      return { bin, args: [...args, ...cfg.extraArgs], stdin: inline(prompt, system) };
    }
    default:
      throw new Error(`알 수 없는 LLM_PROVIDER: ${cfg.provider}`);
  }
}

// CLI 출력 → { ok, text, cost? , error? }
export function parseOutput(provider, { code, stdout, stderr, signal }) {
  if (signal) return { ok: false, error: '시간 초과로 중단했습니다' };
  const firstLine = (s) => String(s || '').trim().split('\n')[0];
  if (provider === 'claude' || provider === 'gemini') {
    try {
      const j = JSON.parse(stdout);
      if (provider === 'claude') {
        if (j.is_error || !j.result) return { ok: false, error: j.result || j.subtype || '응답 생성 실패' };
        return { ok: true, text: j.result, cost: j.total_cost_usd };
      }
      if (j.error) return { ok: false, error: j.error.message || JSON.stringify(j.error) };
      if (!j.response) return { ok: false, error: '응답 생성 실패' };
      return { ok: true, text: j.response };
    } catch {
      return { ok: false, error: firstLine(stderr) || firstLine(stdout) || `${provider} 종료 코드 ${code}` };
    }
  }
  // codex exec 는 마지막 답만 표준출력에 쓴다(진행 로그는 표준에러). command 도 같은 규칙.
  if (code !== 0) return { ok: false, error: firstLine(stderr) || firstLine(stdout) || `${provider} 종료 코드 ${code}` };
  const text = String(stdout || '').trim();
  return text ? { ok: true, text } : { ok: false, error: '응답 생성 실패' };
}

export function createRunner({ env = process.env, maxProcs = 8, timeoutMs = 20 * 60_000, spawnFn = spawn } = {}) {
  const cfg = llmConfig(env);
  // 서버 전체에서 동시에 뜨는 LLM 프로세스 수. 상담 한 건이 위원 6명을 병렬로 부르므로 여유를 둔다.
  const limiter = createLimiter(maxProcs);

  function exec(prompt, options = {}) {
    return new Promise((resolve) => {
      let inv;
      try { inv = buildInvocation(cfg, prompt, options); } catch (e) { return resolve({ ok: false, error: e.message }); }
      const child = spawnFn(inv.bin, inv.args, { cwd: options.cwd, env, stdio: [inv.stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      if (inv.stdin !== null) { child.stdin.on('error', () => {}); child.stdin.end(inv.stdin); }
      const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
      child.on('close', (code, signal) => { clearTimeout(timer); resolve(parseOutput(cfg.provider, { code, stdout, stderr, signal })); });
      child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: `${cfg.provider} 실행 실패: ${e.message}` }); });
    });
  }

  return {
    provider: cfg.provider,
    run: (prompt, options) => limiter.run(() => exec(prompt, options)),
    stats: () => ({ provider: cfg.provider, ...limiter.stats() }),
  };
}
