// 종목 추천 화면. app.js 의 $, esc, num, sign, analysis.js 의 markdown, fmtDate, currentTab,
// avatars.js·consult-charts.js 의 avatar, MEMBERS, STANCE, stanceBadge, signedFixed, consult.js 의 request, post, consultSearch 를 같이 쓴다.
const RC_STAGE = { data: '코스피200 전 종목의 지표를 모으는 중', scout: '위원들이 전 종목에서 후보를 고르는 중', review: '위원 전원이 후보를 다시 판단하는 중', chair: '의장이 결과를 정리하고 최근 뉴스를 확인하는 중' };

let recommendId, recommendTimer, recommendShown;

async function loadRecommendList() {
  const r = await request('./api/recommends');
  const el = $('#rc-list');
  if (!r.ok) { el.innerHTML = '<div class="err">기록을 불러오지 못했습니다</div>'; return; }
  el.innerHTML = r.data.length ? r.data.map((x) => `<a class="item report-item${x.id === recommendId ? ' active' : ''}" href="#recommend/${esc(x.id)}">
    <span>${fmtDate(x.createdAt)}<small>${esc(x.top.join(' · ') || (x.status === 'done' ? '추천 종목 없음' : ''))}</small></span>
    <span>${x.status === 'running' ? '<span class="badge run">진행 중</span>' : x.status === 'error' ? '<span class="badge avoid">실패</span>' : `<span class="badge">${x.count}종목</span>`}</span>
  </a>`).join('') : '<div class="empty">아직 추천 기록이 없습니다</div>';
}

function showRecommend(id) {
  recommendId = id;
  loadRecommendList();
  if (id) openRecommend(id);
  else resetRecommendView('왼쪽 기록에서 고르거나 새로 추천을 받으세요.');
}

function resetRecommendView(message) {
  clearTimeout(recommendTimer);
  recommendShown = null;
  $('#rc-view').innerHTML = `<div class="empty">${esc(message)}</div>`;
}

async function openRecommend(id) {
  clearTimeout(recommendTimer);
  const r = await request(`./api/recommends/${encodeURIComponent(id)}`);
  if (recommendId !== id) return;
  if (!r.ok) { resetRecommendView(r.error); return; }
  const c = r.data;
  // 바뀐 게 없으면 다시 그리지 않는다(펼쳐 둔 의견이 닫히지 않게)
  const key = [id, c.status, c.stage, c.scouts.length, c.reviewed?.length].join(':');
  if (recommendShown !== key) {
    if (recommendShown?.startsWith(`${id}:`) && c.status !== 'running') loadRecommendList();
    recommendShown = key;
    renderRecommend(c);
  }
  if (c.status === 'running') recommendTimer = setTimeout(() => { if (currentTab() === 'recommend') openRecommend(id); }, 3000);
}

const shortName = (id) => MEMBERS.find((m) => m[0] === id)?.[1].split(' ').at(-1) || id;
const percent = (v) => (typeof v === 'number' ? `<b class="${sign(v)}">${v > 0 ? '+' : ''}${num(v, 1)}%</b>` : `<b>${esc(v ?? '-')}</b>`);
const times = (v) => `<b>${v == null ? '-' : `${num(v, 1)}배`}</b>`;

// 위원 한 줄: 판단 + 이유
const verdictRow = (o) => `<li>${avatar(o.id, { mood: moodOf(o) })}<div><b>${esc(shortName(o.id))}</b>
  ${o.abstained ? '<span class="badge">기권</span>' : `${stanceBadge(o.signal)} <small>확신도 ${Math.round(o.confidence)}</small>`}
  <p>${esc(o.reasoning)}</p></div></li>`;

function stockCard(x) {
  const m = x.metrics, k = x.consensus;
  const stat = (label, value) => `<span><small>${label}</small>${value}</span>`;
  return `<article class="rc-card">
    <header>
      <i class="rc-rank">${x.rank}</i>
      <div class="rc-title"><b>${esc(x.name)}</b><small>${esc(x.symbol)} · ${num(m.price, 0)}원</small></div>
      <div class="rc-score">${stanceBadge(k.stance)}<b>${signedFixed(k.score)}</b><small>강세 ${k.bullish} · 중립 ${k.neutral} · 약세 ${k.bearish}${k.abstained ? ` · 기권 ${k.abstained}` : ''}</small></div>
    </header>
    <div class="rc-stats">
      ${stat('추정 PER', times(m.forwardPer))}${stat('PBR', times(m.pbr))}${stat('영업이익 전망', percent(m.opOutlook))}${stat('분기 영업이익', percent(m.opQuarter))}${stat('6개월 주가', percent(m.return6m))}${stat('목표가 여력', percent(m.targetUpside))}
    </div>
    <div class="rc-pickers"><span class="sub">후보로 올린 위원</span>${x.pickedBy.map((p) => `<span class="rc-picker" data-tip="${esc(p.reason)}">${avatar(p.id, { mood: 'bullish' })}${esc(shortName(p.id))}</span>`).join('')}</div>
    <details><summary>위원 의견 보기</summary><ul class="rc-verdicts">${x.opinions.map(verdictRow).join('')}</ul></details>
    <div class="rc-actions"><button type="button" data-consult="${esc(x.symbol)}">이 종목 상담하기</button></div>
  </article>`;
}

