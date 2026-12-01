// claude CLI 실행. 상담·추천·리포트가 모두 이 함수를 거친다.
import { spawn } from 'node:child_process';
import { cfg } from '../config.mjs';

// tools: 쓸 수 있는 내장 도구(빈 배열이면 도구 없음). allowed: 허용 규칙(기본은 tools 그대로).
export function runClaude(prompt, { tools = [], allowed = tools, addDir, system, cwd } = {}) {
  return new Promise((resolve) => {
    const args = ['-p', prompt, '--output-format', 'json', '--no-session-persistence',
      '--tools', tools.join(','), '--setting-sources', '', '--strict-mcp-config'];
    if (allowed.length) args.push('--allowedTools', ...allowed);
    if (addDir) args.push('--add-dir', addDir);
    if (system) args.push('--system-prompt', system);
    if (cfg.REPORT_MODEL) args.push('--model', cfg.REPORT_MODEL);
    const child = spawn(cfg.CLAUDE, args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), cfg.TIMEOUT_MS);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.is_error || !j.result) return resolve({ ok: false, error: j.result || j.subtype || '응답 생성 실패' });
        return resolve({ ok: true, text: j.result, cost: j.total_cost_usd });
      } catch {
        resolve({ ok: false, error: signal ? '시간 초과로 중단했습니다' : (err || out || `claude 종료 코드 ${code}`).split('\n')[0] });
      }
    });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: `claude 실행 실패: ${e.message}` }); });
  });
}
