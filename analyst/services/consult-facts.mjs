// 상담에 저장된 참고 데이터(server.mjs marketContext 가 만든 텍스트)에서 인포그래픽에 쓸 숫자만 뽑는다.
// 저장된 원문을 읽으므로 예전 상담에도 적용된다. 찾지 못한 값은 null 또는 빈 배열이고, 화면은 그 도표를 뺀다.

// "1,077조", "-9.2%", "5.79배 (2026.09.)" → 맨 앞 숫자. "-"·"N/A"·"자본잠식" → null
const toNumber = (v) => {
  const m = String(v ?? '').trim().match(/^-?\d[\d,]*(\.\d+)?/);
  return m ? Number(m[0].replace(/,/g, '')) : null;
};

// 제목(### …)부터 다음 ### 제목 전까지
function section(text, title) {
  const start = text.split('\n').findIndex((l) => l.startsWith('### ') && l.includes(title));
  if (start < 0) return '';
  const lines = text.split('\n').slice(start + 1);
  const end = lines.findIndex((l) => l.startsWith('### '));
  return lines.slice(0, end < 0 ? undefined : end).join('\n');
}

// 첫 마크다운 표 → { cols: [열 제목], rows: Map(항목 → [값 문자열]) }
function firstTable(block) {
  const lines = block.split('\n');
  const start = lines.findIndex((l) => l.startsWith('|'));
  if (start < 0) return null;
  const cells = (l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const rows = new Map();
  for (let i = start + 2; i < lines.length && lines[i].startsWith('|'); i++) {
    const [name, ...values] = cells(lines[i]);
    rows.set(name, values);
  }
  return { cols: cells(lines[start]).slice(1), rows };
}

// 표에서 항목 하나를 [{label, value, estimate}] 로. 항목 이름은 앞부분 일치.
function series(table, name) {
  const key = table && [...table.rows.keys()].find((k) => k === name || k.startsWith(`${name} (`));
  if (!key) return [];
  const points = table.cols.map((c, i) => ({
    label: c.replace('(추정)', '').replace(/\.$/, ''),
    value: toNumber(table.rows.get(key)[i]),
    estimate: c.includes('(추정)') || undefined,
  }));
  return points.some((p) => p.value != null) ? points : [];
}

// "PER: 39.95배, EPS: 8.97" 형태의 지표 줄에서 값 하나
const metric = (text, key) => toNumber(text.match(new RegExp(`(?:^|, )${key}: (-?[\\d,.]+)`, 'm'))?.[1]);
const jsonNumber = (text, key) => toNumber(text.match(new RegExp(`"${key}":"([\\d,.]+)"`))?.[1]);

export function factsOf(context) {
  if (!context) return null;
  const naver = section(context, '네이버 금융 지표');
  const consensus = section(context, '컨센서스');
  const yahoo = section(context, '야후 파이낸스 (').includes('현재가') ? section(context, '야후 파이낸스 (') : '';
  const quote = yahoo.match(/현재가 ([\d.]+) (\w+) \(([\d-]+)\), 52주 ([\d.]+)~([\d.]+)/);

  // 같은 달이 두 번 오면(진행 중인 분기) 뒤의 값을 쓴다
  const closes = new Map([...(yahoo.match(/5년 분기말 종가: (.*)/)?.[1] || '').matchAll(/(\d{4}-\d{2}) ([\d.]+)/g)].map((m) => [m[1], Number(m[2])]));

  const annualBlock = section(context, '연간 실적');
  const annual = firstTable(annualBlock);
  const health = section(context, '재무 건전성·현금흐름');
  const cash = firstTable(health.slice(health.indexOf('#### 연간')));
  // 야후 재무가 있으면(미국) 그 값을, 없으면 네이버 연간 표(한국)를 쓴다
  const ratio = (name) => {
    const fromYahoo = series(cash, name);
    return fromYahoo.length ? fromYahoo : series(annual, name);
  };

  const facts = {
    currency: quote?.[2] || null,
    price: toNumber(quote?.[1]),
    priceDate: quote?.[3] || null,
    low52: toNumber(quote?.[4]),
    high52: toNumber(quote?.[5]),
    closes: [...closes].map(([label, value]) => ({ label, value })),
    per: metric(naver, 'PER'),
    pbr: metric(naver, 'PBR'),
    dividendYield: metric(naver, '배당수익률'),
    target: { mean: jsonNumber(consensus, 'priceTargetMean'), low: jsonNumber(consensus, 'priceTargetLow'), high: jsonNumber(consensus, 'priceTargetHigh') },
    unit: annualBlock.match(/단위: ([^.\n]+)/)?.[1].trim() || '억원', // 네이버 국내 표에는 단위 표기가 없다
    revenue: series(annual, '매출액'),
    netIncome: series(annual, '당기순이익'),
    operatingMargin: series(annual, '영업이익률'),
    fcf: series(cash, '잉여현금흐름(FCF)'),
    fcfUnit: health.match(/단위: (백만 [A-Z]+)/)?.[1] || null,
    debtRatio: ratio('부채비율'),
    debtToEquity: series(cash, 'D/E'),
    currentRatio: series(cash, '유동비율'),
    quickRatio: series(annual, '당좌비율'),
    roe: series(annual, 'ROE'),
  };
  return facts;
}
