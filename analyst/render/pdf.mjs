// 상담·추천 결과 PDF: 설치된 Chrome(또는 Chromium)을 headless 로 띄워 이 서버의 인쇄용 화면(?print=1)을 그대로 인쇄한다.
// 주소는 서버가 만든다. 브라우저가 보낸 HTML·URL 은 받지 않는다.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Chrome/Chromium 실행 파일. CHROME 으로 바꿀 수 있고, 없으면 운영체제별 기본 위치를 쓴다.
const CHROME = process.env.CHROME || ({
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
}[process.platform] ?? 'google-chrome');

// 파일 이름에 못 쓰는 문자는 뺀다. 날짜는 한국 시간.
export function pdfName(parts, iso) {
  const date = iso ? new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }) : '';
  return `${[...parts, date].filter(Boolean).join('_').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')}.pdf`;
}

export async function printToPdf(url) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stocks-pdf-'));
  const out = path.join(dir, 'out.pdf');
  try {
    await new Promise((resolve, reject) => {
      execFile(CHROME, [
        '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        `--user-data-dir=${path.join(dir, 'profile')}`,
        '--no-pdf-header-footer', '--virtual-time-budget=10000', `--print-to-pdf=${out}`, url,
      ], { timeout: 60_000, killSignal: 'SIGKILL' }, (err) => (err ? reject(err) : resolve()));
    });
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
