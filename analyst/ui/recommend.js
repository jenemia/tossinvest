// 종목 추천 화면. app.js 의 $, esc, num, sign, analysis.js 의 markdown, fmtDate, currentTab,
// avatars.js·consult-charts.js 의 avatar, MEMBERS, STANCE, stanceBadge, signedFixed, consult.js 의 request, post, consultSearch 를 같이 쓴다.
const RC_STAGE = { data: '코스피200 전 종목의 지표를 모으는 중', scout: '위원들이 전 종목에서 후보를 고르는 중', review: '위원 전원이 후보를 다시 판단하는 중', chair: '와룡선생이 결과를 정리하고 최근 뉴스를 확인하는 중', compare: '지난 추천과 달라진 점을 정리하는 중' };
// 키는 recommend-diff.mjs 의 STATUS 와 같다: [이름, 배지 색]
const RC_STATUS = {
  kept: ['추천 유지', 'hold'], new: ['신규 추천', 'run'], bearish: ['약세 전환', 'avoid'], neutral: ['중립 전환', 'hold'],
  outranked: ['강세 유지·순위 밖', 'hold'], unknown: ['판단 불가', ''],
};
const statusBadge = (s) => (RC_STATUS[s] ? `<span class="badge ${RC_STATUS[s][1]}">${RC_STATUS[s][0]}</span>` : '');
const monthName = (period) => `${Number(period.slice(5))}월`;

let recommendId, recommendTimer, recommendShown;

async function loadRecommendList() {
  const r = await request('./api/recommends');
  const el = $('#rc-list');
  if (!r.ok) { el.innerHTML = '<div class="err">기록을 불러오지 못했습니다</div>'; return; }
  el.innerHTML = r.data.length ? r.data.map((x) => `<a class="item report-item${x.id === recommendId ? ' active' : ''}" href="#recommend/${esc(x.id)}">
    <span>${x.monthly ? `${monthName(x.monthly)} 정기 발행` : fmtDate(x.createdAt)}<small>${esc(x.top.join(' · ') || (x.status === 'done' ? '추천 종목 없음' : ''))}</small></span>
    <span>${x.status === 'running' ? '<span class="badge run">진행 중</span>' : x.status === 'error' ? '<span class="badge avoid">실패</span>' : `<span class="badge">${x.count}종목</span>`}</span>
  </a>`).join('') : '<div class="empty">아직 추천 기록이 없습니다</div>';
}

