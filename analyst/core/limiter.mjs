// 동시에 실행할 수 있는 작업 수를 제한한다. 넘치면 줄을 서서 먼저 온 순서대로 실행한다.
export function createLimiter(max) {
  let active = 0;
  const waiting = [];
  const next = () => {
    while (active < max && waiting.length) {
      active++;
      waiting.shift()();
    }
  };
  return {
    async run(fn) {
      if (active >= max) await new Promise((resolve) => waiting.push(resolve)).then(() => {});
      else active++;
      try { return await fn(); } finally { active--; next(); }
    },
    stats: () => ({ active, queued: waiting.length, max }),
  };
}
