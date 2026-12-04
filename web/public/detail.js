// 보유 종목 화면(#stock/<종목코드>): 감시 조건·알림 이력(watch)과 상담 이력(analyst). 여기서 바꾸는 것은 알림 켜고 끄기뿐이다.
const SD_STATUS = { pending: '승인 대기', simulated: '모의 기록', sending: '전송 중', sent: '주문 접수', unknown: '결과 확인 필요', rejected: '거절', expired: '만료' };
const SD_SIGNAL = { bullish: '강세', neutral: '중립', bearish: '약세' };
const SD_OP = { '>=': '이상', '<=': '이하', '>': '초과', '<': '미만' };
const SD_MET = { true: ['met', '✓ 충족'], false: ['unmet', '✕ 미충족'], null: ['wait', '⏳ 발표 대기'] };
const SD_MAX_CONSULTS = 5;
let sdTurn = 0; // 다른 종목을 연 뒤에 도착한 응답은 버린다
let sdSymbol = null;

const sdWhen = (iso) => new Date(iso).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' });
const sdEmpty = (text) => `<div class="empty">${esc(text)}</div>`;
const sdUnit = (metric, market) => (/Margin|Ratio|YoY|QoQ/.test(metric) ? '%' : market === 'us' ? '백만 USD' : '억원');
const sdPill = (met) => `<span class="sd-pill ${SD_MET[met][0]}">${SD_MET[met][1]}</span>`;
const sdLinks = (urls) => (urls || []).map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">출처${i + 1}</a>`).join(' ');

function sdSummary(d) {
  const watched = d.lines.filter((l) => l.on);
  const side = (s) => { const x = watched.filter((l) => l.side === s); return `${x.filter((l) => l.met === true).length}/${x.length}`; };
  const stat = (label, value, note) => `<div class="stat"><span>${label}</span><b>${value}</b><small>${note}</small></div>`;
  return [
    stat('매수 조건 충족', side('add'), '알림을 켠 조건 중'),
    stat('매도 조건 충족', side('reduce'), '알림을 켠 조건 중'),
    stat('발표 대기', watched.filter((l) => l.met === null).length, '발표되면 판정'),
    stat('확인 불가', d.unknown.length, '알림 제외'),
  ].join('');
}

// 숫자 조건: 실제 값과 기준을 같은 눈금에 놓는다
function sdMeter(l, market) {
  if (l.actual == null) return '';
  const max = Math.max(Math.abs(l.actual), Math.abs(l.value)) * 1.15;
  const unit = sdUnit(l.metric, market);
  const bar = max > 0 && l.actual >= 0 && l.value >= 0
    ? `<div class="sd-meter" aria-hidden="true"><i class="${SD_MET[l.met][0]}" style="width:${l.actual / max * 100}%"></i><em style="left:${l.value / max * 100}%"></em></div>` : '';
  return `${bar}<div class="sd-nums">실제 <b>${num(l.actual)}${unit}</b> (${esc(l.actualPeriod)}) · 기준 ${num(l.value)}${unit} ${SD_OP[l.op]}</div>`;
}

