// 주문 제안과 승인. 사람이 승인해야만 주문하며, 승인 시점에 한도·보유·가격을 다시 확인한다.
import { access } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { env } from './config.mjs';

export const dayKST = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const exists = (f) => access(f).then(() => true, () => false);
export const STOP_FILE = () => path.join(env.DATA_DIR, 'STOP');

// swingbot 이 실계좌로 들고 있는 종목. 일지가 있는데 못 읽으면 예외(주문 차단).
export async function swingSymbols(file = env.SWING_JOURNAL) {
  if (!(await exists(file))) return [];
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("SELECT DISTINCT symbol FROM positions WHERE mode='live' AND status IN ('PENDING','OPEN')").all().map((r) => String(r.symbol)); }
  finally { db.close(); }
}

export function newProposal({ holding, plan, price, signal, hours, now = new Date() }) {
  return {
    id: `watch-${randomBytes(10).toString('hex')}`, status: 'pending',
    symbol: holding.symbol, name: holding.name, market: holding.market,
    side: plan.side, qty: plan.qty, price, currentPct: plan.currentPct, targetPct: plan.targetPct,
    fx: holding.market === 'us' ? holding.priceKrw / holding.priceUsd : 1,
    reasons: signal.hit.map((c) => `${c.member}: ${c.text}`),
    createdAt: now.toISOString(), expiresAt: new Date(+now + hours * 3600_000).toISOString(),
  };
}

const amountKrw = (p, price = p.price) => p.qty * price * p.fx;

// 승인해도 되는지 확인. 문제가 있으면 이유 문자열, 없으면 ''.
export function blockReason({ p, settings, all, holding, price, pending, excluded, stopped, now = new Date() }) {
  if (p.status !== 'pending') return '이미 처리한 제안입니다';
  if (new Date(p.expiresAt) <= now) return '제안 유효시간이 지났습니다';
  if (stopped) return '긴급 정지 상태입니다';
  if (excluded.includes(p.symbol)) return '주문 제외 종목입니다(설정 또는 스윙매매 보유)';
  if (!holding) return '지금 보유하지 않는 종목입니다';
  if (p.side === 'sell' && holding.quantity < p.qty) return `보유 수량(${holding.quantity})이 주문 수량보다 적습니다`;
  if (!(price > 0)) return '현재가를 확인하지 못했습니다';
  if (Math.abs(price / p.price - 1) * 100 > settings.maxPriceDriftPct) return `제안 뒤 가격이 ${settings.maxPriceDriftPct}% 넘게 움직였습니다`;
  if (pending.some((o) => String(o.symbol || '').replace(/^A/, '') === p.symbol)) return '같은 종목의 미체결 주문이 있습니다';
  const amount = amountKrw(p, price);
  if (!(amount <= settings.maxOrderKrw)) return `1건 한도 초과 (${Math.round(amount).toLocaleString('ko-KR')}원 > ${settings.maxOrderKrw.toLocaleString('ko-KR')}원)`;
  const today = all.filter((x) => x.mode === settings.mode && ['sending', 'sent', 'simulated', 'unknown'].includes(x.status) && dayKST(new Date(x.decidedAt)) === dayKST(now));
  if (today.length >= settings.maxDailyOrders) return `하루 주문 ${settings.maxDailyOrders}건 한도`;
  if (today.reduce((s, x) => s + x.amountKrw, 0) + amount > settings.maxDailyKrw) return '하루 주문 금액 한도 초과';
  return '';
}

// proposals: 전체 제안 배열(제자리 수정), save: 저장 함수
export function createApprover({ toss, loadSettings, save, proposals, swing = swingSymbols, allowLive = env.ALLOW_LIVE }) {
  let busy = false; // 승인은 한 번에 하나(한도 계산이 겹치지 않게)
  return async function approve(id) {
    if (busy) return { ok: false, error: '다른 주문을 처리 중입니다' };
    busy = true;
    try {
      const p = proposals().find((x) => x.id === id);
      if (!p) return { ok: false, error: '제안을 찾을 수 없습니다' };
      const settings = await loadSettings();
      const [holdings, quote, pending, swingHeld, stopped] = await Promise.all([toss.holdings(), toss.quote(p.symbol), toss.pending(), swing(), exists(STOP_FILE())]);
      const price = Number(quote?.last);
      const why = blockReason({ p, settings, all: proposals(), holding: holdings.find((h) => h.symbol === p.symbol), price, pending, stopped, excluded: [...settings.excludeSymbols, ...swingHeld] });
      if (why) return { ok: false, error: why };
      // 지정가는 승인 시점의 현재가(체결 가격이라 호가 단위에 맞는다)
      const order = { id: p.id, symbol: p.symbol, market: p.market, side: p.side, qty: p.qty, price };
      Object.assign(p, { mode: settings.mode, orderPrice: price, amountKrw: amountKrw(p, price), decidedAt: new Date().toISOString() });
      if (settings.mode !== 'live') {
        p.status = 'simulated';
        await save();
        return { ok: true, message: `모의 주문 기록 (@ ${price}). 실제 주문은 나가지 않았습니다.` };
      }
      if (!allowLive) return { ok: false, error: 'live 모드지만 WATCH_ALLOW_LIVE=1 이 없습니다' };
      const preview = await toss.preview(order);
      if (!preview?.mutation_ready || !preview.confirm_token) return { ok: false, error: `tossctl 이 주문을 허용하지 않습니다: ${(preview?.warnings || []).join(' ')}` };
      if (p.status !== 'pending') return { ok: false, error: '처리하는 사이에 제안이 만료됐습니다' };
      p.status = 'sending'; // 보내기 전에 저장해서 같은 제안이 두 번 나가지 않게 한다
      await save();
      try {
        p.response = await toss.place(order, preview.confirm_token);
        p.status = 'sent';
        return { ok: true, message: `지정가 주문 접수 (@ ${price}). 체결 여부는 토스 앱에서 확인하세요.` };
      } catch (e) {
        p.status = 'unknown'; // 접수됐을 수 있으므로 다시 시도하지 않는다
        p.error = e.message;
        return { ok: false, error: `주문 결과를 확인할 수 없습니다. 토스 앱에서 직접 확인하세요: ${e.message}` };
      } finally {
        await save();
      }
    } catch (e) {
      return { ok: false, error: e.message };
    } finally {
      busy = false;
    }
  };
}
