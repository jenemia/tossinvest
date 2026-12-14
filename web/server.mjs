// 토스증권 조회 전용 웹 서비스. tossctl 을 읽기 명령만 화이트리스트로 호출한다.
// 주문·변경 명령은 절대 호출하지 않는다(대시보드에서 실거래 불가). 조회 외에는 휴대폰 인증(login.mjs)만 실행한다.
// 종목 상담·추천·주식분석은 이 서버가 하지 않는다: 분석 서버(analyst/)에 요청을 넘기는 프록시만 둔다.
// 분석 화면(JS·CSS)도 analyst 의 /ui/ 를 그대로 전달해서, 어느 앱에서든 같은 에이전트·보고서 형식을 쓴다.
import http from 'node:http';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogin } from './login.mjs';
import { createTradeStore } from './trades.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.WEB_PORT || process.env.PORT || 4210);
const TOSSCTL = process.env.TOSSCTL || 'tossctl';
const ANALYST_URL = (process.env.ANALYST_URL || 'http://127.0.0.1:4220').replace(/\/$/, '');
const ANALYST_TOKEN_FILE = process.env.ANALYST_TOKEN_FILE || path.join(os.homedir(), '.config/analyst/token');
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.STOCKS_DATA_DIR || path.join(ROOT, 'data-store');

// id → [tossctl 인자, 캐시 초]
const QUERIES = {
  status:    [['auth', 'status'], 10],
  summary:   [['account', 'summary'], 30],
  positions: [['portfolio', 'positions'], 30],
  index:     [['market', 'index'], 60],
  fx:        [['market', 'fx'], 60],
  pending:   [['orders', 'list'], 30],
};

const cache = new Map();

function runTossctl(args) {
  return new Promise((resolve) => {
    execFile(TOSSCTL, [...args, '--output', 'json', '--lang', 'ko'], {
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, TOSSCTL_LANG: 'ko' },
    }, (err, stdout, stderr) => {
      const out = (stdout || '').trim();
      try {
        if (out) return resolve({ ok: true, data: JSON.parse(out) });
      } catch { /* JSON 아님 → 오류 처리 */ }
      const msg = (stderr || out || err?.message || '알 수 없는 오류').split('\n')[0].replace(/^Error:\s*/, '');
      resolve({ ok: false, error: msg });
    });
  });
}

// key 단위 캐시 + 동시 요청 합치기
async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit?.value && Date.now() - hit.at < ttl * 1000) return hit.value;
  if (hit?.pending) return hit.pending;
  const pending = fn().then((r) => {
    const value = { ...r, fetchedAt: new Date().toISOString() };
    cache.set(key, { at: Date.now(), value });
    return value;
  });
  cache.set(key, { ...(hit || { at: 0 }), pending });
  return pending;
}

const query = (id) => cached(id, QUERIES[id][1], () => runTossctl(QUERIES[id][0]));

// 인증이 끝나면 로그아웃 상태로 저장된 조회 결과를 버린다.
const login = createLogin({ bin: TOSSCTL, onDone: () => cache.clear() });
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { login.cancel(); process.exit(0); });

// ───────── 거래 기록 ─────────
const trades = createTradeStore({ dir: DATA_DIR, run: runTossctl });
const syncTrades = () => cached('trades-sync', 60, () => trades.sync().catch((e) => ({ ok: false, error: e.message })))
  .then((r) => { if (!r.ok) console.log(`거래 기록 동기화 실패: ${r.error}`); return r; });
const positionList = (r) => {
  const list = Array.isArray(r.data) ? r.data : r.data?.positions || r.data?.items;
  return r.ok && Array.isArray(list) ? list : null;
};

// 잔고를 조회할 때마다 그날의 잔고와 새 체결을 저장한다(응답은 기다리지 않는다)
let savedBalanceAt = null;
function keepRecords(r) {
  const list = positionList(r);
  if (!list || r.fetchedAt === savedBalanceAt) return;
  savedBalanceAt = r.fetchedAt;
  trades.saveBalance(list).catch((e) => console.log(`잔고 저장 실패: ${e.message}`));
  syncTrades();
}

// 동기화에 실패해도 저장해 둔 기록은 보여 준다
async function tradesApi(res, symbol) {
  try {
    const synced = await syncTrades();
    const data = symbol ? await trades.detail(symbol, positionList(await query('positions'))) : await trades.symbols();
    json(res, 200, { ok: true, data, syncError: synced.ok ? null : synced.error });
  } catch (e) {
    console.log(`거래 기록 조회 실패: ${e.message}`);
    json(res, 200, { ok: false, error: '거래 기록을 읽지 못했습니다' });
  }
}

// ───────── 분석 서버로 전달 ─────────
const json = (res, code, v) => res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(v));

let tokenCache = '';
const analystToken = async () => (tokenCache ||= (await readFile(ANALYST_TOKEN_FILE, 'utf8')).trim());

