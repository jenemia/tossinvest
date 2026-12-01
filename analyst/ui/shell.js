// 분석 화면 공통 도우미. 상대 경로로만 호출한다(Funnel 하위 경로에서도 동작해야 함).
const $ = (s) => document.querySelector(s);
// PDF 인쇄용 화면(서버가 ?print=1 로 연다). style.css 의 .print 규칙을 쓴다.
const PRINT = new URLSearchParams(location.search).has('print');
document.documentElement.classList.toggle('print', PRINT);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v, d = 2) => (v == null || isNaN(v) ? '-' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: d }));
const sign = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
