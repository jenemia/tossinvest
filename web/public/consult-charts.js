// 종목 상담 인포그래픽. 값은 서버가 참고 데이터에서 뽑은 facts 와 상담의 위원 의견만 쓴다.
// 데이터가 없는 도표는 그리지 않는다. 마우스를 올리면(터치는 누르면) 값이 보인다: data-tip.

const MEMBERS = [
  ['buffett', '워런 버핏', '해자·장기 보유'], ['graham', '벤저민 그레이엄', '안전마진'], ['munger', '찰리 멍거', '우량 기업·적정 가격'],
  ['lynch', '피터 린치', '성장 대비 가격(PEG)'], ['druckenmiller', '스탠리 드러켄밀러', '실적 변곡점'],
  ['sacerdote', '알렉스 서서도트', '성장주 S커브'],
];
const STANCE = { bullish: ['강세', 'buy', '▲'], neutral: ['중립', 'hold', '●'], bearish: ['약세', 'avoid', '▼'] };
const stanceBadge = (s) => (STANCE[s] ? `<span class="badge ${STANCE[s][1]}">${STANCE[s][2]} ${STANCE[s][0]}</span>` : '');
const moodOf = (o) => (!o ? 'thinking' : o.abstained ? 'abstain' : o.signal);
const SIGN = { bullish: 1, neutral: 0, bearish: -1 };
const signedFixed = (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
const clamp = (v, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, v));

// ───────── 합의: 반원 게이지 + 표 분포 ─────────
function gauge(k) {
  // -1(왼쪽) ~ +1(오른쪽). 경계 ±0.25 는 consult.mjs 의 STANCE_AT 와 같다.
  const point = (v, r) => { const a = Math.PI * (1 - (v + 1) / 2); return `${(100 + r * Math.cos(a)).toFixed(1)} ${(100 - r * Math.sin(a)).toFixed(1)}`; };
  const arc = (from, to, cls) => `<path class="${cls}" d="M${point(from, 80)} A80 80 0 0 1 ${point(to, 80)}"/>`;
  return `<svg class="gauge" viewBox="0 0 200 124" role="img" aria-label="합의 점수 ${signedFixed(k.score)}, ${STANCE[k.stance][0]}">
    ${arc(-1, -0.27, 'g-bear')}${arc(-0.23, 0.23, 'g-flat')}${arc(0.27, 1, 'g-bull')}
    <path class="g-needle" d="M100 100 L${point(k.score, 68)}"/><circle class="g-hub" cx="100" cy="100" r="6"/>
    <text x="20" y="118" text-anchor="middle">약세 -1</text><text x="180" y="118" text-anchor="middle">+1 강세</text>
  </svg>`;
}

function verdictPanel(k) {
  const parts = [['bearish', k.bearish], ['neutral', k.neutral], ['bullish', k.bullish]].filter(([, n]) => n);
  return `<div class="ig-card cs-verdict">
    <h3>위원회 합의</h3>
    ${gauge(k)}
    <div class="cs-verdict-label ${STANCE[k.stance][1]}"><b>${STANCE[k.stance][2]} ${STANCE[k.stance][0]}</b><span>${signedFixed(k.score)}</span></div>
    <div class="vote-bar">${parts.map(([s, n]) => `<i class="v-${s}" style="flex:${n}" data-tip="${STANCE[s][0]} ${n}명">${STANCE[s][0]} ${n}</i>`).join('')}</div>
    ${k.abstained ? `<div class="sub">기권 ${k.abstained}명은 합의에서 제외</div>` : ''}
  </div>`;
}

