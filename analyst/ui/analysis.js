// 탭 전환 + 주식분석(리포트) 화면. app.js 의 $, esc, num 을 같이 쓴다. 마크다운·검색 자동완성은 consult.js 도 쓴다.

// ───────── 탭 ─────────
function currentTab() {
  const tab = location.hash.slice(1).split('/')[0];
  // 'stock' 은 대시보드(web)에만 있는 보유 종목 화면이다.
  if (tab === 'stock' && document.getElementById('view-stock')) return tab;
  return ['analysis', 'consult', 'recommend'].includes(tab) ? tab : 'home';
}
function showTab() {
  const tab = currentTab();
  document.querySelectorAll('[data-view]').forEach((el) => { el.hidden = el.dataset.view !== tab; });
  document.querySelectorAll('[data-only]').forEach((el) => { el.hidden = el.dataset.only !== tab; });
  document.querySelectorAll('.tabs a').forEach((a) => a.setAttribute('aria-selected', a.dataset.tab === tab));
  if (tab === 'analysis') {
    loadReports();
    const id = location.hash.split('/')[1];
    if (id) openReport(id);
  }
  if (tab === 'consult') showConsult(location.hash.split('/')[1]);
  if (tab === 'recommend') showRecommend(location.hash.split('/')[1]);
}
window.addEventListener('hashchange', showTab);

