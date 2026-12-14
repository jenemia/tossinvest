// 분석 서버: 종목 상담·종목 추천·주식분석 리포트를 한 곳에서 만들고 저장한다.
// 대시보드의 화면·앱은 이 서버에 /v1 로 요청만 한다. 에이전트·말투·보고서 형식은 여기에만 있다.
// 계좌(tossctl) 정보는 이 서버에 없다.
import http from 'node:http';
import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { cfg } from './config.mjs';
import { runClaude, claudeLoad } from './core/claude.mjs';
import { getJSON, searchStocks, financeTable, marketContext } from './data/market.mjs';
import { createConsultService } from './services/consult.mjs';
import { createRecommendService } from './services/recommend.mjs';
import { createReportService } from './services/report.mjs';
import { createPerformanceService } from './services/performance.mjs';
import { pdfName, printToPdf } from './render/pdf.mjs';

const dirOf = (name) => path.join(cfg.DATA_DIR, name);
const CONSULT_DIR = dirOf('consults');
const RECOMMEND_DIR = dirOf('recommends');
const REPORT_DIR = dirOf('reports');
await Promise.all([CONSULT_DIR, RECOMMEND_DIR, REPORT_DIR].map((d) => mkdir(d, { recursive: true })));

// ───────── 토큰 (없으면 처음 한 번 만든다. 파일 권한 0600) ─────────
async function loadToken() {
  try { return (await readFile(cfg.TOKEN_FILE, 'utf8')).trim(); } catch { /* 새로 만든다 */ }
  const t = randomBytes(24).toString('hex');
  await mkdir(path.dirname(cfg.TOKEN_FILE), { recursive: true });
  await writeFile(cfg.TOKEN_FILE, t + '\n');
  await chmod(cfg.TOKEN_FILE, 0o600);
  console.log(`토큰을 새로 만들었습니다: ${cfg.TOKEN_FILE}`);
  return t;
}
const TOKEN = Buffer.from(await loadToken());
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);
// 인쇄 키: PDF 를 만들 때 서버가 자기 화면을 열기 위한 일회용 열쇠. 프로세스마다 새로 만들고 조회(GET)만 된다.
const PRINT_KEY = Buffer.from(randomBytes(16).toString('hex'));
const cookieOf = (req) => /(?:^|;\s*)analyst_k=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
// 토큰(Bearer 또는 /ui 쿠키)은 모든 요청, 인쇄 키는 GET 만 통과한다.
const authorized = (req) => {
  const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
  if (bearer && same(Buffer.from(bearer), TOKEN)) return true;
  const ck = cookieOf(req);
  if (!ck) return false;
  return same(Buffer.from(ck), TOKEN) || (req.method === 'GET' && same(Buffer.from(ck), PRINT_KEY));
};

// ───────── 서비스 ─────────
// 상담이 끝나면 조건 감시(watch/)에 종목코드만 알린다. 감시 서버가 없으면 하루 한 번 확인이 처리한다.
async function tellWatch(c) {
  const symbol = c.symbol; // c.target 은 표시용 문자열이다
  if (!symbol) return;
  try {
    const token = (await readFile(process.env.WATCH_TOKEN_FILE || path.join(os.homedir(), '.config/tosswatch/token'), 'utf8')).trim();
    await fetch(`${process.env.WATCH_URL || 'http://127.0.0.1:4230'}/api/hook/refresh`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ symbol }), signal: AbortSignal.timeout(5_000) });
  } catch (e) { console.log(`조건 감시 알림 실패: ${e.message}`); }
}
const consults = createConsultService({
  onDone: tellWatch,
  dir: CONSULT_DIR, personaDir: cfg.PERSONA_DIR, marketContext,
  runClaude: (prompt, opts) => runClaude(prompt, { ...opts, cwd: CONSULT_DIR }),
});
const recommends = createRecommendService({
  dir: RECOMMEND_DIR, personaDir: cfg.PERSONA_DIR, getJSON, financeTable,
  runClaude: (prompt, opts) => runClaude(prompt, { ...opts, cwd: RECOMMEND_DIR }),
});
const reports = createReportService({
  dir: REPORT_DIR, marketContext, diagramSkill: cfg.DIAGRAM_SKILL, maxRunning: cfg.MAX_RUNNING,
  runClaude: (prompt, opts) => runClaude(prompt, { ...opts, cwd: REPORT_DIR }),
});
const scoreboard = createPerformanceService({ getJSON, listConsults: consults.records, listRecommends: recommends.records });

