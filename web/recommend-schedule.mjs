// 정기 발행 일정: 매달 말일 18시(한국 시간, 장 마감 후). 그때 서버가 꺼져 있었으면 다음 달 CATCH_UP_DAYS 일까지 만든다.
export const PUBLISH_HOUR = 18;
const CATCH_UP_DAYS = 7;
const MAX_ATTEMPTS = 3;           // 한 달에 시도하는 최대 횟수(실패해도 사용량이 들기 때문)
const RETRY_AFTER_MS = 3600_000;  // 실패 후 다시 시도하기까지

// 지금 발행해야 하는 달 'YYYY-MM'. 발행 기간이 아니면 null.
export function dueMonth(now) {
  const kst = new Date(now.getTime() + 9 * 3600_000); // 한국은 서머타임이 없다
  const [y, m, d, h] = [kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate(), kst.getUTCHours()];
  const label = (date) => date.toISOString().slice(0, 7);
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  if (d === lastDay && h >= PUBLISH_HOUR) return label(new Date(Date.UTC(y, m, 1)));
  if (d <= CATCH_UP_DAYS) return label(new Date(Date.UTC(y, m - 1, 1)));
  return null;
}

// state: { month, attempts, lastAt, done } — 마지막으로 시도한 정기 발행
export function shouldPublish(state, month, now) {
  if (state?.month !== month) return true;
  if (state.done || state.attempts >= MAX_ATTEMPTS) return false;
  return now - new Date(state.lastAt) >= RETRY_AFTER_MS;
}