function sdLine(l, market) {
  const opinions = l.members.map((m) => `<li><b>${esc(m.member)}</b> ${esc(m.text)}
    ${l.metric === 'custom' ? '' : `<span class="badge">${num(m.value)} ${SD_OP[m.op]}${m.stated ? '' : ' · 추정값(평균 제외)'}</span>`}
    ${l.ai ? sdPill(m.met) : ''}
    ${m.result?.ai && m.result.note ? `<small>AI 판정 · ${esc(m.result.note)} ${sdLinks(m.result.sources)}</small>` : ''}</li>`).join('');
  return `<article class="sd-line${l.on ? '' : ' off'}">
    <div class="sd-line-head">${l.on ? sdPill(l.met) : '<span class="sd-pill">알림 꺼짐</span>'}
      <b>${esc(l.label)}</b>
      <label class="sd-switch"><input type="checkbox" role="switch" data-key="${esc(l.key)}"${l.on ? ' checked' : ''}><span>알림</span></label></div>
    ${l.metric === 'custom' ? `<div class="sd-texts">${l.members.map((m) => `<div>· ${esc(m.text)}</div>`).join('')}</div>` : ''}
    ${l.ai ? `<div class="sd-nums">${l.judged ? `판정한 의견 ${l.judged}건 중 <b>${l.yes}건 충족</b>` : '아직 판정할 자료가 없습니다'}</div>` : sdMeter(l, market) || `<div class="sd-nums">${esc(l.note || '아직 판정 전입니다')}</div>`}
    ${l.estimated ? '<div class="sd-nums">위원이 숫자를 말하지 않아 <b>추정 기준</b>입니다</div>' : ''}
    ${l.order ? '<span class="badge run">주문 반영</span>' : ''}
    <details><summary>위원 의견 ${l.members.length}건</summary><ul>${opinions}</ul></details>
  </article>`;
}

// 분기 값 하나에 차트 하나(축 하나). 점선은 알림을 켠 조건의 기준.
function sdPlot(title, unit, quarters, key, lines, bars) {
  const points = quarters.filter((q) => q[key] != null);
  if (points.length < 2) return '';
  const marks = lines.filter((l) => l.on && l.metric === key && l.value != null);
  const values = [...points.map((q) => q[key]), ...marks.map((l) => l.value)];
  const lo = bars ? Math.min(0, ...values) : Math.min(...values), hi = Math.max(...values);
  const pad = (hi - lo || 1) * 0.15;
  const min = bars ? lo : lo - pad, max = hi + pad;
  const W = 360, H = 170, top = 16, bottom = 24, step = W / points.length;
  const x = (i) => step * (i + 0.5);
  const y = (v) => top + (max - v) / (max - min) * (H - top - bottom);
  const label = (q) => `${q.period.slice(2)}${q.estimate ? '(추정)' : ''}`;
  const tip = (q) => `<title>${label(q)} ${title} ${num(q[key])}${unit}</title>`;
  const body = bars
    ? points.map((q, i) => `<rect class="${q.estimate ? 'est' : ''}" x="${x(i) - 14}" y="${y(Math.max(q[key], 0))}" width="28" height="${Math.max(Math.abs(y(q[key]) - y(0)), 1)}" rx="4">${tip(q)}</rect>`).join('')
    : `<polyline points="${points.map((q, i) => `${x(i)},${y(q[key])}`).join(' ')}"/>${points.map((q, i) => `<circle class="${q.estimate ? 'est' : ''}" cx="${x(i)}" cy="${y(q[key])}" r="5">${tip(q)}</circle>`).join('')}`;
  const rules = marks.map((l) => `<line class="${l.side}" x1="0" x2="${W}" y1="${y(l.value)}" y2="${y(l.value)}"/><text class="rule" x="${l.side === 'add' ? 2 : W - 2}" y="${y(l.value) - 4}" text-anchor="${l.side === 'add' ? 'start' : 'end'}">${l.side === 'add' ? '매수' : '매도'} ${num(l.value)}${l.period ? ` (${l.period.slice(2)})` : ''}</text>`).join('');
  const axis = points.map((q, i) => `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${label(q)}</text><text class="value" x="${x(i)}" y="${y(q[key]) - 9}" text-anchor="middle">${num(q[key], 1)}</text>`).join('');
  return `<figure class="sd-chart"><figcaption>${title} (${unit})</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title} 분기 추이">${body}${rules}${axis}</svg></figure>`;
}