// 진행 상황: 위원별로 지금 단계를 끝냈는지
function progress(c) {
  const done = new Set(c.stage === 'scout' ? c.scouts.map((s) => s.id) : c.stage === 'review' ? c.reviewed || [] : c.stage === 'chair' ? MEMBERS.map((m) => m[0]) : []);
  return `<div class="running"><div class="spinner"></div><div>${RC_STAGE[c.stage] || '처리 중'}…</div></div>
    ${c.stage === 'data' ? '' : `<ul class="cs-members">${MEMBERS.map(([id, label]) => `<li>${avatar(id, { mood: done.has(id) ? 'bullish' : 'thinking' })}<b>${esc(label)}</b><small>${done.has(id) ? '완료' : '생각 중'}</small></li>`).join('')}</ul>`}`;
}

function renderRecommend(c) {
  const running = c.status === 'running';
  const top = c.candidates.filter((x) => x.recommended);
  const rest = c.candidates.filter((x) => !x.recommended);
  const failed = c.scouts.filter((s) => s.error);
  $('#rc-view').innerHTML = `
    <div class="report-actions"><button type="button" data-act="delete" class="danger"${running ? ' disabled' : ''}>삭제</button></div>
    <div class="cs-head"><div><div class="rb-name">${fmtDate(c.createdAt)} 추천</div>
      <div class="sub">${c.universe ? `코스피200 ${c.universe.rows}/${c.universe.total}종목 분석 → 후보 ${c.candidates.length || '-'}종목 → 추천 ${c.status === 'done' ? top.length : '-'}종목 · 데이터 기준 ${fmtDate(c.dataAt)}` : ''}</div>
      ${c.universe?.skipped.length ? `<div class="sub">데이터를 못 받아 뺀 종목: ${esc(c.universe.skipped.join(', '))}</div>` : ''}
      ${failed.length ? `<div class="err">후보를 고르지 못한 위원: ${failed.map((s) => `${esc(s.label)} (${esc(s.error)})`).join(', ')}</div>` : ''}
    </div></div>
    ${running ? progress(c) : ''}
    ${c.status === 'error' ? `<div class="err">추천 실패: ${esc(c.error)}</div>` : ''}
    ${c.summary ? `<div class="cs-turn assistant">${avatar('chair', { label: '의장' })}<div class="cs-answer"><b class="cs-speaker">의장</b><article class="report">${markdown(c.summary)}</article></div></div>` : ''}
    ${c.summaryError ? `<div class="err">의장 요약 실패(순위는 유효합니다): ${esc(c.summaryError)}</div>` : ''}
    ${c.status === 'done' && !top.length ? '<div class="empty">이번에는 위원 합의가 강세인 종목이 없습니다. 아래에서 후보별 판단을 볼 수 있습니다.</div>' : ''}
    ${top.length ? `<h2>추천 종목 <small class="sub">합의 점수순 (-1 약세 ~ +1 강세)</small></h2><div class="rc-cards">${top.map(stockCard).join('')}</div>` : ''}
    ${rest.length ? `<details class="rc-rest"><summary>추천에 들지 않은 후보 ${rest.length}종목</summary><div class="table-wrap"><table>
      <thead><tr><th>종목</th><th>합의</th><th class="n">점수</th><th class="n">강세/중립/약세</th><th>후보로 올린 위원</th></tr></thead>
      <tbody>${rest.map((x) => `<tr><td class="name">${esc(x.name)}<small>${esc(x.symbol)}</small></td>
        <td>${x.consensus ? stanceBadge(x.consensus.stance) : '-'}</td><td class="n">${x.consensus ? signedFixed(x.consensus.score) : '-'}</td>
        <td class="n">${x.consensus ? `${x.consensus.bullish}/${x.consensus.neutral}/${x.consensus.bearish}` : '-'}</td>
        <td>${x.pickedBy.map((p) => esc(shortName(p.id))).join(', ')}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
    ${c.status === 'done' ? '<div class="sub">AI가 공개 지표만으로 낸 참고용 의견이며 투자 권유가 아닙니다. 과거 성과로 검증한 방법이 아닙니다.</div>' : ''}`;
  recommendData = c;
}
let recommendData;

$('#rc-start').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true; $('#rc-msg').textContent = '';
  const r = await post('./api/recommends', {});
  btn.disabled = false;
  if (!r.ok) { $('#rc-msg').innerHTML = `<span class="err">${esc(r.error)}</span>`; return; }
  location.hash = `#recommend/${r.id}`;
});

$('#rc-view').addEventListener('click', async (e) => {
  const code = e.target.closest('button[data-consult]')?.dataset.consult;
  if (code) { // 상담 탭에 종목을 채워 둔다. 시작은 사용자가 누른다.
    const x = recommendData.candidates.find((s) => s.symbol === code);
    consultSearch.select({ symbol: x.symbol, name: x.name, market: 'KOSPI', nation: 'KOR' });
    location.hash = '#consult';
    $('#cs-question').focus();
    window.scrollTo({ top: 0 });
    return;
  }
  if (!e.target.closest('button[data-act="delete"]')) return;
  const id = recommendId;
  if (!confirm('이 추천 기록을 삭제할까요? 되돌릴 수 없습니다.')) return;
  const r = await request(`./api/recommends/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!r.ok) { alert(r.error); return; }
  recommendId = undefined;
  resetRecommendView('추천 기록을 삭제했습니다.');
  history.replaceState(null, '', '#recommend');
  loadRecommendList();
});

showTab(); // 모든 화면 스크립트가 준비된 뒤 첫 탭을 그린다
