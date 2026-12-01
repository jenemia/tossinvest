// 종목 상담 화면. app.js 의 $, esc 와 analysis.js 의 markdown, stockSearch, fmtDate, currentTab 을 같이 쓴다.
const STAGE = { data: '시세·재무 데이터를 모으는 중', business: '사업 내용과 투자 계획을 조사하는 중', agents: '위원들이 각자 판단하는 중', chair: '답변을 정리하는 중' };

const consultSearch = stockSearch('cs');

// 입력 팝업(상담·추천 공용). 바깥을 누르거나 화면을 옮기면 닫힌다.
document.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => $(`#${b.dataset.open}`).showModal()));
document.querySelectorAll('.sheet').forEach((d) => d.addEventListener('click', (e) => {
  if (e.target === d || e.target.closest('[data-close]')) d.close();
}));
window.addEventListener('hashchange', () => document.querySelectorAll('.sheet[open]').forEach((d) => d.close()));
// 좁은 화면에서 목록과 상세 중 무엇을 보일지 정한다
const showDetail = (tab, on) => $(`#view-${tab} .an-layout`).classList.toggle('has-detail', on);
$('#cs-members').innerHTML = [...MEMBERS, ['chair', '의장', '종합 답변']]
  .map(([id, label, style]) => `<li>${avatar(id, { mood: 'bullish' })}<b>${esc(label)}</b><small>${esc(style)}</small></li>`).join('');
let consultId, consultTimer, consultShown;

async function request(url, options) {
  try { return await (await fetch(url, { cache: 'no-store', ...options })).json(); }
  catch { return { ok: false, error: '서버에 연결할 수 없습니다' }; }
}
const post = (url, body) => request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

// 서버가 만든 PDF 를 받아 저장한다(상담·추천 공용). 몇 초 걸리고 실패 이유를 보여줘야 해서 링크 대신 fetch 를 쓴다.
const pdfButton = (ready) => (ready ? '<button type="button" data-act="pdf">PDF 다운로드</button>' : '');
async function downloadPdf(button, url) {
  const label = button.textContent;
  button.disabled = true; button.textContent = 'PDF 만드는 중…';
  try {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'PDF 를 만들지 못했습니다');
    const encoded = r.headers.get('content-disposition')?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await r.blob());
    a.download = encoded ? decodeURIComponent(encoded) : 'result.pdf';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  } catch (e) {
    alert(e instanceof TypeError ? '서버에 연결할 수 없습니다' : e.message);
  } finally {
    button.disabled = false; button.textContent = label;
  }
}

const consultBadge = (x) => (x.status === 'running' ? '<span class="badge run">답변 중</span>' : x.status === 'error' ? '<span class="badge avoid">실패</span>' : '');

// 같은 종목의 상담을 요청 날짜별 탭으로 오간다(최신이 왼쪽)
const dateTabs = (history, activeId) => (history.length > 1 ? `<nav class="cs-dates" aria-label="상담 날짜">${history.map((h) => `<a href="#consult/${esc(h.id)}"${h.id === activeId ? ' aria-current="page"' : ''}>${fmtDate(h.createdAt)}${consultBadge(h)}</a>`).join('')}</nav>` : '');

async function loadConsultList() {
  const r = await request('./api/consults');
  const el = $('#cs-list');
  if (!r.ok) { el.innerHTML = '<div class="err">목록을 불러오지 못했습니다</div>'; return; }
  el.innerHTML = r.data.length ? r.data.map((x) => `<a class="item report-item${x.ids.includes(consultId) ? ' active' : ''}" href="#consult/${esc(x.id)}">
    <span>${esc(x.title)}<small>${esc(x.symbol || '')} · ${fmtDate(x.createdAt)}${x.ids.length > 1 ? ` · ${x.ids.length}회` : ''}</small></span>
    <span>${consultBadge(x) || stanceBadge(x.stance)}</span>
  </a>`).join('') : '<div class="empty">아직 상담이 없습니다</div>';
}

