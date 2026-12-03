// tossctl 호출. 조회와 주문(미리보기 → confirm 토큰 → 실행)을 이 파일에서만 한다.
import { execFile } from 'node:child_process';
import { env } from './config.mjs';

function run(args) {
  return new Promise((resolve, reject) => {
    execFile(env.TOSSCTL, [...args, '--output', 'json'], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || stdout || err.message).trim().split('\n')[0]));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`JSON 파싱 실패: ${stdout.slice(0, 120)}`)); }
    });
  });
}
const listOf = (d, ...keys) => (Array.isArray(d) ? d : keys.map((k) => d?.[k]).find(Array.isArray) || []);

export function normalizeHolding(p) {
  const market = String(p.market_type || '').startsWith('KR') ? 'kr' : String(p.market_type || '').startsWith('US') ? 'us' : null;
  const symbol = market === 'kr' ? String(p.symbol).replace(/^A(?=[0-9A-Z]{6}$)/, '') : String(p.symbol);
  return { symbol, market, name: p.name || symbol, quantity: Number(p.quantity), priceKrw: Number(p.current_price), priceUsd: Number(p.current_price_usd) || null, valueKrw: Number(p.market_value) };
}

export const toss = {
  holdings: async () => listOf(await run(['portfolio', 'positions']), 'positions', 'items').map(normalizeHolding),
  summary: () => run(['account', 'summary']),
  quote: (symbol) => run(['quote', 'get', symbol]),
  pending: async () => listOf(await run(['orders', 'list']), 'orders', 'items'),
  // auth status 는 JSON 이 아닌 환경이 있어 계좌 조회 성공 여부로 판단한다
  async session() {
    try { await run(['account', 'summary']); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  },
  orderArgs: (o) => ['--symbol', o.symbol, '--market', o.market, '--side', o.side, '--type', 'limit', '--qty', String(o.qty), '--price', String(o.price), '--client-order-id', o.id],
  preview: (o) => run(['order', 'preview', ...toss.orderArgs(o)]),
  place: (o, token) => run(['order', 'place', ...toss.orderArgs(o), '--execute', '--confirm', token]),
};