// ───────── 작은 마크다운 렌더러(제목·표·목록·인용·강조·링크) ─────────
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
}
// SVG 도표는 <img> 데이터 URI 로 넣는다. 이미지로 렌더링된 SVG 는 스크립트·외부 리소스를 실행하지 않으므로
// 웹 자료를 읽은 모델이 만든 SVG 라도 페이지에 영향을 주지 못한다.
function figure(svg) {
  const src = svg.trim();
  if (!/^<svg[\s>]/i.test(src) || !/<\/svg>$/i.test(src)) return `<pre><code>${esc(src)}</code></pre>`;
  const withNs = /xmlns=/.test(src) ? src : src.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  const title = (withNs.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '도표';
  const vb = withNs.match(/viewBox="[\d.\s-]+?\s([\d.]+)\s+([\d.]+)"/);
  const size = vb ? ` width="${Math.round(vb[1])}" height="${Math.round(vb[2])}"` : '';
  return `<figure class="fig"><img src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(withNs)}" alt="${esc(title.trim())}"${size} loading="lazy"></figure>`;
}

// ── 표: 정렬은 셀이 아니라 열 단위로 정한다 ──
// 숫자 셀: 부호(+, -, −)·통화기호·각주(*)·단위가 붙은 수치. "확인 불가", "-" 같은 빈 값은 판정에서 뺀다.
const NUM_CELL = /^[(]?[-+−–]?[$₩]?\s?[\d][\d,.]*\s*(%p?|bp|배|x|×|원|달러|USD|KRW|억원?|조원?|만원?|천원?|백만|십억|[KMBT])?[)]?\s*\**$/i;
const EMPTY_CELL = /^(-|–|—|n\/?a|확인 ?불가|해당 ?없음|없음|미공시|\s*)$/i;
const plain = (c) => c.replace(/\*\*|`/g, '').trim();
function mdTable(head, marks, rows) {
  const n = Math.max(head.length, ...rows.map((r) => r.length));
  const align = [];
  for (let k = 0; k < n; k++) {
    const mk = marks[k] || '';
    if (/^:-+:$/.test(mk)) { align.push('c'); continue; }
    if (/^-+:$/.test(mk)) { align.push('r'); continue; }
    const vals = rows.map((r) => plain(r[k] ?? '')).filter((c) => !EMPTY_CELL.test(c));
    const nums = vals.filter((c) => NUM_CELL.test(c)).length;
    align.push(k > 0 && (!vals.length || nums / vals.length >= 0.6) ? 'r' : 'l'); // 전부 빈 값인 열은 숫자 열로
  }
  // 숫자 열이 대부분이면 너비를 고정: 첫 열(항목명)은 넓게, 숫자 열은 같은 너비로.
  const numCols = align.filter((a) => a === 'r').length;
  const fixed = numCols >= 2 && numCols >= n - 1;
  const first = fixed ? Math.min(34, Math.max(18, 100 - numCols * 14)) : 0;
  const colgroup = fixed ? `<colgroup><col style="width:${first}%">${'<col>'.repeat(n - 1)}</colgroup>` : '';
  const cls = (k) => (align[k] === 'r' ? ' class="n"' : align[k] === 'c' ? ' class="c"' : '');
  const row = (r, tag) => Array.from({ length: n }, (_, k) => `<${tag}${cls(k)}>${inline(r[k] ?? '')}</${tag}>`).join('');
  return `<div class="table-wrap"><table class="md${fixed ? ' fixed' : ''}">${colgroup}<thead><tr>${row(head, 'th')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${row(r, 'td')}</tr>`).join('')}</tbody></table></div>`;
}

function markdown(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^\s*```\s*([\w-]*)/))) { // 코드 블록. svg 는 도표로 렌더링
      const lang = m[1].toLowerCase(), buf = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(lang === 'svg' ? figure(buf.join('\n')) : `<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if ((m = l.match(/^(#{1,4})\s+(.*)/))) { const n = Math.min(m[1].length + 1, 5); out.push(`<h${n}>${inline(m[2])}</h${n}>`); i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\s*\|/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      const head = cells(l);
      const marks = cells(lines[i + 1]); i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(mdTable(head, marks, rows));
      continue;
    }
    if (/^\s*>/.test(l)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l)) {
      const ordered = /^\s*\d/.test(l);
      const buf = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        const depth = lines[i].match(/^\s*/)[0].length >= 2 ? ' class="sub-item"' : '';
        buf.push(`<li${depth}>${inline(lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))}</li>`);
      }
      out.push(ordered ? `<ol>${buf.join('')}</ol>` : `<ul>${buf.join('')}</ul>`);
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*\||\s*>|\s*```|\s*([-*+]|\d+[.)])\s)/.test(lines[i])) buf.push(lines[i++]);
    if (!buf.length) buf.push(lines[i++]);
    out.push(`<p>${inline(buf.join(' '))}</p>`);
  }
  return out.join('\n');
}

// ───────── 검색 자동완성 ─────────
// #<prefix>-query / -suggest / -picked 요소에 연결한다. 돌려주는 객체로 고른 종목을 읽고 지운다.
function stockSearch(prefix) {
  const input = $(`#${prefix}-query`), box = $(`#${prefix}-suggest`), label = $(`#${prefix}-picked`);
  let picked = null; // {symbol, name, market, nation, reuters}
  let timer, latest = 0;

  function setPicked(p) {
    picked = p;
    label.hidden = !p;
    if (p) label.innerHTML = `선택: <b>${esc(p.name)}</b> <small>${esc(p.symbol)} · ${esc(p.market || '')}</small> <button type="button" class="link" data-unpick>취소</button>`;
  }
  label.addEventListener('click', (e) => { if (e.target.closest('[data-unpick]')) setPicked(null); });

  input.addEventListener('input', () => {
    setPicked(null);
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) { box.hidden = true; return; }
    timer = setTimeout(async () => {
      const seq = ++latest;
      let r;
      try { r = await (await fetch(`./api/search?q=${encodeURIComponent(q)}`)).json(); } catch { r = { ok: false }; }
      if (seq !== latest) return;
      const hits = (r.ok ? r.data?.results || [] : []).slice(0, 10);
      if (!hits.length) {
        box.innerHTML = `<li class="hint">${r.ok ? '검색 결과가 없습니다.' : esc(r.error || '검색에 실패했습니다.')} 입력한 이름 그대로 분석할 수 있습니다.</li>`;
      } else {
        const flag = (n) => (n === 'KOR' ? '🇰🇷' : n === 'USA' ? '🇺🇸' : '');
        box.innerHTML = hits.map((h, k) => `<li data-k="${k}">${flag(h.nation)} <b>${esc(h.name)}</b> <small>${esc(h.symbol)} · ${esc(h.market || '')}</small><small class="src">${esc(h.source || '')}</small></li>`).join('');
        box.onclick = (e) => {
          const li = e.target.closest('li[data-k]');
          if (!li) return;
          const h = hits[li.dataset.k];
          setPicked({ symbol: h.symbol, name: h.name, market: h.market, nation: h.nation, reuters: h.reuters });
          input.value = h.name;
          box.hidden = true;
        };
      }
      box.hidden = false;
    }, 250);
  });
  document.addEventListener('click', (e) => { if (!input.parentElement.contains(e.target)) box.hidden = true; });

  return {
    input,
    body: () => ({ query: input.value.trim(), ...(picked || {}) }),
    select: (p) => { setPicked(p); input.value = p.name; box.hidden = true; },
    clear: () => { input.value = ''; setPicked(null); },
  };
}
const reportSearch = stockSearch('an');

// ───────── 생성 요청 ─────────
$('#an-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#an-submit');
  btn.disabled = true; $('#an-msg').textContent = '';
  try {
    const body = { ...reportSearch.body(), notes: $('#an-notes').value.trim() };
    const r = await (await fetch('./api/reports', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (!r.ok) { $('#an-msg').innerHTML = `<span class="err">${esc(r.error)}</span>`; return; }
    reportSearch.clear(); $('#an-notes').value = '';
    location.hash = `#analysis/${r.id}`;
  } catch {
    $('#an-msg').innerHTML = '<span class="err">서버에 연결할 수 없습니다</span>';
  } finally { btn.disabled = false; }
});

// ───────── 목록·보기 ─────────
const RATING_CLASS = { 매수: 'buy', 보유: 'hold', 회피: 'avoid' };
const fmtDate = (s) => (s ? new Date(s).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

async function loadReports() {
  let r;
  try { r = await (await fetch('./api/reports', { cache: 'no-store' })).json(); } catch { r = { ok: false }; }
  const el = $('#an-reports');
  if (!r.ok) { el.innerHTML = '<div class="err">목록을 불러오지 못했습니다</div>'; return; }
  const activeId = location.hash.split('/')[1];
  el.innerHTML = r.data.length ? r.data.map((x) => `<a class="item report-item${x.id === activeId ? ' active' : ''}" href="#analysis/${esc(x.id)}">
    <span>${esc(x.title)}<small>${esc(x.ticker || '')} · ${fmtDate(x.createdAt)}</small></span>
    <span>${x.status === 'running' ? '<span class="badge run">작성 중</span>' : x.status === 'error' ? '<span class="badge avoid">실패</span>' : x.rating ? `<span class="badge ${RATING_CLASS[x.rating] || ''}">${esc(x.rating)}</span>` : ''}</span>
  </a>`).join('') : '<div class="empty">아직 리포트가 없습니다</div>';
}

let pollTimer, viewing;
async function openReport(id) {
  viewing = id;
  clearTimeout(pollTimer);
  let r;
  try { r = await (await fetch(`./api/reports/${encodeURIComponent(id)}`, { cache: 'no-store' })).json(); } catch { r = { ok: false, error: '서버에 연결할 수 없습니다' }; }
  if (viewing !== id) return;
  const view = $('#an-view');
  if (!r.ok) { view.innerHTML = `<div class="err">${esc(r.error)}</div>`; return; }
  const rep = r.data;
  if (rep.status === 'running') {
    const min = Math.floor((Date.now() - new Date(rep.createdAt)) / 60000);
    view.innerHTML = `<div class="running"><div class="spinner"></div><div><b>${esc(rep.title)}</b> 리포트를 작성하고 있습니다.<div class="sub">공시·실적·밸류에이션 자료를 찾는 중 · ${min}분 경과</div></div></div>`;
    pollTimer = setTimeout(() => { if (currentTab() === 'analysis') openReport(id); }, 5000);
    return;
  }
  loadReports();
  if (rep.status === 'error') {
    view.innerHTML = reportActions(rep) + `<h2>${esc(rep.title)}</h2><div class="err">리포트 생성 실패: ${esc(rep.error)}</div>`;
    return;
  }
  view.innerHTML = reportActions(rep) + ratingBox(rep) + `<article class="report">${markdown(rep.body || '')}</article>`;
}

function ratingBox(rep) {
  const s = rep.summary;
  if (!s) return '';
  const cur = s.currency === 'USD' ? (v) => `$${num(v)}` : (v) => `${num(v, 0)}원`;
  const upside = (t) => (s.price && t != null ? ` <small class="${t >= s.price ? 'up' : 'down'}">${t >= s.price ? '+' : ''}${(((t - s.price) / s.price) * 100).toFixed(1)}%</small>` : '');
  const cell = (k, v) => `<div><div class="label">${k}</div><div class="v">${v ?? '-'}</div></div>`;
  return `<div class="rating-box">
    <div class="rb-head">
      <div><div class="rb-name">${esc(s.name || rep.title)}</div><div class="sub">${esc([s.ticker, s.exchange].filter(Boolean).join(' · '))} · 작성 ${fmtDate(rep.finishedAt || rep.createdAt)}${rep.dataSources?.length ? ` · 데이터 ${esc(rep.dataSources.join('·'))} + 웹 검색` : ''}</div></div>
      <div class="rb-rating ${RATING_CLASS[s.rating] || ''}">${esc(s.rating || '-')}<small>확신도 ${esc(s.conviction || '-')}</small></div>
    </div>
    <div class="rb-grid">
      ${cell(`현재가${s.price_date ? ` <small>${esc(s.price_date)}</small>` : ''}`, s.price != null ? cur(s.price) : '-')}
      ${cell('강세 목표 (12M)', s.bull_target != null ? cur(s.bull_target) + upside(s.bull_target) : '-')}
      ${cell('약세 목표 (12M)', s.bear_target != null ? cur(s.bear_target) + upside(s.bear_target) : '-')}
      ${cell('시가총액', esc(s.market_cap))}
      ${cell('P/E', s.pe != null ? num(s.pe, 1) + '배' : '-')}
      ${cell('EV/EBITDA', s.ev_ebitda != null ? num(s.ev_ebitda, 1) + '배' : '-')}
      ${cell('배당수익률', esc(s.dividend_yield))}
    </div>
    ${s.one_line ? `<div class="rb-line">${esc(s.one_line)}</div>` : ''}
  </div>`;
}

// ───────── 삭제·HTML 다운로드 ─────────
function reportActions(rep) {
  return `<div class="report-actions">
    ${rep.status === 'done' ? '<button type="button" data-act="download">HTML 다운로드</button>' : ''}
    <button type="button" data-act="delete" class="danger">삭제</button>
  </div>`;
}

$('#an-view').addEventListener('click', async (e) => {
  const act = e.target.closest('button[data-act]')?.dataset.act;
  const id = viewing;
  if (!act || !id) return;
  if (act === 'delete') {
    if (!confirm('이 리포트를 삭제할까요? 되돌릴 수 없습니다.')) return;
    let r;
    try { r = await (await fetch(`./api/reports/${encodeURIComponent(id)}`, { method: 'DELETE' })).json(); } catch { r = { ok: false, error: '서버에 연결할 수 없습니다' }; }
    if (!r.ok) { alert(r.error); return; }
    viewing = null;
    $('#an-view').innerHTML = '<div class="empty">리포트를 삭제했습니다.</div>';
    if (location.hash !== '#analysis') history.replaceState(null, '', '#analysis');
    loadReports();
  }
  if (act === 'download') downloadHtml(id);
});

// 화면에 그린 리포트 + 스타일을 한 파일로 묶는다(도표는 데이터 URI 라 오프라인에서도 보인다).
async function downloadHtml(id) {
  const r = await (await fetch(`./api/reports/${encodeURIComponent(id)}`)).json();
  if (!r.ok) return;
  const rep = r.data;
  const css = await (await fetch(`${UI_BASE}style.css`)).text();
  const s = rep.summary || {};
  const title = `${s.name || rep.title}${s.ticker ? ` (${s.ticker})` : ''} 분석 리포트`;
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${css}
body { max-width: 980px; margin: 0 auto; padding: 24px 20px; }
.export-head { color: var(--muted); font-size: 12px; margin-bottom: 12px; }
@media print { .fig img { max-width: 100%; height: auto; } }
</style></head>
<body><div class="panel">
<div class="export-head">AI 리서치 · 작성 ${esc(new Date(rep.finishedAt || rep.createdAt).toLocaleString('ko-KR'))}${rep.input?.notes ? ` · 질문: ${esc(rep.input.notes)}` : ''}</div>
${ratingBox(rep)}
<article class="report">${markdown(rep.body || '')}</article>
</div></body></html>`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const date = (rep.finishedAt || rep.createdAt || '').slice(0, 10);
  a.download = `${(s.name || rep.title).replace(/[\\/:*?"<>|]/g, '')}_${s.ticker || ''}_${date}.html`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

