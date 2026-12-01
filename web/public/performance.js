// 성적표(전진 검증) 화면: 상담 목록 위 요약과 상담 상세의 결과 카드. 계산은 performance.mjs 가 하고 여기서는 보여주기만 한다.
// app.js 의 $, esc 와 consult-charts.js 의 STANCE, signedFixed, stanceBadge, consult.js 의 request 를 같이 쓴다.
let perf, perfError, perfLoading, perfMonth = 1;

const signedPct = (v, unit = '%') => (v == null ? '-' : `${v > 0 ? '+' : ''}${v.toFixed(1)}${unit}`);
const shortDate = (d) => d.replaceAll('-', '.');
const hitMark = (signal, excess) => {
  if (signal === 'neutral') return '<span class="sub">채점 제외</span>';
  const hit = signal === 'bullish' ? excess > 0 : excess < 0;
  return `<span class="pf-mark ${hit ? 'hit' : 'miss'}">${hit ? '✓ 적중' : '✗ 빗나감'}</span>`;
};

// 서버가 시세를 캐시하므로 화면을 옮길 때마다 새로 받아도 된다
function loadPerformance() {
  perfLoading ||= request('./api/performance').then((r) => {
    perfLoading = null;
    perfError = r.ok ? null : r.error;
    if (r.ok) perf = r.data;
    paintPerfSummary();
    paintPerfCard();
  });
  return perfLoading;
}

function paintPerfSummary() {
  const el = $('#cs-perf-body');
  if (!perf) { el.innerHTML = perfError ? '<div class="err">성적표를 불러오지 못했습니다</div>' : '<div class="sub">불러오는 중…</div>'; return; }
  const s = perf.summary[perfMonth], all = s.all;
  $('#cs-perf-line').textContent = all.n ? `적중 ${all.hitRate == null ? '-' : `${all.hitRate}%`} · 표본 ${all.n}` : '채점 대기';
  const tabs = `<div class="pf-tabs" role="group" aria-label="채점 기간">${perf.horizons.map((m) => `<button type="button" data-month="${m}" aria-pressed="${m === perfMonth}">${m}개월</button>`).join('')}</div>`;
  const waiting = [s.pending && `대기 ${s.pending}건 (가장 이른 채점 ${shortDate(s.nextDue)} 다음 날)`, s.nodata && `시세 없음 ${s.nodata}건`].filter(Boolean).join(' · ');
  if (!all.n) { el.innerHTML = `${tabs}<div class="sub">${perfMonth}개월이 지난 판단이 아직 없습니다.${waiting ? `<br>${waiting}` : ''}</div>`; return; }
  const group = (label, g) => `<tr><th>${label}</th><td>${g.n}</td><td>${signedPct(g.meanExcess, '%p')}</td></tr>`;
  const source = (label, x) => `<tr><th>${label}</th><td>${x.n}</td><td>${x.calls ? `${x.hitRate}% (${x.hits}/${x.calls})` : '-'}</td></tr>`;
  el.innerHTML = `${tabs}
    ${all.n < perf.minSample ? `<div class="pf-warn">표본이 ${all.n}건으로 적어(${perf.minSample}건 미만) 참고만 하세요.</div>` : ''}
    <div class="pf-head"><b>${all.hitRate == null ? '-' : `${all.hitRate}%`}</b><span>방향 적중률 (${all.hits}/${all.calls}, 중립 제외)</span></div>
    <table class="pf-table"><thead><tr><th>합의</th><th>건수</th><th>평균 초과</th></tr></thead>
      <tbody>${group('강세', all.bullish)}${group('중립', all.neutral)}${group('약세', all.bearish)}</tbody></table>
    <table class="pf-table"><thead><tr><th>출처</th><th>표본</th><th>적중률</th></tr></thead>
      <tbody>${source('상담', s.consult)}${source('추천', s.recommend)}</tbody></table>
    <table class="pf-table"><thead><tr><th>위원</th><th>적중률</th><th>판단대로</th></tr></thead>
      <tbody>${s.agents.map((a) => `<tr><th>${esc(a.label.split(' ').at(-1))}</th><td>${a.calls ? `${a.hitRate}% (${a.hits}/${a.calls})` : '-'}</td><td>${signedPct(a.meanEdge, '%p')}</td></tr>`).join('')}</tbody></table>
    <div class="sub">점수-초과수익 순위 상관: ${all.n < perf.minIc ? `표본 ${perf.minIc}건부터 표시` : all.ic == null ? '계산 불가' : signedFixed(all.ic)}</div>
    ${waiting ? `<div class="sub">${waiting}</div>` : ''}
    <div class="sub">초과수익 = 종목 수익률 - 지수(코스피·S&amp;P500), 배당 제외. '판단대로'는 위원의 약세 판단은 부호를 뒤집은 평균 초과수익입니다. 같은 날 같은 종목은 최근 판단만 셉니다.</div>`;
}

// 상담 상세의 결과 카드. 상담 화면을 다시 그릴 때마다 consult.js 가 부른다.
function paintPerfCard() {
  const el = $('#cs-view .pf-card');
  if (!el) return;
  const it = perf?.items.find((x) => x.source === 'consult' && x.id === el.dataset.id);
  if (!it) { el.innerHTML = `<h3>이후 성적</h3><div class="sub">${perfError ? '성적을 불러오지 못했습니다' : perfLoading || !perf ? '불러오는 중…' : '아직 채점 대상이 아닙니다'}</div>`; return; }
  const rows = perf.horizons.map((m) => {
    const h = it.horizons[m];
    if (h.status === 'done') return `<tr><th>${m}개월</th><td>${signedPct(h.ret)}</td><td>${signedPct(h.benchRet)}</td><td><b>${signedPct(h.excess, '%p')}</b></td><td>${hitMark(it.stance, h.excess)}</td></tr>`;
    const note = h.status === 'pending' ? `대기 (${shortDate(h.due)} 다음 날부터)` : '시세 없음';
    return `<tr><th>${m}개월</th><td colspan="4" class="sub">${note}</td></tr>`;
  });
  el.innerHTML = `<h3>이후 성적</h3>
    <div class="sub">상담 시 합의 ${stanceBadge(it.stance)} ${signedFixed(it.score)} · 기준가 ${it.base ? `${it.base.close.toLocaleString('ko-KR', { maximumFractionDigits: 2 })} (${shortDate(it.base.date)} 종가)` : '확정 전'} · 비교 지수 ${esc(it.benchName)}</div>
    <div class="pf-scroll"><table class="pf-table"><thead><tr><th>기간</th><th>종목</th><th>지수</th><th>초과수익</th><th>결과</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

$('#cs-perf-body').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-month]');
  if (!b) return;
  perfMonth = Number(b.dataset.month);
  paintPerfSummary();
});