function showRecommend(id) {
  recommendId = id;
  showDetail('recommend', Boolean(id));
  if (id) window.scrollTo({ top: 0 });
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
  const key = [id, c.status, c.stage, c.scouts.length, c.reviewed?.length, Boolean(c.summary)].join(':');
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

// PDF 에는 마우스를 올릴 수 없으므로 고른 이유를 글로 쓴다
const pickers = (x) => (x.pickedBy.length
  ? `<span class="sub">후보로 올린 위원</span>${x.pickedBy.map((p) => `<span class="rc-picker" data-tip="${esc(p.reason)}">${avatar(p.id, { mood: 'bullish' })}${esc(shortName(p.id))}${PRINT ? `<small>${esc(p.reason)}</small>` : ''}</span>`).join('')}`
  : '<span class="sub">이번에 고른 위원은 없고, 지난 추천 종목이라 다시 판단했습니다</span>');

// 위원 의견 변화 한 칸: "버핏 중립 → 강세". 강세↔약세로 뒤바뀐 경우는 따로 표시한다.
const opinionLabel = (o) => (!o ? '없음' : o.abstained ? '기권' : STANCE[o.signal][0]);
const changeChip = (a) => `<span class="rc-change${a.change === 'reversed' ? ' reversed' : ''}" data-tip="${esc(a.after?.reasoning || '이번 의견 없음')}">${esc(shortName(a.id))} ${opinionLabel(a.before)} → ${opinionLabel(a.after)}${a.change === 'reversed' ? ' (반전)' : ''}</span>`;

const scoreText = (v) => (v?.consensus ? `${v.recommended ? `${v.rank}위 ` : ''}${signedFixed(v.consensus.score)}` : '-');

function changeRow(x) {
  const moved = x.agents.filter((a) => a.change && a.change !== 'same');
  const same = x.agents.filter((a) => a.change === 'same').length;
  const judged = x.agents.filter((a) => a.change).length;
  return `<li>
    <div class="rc-diff-head">${statusBadge(x.status)}<b>${esc(x.name)}</b>
      <small>합의 ${x.before ? scoreText(x.before) : '후보 아님'} → ${scoreText(x.after)}${x.priceChange == null ? '' : ` · 그사이 주가 <b class="${sign(x.priceChange)}">${x.priceChange > 0 ? '+' : ''}${num(x.priceChange, 1)}%</b>`}</small></div>
    <div class="rc-changes">${moved.map(changeChip).join('')}${judged ? `<span class="sub">의견 그대로 ${same}/${judged}명</span>` : '<span class="sub">지난번 위원 의견이 없어 위원별 비교는 없습니다</span>'}</div>
    ${x.comment ? `<p>${esc(x.comment)}</p>` : ''}
  </li>`;
}

function comparisonSection(c) {
  if (c.comparison === undefined) return ''; // 비교 전이거나 비교 기능 이전의 기록
  if (c.comparison === null) return '<div class="rc-diff sub">비교할 지난달 추천 기록이 없습니다. 이번 결과가 다음 달 비교의 기준이 됩니다.</div>';
  const { baseline, items, overview, error } = c.comparison;
  const counts = Object.keys(RC_STATUS).map((s) => [s, items.filter((x) => x.status === s).length]).filter(([, n]) => n);
  return `<section class="rc-diff">
    <h2>지난 추천과 비교 <small class="sub">${monthName(baseline.period)} ${baseline.monthly ? '정기 발행' : '수동 실행'} (${fmtDate(baseline.createdAt)}) 기준</small></h2>
    <div class="rc-changes">${counts.map(([s, n]) => `${statusBadge(s)} <b>${n}</b>`).join(' ')}</div>
    ${overview ? `<p>${esc(overview)}</p>` : ''}
    ${error ? `<div class="err">비교 설명을 만들지 못했습니다(상태 판정은 유효합니다): ${esc(error)}</div>` : ''}
    ${items.length ? `<ul>${items.map(changeRow).join('')}</ul>` : '<div class="empty">지난번과 이번 모두 추천 종목이 없습니다</div>'}
  </section>`;
}

function stockCard(x, status) {
  const m = x.metrics, k = x.consensus;
  const stat = (label, value) => `<span><small>${label}</small>${value}</span>`;
  return `<article class="rc-card">
    <header>
      <i class="rc-rank">${x.rank}</i>
      <div class="rc-title"><b>${esc(x.name)} ${statusBadge(status)}</b><small>${esc(x.symbol)} · ${num(m.price, 0)}원</small></div>
      <div class="rc-score">${stanceBadge(k.stance)}<b>${signedFixed(k.score)}</b><small>강세 ${k.bullish} · 중립 ${k.neutral} · 약세 ${k.bearish}${k.abstained ? ` · 기권 ${k.abstained}` : ''}</small></div>
    </header>
    <div class="rc-stats">
      ${stat('추정 PER', times(m.forwardPer))}${stat('PBR', times(m.pbr))}${stat('영업이익 전망', percent(m.opOutlook))}${stat('분기 영업이익', percent(m.opQuarter))}${stat('6개월 주가', percent(m.return6m))}${stat('목표가 여력', percent(m.targetUpside))}
    </div>
    <div class="rc-pickers">${pickers(x)}</div>
    <details><summary>위원 의견 보기</summary><ul class="rc-verdicts">${x.opinions.map(verdictRow).join('')}</ul></details>
    <div class="rc-actions"><button type="button" data-consult="${esc(x.symbol)}">이 종목 상담하기</button></div>
  </article>`;
}

// 진행 상황: 위원별로 지금 단계를 끝냈는지
function progress(c) {
  const done = new Set(c.stage === 'scout' ? c.scouts.map((s) => s.id) : c.stage === 'review' ? c.reviewed || [] : ['chair', 'compare'].includes(c.stage) ? MEMBERS.map((m) => m[0]) : []);
  return `<div class="running"><div class="spinner"></div><div>${RC_STAGE[c.stage] || '처리 중'}…</div></div>
    ${c.stage === 'data' ? '' : `<ul class="cs-members">${MEMBERS.map(([id, label]) => `<li>${avatar(id, { mood: done.has(id) ? 'bullish' : 'thinking' })}<b>${esc(label)}</b><small>${done.has(id) ? '완료' : '생각 중'}</small></li>`).join('')}</ul>`}`;
}

function renderRecommend(c) {
  const running = c.status === 'running';
  const top = c.candidates.filter((x) => x.recommended);
  const rest = c.candidates.filter((x) => !x.recommended);
  const failed = c.scouts.filter((s) => s.error);
  const statusOf = new Map((c.comparison?.items || []).map((x) => [x.symbol, x.status]));
  $('#rc-view').innerHTML = `
    <div class="report-actions">${pdfButton(c.status === 'done')}<button type="button" data-act="delete" class="danger"${running ? ' disabled' : ''}>삭제</button></div>
    <div class="cs-head"><div><div class="rb-name">${c.monthly ? `${c.monthly.slice(0, 4)}년 ${monthName(c.monthly)} 정기 추천` : `${fmtDate(c.createdAt)} 추천`}</div>
      <div class="sub">${c.universe ? `코스피200 ${c.universe.rows}/${c.universe.total}종목 분석 → 후보 ${c.candidates.length || '-'}종목 → 추천 ${c.status === 'done' ? top.length : '-'}종목 · 데이터 기준 ${fmtDate(c.dataAt)}` : ''}</div>
      ${c.universe?.skipped.length ? `<div class="sub">데이터를 못 받아 뺀 종목: ${esc(c.universe.skipped.join(', '))}</div>` : ''}
      ${failed.length ? `<div class="err">후보를 고르지 못한 위원: ${failed.map((s) => `${esc(s.label)} (${esc(s.error)})`).join(', ')}</div>` : ''}
    </div></div>
    ${running ? progress(c) : ''}
    ${c.status === 'error' ? `<div class="err">추천 실패: ${esc(c.error)}</div>` : ''}
    ${c.summary ? `<div class="cs-turn assistant">${avatar('chair', { label: '와룡선생' })}<div class="cs-answer"><b class="cs-speaker">와룡선생</b><article class="report">${markdown(c.summary)}</article></div></div>` : ''}
    ${c.summaryError ? `<div class="err">와룡선생 요약 실패(순위는 유효합니다): ${esc(c.summaryError)}</div>` : ''}
    ${comparisonSection(c)}
    ${c.status === 'done' && !top.length ? '<div class="empty">이번에는 위원 합의가 강세인 종목이 없습니다. 아래에서 후보별 판단을 볼 수 있습니다.</div>' : ''}
    ${top.length ? `<h2>추천 종목 <small class="sub">합의 점수순 (-1 약세 ~ +1 강세)</small></h2><div class="rc-cards">${top.map((x) => stockCard(x, statusOf.get(x.symbol))).join('')}</div>` : ''}
    ${rest.length ? `<details class="rc-rest"><summary>추천에 들지 않은 후보 ${rest.length}종목</summary><div class="table-wrap"><table>
      <thead><tr><th>종목</th><th>합의</th><th class="n">점수</th><th class="n">강세/중립/약세</th><th>후보로 올린 위원</th></tr></thead>
      <tbody>${rest.map((x) => `<tr><td class="name">${esc(x.name)}<small>${esc(x.symbol)}</small></td>
        <td>${x.consensus ? stanceBadge(x.consensus.stance) : '-'}</td><td class="n">${x.consensus ? signedFixed(x.consensus.score) : '-'}</td>
        <td class="n">${x.consensus ? `${x.consensus.bullish}/${x.consensus.neutral}/${x.consensus.bearish}` : '-'}</td>
        <td>${x.pickedBy.map((p) => esc(shortName(p.id))).join(', ') || '지난 추천 재검토'}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
    ${c.status === 'done' ? '<div class="sub">AI가 공개 지표만으로 낸 참고용 의견이며 투자 권유가 아닙니다. 과거 성과로 검증한 방법이 아닙니다.</div>' : ''}`;
  if (PRINT) $('#rc-view').querySelectorAll('details').forEach((d) => { d.open = true; }); // 접힌 의견·후보 표도 PDF 에 넣는다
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
    // hashchange 는 팝업을 닫으므로, 화면을 바로 바꾼 뒤 팝업을 연다
    history.pushState(null, '', '#consult');
    showTab();
    window.scrollTo({ top: 0 });
    $('#cs-dialog').showModal();
    $('#cs-question').focus();
    return;
  }
  const pdf = e.target.closest('button[data-act="pdf"]');
  if (pdf) return downloadPdf(pdf, `./api/recommends/${encodeURIComponent(recommendId)}/pdf`);
  if (!e.target.closest('button[data-act="delete"]')) return;
  const id = recommendId;
  if (!confirm('이 추천 기록을 삭제할까요? 되돌릴 수 없습니다.')) return;
  const r = await request(`./api/recommends/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!r.ok) { alert(r.error); return; }
  recommendId = undefined;
  showDetail('recommend', false);
  resetRecommendView('추천 기록을 삭제했습니다.');
  history.replaceState(null, '', '#recommend');
  loadRecommendList();
});

showTab(); // 모든 화면 스크립트가 준비된 뒤 첫 탭을 그린다