function showConsult(id) {
  consultId = id;
  showDetail('consult', Boolean(id));
  if (id) window.scrollTo({ top: 0 });
  loadConsultList();
  loadPerformance();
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
  const key = [c.status, c.stage, c.opinions.length, c.messages.length, Boolean(c.facts), Boolean(c.business), ...c.history.map((h) => `${h.id}/${h.status}`)].join(':');
  if (consultShown?.id !== id || consultShown.key !== key) {
    if (consultShown?.id === id && c.status !== 'running') { loadConsultList(); loadPerformance(); }
    consultShown = { id, key, history: c.history };
    renderConsult(c);
  }
  $('#cs-follow').hidden = !c.consensus;
  $('#cs-follow button').disabled = c.status === 'running';
  if (c.status === 'running') consultTimer = setTimeout(() => { if (currentTab() === 'consult') openConsult(id); }, 3000);
}

function renderConsult(c) {
  const running = c.status === 'running';
  const k = c.consensus;
  const turn = (m) => (m.role === 'user'
    ? `<div class="cs-turn user">${esc(m.text)}</div>`
    : `<div class="cs-turn assistant">${avatar('chair', { label: '의장' })}<div class="cs-answer"><b class="cs-speaker">의장</b>${m.error ? `<div class="err">${esc(m.text)}</div>` : `<article class="report">${markdown(m.text)}</article>`}</div></div>`);
  const [first, ...rest] = c.messages;
  const view = $('#cs-view');
  const byId = Object.fromEntries(c.opinions.map((o) => [o.id, o]));
  // 위원 판단이 시작된 뒤에만 지도·카드를 그린다
  const convened = c.opinions.length || (running && c.stage === 'agents');
  view.innerHTML = `
    <div class="report-actions">${pdfButton(!running && k)}<button type="button" data-act="delete" class="danger"${running ? ' disabled' : ''}>삭제</button></div>
    <div class="cs-head">
      <div><div class="rb-name">${esc(c.title)}</div><div class="sub">${esc(c.symbol || '')} · ${fmtDate(c.createdAt)}${c.dataAt ? ` · 데이터 기준 ${fmtDate(c.dataAt)}` : ''}</div></div>
    </div>
    ${dateTabs(c.history, c.id)}
    ${running ? `<div class="running"><div class="spinner"></div><div>${STAGE[c.stage] || '처리 중'}…</div></div>` : ''}
    ${businessSection(c.business)}
    ${turn(first)}
    ${convened ? `<div class="cs-summary${k ? '' : ' single'}">${k ? verdictPanel(k) : ''}${opinionMap(byId, running)}</div>
    ${agentSection(c.opinions, running)}` : ''}
    ${rest.slice(0, 1).map(turn).join('')}
    ${k ? `<div class="ig-card pf-card" data-id="${esc(c.id)}"></div>` : ''}
    ${factsSection(c.facts)}
    ${rest.slice(1).map(turn).join('')}
    ${c.status === 'error' ? `<div class="err">상담 실패: ${esc(c.error)}</div>` : ''}
    ${PRINT ? '<div class="sub">AI가 공개 자료로 낸 참고용 의견이며 투자 권유가 아닙니다.</div>' : ''}`;
  paintPerfCard();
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
  const pdf = e.target.closest('button[data-act="pdf"]');
  if (pdf) return downloadPdf(pdf, `./api/consults/${encodeURIComponent(consultId)}/pdf`);
  if (!e.target.closest('button[data-act="delete"]')) return;
  const id = consultId;
  const { history: dates = [] } = consultShown?.id === id ? consultShown : {};
  const date = dates.find((h) => h.id === id)?.createdAt;
  if (!confirm(`${date ? `${fmtDate(date)} 상담` : '이 상담'}을 삭제할까요? 되돌릴 수 없습니다.`)) return;
  const r = await request(`./api/consults/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!r.ok) { alert(r.error); return; }
  loadPerformance();
  // 같은 종목의 상담이 남아 있으면 그중 최신 날짜를 보여준다
  const next = dates.find((h) => h.id !== id)?.id;
  if (next) {
    history.replaceState(null, '', `#consult/${next}`);
    showConsult(next);
    return;
  }
  consultId = undefined;
  showDetail('consult', false);
  resetConsultView('상담을 삭제했습니다.');
  history.replaceState(null, '', '#consult');
  loadConsultList();
});
