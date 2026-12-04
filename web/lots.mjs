// 분할매수 매칭: 매도 수량을 그 시점에 남은 매수분 중 가장 싼 것부터 짝짓는다(세전).
// 평균법(이동평균) 수익률도 함께 계산해 비교한다. 결과는 저장하지 않고 거래 기록에서 매번 다시 만든다.
const EPS = 1e-6; // 소수점 주식의 부동소수점 오차

const rate = (price, cost) => (cost > 0 ? (price / cost - 1) * 100 : null);

export function matchLots(trades) {
  // 시각이 같으면 매수를 먼저 처리한다
  const ordered = [...trades].sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.side === 'buy' ? -1 : 1));
  let lots = [];
  let heldQty = 0, heldCost = 0, realized = 0;

  const rows = ordered.map((t) => {
    if (t.side === 'buy') {
      lots.push({ date: t.date, price: t.price, qty: t.qty, left: t.qty });
      heldQty += t.qty;
      heldCost += t.qty * t.price;
      return { ...t };
    }
    const average = heldQty > EPS ? heldCost / heldQty : null;
    const matches = [];
    let need = t.qty;
    // 같은 가격이면 먼저 산 것부터
    for (const lot of [...lots].sort((a, b) => a.price - b.price)) {
      if (need <= EPS) break;
      const qty = Math.min(need, lot.left);
      lot.left -= qty;
      need -= qty;
      matches.push({ date: lot.date, price: lot.price, qty, rate: rate(t.price, lot.price), profit: (t.price - lot.price) * qty });
    }
    lots = lots.filter((l) => l.left > EPS);

    const matched = matches.reduce((s, m) => s + m.qty, 0);
    const cost = matches.reduce((s, m) => s + m.price * m.qty, 0);
    const profit = matches.reduce((s, m) => s + m.profit, 0);
    realized += profit;
    heldQty -= matched;
    heldCost -= matched * (average || 0);
    if (heldQty <= EPS) heldQty = heldCost = 0;

    return {
      ...t, matches,
      lotRate: matched > EPS ? rate(t.price, cost / matched) : null,
      averagePrice: average,
      averageRate: average == null ? null : rate(t.price, average),
      profit: matched > EPS ? profit : null,
      unmatched: need > EPS ? need : 0,
    };
  });

  return {
    rows,
    lots,
    quantity: heldQty,
    averagePrice: heldQty > EPS ? heldCost / heldQty : null,
    lotAveragePrice: heldQty > EPS ? lots.reduce((s, l) => s + l.price * l.left, 0) / heldQty : null,
    lowestPrice: lots.length ? Math.min(...lots.map((l) => l.price)) : null,
    realized,
  };
}