function sdChart(d) {
  const plots = [
    sdPlot('매출액', sdUnit('revenue', d.market), d.quarters, 'revenue', d.lines, true),
    sdPlot('영업이익률', '%', d.quarters, 'operatingMargin', d.lines, false),
  ].join('');
  if (!plots) return '';
  const rows = d.quarters.map((q) => `<tr><td>${esc(q.period)}${q.estimate ? ' (추정)' : ''}</td><td class="n">${num(q.revenue)}</td><td class="n">${num(q.operatingProfit)}</td><td class="n">${num(q.operatingMargin)}</td><td class="n">${num(q.debtRatio)}</td></tr>`).join('');
  return `${plots}<details><summary>표로 보기</summary><div class="table-wrap"><table><thead><tr><th>분기</th><th class="n">매출액</th><th class="n">영업이익</th><th class="n">이익률%</th><th class="n">부채비율%</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
}

function sdUnknown(list) {
  return list.map((c) => `<div class="sd-row"><span class="${c.side === 'add' ? 'up' : 'down'}">${c.side === 'add' ? '매수' : '매도'}</span> <b>${esc(c.text)}</b>
    <small>${esc(c.member)}${c.note ? ` · ${esc(c.note)}` : ''}</small>
    <div class="sd-chips">${c.searches.map((q) => `<a href="https://search.naver.com/search.naver?where=news&query=${encodeURIComponent(q)}" target="_blank" rel="noopener noreferrer">🔍 ${esc(q)}</a>`).join('')}</div></div>`).join('');
}

function sdAlerts(d) {
  const items = [
    ...d.alerts.map((a) => ({ at: a.at, head: a.title, sub: `${a.body}${a.sent ? '' : ' · 푸시 전송 실패'}` })),
    ...d.proposals.map((p) => ({ at: p.createdAt, head: `주문 제안: ${p.side === 'sell' ? '매도' : '매수'} ${p.qty}주 · ${SD_STATUS[p.status] || p.status}`, sub: `비중 ${p.currentPct}% → ${p.targetPct}% · 가격 ${num(p.price)}` })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return items.length ? items.map((x) => `<div class="sd-row">${esc(x.head)}<small>${sdWhen(x.at)} · ${esc(x.sub)}</small></div>`).join('') : sdEmpty('아직 알림이 없습니다');
}

function sdRender(r) {
  const ok = r.ok;
  const d = r.data;
  if (!ok) {
    $('#sd-summary').innerHTML = '';
    for (const id of ['#sd-add', '#sd-reduce', '#sd-alerts']) $(id).innerHTML = `<div class="err">${esc(r.error)}</div>`;
    return;
  }
  // 펼쳐 둔 의견은 다시 그려도 열어 둔다
  const open = new Set([...document.querySelectorAll('#view-stock .sd-line details[open]')].map((el) => el.closest('.sd-line').querySelector('input').dataset.key));
  const weights = d.weights ? `목표 비중 축소 ${d.weights.reduce}% / 기본 ${d.weights.base}% / 추가 ${d.weights.add}% · ` : '';
  $('#sd-status').innerHTML = `${esc(weights)}마지막 확인 ${d.lastRunAt ? sdWhen(d.lastRunAt) : '없음'} · 서술 조건은 매월 1일 공시·분기보고서·기사로 확인합니다.${d.error ? `<div class="err">${esc(d.error)}</div>` : ''}`;
  $('#sd-summary').innerHTML = sdSummary(d);
  const chart = sdChart(d);
  $('#sd-chart').innerHTML = chart;
  $('#sd-chart-panel').hidden = !chart;
  for (const side of ['add', 'reduce']) {
    const lines = d.lines.filter((l) => l.side === side);
    $(`#sd-${side}`).innerHTML = lines.length ? lines.map((l) => sdLine(l, d.market)).join('') : sdEmpty(d.conditions.length ? '해당하는 조건이 없습니다' : '아직 조건이 없습니다. 종목 상담을 하면 자동으로 뽑습니다.');
  }
  document.querySelectorAll('#view-stock .sd-line').forEach((el) => { if (open.has(el.querySelector('input').dataset.key)) el.querySelector('details').open = true; });
  $('#sd-unknown').innerHTML = sdUnknown(d.unknown);
  $('#sd-unknown-panel').hidden = !d.unknown.length;
  $('#sd-alerts').innerHTML = sdAlerts(d);
}