// ───────── 위원별 의견 지도: 방향 × 확신도 ─────────
function opinionMap(byId, running) {
  // 끝난 상담은 의견이 있는 위원만(위원이 늘기 전의 상담)
  const rows = MEMBERS.filter(([id]) => running || byId[id]).map(([id, label]) => {
    const o = byId[id];
    const v = o && !o.abstained ? SIGN[o.signal] * o.confidence : null;
    const text = !o ? (running ? '생각 중…' : '의견 없음') : o.abstained ? '기권' : `${STANCE[o.signal][0]} ${Math.round(o.confidence)}`;
    const bar = v == null ? '' : v === 0 ? '<i class="m-dot"></i>' : `<i class="m-bar v-${o.signal}" style="width:${Math.abs(v) / 2}%"></i>`;
    return `<div class="m-row" data-tip="${esc(label)} · ${text}">
      ${avatar(id, { mood: moodOf(o) })}<span class="m-name">${esc(label.split(' ').at(-1))}</span>
      <span class="m-track">${bar}</span><span class="m-value">${text}</span></div>`;
  });
  return `<div class="ig-card cs-map">
    <h3>위원별 판단 <small>막대 길이 = 확신도(0~100)</small></h3>
    <div class="m-axis"><span></span><span></span><span class="m-scale"><b>◀ 약세</b><b>중립</b><b>강세 ▶</b></span><span></span></div>
    ${rows.join('')}
  </div>`;
}

// ───────── 위원 카드: 캐릭터 + 분류된 코멘트 ─────────
// 키는 consult.mjs 의 POINT_KINDS 와 같다
const KINDS = { verdict: '판단', positive: '긍정', negative: '부정', evidence: '근거', condition: '조건', limit: '한계' };
const pointList = (points) => `<ul class="points">${points.map((p) => {
  const kind = KINDS[p.kind] ? p.kind : 'evidence';
  return `<li class="point k-${kind}"><h4><em>${KINDS[kind]}</em>${esc(p.title)}</h4><p>${esc(p.text)}</p></li>`;
}).join('')}</ul>`;

function agentCard([id, label, style], o, running) {
  if (!o && !running) return '';
  // 분류가 없는 의견(기권 사유, 분류 전 상담)은 글 그대로 보여준다
  const body = !o ? '<div class="bubble thinking"><span></span><span></span><span></span></div>'
    : o.points?.length ? pointList(o.points) : `<div class="bubble">${esc(o.reasoning)}</div>`;
  const meter = !o ? '' : o.abstained
    ? '<div class="who-meter"><span class="badge">기권</span></div>'
    : `<div class="who-meter">${stanceBadge(o.signal)}<span class="meter" data-tip="확신도 ${Math.round(o.confidence)} / 100"><i class="v-${o.signal}" style="width:${clamp(o.confidence)}%"></i></span><b>${Math.round(o.confidence)}</b></div>`;
  return `<article class="cs-agent${o ? '' : ' waiting'}" style="--who:${characterColor(id)}">
    <header>${avatar(id, { mood: moodOf(o), label })}<div><b>${esc(label)}</b><small>${esc(style)}</small></div></header>
    ${meter}${body}
  </article>`;
}

function agentSection(opinions, running) {
  const byId = Object.fromEntries(opinions.map((o) => [o.id, o]));
  const cards = MEMBERS.map((m) => agentCard(m, byId[m[0]], running)).join('');
  return cards ? `<div class="cs-agents">${cards}</div>` : '';
}

// ───────── 종목 핵심 지표 ─────────
const money = (v, currency) => (v == null ? '-' : currency === 'KRW' ? `${num(v, 0)}원` : currency === 'USD' ? `$${num(v)}` : `${num(v)} ${currency || ''}`);
// 재무 금액: 네이버 단위(억원 / USD(백만))를 읽기 쉬운 크기로
function amount(v, unit) {
  if (v == null) return '-';
  const abs = Math.abs(v);
  if (unit === '억원') return abs >= 10_000 ? `${num(v / 10_000, 1)}조` : `${num(v, 0)}억`;
  const currency = unit.match(/[A-Z]{3}/)?.[0] || '';
  const mark = currency === 'USD' ? '$' : `${currency} `;
  return abs >= 1000 ? `${mark}${num(v / 1000, 1)}B` : `${mark}${num(v, 0)}M`;
}
const period = (label) => label.slice(0, 7).replace(/[-.]$/, '').replace('-', '.');

