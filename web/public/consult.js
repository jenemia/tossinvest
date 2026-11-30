// 종목 상담 화면. app.js 의 $, esc 와 analysis.js 의 markdown, stockSearch, fmtDate, currentTab 을 같이 쓴다.
const STANCE = { bullish: ['강세', 'buy'], neutral: ['중립', 'hold'], bearish: ['약세', 'avoid'] };
const stanceBadge = (s) => (STANCE[s] ? `<span class="badge ${STANCE[s][1]}">${STANCE[s][0]}</span>` : '');
const STAGE = { data: '시세·재무 데이터를 모으는 중', agents: '위원들이 각자 판단하는 중', chair: '답변을 정리하는 중' };

const consultSearch = stockSearch('cs');
let consultId, consultTimer, consultShown;

async function request(url, options) {
  try { return await (await fetch(url, { cache: 'no-store', ...options })).json(); }
  catch { return { ok: false, error: '서버에 연결할 수 없습니다' }; }
}
const post = (url, body) => request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function loadConsultList() {
  const r = await request('./api/consults');
  const el = $('#cs-list');
  if (!r.ok) { el.innerHTML = '<div class="err">목록을 불러오지 못했습니다</div>'; return; }
  el.innerHTML = r.data.length ? r.data.map((x) => `<a class="item report-item${x.id === consultId ? ' active' : ''}" href="#consult/${esc(x.id)}">
    <span>${esc(x.title)}<small>${esc(x.symbol || '')} · ${fmtDate(x.createdAt)}</small></span>
    <span>${x.status === 'running' ? '<span class="badge run">답변 중</span>' : x.status === 'error' ? '<span class="badge avoid">실패</span>' : stanceBadge(x.stance)}</span>
  </a>`).join('') : '<div class="empty">아직 상담이 없습니다</div>';
}

function showConsult(id) {
  consultId = id;
  loadConsultList();
  if (id) openConsult(id);
  else resetConsultView('왼쪽 목록에서 상담을 고르거나 새로 시작하세요.');
}

function resetConsultView(message) {
  clearTimeout(consultTimer);
  consultShown = null;
  $('#cs-view').innerHTML = `<div class="empty">${esc(message)}</div>`;
  $('#cs-follow').hidden = true;
}

async function openConsult(id) {
  clearTimeout(consultTimer);
  if (consultShown?.id !== id) {
    $('#cs-follow').hidden = true;
    $('#cs-follow-input').value = ''; $('#cs-follow-msg').textContent = '';
    $('#cs-view').innerHTML = '<div class="empty">불러오는 중…</div>';
  }
  const r = await request(`./api/consults/${encodeURIComponent(id)}`);
  if (consultId !== id) return;
  if (!r.ok) { resetConsultView(r.error); return; }
  const c = r.data;
  // 바뀐 게 없으면 다시 그리지 않는다(읽는 중 화면이 흔들리지 않게)
  const key = [c.status, c.stage, c.opinions.length, c.messages.length].join(':');
  if (consultShown?.id !== id || consultShown.key !== key) {
    if (consultShown?.id === id && c.status !== 'running') loadConsultList();
    consultShown = { id, key };
    renderConsult(c);
  }
  $('#cs-follow').hidden = !c.consensus;
  $('#cs-follow button').disabled = c.status === 'running';
  if (c.status === 'running') consultTimer = setTimeout(() => { if (currentTab() === 'consult') openConsult(id); }, 3000);
}

function agentCard(o) {
  const verdict = o.abstained ? '<span class="badge">기권</span>' : `${stanceBadge(o.signal)} <b>${Math.round(o.confidence)}</b>`;
  return `<div class="cs-agent"><header><div><b>${esc(o.label)}</b><small>${esc(o.style)}</small></div><div>${verdict}</div></header>${esc(o.reasoning)}</div>`;
}

function renderConsult(c) {
  const k = c.consensus;
  const turn = (m) => (m.role === 'user'
    ? `<div class="cs-turn user">${esc(m.text)}</div>`
    : `<div class="cs-turn assistant">${m.error ? `<div class="err">${esc(m.text)}</div>` : `<article class="report">${markdown(m.text)}</article>`}</div>`);
  const [first, ...rest] = c.messages;
  $('#cs-view').innerHTML = `
    <div class="report-actions"><button type="button" data-act="delete" class="danger"${c.status === 'running' ? ' disabled' : ''}>삭제</button></div>
    <div class="cs-head">
      <div><div class="rb-name">${esc(c.title)}</div><div class="sub">${esc(c.symbol || '')} · ${fmtDate(c.createdAt)}${c.dataAt ? ` · 데이터 기준 ${fmtDate(c.dataAt)}` : ''}</div></div>
      ${k ? `<div class="rb-rating ${STANCE[k.stance][1]}">${STANCE[k.stance][0]}<small>합의 ${k.score > 0 ? '+' : ''}${k.score.toFixed(2)} · 강세 ${k.bullish} 중립 ${k.neutral} 약세 ${k.bearish}${k.abstained ? ` 기권 ${k.abstained}` : ''}</small></div>` : ''}
    </div>
    ${turn(first)}
    ${c.opinions.length ? `<div class="cs-agents">${c.opinions.map(agentCard).join('')}</div>` : ''}
    ${rest.map(turn).join('')}
    ${c.status === 'running' ? `<div class="running"><div class="spinner"></div><div>${STAGE[c.stage] || '처리 중'}…</div></div>` : ''}
    ${c.status === 'error' ? `<div class="err">상담 실패: ${esc(c.error)}</div>` : ''}`;
}

$('#cs-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button[type="submit"]');
  btn.disabled = true; $('#cs-msg').textContent = '';
  const r = await post('./api/consults', { ...consultSearch.body(), question: $('#cs-question').value.trim() });
  btn.disabled = false;
  if (!r.ok) { $('#cs-msg').innerHTML = `<span class="err">${esc(r.error)}</span>`; return; }
  consultSearch.clear(); $('#cs-question').value = '';
  location.hash = `#consult/${r.id}`;
});

$('#cs-follow').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = consultId, input = $('#cs-follow-input'), btn = e.target.querySelector('button');
  const question = input.value.trim();
  if (!question || btn.disabled) return;
  btn.disabled = true; $('#cs-follow-msg').textContent = '';
  const r = await post(`./api/consults/${encodeURIComponent(id)}/messages`, { question });
  if (consultId !== id) return;
  if (!r.ok) { btn.disabled = false; $('#cs-follow-msg').innerHTML = `<span class="err">${esc(r.error)}</span>`; return; }
  input.value = '';
  openConsult(id);
});
$('#cs-follow-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('#cs-follow').requestSubmit(); }
});

$('#cs-view').addEventListener('click', async (e) => {
  if (!e.target.closest('button[data-act="delete"]')) return;
  const id = consultId;
  if (!confirm('이 상담을 삭제할까요? 되돌릴 수 없습니다.')) return;
  const r = await request(`./api/consults/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!r.ok) { alert(r.error); return; }
  consultId = undefined;
  resetConsultView('상담을 삭제했습니다.');
  history.replaceState(null, '', '#consult');
  loadConsultList();
});

showTab(); // 모든 화면 스크립트가 준비된 뒤 첫 탭을 그린다
