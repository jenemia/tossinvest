// 조건 감시 서버. 127.0.0.1 에만 열고, 모든 데이터·동작은 토큰이 필요하다(주문 승인이 있으므로).
import http from 'node:http';
import { readFile, writeFile, mkdir, unlink, access } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { env, loadSettings } from './config.mjs';
import { createService } from './service.mjs';
import { METRICS } from './metrics.mjs';
import { STOP_FILE } from './orders.mjs';

async function loadToken() {
  try { return (await readFile(env.TOKEN_FILE, 'utf8')).trim(); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const t = randomBytes(24).toString('hex');
  await mkdir(path.dirname(env.TOKEN_FILE), { recursive: true });
  await writeFile(env.TOKEN_FILE, `${t}\n`, { mode: 0o600 });
  return t;
}
const TOKEN = await loadToken();
const isToken = (v) => { const a = Buffer.from(String(v || '')), b = Buffer.from(TOKEN); return a.length === b.length && timingSafeEqual(a, b); };
const authorized = (req) => isToken(/(?:^|;\s*)watch_k=([^;]+)/.exec(req.headers.cookie || '')?.[1]);

const service = createService();
await service.init();

const json = (res, code, v) => res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(v));
const body = (req) => new Promise((resolve, reject) => {
  let s = '';
  req.on('data', (d) => { s += d; if (s.length > 65536) { reject(new Error('요청이 너무 큽니다')); req.destroy(); } });
  req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } });
});
const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'] };

async function view() {
  const { sessionAlertDay, runDay, ...s } = service.state();
  const now = new Date();
  return {
    ...s,
    stocks: Object.fromEntries(Object.entries(s.stocks).map(([symbol, v]) => [symbol, { ...v, lines: service.lines(symbol) }])),
    proposals: s.proposals.slice(0, 30).map((p) => (p.status === 'pending' && new Date(p.expiresAt) <= now ? { ...p, status: 'expired' } : p)),
    settings: await loadSettings(), allowLive: env.ALLOW_LIVE, metrics: METRICS,
    stopped: await access(STOP_FILE()).then(() => true, () => false),
  };
}

http.createServer(async (req, res) => {
  try {
    // 다른 호스트 이름으로 들어오는 요청(DNS rebinding)은 받지 않는다
    if (![`127.0.0.1:${env.PORT}`, `localhost:${env.PORT}`].includes(req.headers.host)) return res.writeHead(403).end();
    const url = new URL(req.url, 'http://x');
    const k = url.searchParams.get('k');
    if (k) {
      if (!isToken(k)) return json(res, 401, { ok: false, error: '인증이 필요합니다' });
      return res.writeHead(302, { location: '/', 'set-cookie': `watch_k=${k}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`, 'cache-control': 'no-store' }).end();
    }
    if (req.method === 'GET' && FILES[url.pathname]) {
      const [name, type] = FILES[url.pathname];
      return res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-cache', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" }).end(await readFile(path.join(env.ROOT, 'ui', name)));
    }
    // web·분석 서버가 Bearer 토큰으로 쓰는 길. 조회, 알림 켜고 끄기, 다시 확인 요청만 되고 조건 저장·주문 반영·승인은 안 된다.
    const ro = url.pathname.match(/^\/api\/readonly\/([\w.-]+)$/);
    if (ro && req.method === 'GET') {
      if (!isToken(/^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1])) return json(res, 401, { ok: false, error: '인증이 필요합니다' });
      return json(res, 200, { ok: true, data: service.detail(ro[1]) });
    }
    const hook = url.pathname.match(/^\/api\/hook\/(?:alert\/([\w.-]+)|(refresh))$/);
    if (hook && req.method === 'POST') {
      if (!isToken(/^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1])) return json(res, 401, { ok: false, error: '인증이 필요합니다' });
      const b = await body(req);
      if (hook[1]) {
        if (typeof b.key !== 'string' || typeof b.on !== 'boolean') return json(res, 400, { ok: false, error: '잘못된 요청' });
        await service.setAlert(hook[1], b.key, b.on);
        return json(res, 200, { ok: true });
      }
      // 확인은 몇 분 걸릴 수 있어 바로 답하고 뒤에서 한다
      if (env.AUTO) service.refresh(/^[\w.-]{1,20}$/.test(b.symbol || '') ? b.symbol : null).catch((e) => console.log(`확인 요청 실패: ${e.message}`));
      return json(res, 202, { ok: true });
    }
    if (!authorized(req)) return json(res, 401, { ok: false, error: '인증이 필요합니다. README 의 접속 명령을 사용하세요.' });
    if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, { ok: true, data: await view() });
    if (req.method !== 'POST' || !/^application\/json/.test(req.headers['content-type'] || '')) return res.writeHead(405).end();

    const b = await body(req);
    const m = url.pathname.match(/^\/api\/(stocks|proposals)\/([\w.-]+)\/(save|draft|consult|alert|order|approve|reject)$/);
    if (m?.[1] === 'stocks' && m[3] === 'save') { await service.update(m[2], b); return json(res, 200, { ok: true }); }
    if (m?.[1] === 'stocks' && (m[3] === 'alert' || m[3] === 'order')) { await service[m[3] === 'alert' ? 'setAlert' : 'setOrder'](m[2], String(b.key), b.on === true); return json(res, 200, { ok: true }); }
    if (m?.[1] === 'stocks' && m[3] === 'draft') { await service.draft(m[2]); return json(res, 200, { ok: true }); }
    if (m?.[1] === 'stocks' && m[3] === 'consult') { await service.consult(m[2]); return json(res, 200, { ok: true, message: '상담을 시작했습니다. 다음 확인 때 조건을 자동으로 추출합니다.' }); }
    if (m?.[1] === 'proposals' && m[3] === 'approve') return json(res, 200, await service.approve(m[2]));
    if (m?.[1] === 'proposals' && m[3] === 'reject') return json(res, 200, await service.reject(m[2]));
    if (url.pathname === '/api/run') return json(res, 200, await service.run());
    if (url.pathname === '/api/stop') {
      if (b.stopped) await writeFile(STOP_FILE(), new Date().toISOString());
      else await unlink(STOP_FILE()).catch((e) => { if (e.code !== 'ENOENT') throw e; });
      return json(res, 200, { ok: true });
    }
    res.writeHead(404).end();
  } catch (e) {
    console.log(`${req.method} ${req.url.split('?')[0]}: ${e.message}`);
    if (!res.headersSent) json(res, 200, { ok: false, error: e.message });
  }
}).listen(env.PORT, env.HOST, () => console.log(`tosswatch: http://${env.HOST}:${env.PORT}/`));

if (env.AUTO) {
  const tick = () => service.tick().catch((e) => console.log(`정기 확인 실패: ${e.message}`));
  setTimeout(tick, 5_000);
  setInterval(tick, 10 * 60_000);
}