const statTile = (label, value, note = '') => `<div class="stat"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ''}</div>`;

// 최저~최고 범위 위에 현재가(과 평균)를 찍는다
function rangeBar(title, { low, high, mean, price, currency, lowLabel = '최저', highLabel = '최고' }) {
  const at = (v) => clamp(((v - low) / (high - low)) * 100);
  return `<div class="range">
    <div class="range-title">${title}</div>
    <div class="range-track">
      ${mean != null ? `<i class="range-mean" style="left:${at(mean)}%" data-tip="평균 ${money(mean, currency)}"></i>` : ''}
      <i class="range-now" style="left:${at(price)}%" data-tip="현재가 ${money(price, currency)}"></i>
    </div>
    <div class="range-ends"><span>${lowLabel} ${money(low, currency)}</span><span>${highLabel} ${money(high, currency)}</span></div>
  </div>`;
}

function pricePosition(f) {
  const out = [];
  if (f.price != null && f.low52 != null && f.high52 > f.low52) {
    // 시세 시점 차이로 현재가가 범위를 살짝 벗어날 수 있다
    const low = Math.min(f.low52, f.price), high = Math.max(f.high52, f.price);
    out.push(rangeBar(`52주 범위 <b>하단에서 ${Math.round(((f.price - low) / (high - low)) * 100)}% 위치</b>`, { low, high, price: f.price, currency: f.currency }));
  }
  const { mean, low, high } = f.target;
  if (f.price && mean != null) {
    const gap = ((mean - f.price) / f.price) * 100;
    const title = `애널리스트 평균 목표가 ${money(mean, f.currency)} <b class="${sign(gap)}">현재가 대비 ${gap > 0 ? '+' : ''}${gap.toFixed(1)}%</b>`;
    if (low != null && high > low) out.push(rangeBar(title, { low: Math.min(low, f.price), high: Math.max(high, f.price), mean, price: f.price, currency: f.currency }));
    else out.push(`<div class="range"><div class="range-title">${title}</div></div>`);
  }
  if (!out.length) return '';
  return `<div class="ig-card"><h3>지금 가격의 위치</h3>${out.join('')}
    <div class="legend"><span><i class="key-now"></i>현재가</span>${f.target.low != null ? '<span><i class="key-mean"></i>목표가 평균</span>' : ''}</div></div>`;
}

