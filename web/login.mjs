// 토스증권 휴대폰 인증. `tossctl auth login --link` 를 실행하고 출력에서 링크·확인 글자·진행 단계를 읽는다.
// 한 번에 하나만 진행한다. 링크는 본인 로그인용이라 로그에 남기지 않는다.
import { spawn } from 'node:child_process';
import os from 'node:os';

// 단계: idle → starting(링크 만드는 중) → waiting(링크 준비됨) → confirm("이 기기 로그인 유지" 대기) → done | failed
export function createLogin({ bin, onDone = () => {} }) {
  let child = null;
  let state = { step: 'idle' };

  const running = () => child !== null;

  function readLine(line) {
    let m;
    if ((m = line.match(/Answer letter: '(.+?)'/))) {
      // 글자가 바뀌면 이전 링크는 쓸 수 없다. 새 링크가 나올 때까지 숨긴다.
      state = { ...state, step: 'starting', letter: m[1], url: undefined };
    } else if ((m = line.match(/QR URL: (https:\/\/(?:[a-z0-9-]+\.)*toss\.im\/\S+)/))) {
      state = { ...state, step: 'waiting', url: m[1] };
    } else if (line.includes('First-step login captured')) {
      state = { step: 'confirm' };
    } else if (line.trim() && !line.includes('http')) {
      return line.trim();
    }
    return null;
  }

  function cancel() {
    if (!child) return;
    const c = child;
    child = null;
    state = { step: 'idle' };
    try { process.kill(-c.pid, 'SIGTERM'); } catch { /* 이미 끝남 */ }
  }

  function start() {
    if (running()) return state;
    state = { step: 'starting' };
    // detached: 취소할 때 tossctl 이 띄운 Python·Chrome 까지 그룹째 종료하기 위해서다.
    const c = spawn(bin, ['auth', 'login', '--link'], { cwd: os.homedir(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child = c;
    let last = '';
    for (const stream of [c.stdout, c.stderr]) {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (d) => {
        const lines = (buf + d).split('\n');
        buf = lines.pop();
        if (child === c) for (const l of lines) last = readLine(l) || last;
      });
    }
    const finish = (ok, error) => {
      if (child !== c) return; // 취소됐거나 새로 시작됨
      child = null;
      state = ok ? { step: 'done' } : { step: 'failed', error };
      if (ok) onDone();
    };
    c.on('error', (e) => finish(false, e.message));
    c.on('close', (code) => finish(code === 0, /timed out/i.test(last) ? '시간이 지나 링크가 만료되었습니다' : last || '로그인하지 못했습니다'));
    return state;
  }

  return { start, cancel, status: () => state };
}