// 상담 1건: 위원이 말한 "어떤 조건에서 바꾸겠다"와 결론
function sdConsult(c, open) {
  const views = (c.opinions || []).filter((o) => !o.abstained).map((o) => {
    const points = (o.points || []).filter((p) => p.kind === 'condition' || p.kind === 'verdict');
    return `<div class="sd-row"><b>${esc(o.label)}</b> · ${SD_SIGNAL[o.signal] || ''} ${num(o.confidence, 0)}${points.map((p) => `<small>${p.kind === 'condition' ? '조건' : '결론'}: ${esc(p.text)}</small>`).join('')}</div>`;
  }).join('');
  return `<details${open ? ' open' : ''}><summary>${sdWhen(c.createdAt)} · ${SD_SIGNAL[c.consensus?.stance] || '결과 없음'}</summary>${views}<p><a href="#consult/${esc(c.id)}">상담 전체 보기</a></p></details>`;
}

async function sdConsults(symbol) {
  const list = await api('consults');
  if (!list.ok) return `<div class="err">${esc(list.error)}</div>`;
  const ids = list.data.find((x) => x.symbol === symbol)?.ids || [];
  if (!ids.length) return `${sdEmpty('이 종목의 상담이 없습니다')}<p><a class="primary sd-cta" href="#consult">상담하기</a></p>`;
  const found = (await Promise.all(ids.slice(0, SD_MAX_CONSULTS).map((id) => api(`consults/${encodeURIComponent(id)}`)))).filter((r) => r.ok);
  return found.length ? found.map((r, i) => sdConsult(r.data, i === 0)).join('') : '<div class="err">상담을 불러오지 못했습니다</div>';
}

const sdLoad = async (symbol, turn) => {
  const r = await api(`watch/${encodeURIComponent(symbol)}`);
  if (turn === sdTurn) sdRender(r);
  return r;
};

