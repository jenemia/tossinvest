---
name: toss-login
description: 토스증권(tossctl) 인증이 끊어졌을 때 휴대폰에서 여는 로그인 링크를 만들어 다시 인증한다. "토스 인증", "토스 로그인", "로그인 링크 만들어줘", `tossctl auth login` 요청이나, tossctl 이 401·no active session 으로 실패할 때 사용한다.
---

# 토스증권 휴대폰 인증

대시보드 홈의 **인증** 버튼과 같은 서버 기능(`web/login.mjs`)을 쓴다. 이름·생년월일·휴대폰 번호는 필요 없다. 채팅으로 묻지 않는다.

## 1. 상태 확인

```bash
tossctl auth status
```

`Session: active` 만으로는 부족하다. **`Live Check: valid`** 여야 로그인된 상태다. 이미 valid 면 그렇게 알리고 끝낸다.

## 2. 링크 만들기

```bash
L=http://127.0.0.1:4210/api/login; H='x-toss-login: 1'
curl -s -X POST -H "$H" $L >/dev/null
for i in {1..40}; do s=$(curl -s -H "$H" $L); case "$s" in *'"waiting"'*|*'"failed"'*) break;; esac; /bin/sleep 1; done; echo "$s"
```

`{"step":"waiting","letter":"랑","url":"https://auth.cert.toss.im/..."}` 가 나오면 사용자에게 바로 전달한다.

1. 휴대폰에서 링크(`url`)를 연다.
2. 토스 앱에서 글자(`letter`)를 고른다.
3. **이 기기 로그인 유지**까지 승인한다. 빠뜨리면 로그인이 저장되지 않는다.

링크는 5분 안에 써야 하고, 본인만 열어야 한다. 파일·커밋·메모리에 남기지 않는다.

## 3. 완료 확인

사용자가 완료했다고 하면 같은 주소를 GET 으로 다시 조회한다.

| `step` | 뜻 | 할 일 |
|---|---|---|
| `waiting` | 아직 승인 안 함 | 링크와 글자를 다시 안내(글자가 바뀌었을 수 있음) |
| `confirm` | 마지막 승인 남음 | "이 기기 로그인 유지" 승인 안내 |
| `done` | 완료 | `tossctl auth status` 로 `Live Check: valid` 와 `Server Expiry` 확인 후 알림 |
| `failed` | 만료·오류 | `error` 를 알리고 2번부터 다시 |

취소: `curl -s -X DELETE -H "$H" $L`

## 서버가 꺼져 있을 때

macOS 에서 launchd 로 등록했다면 `launchctl kickstart -k gui/$(id -u)/<LABEL_PREFIX>.stocks`(기본 `com.tossinvest.stocks`, `sh scripts/launchd.sh list` 로 확인)로 다시 켠다. 직접 실행했다면 `node web/server.mjs` 로 켠다. 그래도 안 되면 `tossctl auth login --link` 를 백그라운드로 실행하고 출력의 `Answer letter` 와 `QR URL` 을 전달한다.
