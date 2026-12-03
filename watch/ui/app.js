const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const won = (v) => `${Math.round(v).toLocaleString('ko-KR')}원`;
const STATUS = { pending: '승인 대기', simulated: '모의 기록', sending: '전송 중', sent: '주문 접수', unknown: '결과 확인 필요', rejected: '거절', expired: '만료' };
let S;
const dirty = new Set(); // 저장하지 않은 편집이 있는 종목은 다시 그리지 않는다

async function call(url, body) {
  try {
    const r = await (await fetch(url, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    return r;
  } catch { return { ok: false, error: '서버에 연결할 수 없습니다' }; }
}

const option = (v, label, now) => `<option value="${esc(v)}"${v === now ? ' selected' : ''}>${esc(label)}</option>`;
const metSpan = (v, other) => (v === true ? '<span style="color:#f04452">✓ 충족</span>' : v === false ? '<span style="color:#3182f6">✕ 미충족</span>' : other);
const resultText = (r) => {
  if (!r) return '<span class="sub">미판정</span>';
  const head = metSpan(r.met, '확인 불가');
  const links = (r.sources || []).map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noreferrer">출처${i + 1}</a>`).join(' ');
  return `${head}<div class="sub">${r.ai ? 'AI 판정 · ' : ''}${r.actual != null ? `실제 ${esc(r.actual)} ` : ''}${esc(r.period || '')} ${esc(r.note || '')} ${links}</div>`;
};

const row = (c) => `<tr data-id="${esc(c.id || '')}" data-member="${esc(c.member || '')}">
  <td><input type="checkbox" name="enabled"${c.enabled ? ' checked' : ''}></td>
  <td><select name="side">${option('add', '추가', c.side)}${option('reduce', '축소', c.side)}</select></td>
  <td><select name="metric">${Object.entries(S.metrics).map(([k, v]) => option(k, v, c.metric)).join('')}</select></td>
  <td><select name="op">${option('>=', '이상', c.op)}${option('<=', '이하', c.op)}${option('>', '초과', c.op)}${option('<', '미만', c.op)}</select> <input class="n" name="value" value="${esc(c.value ?? '')}"> <input class="n" name="period" placeholder="분기" value="${esc(c.period || '')}"></td>
  <td><input class="t" name="text" value="${esc(c.text || '')}"><div class="sub">${esc(c.member || '직접 입력')}</div></td>
  <td>${resultText(c.result)}</td>
  <td><button data-act="del" aria-label="삭제">×</button></td></tr>`;

const linesHtml = (lines = []) => (lines.length ? `<div class="table"><table><thead><tr><th>알림</th><th>주문 반영</th><th>구분</th><th>묶은 조건 (위원이 말한 값의 평균)</th><th>판정</th></tr></thead><tbody>${lines.map((l) => `<tr>
  <td><input type="checkbox" data-line="alert" value="${esc(l.key)}"${l.on ? ' checked' : ''}></td>
  <td><input type="checkbox" data-line="order" value="${esc(l.key)}"${l.order ? ' checked' : ''}${l.on ? '' : ' disabled'}></td>
  <td>${l.side === 'add' ? '매수' : '매도'}</td>
  <td>${esc(l.label)}${l.estimated ? ' <span class="sub">추정 기준</span>' : ''} <span class="sub">${esc(l.members.map((m) => m.member).join(', '))}</span></td>
  <td>${metSpan(l.met, '발표 대기')}${l.actual != null ? ` <span class="sub">실제 ${esc(l.actual)} (${esc(l.actualPeriod)})</span>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '');

function stockHtml(h) {
  const s = S.stocks[h.symbol] || { conditions: [] };
  const w = s.weights || {};
  const now = S.totalKrw ? (h.valueKrw / S.totalKrw * 100).toFixed(1) : '-';
  const unit = h.market === 'kr' ? '억원' : '백만 USD';
  const quarters = (s.data?.quarters || []).map((q) => `${q.period}${q.estimate ? '(추정)' : ''} 매출 ${q.revenue ?? '-'} · 영업익 ${q.operatingProfit ?? '-'} · 이익률 ${q.operatingMargin ?? '-'}%`);
  return `<section data-symbol="${esc(h.symbol)}">
    <h2>${esc(h.name)} <span class="sub">${esc(h.symbol)} · ${h.quantity}주 · ${won(h.valueKrw)} · 현재 비중 ${now}%</span></h2>
    <p>목표 비중(%) 축소 <input class="n" name="w-reduce" value="${w.reduce ?? ''}"> 기본 <input class="n" name="w-base" value="${w.base ?? ''}"> 추가 <input class="n" name="w-add" value="${w.add ?? ''}"> <span class="sub">비워 두면 알림만 받습니다</span></p>
    ${s.error ? `<p class="warn">${esc(s.error)}</p>` : ''}
    ${linesHtml(s.lines)}
    <h3>위원별 조건</h3>
    <div class="table"><table><thead><tr><th>추적</th><th>구분</th><th>지표</th><th>기준 (금액 단위: ${unit})</th><th>조건 설명</th><th>판정</th><th></th></tr></thead><tbody>${s.conditions.map(row).join('')}</tbody></table></div>
    <p><button data-act="save">저장</button> <button data-act="add">조건 추가</button> <button data-act="draft">상담에서 조건 다시 추출</button> <button data-act="consult">새로 상담하기</button></p>
    ${quarters.length ? `<details><summary>분기 실적</summary><div class="sub">${quarters.map(esc).join('<br>')}</div></details>` : ''}
  </section>`;
}

function render() {
  const mode = S.settings.mode === 'live' ? (S.allowLive ? '실주문' : '실주문(환경변수 없어 차단)') : '모의';
  $('#status').innerHTML = `주문 모드: <b>${mode}</b> · 마지막 확인 ${S.lastRunAt ? new Date(S.lastRunAt).toLocaleString('ko-KR') : '없음'}${S.stopped ? ' · <b class="warn">긴급 정지</b>' : ''}${S.error ? `<br><span class="warn">${esc(S.error)}</span>` : ''}`;
  $('#stop').textContent = S.stopped ? '긴급 정지 해제' : '주문 긴급 정지';
  $('#proposals').innerHTML = S.proposals.length ? `<section><h2>주문 제안</h2><div class="table"><table>${S.proposals.map((p) => `<tr data-id="${esc(p.id)}">
    <td><b>${esc(p.name)}</b> ${p.side === 'sell' ? '매도' : '매수'} ${p.qty}주 @ ${p.orderPrice ?? p.price}${p.market === 'us' ? ' USD' : ''}<div class="sub">비중 ${p.currentPct}% → ${p.targetPct}% · 약 ${won(p.qty * (p.orderPrice ?? p.price) * p.fx)}</div><div class="sub">${p.reasons.map(esc).join('<br>')}</div></td>
    <td>${STATUS[p.status] || esc(p.status)}</td>
    <td>${p.status === 'pending' ? '<button data-act="approve">승인</button> <button data-act="reject">거절</button>' : ''}</td></tr>`).join('')}</table></div></section>` : '';
  const kept = new Map([...document.querySelectorAll('#stocks section')].map((el) => [el.dataset.symbol, el]));
  const next = S.holdings.map((h) => {
    if (dirty.has(h.symbol) && kept.has(h.symbol)) return kept.get(h.symbol);
    const t = document.createElement('template');
    t.innerHTML = stockHtml(h).trim();
    return t.content.firstChild;
  });
  $('#stocks').replaceChildren(...next);
  if (!next.length) $('#stocks').textContent = '보유 종목이 없습니다. "지금 확인"을 눌러 동기화하세요.';
}

async function refresh() {
  const r = await call('/api/state');
  if (!r.ok) { $('#status').textContent = r.error; return; }
  S = r.data;
  render();
}

const read = (section) => ({
  weights: Object.fromEntries(['reduce', 'base', 'add'].map((k) => [k, $(`[name="w-${k}"]`, section).value.trim()])),
  conditions: [...section.querySelectorAll('tbody tr[data-id]')].map((tr) => ({
    id: tr.dataset.id, member: tr.dataset.member || '직접 입력', enabled: $('[name=enabled]', tr).checked,
    ...Object.fromEntries(['side', 'metric', 'op', 'value', 'period', 'text'].map((k) => [k, $(`[name=${k}]`, tr).value.trim()])),
  })),
});

document.addEventListener('change', async (e) => {
  const box = e.target.closest('input[data-line]');
  if (!box) return;
  const r = await call(`/api/stocks/${box.closest('section').dataset.symbol}/${box.dataset.line}`, { key: box.value, on: box.checked });
  if (!r.ok) alert(r.error);
  refresh();
});

document.addEventListener('input', (e) => { if (e.target.dataset.line) return; const s = e.target.closest('#stocks section'); if (s) dirty.add(s.dataset.symbol); });

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const section = b.closest('#stocks section');
  const symbol = section?.dataset.symbol;
  const act = b.dataset.act;
  if (act === 'del') { b.closest('tr').remove(); dirty.add(symbol); return; }
  if (act === 'add') { $('h3 + .table tbody', section).insertAdjacentHTML('beforeend', row({ side: 'reduce', metric: 'operatingMargin', op: '<=', enabled: false })); dirty.add(symbol); return; }
  if (act === 'draft' && dirty.has(symbol)) return alert('먼저 저장하세요.');
  const pid = b.closest('#proposals tr')?.dataset.id;
  if (act === 'approve') {
    const p = S.proposals.find((x) => x.id === pid);
    if (!confirm(`${S.settings.mode === 'live' ? '[실주문]' : '[모의]'} ${p.name} ${p.side === 'sell' ? '매도' : '매수'} ${p.qty}주를 승인할까요?`)) return;
  }
  const url = b.id === 'run' ? '/api/run' : b.id === 'stop' ? '/api/stop' : pid ? `/api/proposals/${pid}/${act}` : `/api/stocks/${symbol}/${act}`;
  const body = b.id === 'stop' ? { stopped: !S.stopped } : act === 'save' ? read(section) : {};
  b.disabled = true;
  const r = await call(url, body);
  b.disabled = false;
  if (!r.ok) return alert(r.error);
  if (act === 'save') dirty.delete(symbol);
  if (r.message) alert(r.message);
  refresh();
});

refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 30_000);
