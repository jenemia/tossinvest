// 가짜 tossctl 로 확인한다(토스에 접속하지 않음).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { createLogin } from '../login.mjs';

// 프로세스가 살아 있는지. 리눅스 컨테이너처럼 init 이 자식을 거두지 않으면 끝난 프로세스가 좀비(Z)로 남으므로 죽은 것으로 본다.
function alive(pid) {
  try { process.kill(pid, 0); } catch { return false; }
  try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.[0] !== 'Z'; } catch { return true; }
}

async function fake(script) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'toss-login-'));
  const bin = path.join(dir, 'tossctl');
  await writeFile(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return bin;
}
async function until(login, step) {
  for (let i = 0; i < 200; i++) {
    if (login.status().step === step) return login.status();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`${step} 단계가 되지 않음: ${JSON.stringify(login.status())}`);
}
const LINK = `echo "Answer letter: '랑' — select this" >&2; echo "QR URL: https://auth.cert.toss.im/select-letter?q=1&k=a" >&2`;

test('링크와 글자를 보여 주고, 승인되면 완료가 된다', async () => {
  let done = 0;
  const login = createLogin({ bin: await fake(`${LINK}; sleep 0.3; echo "First-step login captured." >&2; sleep 0.3`), onDone: () => done++ });
  login.start();
  assert.deepEqual(await until(login, 'waiting'), { step: 'waiting', letter: '랑', url: 'https://auth.cert.toss.im/select-letter?q=1&k=a' });
  login.start(); // 진행 중이면 새로 시작하지 않는다
  assert.equal(login.status().step, 'waiting');
  await until(login, 'confirm');
  await until(login, 'done');
  assert.equal(done, 1);
});

test('글자가 바뀌면 이전 링크를 숨긴다', async () => {
  const login = createLogin({ bin: await fake(`${LINK}; sleep 0.3; echo "Answer letter: '토' — x" >&2; sleep 5`) });
  login.start();
  await until(login, 'waiting');
  const s = await until(login, 'starting');
  assert.equal(s.letter, '토');
  assert.equal(s.url, undefined);
  login.cancel();
});

test('시간 초과는 실패로 알리고, 다시 시작할 수 있다', async () => {
  const login = createLogin({ bin: await fake('echo "Error: Timed out after 300 seconds." >&2; exit 1') });
  login.start();
  assert.match((await until(login, 'failed')).error, /만료/);
  assert.equal(login.start().step, 'starting');
  await until(login, 'failed');
});

test('취소하면 하위 프로세스까지 끝난다', async () => {
  const bin = await fake(`sleep 60 & echo $! > "$(dirname "$0")/pid"; ${LINK}; wait`);
  const login = createLogin({ bin });
  login.start();
  await until(login, 'waiting');
  const { readFile } = await import('node:fs/promises');
  const pid = Number(await readFile(path.join(path.dirname(bin), 'pid'), 'utf8'));
  login.cancel();
  assert.equal(login.status().step, 'idle');
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(alive(pid), false);
});
