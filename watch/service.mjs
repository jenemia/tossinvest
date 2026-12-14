// 보유 종목 동기화 → 상담 연결 → 조건 판정 → 알림 → 주문 제안.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { env, loadSettings } from './config.mjs';
import { fetchMetrics, METRICS } from './metrics.mjs';
import { cleanCondition, evaluate, needsAI, signalOf, validWeights, plan } from './conditions.mjs';
import { buildLines, keyOf, isUnknown, signatures, unknownOf } from './lines.mjs';
import { extractConditions, checkConditions } from './ai.mjs';
import { toss as realToss } from './toss.mjs';
import { createApprover, newProposal, dayKST } from './orders.mjs';

const monthKST = (d = new Date()) => dayKST(d).slice(0, 7); // 웹 확인은 비용이 있어 매월 1일(꺼져 있었으면 그 뒤 첫 확인)

export function createService({ toss = realToss, metrics = fetchMetrics, extract = extractConditions, check = checkConditions, notify = sendNotification, analyst = analystRequest } = {}) {
  const file = () => path.join(env.DATA_DIR, 'state.json');
  let state = { stocks: {}, proposals: [], holdings: [], alerts: [], lastRunAt: null, runDay: null, sessionAlertDay: null, error: null };
  let running = false;
  let current = Promise.resolve();
  const locked = async (fn) => {
    running = true;
    const p = fn();
    current = p.catch(() => {});
    try { return await p; } finally { running = false; }
  };
  let writing = Promise.resolve();
  const save = () => (writing = writing.catch(() => {}).then(async () => {
    await writeFile(`${file()}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(`${file()}.tmp`, file());
  }));
  const stockOf = (symbol) => {
    const s = (state.stocks[symbol] ||= { conditions: [], weights: null, consultId: null, signalKey: '' });
    s.off ||= {};   // 알림을 끈 줄
    s.order ||= {}; // 주문 반영을 켠 줄 → 켤 때의 기준
    // 예전 기록: 조건별 알림 표시를 줄 단위로 옮겨 같은 알림이 다시 나가지 않게 한다
    s.alerted ||= Object.fromEntries(s.conditions.filter((c) => c.alerted).map((c) => [keyOf(c), true]));
    return s;
  };
  const linesOf = (s) => buildLines(s.conditions, s.data, s);
  const expire = (symbol) => { for (const p of state.proposals) if (p.symbol === symbol && p.status === 'pending') p.status = 'expired'; };
  // 줄의 기준이 바뀌었거나 줄이 없어졌으면 주문 반영을 끈다
  const reconcile = (s) => {
    const now = signatures(s.conditions);
    for (const [key, sig] of Object.entries(s.order)) if (now.get(key) !== sig) delete s.order[key];
  };
  // 종목별 알림 이력을 남긴다. 푸시 전송에 실패해도 이력에는 남고 sent=false 다.
  const say = async (n, symbol = null) => {
    const sent = await notify(n).then((r) => r !== false, (e) => { console.log(`알림 실패: ${e.message}`); return false; });
    state.alerts = [{ symbol, at: new Date().toISOString(), title: n.title, body: n.body, sent }, ...state.alerts].slice(0, 500);
  };

  async function init() {
    await mkdir(env.DATA_DIR, { recursive: true, mode: 0o700 });
    try { state = { ...state, ...JSON.parse(await readFile(file(), 'utf8')) }; }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const p of state.proposals) if (p.status === 'sending') p.status = 'unknown';
  }

  async function sync() {
    const [holdings, summary] = await Promise.all([toss.holdings(), toss.summary()]);
    state.holdings = holdings.filter((h) => h.market && h.quantity > 0);
    state.totalKrw = Number(summary.total_asset_amount);
    state.syncedAt = new Date().toISOString();
  }

  const latestConsult = async (symbol) => {
    const list = await analyst('GET', '/v1/consults');
    return list.data.find((x) => x.symbol === symbol && x.status === 'done') || null;
  };

  async function draft(symbol) {
    const h = state.holdings.find((x) => x.symbol === symbol);
    if (!h) throw new Error('보유 종목이 아닙니다');
    const found = await latestConsult(symbol);
    if (!found) throw new Error('완료된 상담이 없습니다. 먼저 상담하세요.');
    const consult = (await analyst('GET', `/v1/consults/${found.id}`)).data;
    const data = await metrics(h);
    const drafts = await extract(`${h.name} (${symbol})`, consult.opinions, data.quarters);
    const s = stockOf(symbol);
    // 직접 넣은 조건은 두고, 자동 추출 조건은 새것으로 바꾼다. 새 상담 때는 못 찾았던 자료도 다시 찾는다.
    const kept = s.conditions.filter((c) => c.member === '직접 입력').map((c) => (isUnknown(c) ? { ...c, result: undefined, checkedMonth: undefined } : c));
    s.conditions = [...kept, ...drafts.map((c) => ({ ...c, id: randomBytes(4).toString('hex') }))];
    s.signalKey = '';
    s.consultId = consult.id;
    s.data = data;
    for (const c of s.conditions) if (!needsAI(c, data)) c.result = evaluate(c, data);
    reconcile(s);
    await save();
  }

  // 화면에서 보낸 조건·비중 저장
  async function update(symbol, body) {
    const s = stockOf(symbol);
    if (body.weights !== undefined) {
      const empty = body.weights === null || Object.values(body.weights).every((v) => v === '');
      const w = empty ? null : validWeights(body.weights);
      if (!empty && !w) throw new Error('비중은 0~100, 축소 ≤ 기본 ≤ 추가 순서여야 합니다');
      s.weights = w;
    }
    if (body.conditions !== undefined) {
      s.conditions = body.conditions.map((raw) => {
        const c = cleanCondition(raw);
        if (!c) throw new Error(`조건을 확인하세요: ${raw?.text || METRICS[raw?.metric] || ''}`);
        const old = s.conditions.find((x) => x.id === raw.id);
        const same = old && ['side', 'metric', 'op', 'value', 'period', 'text'].every((k) => old[k] === c[k]);
        const next = { ...c, id: old?.id || randomBytes(4).toString('hex'), ...(old?.topic && c.metric === 'custom' && !c.topic ? { topic: old.topic } : {}), ...(same ? { result: old.result, checkedAt: old.checkedAt, checkedMonth: old.checkedMonth } : {}) };
        if (!same && s.data && !needsAI(next, s.data)) next.result = evaluate(next, s.data);
        return next;
      });
    }
    reconcile(s);
    s.signalKey = '';
    expire(symbol); // 조건·비중이 바뀌면 이전 제안은 무효
    await save();
  }

  const lineOf = (s, key) => {
    const line = linesOf(s).find((l) => l.key === key) || (s.conditions.some((c) => c.enabled && keyOf(c) === key) ? { key } : null);
    if (!line) throw new Error('조건을 찾을 수 없습니다');
    return line;
  };

  // 알림 켜고 끄기(대시보드에서도 가능). 끄면 확인·주문도 멈추고, 다시 켜도 주문 반영은 켜지지 않는다.
  async function setAlert(symbol, key, on) {
    const s = stockOf(symbol);
    lineOf(s, key);
    if (on) delete s.off[key];
    else { s.off[key] = true; delete s.order[key]; }
    s.signalKey = '';
    expire(symbol);
    await save();
  }

  // 주문 반영(맥 화면에서만)
  async function setOrder(symbol, key, on) {
    const s = stockOf(symbol);
    lineOf(s, key);
    if (on && s.off[key]) throw new Error('알림이 꺼진 조건은 주문에 반영할 수 없습니다');
    if (on) s.order[key] = signatures(s.conditions).get(key);
    else delete s.order[key];
    s.signalKey = '';
    expire(symbol);
    await save();
  }

  async function judge(h, settings, now) {
    const s = stockOf(h.symbol);
    delete s.error;
    // 새 상담이 있으면 조건을 다시 뽑는다
    try {
      const found = await latestConsult(h.symbol);
      if (found && found.id !== s.consultId) await draft(h.symbol);
    } catch (e) { s.error = `상담 조건 추출 실패: ${e.message}`; }
    const on = s.conditions.filter((c) => c.enabled && !s.off[keyOf(c)]);
    if (!on.length) return;
    const data = await metrics(h);
    if (data.quarters.length) s.data = data;
    else s.error = '분기 실적을 가져오지 못했습니다';
    for (const c of on) if (!needsAI(c, data)) c.result = evaluate(c, data);

    // 자료를 못 찾은 조건은 새 상담 전까지 다시 확인하지 않는다.
    // pending 표시가 없는 예전 '확인 불가' 판정은 한 번 다시 확인해 발표 전인지 가린다.
    const month = monthKST(now);
    const legacy = (c) => c.result?.ai && c.result.met === null && c.result.pending === undefined;
    const isDue = (c) => needsAI(c, data) && !isUnknown(c) && (c.checkedMonth !== month || legacy(c));
    const due = on.filter(isDue);
    if (due.length) {
      try {
        const found = await check(`${h.name} (${h.symbol})`, due);
        for (const c of due) {
          if (!found.has(c.id)) continue;
          c.result = found.get(c.id);
          c.checkedAt = now.toISOString();
          c.checkedMonth = month;
        }
      } catch (e) { s.error = `웹 확인 실패(다음 확인 때 다시 시도): ${e.message}`; } // 직전 판정은 그대로 둔다
    }
    // 줄이 새로 충족된 때 한 번만, 종목당 한 건으로 묶어 알린다. 발표 대기(null)는 상태를 바꾸지 않는다.
    const lines = buildLines(s.conditions, s.data || data, s);
    const watched = lines.filter((l) => l.on);
    const fresh = [];
    for (const l of watched) {
      if (l.met === true && !s.alerted[l.key]) { s.alerted[l.key] = true; fresh.push(l); }
      else if (l.met === false) delete s.alerted[l.key];
    }
    if (fresh.length) {
      const count = (side) => fresh.filter((l) => l.side === side).length;
      const body = [...fresh].sort((a, b) => a.side.localeCompare(b.side)).map((l) => {
        const detail = l.ai ? `${l.yes}/${l.judged}건 충족` : l.actual != null ? `실제 ${l.actual}, ${l.actualPeriod}` : '';
        return `[${l.side === 'add' ? '매수' : '매도'}] ${l.label}${detail ? ` (${detail})` : ''}`;
      }).join('\n');
      await say({ id: `watch-${h.symbol}-met-${now.getTime()}`, title: `${h.name}: 조건 새로 충족 (매수 ${count('add')} · 매도 ${count('reduce')})`, body }, h.symbol);
    }
    // 월간 점검 결과는 달마다 한 번
    if (s.reportMonth !== month && s.conditions.every((c) => !c.enabled || s.off[keyOf(c)] || !isDue(c))) {
      s.reportMonth = month;
      const count = (v) => watched.filter((l) => l.met === v).length;
      await say({ id: `watch-${h.symbol}-month-${month}`, title: `${h.name}: ${month} 월간 점검`, body: `조건 ${watched.length}개 · 충족 ${count(true)} · 미충족 ${count(false)} · 발표 대기 ${count(null)} · 확인 불가 ${unknownOf(s.conditions, h.name).length}` }, h.symbol);
    }
    const signal = signalOf(lines);
    if (signal.key === s.signalKey) return;
    expire(h.symbol);
    if (signal.side === 'conflict') await say({ id: `watch-${h.symbol}-conflict`, title: `${h.name}: 추가·축소 조건이 함께 충족`, body: '주문 제안을 만들지 않았습니다. 조건을 직접 확인하세요.' }, h.symbol);
    const price = h.market === 'us' ? h.priceUsd : h.priceKrw;
    const pl = price > 0 && plan({ side: signal.side, weights: s.weights, quantity: h.quantity, priceKrw: h.priceKrw, totalKrw: state.totalKrw });
    if (pl) {
      const p = newProposal({ holding: h, plan: pl, price, signal: { hit: signal.hit.map((l) => ({ member: l.members.map((m) => m.member).join('·'), text: l.label })) }, hours: settings.proposalHours });
      state.proposals.unshift(p);
      state.proposals = state.proposals.slice(0, 200);
      await say({ id: p.id, title: `${h.name}: ${pl.side === 'sell' ? '매도' : '매수'} ${pl.qty}주 승인 대기`, body: `비중 ${pl.currentPct}% → ${pl.targetPct}%. ${settings.proposalHours}시간 안에 맥의 조건 감시 화면에서 승인하세요.` }, h.symbol);
    }
    s.signalKey = signal.key;
  }

  async function trySync() {
    try { await sync(); }
    catch (e) {
      state.error = `토스 조회 실패: ${e.message}`;
      if (state.sessionAlertDay !== dayKST()) {
        state.sessionAlertDay = dayKST();
        await say({ id: 'watch-session', kind: 'fail', title: '조건 감시: 토스 조회 실패', body: '로그인이 만료됐을 수 있습니다. 다시 로그인하세요.' });
      }
      return false;
    }
    state.error = null;
    return true;
  }

  async function judgeAll(holdings, settings, now) {
    for (const h of holdings) {
      try { await judge(h, settings, now); }
      catch (e) { stockOf(h.symbol).error = e.message; }
    }
  }

  async function run(now = new Date()) {
    if (running) return { ok: false, error: '이미 확인 중입니다' };
    return locked(async () => {
      try {
        const settings = await loadSettings();
        if (!(await trySync())) return { ok: false, error: state.error };
        await judgeAll(state.holdings, settings, now);
        state.lastRunAt = new Date().toISOString();
        return { ok: true };
      } finally {
        await save();
      }
    });
  }

  // 사건이 있을 때만 확인: 상담이 끝난 종목(symbol), 또는 잔고에 새로 생긴 종목(symbol 없음).
  async function refresh(symbol = null, now = new Date()) {
    while (running) await current;
    return locked(async () => {
      try {
        const settings = await loadSettings();
        const before = new Set(state.holdings.map((h) => h.symbol));
        if (!(await trySync())) return { ok: false, error: state.error };
        const targets = state.holdings.filter((h) => (symbol ? h.symbol === symbol : !before.has(h.symbol)));
        await judgeAll(targets, settings, now);
        return { ok: true, checked: targets.map((h) => h.symbol) };
      } finally {
        await save();
      }
    });
  }

  // 매일 18시(한국 시간) 이후 한 번
  async function tick(now = new Date()) {
    const hour = Number(now.toLocaleString('en-US', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }));
    if (hour < 18 || state.runDay === dayKST(now)) return;
    if ((await run(now)).ok) { state.runDay = dayKST(now); await save(); }
  }

  const approver = createApprover({ toss, loadSettings, save, proposals: () => state.proposals });

  return {
    init, run, tick, draft, update, save, refresh, setAlert, setOrder,
    lines: (symbol) => linesOf(stockOf(symbol)),
    // 대시보드(web)에 보여 주는 조회 전용 요약
    detail(symbol, now = new Date()) {
      const s = state.stocks[symbol];
      const name = state.holdings.find((h) => h.symbol === symbol)?.name || null;
      const data = s?.data;
      return {
        name, held: state.holdings.some((h) => h.symbol === symbol), market: state.holdings.find((h) => h.symbol === symbol)?.market || null,
        lines: s ? linesOf(stockOf(symbol)) : [], unknown: s ? unknownOf(s.conditions, name || symbol) : [], quarters: data?.quarters || [],
        conditions: s?.conditions || [], weights: s?.weights || null, error: s?.error || null, lastRunAt: state.lastRunAt, metrics: METRICS,
        alerts: state.alerts.filter((a) => a.symbol === symbol).slice(0, 50),
        proposals: state.proposals.filter((p) => p.symbol === symbol).slice(0, 20).map(({ side, qty, price, orderPrice, status, createdAt, expiresAt, currentPct, targetPct }) => (
          { side, qty, price: orderPrice ?? price, status: status === 'pending' && new Date(expiresAt) <= now ? 'expired' : status, createdAt, currentPct, targetPct })),
      };
    },
    state: () => state,
    sync: async () => { await sync(); await save(); },
    consult: (symbol) => {
      const h = state.holdings.find((x) => x.symbol === symbol);
      if (!h) throw new Error('보유 종목이 아닙니다');
      return analyst('POST', '/v1/consults', { symbol: h.symbol, name: h.name, nation: h.market === 'kr' ? 'KOR' : 'USA', question: '지금 보유 중입니다. 어떤 조건에서 비중을 늘리거나 줄여야 하나요?' });
    },
    approve: async (id) => {
      if (running) return { ok: false, error: '조건 확인 중입니다. 끝난 뒤 승인하세요.' };
      return approver(id);
    },
    reject: async (id) => {
      const p = state.proposals.find((x) => x.id === id && x.status === 'pending');
      if (!p) return { ok: false, error: '대기 중인 제안이 아닙니다' };
      p.status = 'rejected';
      await save();
      return { ok: true };
    },
  };
}

async function analystRequest(method, url, body) {
  const token = (await readFile(env.ANALYST_TOKEN_FILE, 'utf8')).trim();
  const r = await fetch(env.ANALYST_URL + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || `분석 서버 HTTP ${r.status}`);
  return j;
}

// 알림 주소가 없으면 보내지 않고 false 를 돌려준다(이력에는 sent=false 로 남는다).
async function sendNotification(n) {
  if (!env.NOTIFY_URL) return false;
  const token = env.NOTIFY_TOKEN_FILE ? (await readFile(env.NOTIFY_TOKEN_FILE, 'utf8')).trim() : '';
  const r = await fetch(env.NOTIFY_URL, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { 'x-notify-token': token } : {}) }, body: JSON.stringify({ kind: 'info', ...n, page: 'stocks', source: 'tosswatch' }), signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
}