function readRaw(req, limit = 32768) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (d) => { n += d.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// 이 서버의 /api/<종류>... → analyst 의 /v1/<종류>... (상담·추천·리포트·검색·성적표)
const ANALYST_API = /^\/api\/((?:consults|recommends|reports)(?:\/|$)|search$|performance$)/;

async function toAnalyst(req, res, url, upstreamPath, { auth }) {
  let body;
  if (!['GET', 'HEAD', 'DELETE'].includes(req.method)) {
    try { body = await readRaw(req); } catch { return json(res, 413, { ok: false, error: '요청이 너무 큽니다' }); }
  }
  const headers = {};
  if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  try {
    if (auth) headers.authorization = `Bearer ${await analystToken()}`;
    const r = await fetch(ANALYST_URL + upstreamPath + url.search, {
      method: req.method, headers, body, signal: AbortSignal.timeout(90_000),
    });
    const out = {};
    for (const h of ['content-type', 'content-disposition', 'cache-control']) if (r.headers.get(h)) out[h] = r.headers.get(h);
    res.writeHead(r.status, out).end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    const why = e.code === 'ENOENT' ? '분석 서버 토큰 파일이 없습니다' : '분석 서버에 연결할 수 없습니다';
    console.log(`분석 서버 요청 실패 ${req.method} ${upstreamPath}: ${e.message}`);
    json(res, 502, { ok: false, error: why });
  }
}

// ───────── 조건 감시(watch/) 조회 ─────────
// 조회와 알림 켜고 끄기만 넘긴다. 조건 수정·주문 반영·주문 승인은 이 서버(휴대폰에서도 열림)에서 할 수 없다.
const WATCH_URL = (process.env.WATCH_URL || 'http://127.0.0.1:4230').replace(/\/$/, '');
const WATCH_TOKEN_FILE = process.env.WATCH_TOKEN_FILE || path.join(os.homedir(), '.config/tosswatch/token');

async function watchHook(url, body) {
  const token = (await readFile(WATCH_TOKEN_FILE, 'utf8')).trim();
  const r = await fetch(`${WATCH_URL}/api/hook/${url}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  return r.json();
}

// 잔고의 종목 목록이 바뀌면 감시 서버에 알린다. 새 종목인지는 감시 서버가 가린다.
let heldKey = null;
function noticeHoldings(r) {
  const list = positionList(r);
  if (!list) return;
  const key = list.map((p) => p.symbol).sort().join(',');
  if (key === heldKey) return;
  heldKey = key;
  watchHook('refresh', {}).catch((e) => { heldKey = null; console.log(`조건 감시 알림 실패: ${e.message}`); });
}

async function watchDetail(res, symbol) {
  try {
    const token = (await readFile(WATCH_TOKEN_FILE, 'utf8')).trim();
    const r = await fetch(`${WATCH_URL}/api/readonly/${symbol}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    json(res, 200, await r.json());
  } catch (e) {
    console.log(`조건 감시 조회 실패: ${e.message}`);
    json(res, 200, { ok: false, error: '조건 감시 서버에 연결할 수 없습니다' });
  }
}

// ───────── HTTP ─────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');

  // 분석 화면 파일(코드뿐이라 인증 불필요)
  if (url.pathname.startsWith('/ui/') && req.method === 'GET') return toAnalyst(req, res, url, url.pathname, { auth: false });

  if (ANALYST_API.test(url.pathname)) return toAnalyst(req, res, url, url.pathname.replace(/^\/api\//, '/v1/'), { auth: true });

  // 휴대폰 인증: GET 상태, POST 시작, DELETE 취소. 전용 헤더가 없으면 거절해 다른 사이트에서 부르지 못하게 한다.
  if (url.pathname === '/api/login') {
    if (!req.headers['x-toss-login']) return json(res, 403, { step: 'failed', error: '허용되지 않은 요청입니다' });
    if (req.method === 'POST') login.start();
    else if (req.method === 'DELETE') login.cancel();
    return json(res, 200, login.status());
  }

  // 알림 켜고 끄기. 전용 헤더가 없으면 거절해 다른 사이트에서 부르지 못하게 한다.
  const t = url.pathname.match(/^\/api\/watch\/([A-Za-z0-9.-]{1,20})\/alert$/);
  if (t && req.method === 'POST') {
    if (!req.headers['x-watch-toggle']) return json(res, 403, { ok: false, error: '허용되지 않은 요청입니다' });
    try {
      const { key, on } = JSON.parse(await readRaw(req, 1024));
      return json(res, 200, await watchHook(`alert/${t[1]}`, { key, on }));
    } catch (e) {
      console.log(`알림 설정 실패: ${e.message}`);
      return json(res, 200, { ok: false, error: '알림 설정을 바꾸지 못했습니다' });
    }
  }

  if (req.method !== 'GET') { res.writeHead(405).end(); return; }

  const w = url.pathname.match(/^\/api\/watch\/([A-Za-z0-9.-]{1,20})$/);
  if (w) return watchDetail(res, w[1]);

  const h = url.pathname.match(/^\/api\/trades(?:\/([A-Za-z0-9.-]{1,20}))?$/);
  if (h) {
    if (url.searchParams.has('fresh')) cache.delete('trades-sync');
    return tradesApi(res, h[1]);
  }

  const m = url.pathname.match(/^\/api\/([a-z]+)$/);
  if (m) {
    if (!QUERIES[m[1]]) { res.writeHead(404).end(); return; }
    if (url.searchParams.has('fresh')) cache.delete(m[1]);
    const result = await query(m[1]);
    if (m[1] === 'positions') {
      noticeHoldings(result);
      keepRecords(result);
    }
    return json(res, 200, result);
  }

  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403).end(); return; }
  try {
    const buf = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }).end(buf);
  } catch {
    res.writeHead(404).end('not found');
  }
});

server.listen(PORT, HOST, () => {
  console.log(`tossinvest web: http://${HOST}:${PORT}/  (분석 서버: ${ANALYST_URL})`);
});