// ───────── 보조 ─────────
const json = (res, code, v) => res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(v));
const send = (res, { code, body }) => json(res, code, body);

function readBody(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (d) => { s += d; if (s.length > limit) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } });
  });
}

const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const stockInput = (b) => ({ query: str(b.query, 60), symbol: str(b.symbol, 20), name: str(b.name, 60), market: str(b.market, 30), nation: str(b.nation, 3), reuters: str(b.reuters, 20) });

const searchCache = new Map();
async function cachedSearch(q) {
  const hit = searchCache.get(q);
  if (hit && Date.now() - hit.at < 300_000) return hit.value;
  const value = await searchStocks(q);
  searchCache.set(q, { at: Date.now(), value });
  return value;
}

// ───────── 종류별 핸들러 ─────────
// 상담: POST /v1/consults, POST /v1/consults/:id/messages
async function handleConsults(req, res, id, isMessage) {
  if (req.method === 'POST' && (!id || isMessage)) {
    let b;
    try { b = await readBody(req); } catch { return json(res, 400, { ok: false, error: '잘못된 요청' }); }
    const question = str(b.question, 2000);
    if (isMessage) return question ? send(res, await consults.ask(id, question, b.to)) : json(res, 400, { ok: false, error: '질문을 입력하세요' });
    const input = stockInput(b);
    if (!input.query && !input.symbol) return json(res, 400, { ok: false, error: '종목을 입력하세요' });
    return send(res, await consults.create(input, question || '지금 이 종목을 어떻게 보나요?'));
  }
  if (req.method === 'GET' && !isMessage) return send(res, await (id ? consults.get(id) : consults.list()));
  if (req.method === 'DELETE' && id && !isMessage) return send(res, await consults.remove(id));
  res.writeHead(405).end();
}

// 추천: POST /v1/recommends (본문 없음)
async function handleRecommends(req, res, id) {
  if (req.method === 'POST' && !id) return send(res, await recommends.create());
  if (req.method === 'GET') return send(res, await (id ? recommends.get(id) : recommends.list()));
  if (req.method === 'DELETE' && id) return send(res, await recommends.remove(id));
  res.writeHead(405).end();
}

// 주식분석 리포트: POST /v1/reports
async function handleReports(req, res, id) {
  if (req.method === 'POST' && !id) {
    let b;
    try { b = await readBody(req, 8192); } catch { return json(res, 400, { ok: false, error: '잘못된 요청' }); }
    const input = { ...stockInput(b), notes: str(b.notes, 2000) };
    if (!input.query && !input.symbol) return json(res, 400, { ok: false, error: '종목을 입력하세요' });
    return send(res, await reports.create(input));
  }
  if (req.method === 'GET') return send(res, await (id ? reports.get(id) : reports.list()));
  if (req.method === 'DELETE' && id) return send(res, await reports.remove(id));
  res.writeHead(405).end();
}

// ───────── HTTP ─────────
const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };

// /ui/ 화면: 코드만 있고 데이터는 없으므로 인증 없이 준다. ?k= 로 토큰이 오면 쿠키로 바꿔 심고 주소에서 지운다.
async function serveUi(req, res, url) {
  const k = url.searchParams.get('k');
  if (k) {
    const kb = Buffer.from(k);
    if (!same(kb, TOKEN) && !same(kb, PRINT_KEY)) return json(res, 401, { ok: false, error: '인증이 필요합니다' });
    url.searchParams.delete('k');
    return res.writeHead(302, { location: url.pathname + url.search, 'set-cookie': `analyst_k=${k}; Path=/ui; HttpOnly; SameSite=Strict`, 'cache-control': 'no-store' }).end();
  }
  const rel = url.pathname === '/ui/' ? 'index.html' : url.pathname.slice('/ui/'.length);
  const file = path.join(UI_DIR, path.normalize(rel));
  if (!file.startsWith(UI_DIR + path.sep)) return res.writeHead(403).end();
  try {
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }).end(await readFile(file));
  } catch { res.writeHead(404).end('not found'); }
}