// 거래 기록: 매도마다 짝지은 저가 매수분 대비 수익률과 평균법 수익률을 함께 보여 준다
function sdTrades(r) {
  if (!r.ok) return `<div class="err">${esc(r.error)}</div>`;
  const warn = (text) => `<div class="err">${esc(text)}</div>`;
  const stale = r.syncError ? warn(`새 체결을 가져오지 못해 저장된 기록을 보여 줍니다: ${friendly(r.syncError)}`) : '';
  const d = r.data;
  if (!d) return `${stale}${sdEmpty('체결 기록이 없습니다')}`;
  const money = (v) => (v == null ? '-' : d.currency === 'USD' ? `$${num(v, 2)}` : krw(v));
  const ret = (v) => `<span class="${sign(v)}">${pct(v)}</span>`;
  const stat = (label, value, note, tone = '') => `<div class="stat"><span>${label}</span><b class="${tone}">${value}</b><small>${note}</small></div>`;
  const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map(([h, n]) => `<th${n ? ' class="n"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;

  const mismatch = d.heldQuantity != null && Math.abs(d.heldQuantity - d.quantity) > 1e-6
    ? warn(`기록으로 계산한 잔량 ${num(d.quantity, 6)}주가 실제 잔고 ${num(d.heldQuantity, 6)}주와 다릅니다(입출고·분할 등). 수익률을 확인해 주세요.`) : '';
  const stats = `<div class="stats">${[
    stat('남은 수량', `${num(d.quantity, 6)}주`, '기록 기준'),
    stat('평단가', money(d.averagePrice), '평균법'),
    stat('남은 매수분 평균', money(d.lotAveragePrice), '저가부터 매도한 기준'),
    stat('남은 최저 매수가', money(d.lowestPrice), '다음 매도에 짝지을 가격'),
    stat('누적 실현손익', signed(d.realized, money), '저가 매칭 · 세전', sign(d.realized)),
  ].join('')}</div>`;

  const lots = d.lots.length ? `<h3>남은 매수분</h3>${table([['매수일'], ['매수가', 1], ['남은 수량', 1], ['현재가 대비', 1]],
    [...d.lots].sort((a, b) => a.price - b.price).map((l) => `<tr><td>${esc(l.date)}</td><td class="n">${money(l.price)}</td><td class="n">${num(l.left, 6)}</td><td class="n">${ret(d.currentPrice ? (d.currentPrice / l.price - 1) * 100 : null)}</td></tr>`).join(''))}` : '';

  const matches = (t) => `${t.matches.map((m) => `<div>${esc(m.date)} 매수 ${money(m.price)} × ${num(m.qty, 6)}주 → ${ret(m.rate)}</div>`).join('')}${t.unmatched ? `<div>매수 기록 없음 ${num(t.unmatched, 6)}주 (수익률에서 제외)</div>` : ''}`;
  const history = table([['날짜'], ['구분'], ['수량', 1], ['체결가', 1], ['저가 매수 대비', 1], ['평단가 대비', 1]],
    [...d.rows].reverse().map((t) => `<tr><td>${esc(t.date)}</td><td class="${t.side === 'buy' ? 'up' : 'down'}">${SIDE[t.side]}</td><td class="n">${num(t.qty, 6)}</td><td class="n">${money(t.price)}</td>${t.side === 'sell'
      ? `<td class="n">${ret(t.lotRate)}</td><td class="n">${ret(t.averageRate)}</td></tr><tr class="sd-match"><td colspan="6">${matches(t)}</td></tr>`
      : '<td></td><td></td></tr>'}`).join(''));

  return `${stale}${mismatch}${stats}${lots}<h3>매수·매도 내역</h3>${history}`;
}

async function showStock() {
  const [tab, raw] = location.hash.slice(1).split('/');
  if (tab !== 'stock' || !/^[A-Za-z0-9.-]{1,20}$/.test(raw || '')) return;
  const turn = ++sdTurn;
  sdSymbol = raw;
  window.scrollTo({ top: 0 });
  $('#sd-head').innerHTML = `<h2 id="sd-title">${esc(raw)}</h2><div id="sd-status" class="sub">불러오는 중…</div>`;
  for (const id of ['#sd-summary', '#sd-chart', '#sd-add', '#sd-reduce', '#sd-unknown', '#sd-alerts', '#sd-consults', '#sd-trades']) $(id).innerHTML = '';
  $('#sd-chart-panel').hidden = $('#sd-unknown-panel').hidden = true;
  await Promise.all([
    sdLoad(raw, turn).then((r) => { if (turn === sdTurn && r.data?.name) $('#sd-title').textContent = `${r.data.name} (${raw})`; }),
    api(`trades/${encodeURIComponent(raw)}`).then((r) => {
      if (turn !== sdTurn) return;
      $('#sd-trades').innerHTML = sdTrades(r);
      // 감시 대상이 아닌 종목은 거래 기록의 이름을 쓴다
      if (r.data?.name && $('#sd-title').textContent === raw) $('#sd-title').textContent = `${r.data.name} (${raw})`;
    }),
    sdConsults(raw).then((html) => { if (turn === sdTurn) $('#sd-consults').innerHTML = html; }),
  ]);
}

$('#positions tbody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr.pick');
  if (tr) location.hash = `#stock/${tr.dataset.symbol}`;
});

$('#view-stock').addEventListener('change', async (e) => {
  const box = e.target.closest('input[data-key]');
  if (!box) return;
  const symbol = sdSymbol, turn = sdTurn;
  box.disabled = true;
  let r;
  try {
    r = await (await fetch(`./api/watch/${encodeURIComponent(symbol)}/alert`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-watch-toggle': '1' }, body: JSON.stringify({ key: box.dataset.key, on: box.checked }) })).json();
  } catch { r = { ok: false, error: '서버에 연결할 수 없습니다' }; }
  if (!r.ok) alert(r.error);
  const title = $('#sd-title').textContent;
  await sdLoad(symbol, turn);
  if (turn === sdTurn) $('#sd-title').textContent = title;
});

window.addEventListener('hashchange', showStock);
showStock();