function priceChart(f) {
  const p = f.closes;
  if (p.length < 2) return '';
  const values = p.map((x) => x.value);
  const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
  const x = (i) => (i / (p.length - 1)) * 100, y = (v) => 94 - ((v - min) / span) * 84;
  const path = p.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)} ${y(d.value).toFixed(2)}`).join('');
  const change = ((values.at(-1) - values[0]) / values[0]) * 100;
  const step = 100 / (p.length - 1);
  return `<div class="ig-card"><h3>5년 주가 <small>분기말 종가 · 기간 중 <b class="${sign(change)}">${change > 0 ? '+' : ''}${change.toFixed(0)}%</b></small></h3>
    <div class="spark" role="img" aria-label="${p[0].label} ${money(values[0], f.currency)} 에서 ${p.at(-1).label} ${money(values.at(-1), f.currency)}">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none"><path class="spark-area" d="${path}L100 100L0 100Z"/><path class="spark-line" d="${path}"/></svg>
      <i class="spark-end" style="top:${y(values.at(-1))}%"></i>
      <div class="spark-hits">${p.map((d, i) => `<i style="left:${x(i) - step / 2}%;width:${step}%" data-tip="${d.label} · ${money(d.value, f.currency)}"></i>`).join('')}</div>
    </div>
    <div class="range-ends"><span>${p[0].label.replace('-', '.')}</span><span>최저 ${money(min, f.currency)} · 최고 ${money(max, f.currency)}</span><span>${p.at(-1).label.replace('-', '.')}</span></div>
  </div>`;
}

// 세로 막대(묶음). 음수는 기준선 아래로. 추정치는 빗금.
function barChart(title, sets, format) {
  const used = sets.filter((s) => s.points.length);
  if (!used.length) return '';
  const labels = used[0].points.map((d) => d.label);
  const all = used.flatMap((s) => s.points.map((d) => d.value)).filter((v) => v != null);
  const max = Math.max(0, ...all), min = Math.min(0, ...all), span = max - min || 1;
  const zero = (-min / span) * 100;
  const groups = labels.map((label, i) => {
    const estimate = used.some((s) => s.points[i]?.estimate);
    const bars = used.map((s) => {
      const v = s.points[i]?.value;
      if (v == null) return '<span class="bar-slot"></span>';
      const h = (Math.abs(v) / span) * 100;
      return `<span class="bar-slot" data-tip="${esc(period(label))}${estimate ? ' (추정)' : ''} ${s.name} ${format(v)}">
        <i class="bar ${s.cls}${v < 0 ? ' neg' : ''}${estimate ? ' est' : ''}" style="height:${h}%;bottom:${v < 0 ? zero - h : zero}%"></i></span>`;
    }).join('');
    return `<div class="bar-group"><div class="bar-plot"><i class="bar-zero" style="bottom:${zero}%"></i>${bars}</div>
      <div class="bar-label">${period(label)}${estimate ? '<small>추정</small>' : ''}</div>
      ${used.map((s) => `<div class="bar-value"><i class="${s.cls}"></i>${format(s.points[i]?.value)}</div>`).join('')}</div>`;
  });
  return `<div class="ig-card"><h3>${title}</h3>
    ${used.length > 1 ? `<div class="legend">${used.map((s) => `<span><i class="${s.cls}"></i>${s.name}</span>`).join('')}</div>` : ''}
    <div class="bars">${groups.join('')}</div></div>`;
}

// 재무 비율: 최근 실적값과 직전 대비 변화. 좋고 나쁨은 판정하지 않는다(업종마다 기준이 다름).
function ratioTiles(f) {
  const tiles = [['부채비율', f.debtRatio], ['D/E', f.debtToEquity], ['유동비율', f.currentRatio], ['당좌비율', f.quickRatio], ['ROE', f.roe]].map(([name, points]) => {
    const actual = points.filter((d) => d.value != null && !d.estimate);
    const now = actual.at(-1), prev = actual.at(-2);
    if (!now) return '';
    const diff = prev ? now.value - prev.value : null;
    return statTile(name, `${num(now.value, 1)}%`, `${period(now.label)}${diff == null ? '' : ` · 직전 대비 ${diff > 0 ? '▲' : diff < 0 ? '▼' : ''}${num(Math.abs(diff), 1)}%p`}`);
  }).join('');
  return tiles ? `<div class="ig-card"><h3>재무 건전성</h3><div class="stats">${tiles}</div></div>` : '';
}

function factsSection(f) {
  if (!f) return '';
  const tiles = [
    f.price != null && statTile('현재가', money(f.price, f.currency), esc(f.priceDate)),
    f.per != null && statTile('PER', `${num(f.per, 1)}배`),
    f.pbr != null && statTile('PBR', `${num(f.pbr, 1)}배`),
    f.dividendYield != null && statTile('배당수익률', `${num(f.dividendYield)}%`),
  ].filter(Boolean).join('');
  const charts = [
    pricePosition(f),
    priceChart(f),
    barChart('연간 매출·순이익', [{ name: '매출', cls: 's1', points: f.revenue }, { name: '순이익', cls: 's2', points: f.netIncome }], (v) => amount(v, f.unit)),
    f.fcf.length
      ? barChart('연간 잉여현금흐름(FCF)', [{ name: 'FCF', cls: 's2', points: f.fcf }], (v) => amount(v, f.fcfUnit || f.unit))
      : barChart('연간 영업이익률', [{ name: '영업이익률', cls: 's1', points: f.operatingMargin }], (v) => (v == null ? '-' : `${num(v, 1)}%`)),
    ratioTiles(f),
  ].join('');
  if (!tiles && !charts) return '';
  return `<section class="cs-facts">
    <h2>종목 한눈에 보기 <small class="sub">상담 시작 시점의 네이버 금융·야후 파이낸스 데이터</small></h2>
    ${tiles ? `<div class="stats stats-top">${tiles}</div>` : ''}
    <div class="ig-grid">${charts}</div>
  </section>`;
}

// ───────── 사업 내용·사업 투자 ─────────
// 값은 consult-business.mjs 가 검증한 것(출처는 http·https 만). 사업 조사가 없던 예전 상담에는 그리지 않는다.
const sourceLink = (s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>`;

