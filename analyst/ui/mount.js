// 분석 화면(주식분석·종목 상담·종목 추천)을 페이지에 붙인다. 화면 조각(views.html)을 #analyst-views 에 넣고
// 스크립트를 순서대로 읽는다. web 대시보드와 분석 서버의 /ui/ 가 같은 파일을 쓴다.
// 경로는 이 파일 위치 기준이다: web 에서는 ./ui/, 분석 서버에서는 /ui/.
window.UI_BASE = new URL('.', document.currentScript.src).href;
(async () => {
  const slot = document.getElementById('analyst-views');
  slot.innerHTML = await (await fetch(`${UI_BASE}views.html`, { cache: 'no-cache' })).text();
  for (const f of ['analysis', 'avatars', 'consult-charts', 'consult', 'performance', 'recommend']) {
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `${UI_BASE}${f}.js`;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`${f}.js 를 읽지 못했습니다`));
      document.body.append(s);
    });
  }
})().catch((e) => { document.getElementById('analyst-views').textContent = `분석 화면을 불러오지 못했습니다: ${e.message}`; });
