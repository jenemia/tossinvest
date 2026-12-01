// 상대 경로로만 호출한다(Funnel 하위 경로 /stocks/ 에서 동작해야 함).
const $ = (s) => document.querySelector(s);
// PDF 인쇄용 화면(pdf.mjs 가 ?print=1 로 연다). 계좌 조회는 하지 않고 style.css 의 .print 규칙을 쓴다.
const PRINT = new URLSearchParams(location.search).has('print');
document.documentElement.classList.toggle('print', PRINT);
const friendly = (e) => (/no active session|status 40[013]|expired/i.test(e || '') ? '토스증권 로그인 후 표시됩니다' : e);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const krw = (v) => (v == null || isNaN(v) ? '-' : Math.round(v).toLocaleString('ko-KR') + '원');
const num = (v, d = 2) => (v == null || isNaN(v) ? '-' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d }));
const sign = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
const pct = (v) => (v == null || !isFinite(v) ? '-' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`);
const signed = (v, f = krw) => (v == null || isNaN(v) ? '-' : (v > 0 ? '+' : '') + f(v));

async function api(id, fresh) {
  try {
    const r = await fetch(`./api/${id}${fresh ? '?fresh=1' : ''}`, { cache: 'no-store' });
    return await r.json();
  } catch (e) {
    return { ok: false, error: '서버에 연결할 수 없습니다' };
  }
}

// 배열이 바로 오든 {xxx:[...]} 로 감싸져 오든 꺼낸다.
const listOf = (data, ...keys) => {
  if (Array.isArray(data)) return data;
  for (const k of keys) if (Array.isArray(data?.[k])) return data[k];
  return [];
};

function renderSummary(r) {
  const el = $('#summary');
  if (!r.ok) { el.innerHTML = `<div class="card"><div class="label">계좌 요약</div><div class="err">${esc(friendly(r.error))}</div></div>`; return; }
  const s = r.data;
  const rate = (s.profit_rate ?? 0) * 100;
  const cards = [
    ['총 자산', krw(s.total_asset_amount), ''],
    ['평가 손익', `<span class="${sign(s.evaluated_profit_amount)}">${signed(s.evaluated_profit_amount)}</span>`, `<span class="${sign(rate)}">${pct(rate)}</span>`],
    ['주문 가능 (원화)', krw(s.orderable_amount_krw), ''],
    ['주문 가능 (달러)', s.orderable_amount_usd ? '$' + num(s.orderable_amount_usd) : '-', ''],
  ];
  for (const [k, m] of Object.entries(s.markets || {})) {
    const mr = (m.profit_rate ?? 0) * 100;
    cards.push([`${m.market || k} 평가금액`, krw(m.evaluated_amount), `<span class="${sign(m.evaluated_profit_amount)}">${signed(m.evaluated_profit_amount)} (${pct(mr)})</span>`]);
  }
  el.innerHTML = cards.map(([l, v, sub]) => `<div class="card"><div class="label">${l}</div><div class="value">${v}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`).join('');
}

function renderList(sel, r, keys, row) {
  const el = $(sel);
  if (!r.ok) { el.innerHTML = `<div class="err">${esc(friendly(r.error))}</div>`; return; }
  const items = listOf(r.data, ...keys);
  el.innerHTML = items.length ? items.map(row).join('') : '<div class="empty">데이터 없음</div>';
}

const indexRow = (x) => {
  const prev = x.base || (x.latest - (x.change || 0));
  const rate = prev ? ((x.change || 0) / prev) * 100 : null;
  return `<div class="item"><span>${esc(x.name)}</span><span>${num(x.latest)} <span class="${sign(x.change)}">${pct(rate)}</span></span></div>`;
};
const fxRow = (x) => {
  const ch = x.base ? x.close - x.base : null;
  const rate = x.base ? (ch / x.base) * 100 : null;
  return `<div class="item"><span>${esc(x.name || x.code)}</span><span>${num(x.close)} <span class="${sign(ch)}">${pct(rate)}</span></span></div>`;
};

function renderPositions(r) {
  const tb = $('#positions tbody');
  if (!r.ok) { tb.innerHTML = `<tr><td colspan="8" class="err">${esc(friendly(r.error))}</td></tr>`; $('#pos-count').textContent = ''; return; }
  const items = listOf(r.data, 'positions', 'items').sort((a, b) => (b.market_value || 0) - (a.market_value || 0));
  $('#pos-count').textContent = items.length ? `${items.length}개` : '';
  if (!items.length) { tb.innerHTML = '<tr><td colspan="8" class="empty">보유 종목이 없습니다</td></tr>'; return; }
  tb.innerHTML = items.map((p) => {
    const cost = (p.market_value || 0) - (p.unrealized_pnl || 0);
    const rate = cost ? (p.unrealized_pnl / cost) * 100 : null;
    const prevVal = (p.market_value || 0) - (p.daily_profit_loss || 0);
    const dRate = prevVal && p.daily_profit_loss != null ? (p.daily_profit_loss / prevVal) * 100 : null;
    const usd = p.current_price_usd ? ` <small>$${num(p.current_price_usd)}</small>` : '';
    return `<tr>
      <td class="name">${esc(p.name || p.symbol)}<small>${esc(p.symbol)}</small></td>
      <td class="n">${num(p.quantity, 6)}</td>
      <td class="n">${krw(p.average_price)}</td>
      <td class="n">${krw(p.current_price)}${usd}</td>
      <td class="n">${krw(p.market_value)}</td>
      <td class="n ${sign(p.unrealized_pnl)}">${signed(p.unrealized_pnl)}</td>
      <td class="n ${sign(rate)}">${pct(rate)}</td>
      <td class="n ${sign(p.daily_profit_loss)}">${p.daily_profit_loss != null ? `${signed(p.daily_profit_loss)} (${pct(dRate)})` : '-'}</td>
    </tr>`;
  }).join('');
}

const SIDE = { buy: '매수', sell: '매도', BUY: '매수', SELL: '매도' };
function renderOrders(r) {
  const tb = $('#orders tbody');
  if (!r.ok) { tb.innerHTML = `<tr><td colspan="7" class="err">${esc(friendly(r.error))}</td></tr>`; return; }
  const items = listOf(r.data, 'orders', 'items');
  if (!items.length) { tb.innerHTML = '<tr><td colspan="7" class="empty">주문 내역이 없습니다</td></tr>'; return; }
  tb.innerHTML = items.slice(0, 30).map((o) => `<tr>
    <td class="name">${esc(o.name || o.symbol)}<small>${esc(o.symbol)}</small></td>
    <td class="${o.side?.toLowerCase() === 'buy' ? 'up' : 'down'}">${esc(SIDE[o.side] || o.side || '-')}</td>
    <td>${esc(o.status || '-')}</td>
    <td class="n">${num(o.quantity, 6)}</td>
    <td class="n">${num(o.filled_quantity, 6)}</td>
    <td class="n">${num(o.price)}</td>
    <td>${esc(o.order_date || (o.submitted_at || '').slice(0, 10) || '-')}</td>
  </tr>`).join('');
}

let busy = false;
async function load(fresh = false) {
  if (busy) return;
  busy = true; $('#refresh').disabled = true;
  const status = await api('status', fresh);
  const active = status.ok && status.data?.active && !status.data?.expired;
  $('#login').hidden = active;
  if (!active) $('#login-detail').textContent = status.ok ? (status.data?.expired ? '세션이 만료되었습니다.' : '저장된 세션이 없습니다.') : status.error;

  const [summary, positions, index, fx, orders] = await Promise.all(
    ['summary', 'positions', 'index', 'fx', 'pending'].map((id) => api(id, fresh)));
  renderSummary(summary);
  renderPositions(positions);
  renderList('#index', index, ['indices'], indexRow);
  renderList('#fx', fx, ['rates'], fxRow);
  renderOrders(orders);
  $('#updated').textContent = `갱신 ${new Date().toLocaleTimeString('ko-KR')}`;
  busy = false; $('#refresh').disabled = false;
}

$('#refresh').addEventListener('click', () => load(true));
if (!PRINT) {
  load();
  // 화면이 보일 때만 1분마다 갱신
  setInterval(() => { if (!document.hidden && currentTab() === 'home') load(); }, 60_000);
}