// PDF: 서버가 자기 화면(/ui/?print=1)을 Chrome 으로 인쇄한다. 주소는 서버가 만들고 요청이 보낸 URL·HTML 은 받지 않는다.
let printing = 0; // Chrome 을 동시에 많이 띄우지 않는다
async function handlePdf(res, kind, id) {
  const { code, body } = await { consults, recommends, reports }[kind].get(id);
  if (!body.ok) return json(res, code, body);
  const c = body.data;
  const ready = kind === 'consults' ? c.status !== 'running' && c.consensus : c.status === 'done';
  if (!ready) return json(res, 409, { ok: false, error: '결과가 완성된 뒤에 PDF 를 받을 수 있습니다' });
  if (printing >= cfg.MAX_RUNNING) return json(res, 429, { ok: false, error: '다른 PDF 를 만드는 중입니다. 잠시 뒤 다시 시도하세요.' });
  const tab = { consults: 'consult', recommends: 'recommend', reports: 'analysis' }[kind];
  const name = kind === 'consults' ? pdfName(['종목상담', c.title, c.symbol], c.createdAt)
    : kind === 'recommends' ? pdfName(['종목추천', c.monthly && `${c.monthly}_정기`], c.createdAt)
    : pdfName(['주식분석', c.summary?.name || c.title, c.summary?.ticker], c.finishedAt || c.createdAt);
  printing++;
  try {
    const buf = await printToPdf(`http://${cfg.HOST}:${cfg.PORT}/ui/?print=1&k=${PRINT_KEY}#${tab}/${c.id}`);
    res.writeHead(200, {
      'content-type': 'application/pdf', 'cache-control': 'no-store', 'content-length': buf.length,
      'content-disposition': `attachment; filename="${tab}-${c.id}.pdf"; filename*=UTF-8''${encodeURIComponent(name)}`,
    }).end(buf);
  } catch (e) {
    console.log(`PDF 생성 실패(${tab}/${c.id}): ${e.message.split('\n')[0]}`);
    json(res, 500, { ok: false, error: 'PDF 를 만들지 못했습니다. 서버 로그를 확인하세요.' });
  } finally {
    printing--;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/ui/') && !url.pathname.startsWith('/ui/api/')) return await serveUi(req, res, url);
    // 화면이 ./api/... 로 부르는 요청은 /v1/... 과 같다
    if (url.pathname.startsWith('/ui/api/')) url.pathname = '/v1/' + url.pathname.slice('/ui/api/'.length);
    if (url.pathname === '/v1/health') return json(res, 200, { ok: true, data: { service: 'analyst', version: 1, llm: claudeLoad(), claude: claudeLoad() } });
    if (!authorized(req)) return json(res, 401, { ok: false, error: '인증이 필요합니다' });
    // 본문이 있는 요청은 JSON 만 받는다(다른 사이트의 단순 POST 로 실행되지 않게)
    if (['POST', 'PUT', 'PATCH'].includes(req.method) && !/^application\/json/.test(req.headers['content-type'] || '')) {
      return json(res, 415, { ok: false, error: 'application/json 으로 보내세요' });
    }

    const pm = url.pathname.match(/^\/v1\/(consults|recommends|reports)\/([\w-]+)\/pdf$/);
    if (pm && req.method === 'GET') return await handlePdf(res, pm[1], pm[2]);

    const cm = url.pathname.match(/^\/v1\/consults(?:\/([\w-]+)(\/messages)?)?$/);
    if (cm) return await handleConsults(req, res, cm[1], Boolean(cm[2]));
    const rc = url.pathname.match(/^\/v1\/recommends(?:\/([\w-]+))?$/);
    if (rc) return await handleRecommends(req, res, rc[1]);
    const rp = url.pathname.match(/^\/v1\/reports(?:\/([\w-]+))?$/);
    if (rp) return await handleReports(req, res, rp[1]);

    if (req.method === 'GET' && url.pathname === '/v1/performance') return send(res, await scoreboard.report());
    if (req.method === 'GET' && url.pathname === '/v1/search') {
      const q = str(url.searchParams.get('q'), 40);
      return json(res, 200, q ? await cachedSearch(q) : { ok: true, data: { results: [] } });
    }
    res.writeHead(404).end();
  } catch (e) {
    console.log(`요청 처리 실패 ${req.method} ${req.url}: ${e.stack || e}`);
    if (!res.headersSent) json(res, 500, { ok: false, error: '서버 오류' });
  }
});

await Promise.all([consults.init(), recommends.init(), reports.init()]);

server.listen(cfg.PORT, cfg.HOST, () => {
  console.log(`analyst: http://${cfg.HOST}:${cfg.PORT}/v1  (data: ${cfg.DATA_DIR})`);
  if (!cfg.RECOMMEND_AUTO) return;
  // 포트를 잡은 서버만 일정을 확인한다. 10분마다라서 18:00~18:10 사이에 시작한다.
  const check = () => recommends.publishIfDue().catch((e) => console.log(`정기 추천 확인 실패: ${e.message}`));
  check();
  setInterval(check, 10 * 60_000);
});