const investmentCard = (x) => `<article class="ig-card cs-invest">
  <div class="cs-tags">${[x.category, x.status].filter(Boolean).map((t) => `<span class="badge">${esc(t)}</span>`).join('')}</div>
  <h3>${esc(x.title)}</h3>
  <div class="sub">금액 ${esc(x.amount || '확인 불가')} · ${esc(x.period || '시점 확인 불가')}</div>
  <p>${esc(x.detail)}</p>
  <p><b>성장 근거</b> ${esc(x.growth)}</p>
  <div class="sub">출처: ${x.sources.map(sourceLink).join(' · ')}</div>
</article>`;

function businessSection(b) {
  if (!b) return '';
  if (b.error) return `<section class="cs-business"><h2>사업 내용과 성장 투자</h2><div class="sub">사업 조사에 실패해 시세·재무 데이터만으로 판단했습니다 (${esc(b.error)})</div></section>`;
  const markets = (b.markets || []).map((m) => `<li><b>${esc(m.name)}</b> ${esc(m.adoption)}<div class="sub">출처: ${m.sources.map(sourceLink).join(' · ')}</div></li>`).join('');
  const segments = b.segments.map((s) => `<li><b>${esc(s.name)}</b> <span class="sub">${esc(s.share)}</span><br>${esc(s.description)}</li>`).join('');
  return `<section class="cs-business">
    <h2>사업 내용과 성장 투자 <small class="sub">상담 시작 시점의 AI 웹 조사 · 중요한 내용은 출처에서 확인하세요</small></h2>
    <div class="ig-card"><h3>사업 요약</h3><p>${esc(b.summary)}</p>${segments ? `<ul>${segments}</ul>` : ''}</div>
    ${markets ? `<div class="ig-card"><h3>성장 시장과 보급 단계</h3><ul>${markets}</ul></div>` : ''}
    <h3>성장 가능성의 근거가 되는 사업 투자</h3>
    ${b.investments.length ? `<div class="ig-grid">${b.investments.map(investmentCard).join('')}</div>` : '<div class="sub">출처를 확인한 투자 내용이 없습니다.</div>'}
    ${b.risks.length ? `<div class="ig-card"><h3>투자가 성과를 못 낼 수 있는 이유</h3><ul>${b.risks.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : ''}
    ${b.limits?.length ? `<div class="sub">조사의 한계: ${b.limits.map(esc).join(' ')}</div>` : ''}
  </section>`;
}

// ───────── 툴팁 ─────────
const tip = document.createElement('div');
tip.className = 'cs-tip';
tip.hidden = true;
document.body.append(tip);
function showTip(e) {
  const target = e.target.closest?.('[data-tip]');
  tip.hidden = !target;
  if (!target) return;
  tip.textContent = target.dataset.tip;
  tip.style.left = `${clamp(e.clientX - tip.offsetWidth / 2, 8, document.documentElement.clientWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${e.clientY - tip.offsetHeight - 12}px`;
}
document.addEventListener('pointermove', showTip);
document.addEventListener('pointerdown', showTip);
document.addEventListener('scroll', () => { tip.hidden = true; }, true);
