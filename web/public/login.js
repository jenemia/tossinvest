// 토스증권 인증이 끊어졌을 때 홈에 뜨는 안내와 "인증" 버튼. 서버의 /api/login 상태를 그린다.
const LOGIN_BUSY = ['starting', 'waiting', 'confirm'];
let loginTimer = null;

async function loginApi(method = 'GET') {
  try {
    const r = await fetch('./api/login', { method, cache: 'no-store', headers: { 'x-toss-login': '1' } });
    return await r.json();
  } catch {
    return null; // 앱을 오가며 잠깐 끊길 수 있다. 다음 확인 때 이어 간다.
  }
}

function renderLogin(s) {
  const busyNow = LOGIN_BUSY.includes(s.step);
  $('#login-start').hidden = busyNow;
  $('#login-start').disabled = false;
  $('#login-start').textContent = s.step === 'failed' ? '다시 인증' : '인증';
  $('#login-cancel').hidden = !busyNow;
  const open = $('#login-open');
  open.hidden = s.step !== 'waiting';
  if (s.url) open.href = s.url; else open.removeAttribute('href');
  $('#login-step').innerHTML = {
    starting: '인증 링크를 만드는 중입니다…',
    waiting: `휴대폰에서 <b>토스 앱 열기</b>를 누르고 글자 <b class="login-letter">${esc(s.letter)}</b> 를 선택하세요.`,
    confirm: '거의 끝났습니다. 토스 앱에서 <b>이 기기 로그인 유지</b>까지 승인하세요.',
    failed: `인증하지 못했습니다: ${esc(s.error)}`,
  }[s.step] || '버튼을 누르면 휴대폰에서 토스 앱으로 인증할 수 있습니다.';
}

async function pollLogin() {
  clearTimeout(loginTimer);
  const s = await loginApi();
  if (s) renderLogin(s);
  if (s?.step === 'done') {
    while (busy) await new Promise((r) => setTimeout(r, 200));
    return load(true);
  }
  if (!s || LOGIN_BUSY.includes(s.step)) loginTimer = setTimeout(pollLogin, 1500);
}

// load() 가 세션 상태를 확인할 때마다 부른다. 진행 중인 인증이 있으면 이어서 보여 준다.
function showLogin(status) {
  const d = status.data || {};
  const ok = Boolean(status.ok && d.active && !d.expired && d.valid);
  const wasHidden = $('#login').hidden;
  $('#login').hidden = ok;
  if (ok) return clearTimeout(loginTimer);
  const rejected = d.expired || /status 40[13]/.test(d.validation_error || '');
  $('#login-detail').textContent = !status.ok ? status.error
    : !d.active ? '저장된 세션이 없습니다.'
    : rejected ? '세션이 만료되었습니다.' : '세션을 확인하지 못했습니다. 잠시 후 새로고침해 보세요.';
  if (wasHidden) loginApi().then((s) => {
    if (!s || s.step === 'done') return renderLogin({ step: 'idle' });
    renderLogin(s);
    if (LOGIN_BUSY.includes(s.step)) pollLogin();
  });
}

$('#login-start').addEventListener('click', async () => {
  $('#login-start').disabled = true;
  const s = await loginApi('POST');
  renderLogin(s || { step: 'failed', error: '서버에 연결할 수 없습니다' });
  if (s) pollLogin();
});
$('#login-cancel').addEventListener('click', async () => {
  clearTimeout(loginTimer);
  renderLogin(await loginApi('DELETE') || { step: 'idle' });
});
// 토스 앱에서 돌아오면 바로 확인한다.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !$('#login').hidden && !$('#login-cancel').hidden) pollLogin();
});
