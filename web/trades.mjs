// 체결 기록과 일별 잔고를 로컬에 누적한다. tossctl 은 조회 명령만 쓴다.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { matchLots } from './lots.mjs';

const PAGE_SIZE = 100;
const MAX_PAGES = 100;

export const shortCode = (symbol) => String(symbol || '').replace(/^A(?=[0-9A-Z]{6}$)/, '');

// 체결 수량이 없는 주문(실패·취소·거부)은 null. 미국 주식의 최상위 가격은 원화 환산값이라 달러 값을 쓴다.
export function toTrade(o) {
  const usd = o.market === 'us';
  const price = usd ? o.raw?.averageExecutionPrice?.usd : o.average_execution_price;
  if (!(o.filled_quantity > 0) || !(price > 0)) return null;
  return {
    id: o.id, symbol: shortCode(o.symbol), code: o.raw?.stockCode || o.symbol, name: o.name || o.symbol,
    side: String(o.side).toLowerCase(), qty: o.filled_quantity, price, currency: usd ? 'USD' : 'KRW',
    date: o.order_date, at: o.submitted_at || o.order_date,
  };
}

const kstDate = (now) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const sameStock = (trade, p) => p.product_code === trade.code || shortCode(p.symbol) === trade.symbol;

export function createTradeStore({ dir, run }) {
  const tradesFile = path.join(dir, 'trades.json');
  const balancesFile = path.join(dir, 'balances.json');

  // 파일이 없을 때만 빈 값. 깨진 파일은 오류로 두어 덮어쓰지 않는다.
  const load = async (file, empty) => {
    try { return JSON.parse(await readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return empty; throw e; }
  };
  const save = async (file, value) => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(`${file}.tmp`, JSON.stringify(value, null, 1), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  };

  // 최신순 페이지를 읽다가 새로 바뀐 것이 없는 페이지에서 멈춘다. 처음에는 전체를 읽는다.
  // 중간에 실패하면 저장하지 않아, 빠진 구간이 생기지 않는다.
  async function sync() {
    const byId = new Map((await load(tradesFile, [])).map((t) => [t.id, t]));
    let changed = false;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const r = await run(['orders', 'completed', '--all-dates', '--size', String(PAGE_SIZE), '--page', String(page)]);
      if (!r.ok || !Array.isArray(r.data)) return { ok: false, error: r.error || '체결 내역 형식이 다릅니다' };
      let fresh = 0;
      for (const trade of r.data.map(toTrade).filter(Boolean)) {
        if (JSON.stringify(byId.get(trade.id)) === JSON.stringify(trade)) continue;
        byId.set(trade.id, trade);
        fresh++;
      }
      changed ||= fresh > 0;
      if (r.data.length < PAGE_SIZE || (!fresh && r.data.some((o) => byId.has(o.id)))) break;
    }
    if (changed) await save(tradesFile, [...byId.values()]);
    return { ok: true };
  }

  // 하루 1건(그날의 마지막 조회)
  async function saveBalance(positions, now = Date.now()) {
    const all = await load(balancesFile, {});
    all[kstDate(now)] = { savedAt: new Date(now).toISOString(), positions };
    await save(balancesFile, all);
  }

  // 거래한 적 있는 종목과 재계산한 잔량
  async function symbols() {
    const groups = Map.groupBy(await load(tradesFile, []), (t) => t.symbol);
    return [...groups].map(([symbol, list]) => ({ symbol, name: list[0].name, quantity: matchLots(list).quantity }));
  }

  // positions 가 없으면(조회 실패) 잔고 대조를 건너뛴다
  async function detail(symbol, positions) {
    const list = (await load(tradesFile, [])).filter((t) => t.symbol === symbol);
    if (!list.length) return null;
    const result = matchLots(list);
    const held = positions?.find((p) => sameStock(list[0], p));
    const usd = list[0].currency === 'USD';
    return {
      symbol, name: list[0].name, currency: list[0].currency, ...result,
      currentPrice: (usd ? held?.current_price_usd : held?.current_price) ?? null,
      heldQuantity: positions ? held?.quantity ?? 0 : null,
    };
  }

  return { sync, saveBalance, symbols, detail };
}
