// 조건 감시 서버 설정. 주문 모드는 기본 paper(모의). data-store/settings.json 으로 한도를 바꾼다.
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const home = os.homedir();

export const env = {
  ROOT,
  HOST: '127.0.0.1',
  PORT: Number(process.env.WATCH_PORT || 4230),
  DATA_DIR: process.env.WATCH_DATA_DIR || path.join(ROOT, 'data-store'),
  TOKEN_FILE: process.env.WATCH_TOKEN_FILE || path.join(home, '.config/tosswatch/token'),
  TOSSCTL: process.env.TOSSCTL || 'tossctl',
  ANALYST_URL: process.env.ANALYST_URL || 'http://127.0.0.1:4220',
  ANALYST_TOKEN_FILE: process.env.ANALYST_TOKEN_FILE || path.join(home, '.config/analyst/token'),
  // 푸시 알림(선택). 비워 두면 알림은 화면의 알림 이력에만 남는다.
  // Optional push endpoint. When unset, alerts are only kept in the in-app history.
  NOTIFY_URL: process.env.NOTIFY_URL || '',
  NOTIFY_TOKEN_FILE: process.env.NOTIFY_TOKEN_FILE || '',
  SWING_JOURNAL: process.env.SWING_JOURNAL || path.join(ROOT, '../swing/data/journal.sqlite'),
  AUTO: process.env.WATCH_AUTO !== 'off',
  ALLOW_LIVE: process.env.WATCH_ALLOW_LIVE === '1',
};

export const DEFAULT_SETTINGS = {
  mode: 'paper',               // paper(모의) | live(실주문). live 는 WATCH_ALLOW_LIVE=1 과 tossctl 거래 허용도 필요
  maxOrderKrw: 300_000,        // 주문 1건 한도
  maxDailyKrw: 600_000,        // 하루 합계 한도
  maxDailyOrders: 3,
  maxPriceDriftPct: 2,         // 제안 뒤 가격이 이만큼 움직이면 승인을 거절
  proposalHours: 24,
  excludeSymbols: [],
};

export async function loadSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(await readFile(path.join(env.DATA_DIR, 'settings.json'), 'utf8')) };
  } catch (e) {
    if (e.code === 'ENOENT') return { ...DEFAULT_SETTINGS };
    throw new Error(`settings.json 을 읽지 못했습니다: ${e.message}`); // 한도 파일이 깨지면 기본값으로 넘어가지 않는다
  }
}
