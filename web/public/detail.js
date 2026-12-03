// 보유 종목 상세: 감시 조건·알림 이력(watch)과 상담 이력(analyst). 조회만 한다.
const SD_STATUS = { pending: '승인 대기', simulated: '모의 기록', sending: '전송 중', sent: '주문 접수', unknown: '결과 확인 필요', rejected: '거절', expired: '만료' };
const SD_SIGNAL = { bullish: '강세', neutral: '중립', bearish: '약세' };
const SD_MAX_CONSULTS = 5;
let sdOpen = 0; // 다른 종목을 연 뒤에 도착한 응답은 버린다

const sdWhen = (iso) => new Date(iso).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' });
const sdEmpty = (text) => `<div class="empty">${esc(text)}</div>`;

function sdConditions(r) {
  if (!r.ok) return `<div class="err">${esc(r.error)}</div>`;
  const { conditions, weights, metrics, lastRunAt, error } = r.data;
  const on = conditions.filter((c) => c.enabled);
  const rows = on.map((c) => {
    const x = c.result;
    const state = !x ? '미판정' : x.met === true ? '✅ 충족' : x.met === false ? '미충족' : '확인 불가';
    const rule = c.metric === 'custom' ? '' : `${metrics[c.metric]} ${c.value} ${c.op === '>=' ? '이상' : '이하'}${c.period ? ` (${c.period})` : ''}`;
    const links = (x?.sources || []).map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">출처${i + 1}</a>`).join(' ');
    return `<div class="sd-row"><b>${c.side === 'add' ? '<span class="up">매수(추가)</span>' : '<span class="down">매도(축소)</span>'} · ${state}</b> ${esc(c.text)}
      <small>${esc(c.member)}${rule ? ` · ${esc(rule)}` : ''}${x?.actual != null ? ` · 실제 ${esc(x.actual)}` : ''}${x?.period ? ` · ${esc(x.period)}` : ''}</small>
      ${x?.note ? `<small>${x.ai ? 'AI 판정 · ' : ''}${esc(x.note)} ${links}</small>` : ''}</div>`;
  }).join('');
  const off = conditions.length - on.length;
  return [
    on.length ? rows : sdEmpty('추적 중인 조건이 없습니다. 알림이 오지 않습니다.'),
    `<small class="sub">${off ? `꺼진 초안 ${off}개 · ` : ''}${weights ? `목표 비중 축소 ${weights.reduce}% / 기본 ${weights.base}% / 추가 ${weights.add}% · ` : ''}마지막 확인 ${lastRunAt ? sdWhen(lastRunAt) : '없음'} · 조건 수정과 주문 승인은 맥의 조건 감시 화면에서 합니다.</small>`,
    error ? `<div class="err">${esc(error)}</div>` : '',
  ].join('');
}

function sdAlerts(r) {
  if (!r.ok) return `<div class="err">${esc(r.error)}</div>`;
  const { alerts, proposals } = r.data;
  const items = [
    ...alerts.map((a) => ({ at: a.at, head: a.title, sub: `${a.body}${a.sent ? '' : ' · 푸시 전송 실패'}` })),
    ...proposals.map((p) => ({ at: p.createdAt, head: `주문 제안: ${p.side === 'sell' ? '매도' : '매수'} ${p.qty}주 · ${SD_STATUS[p.status] || p.status}`, sub: `비중 ${p.currentPct}% → ${p.targetPct}% · 가격 ${num(p.price)}` })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return items.length ? items.map((x) => `<div class="sd-row">${esc(x.head)}<small>${sdWhen(x.at)} · ${esc(x.sub)}</small></div>`).join('') : sdEmpty('아직 알림이 없습니다');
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
  if (!ids.length) return `${sdEmpty('이 종목의 상담이 없습니다')}<p><a href="#consult">종목 상담 하러 가기</a></p>`;
  const found = (await Promise.all(ids.slice(0, SD_MAX_CONSULTS).map((id) => api(`consults/${encodeURIComponent(id)}`)))).filter((r) => r.ok);
  return found.length ? found.map((r, i) => sdConsult(r.data, i === 0)).join('') : '<div class="err">상담을 불러오지 못했습니다</div>';
}

async function openStock(symbol, name) {
  const turn = ++sdOpen;
  $('#sd-title').textContent = `${name} (${symbol})`;
  for (const id of ['#sd-conditions', '#sd-alerts', '#sd-consults']) $(id).innerHTML = sdEmpty('불러오는 중…');
  $('#stock-detail').showModal();
  const current = () => turn === sdOpen;
  await Promise.all([
    api(`watch/${encodeURIComponent(symbol)}`).then((r) => { if (current()) { $('#sd-conditions').innerHTML = sdConditions(r); $('#sd-alerts').innerHTML = sdAlerts(r); } }),
    sdConsults(symbol).then((html) => { if (current()) $('#sd-consults').innerHTML = html; }),
  ]);
}

$('#positions tbody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr.pick');
  if (tr) openStock(tr.dataset.symbol, tr.dataset.name);
});
$('#stock-detail').addEventListener('click', (e) => {
  if (e.target === e.currentTarget || e.target.closest('[data-close]')) e.currentTarget.close();
});
window.addEventListener('hashchange', () => $('#stock-detail').close());
