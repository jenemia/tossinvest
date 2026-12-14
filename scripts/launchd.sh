#!/bin/sh
# macOS launchd 등록 도구. 이 저장소가 어디에 있든, 누구의 맥이든 같은 명령으로 plist 를 만들어 등록한다.
# macOS launchd helper: renders plists for this checkout and the current user, then (un)registers them.
#
#   sh scripts/launchd.sh print   analyst            # 만들어질 plist 를 화면에 보여 준다(등록하지 않음)
#   sh scripts/launchd.sh install analyst stocks     # 등록(이미 있으면 다시 등록)
#   sh scripts/launchd.sh uninstall analyst          # 해제
#   sh scripts/launchd.sh list                       # 서비스 목록
#
# 서비스: stocks(web, 4210) analyst(4220) tosswatch(watch, 4230) swingbot.kr swingbot.us
#
# 환경변수로 바꿀 수 있는 값:
#   LABEL_PREFIX  launchd 이름 앞부분 (기본 com.tossinvest → com.tossinvest.analyst)
#   NODE PYTHON   실행 파일 (기본: PATH 에서 찾은 node / python3)
#   LOG_DIR       로그 폴더 (기본 ~/Library/Logs)
#   LLM_PROVIDER LLM_BIN LLM_MODEL LLM_COMMAND LLM_EXTRA_ARGS TOSSCTL CHROME NOTIFY_URL NOTIFY_TOKEN_FILE
#                 설치할 때 값이 있으면 plist 의 환경변수로 넣는다.
set -eu

REPO=$(cd "$(dirname "$0")/.." && pwd)
PREFIX=${LABEL_PREFIX:-com.tossinvest}
LOG_DIR=${LOG_DIR:-$HOME/Library/Logs}
AGENTS="$HOME/Library/LaunchAgents"
SERVICES="stocks analyst tosswatch swingbot.kr swingbot.us"
PASS_ENV="LLM_PROVIDER LLM_BIN LLM_MODEL LLM_COMMAND LLM_EXTRA_ARGS TOSSCTL CHROME NOTIFY_URL NOTIFY_TOKEN_FILE"

die() { echo "오류: $*" >&2; exit 1; }
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
kv() { printf '    <key>%s</key><string>%s</string>\n' "$1" "$(xml "$2")"; }

find_bin() { # 이름, 덮어쓰기 값
  if [ -n "$2" ]; then echo "$2"; return; fi
  command -v "$1" 2>/dev/null || die "$1 을(를) PATH 에서 찾지 못했습니다. NODE 또는 PYTHON 환경변수로 경로를 알려 주세요."
}

# 서비스별: 작업 폴더, 실행 인자, 로그 이름, 상주 여부, 실행 시각(StartCalendarInterval)
program() {
  case "$1" in
    stocks)      NODE_BIN=$(find_bin node "${NODE:-}") || exit 1;      DIR=web;     ARGS="$NODE_BIN|$REPO/web/server.mjs";     LOG=stocks;    KEEP=1 ;;
    analyst)     NODE_BIN=$(find_bin node "${NODE:-}") || exit 1;      DIR=analyst; ARGS="$NODE_BIN|$REPO/analyst/server.mjs"; LOG=analyst;   KEEP=1 ;;
    tosswatch)   NODE_BIN=$(find_bin node "${NODE:-}") || exit 1;      DIR=watch;   ARGS="$NODE_BIN|$REPO/watch/server.mjs";   LOG=tosswatch; KEEP=1 ;;
    swingbot.kr) PY_BIN=$(find_bin python3 "${PYTHON:-}") || exit 1;   DIR=swing;   ARGS="$PY_BIN|-m|swingbot|daily|--market|kr"; LOG=swingbot; KEEP=0 ;;
    swingbot.us) PY_BIN=$(find_bin python3 "${PYTHON:-}") || exit 1;   DIR=swing;   ARGS="$PY_BIN|-m|swingbot|daily|--market|us"; LOG=swingbot; KEEP=0 ;;
    *) die "알 수 없는 서비스: $1 (가능: $SERVICES)" ;;
  esac
}

# 국내: 월~금 16:10, 미국: 화~토 07:10 (맥의 현지 시각 기준. 한국 시간대 맥을 가정한다)
schedule() {
  case "$1" in
    swingbot.kr) days="1 2 3 4 5"; hour=16 ;;
    swingbot.us) days="2 3 4 5 6"; hour=7 ;;
    *) return 0 ;;
  esac
  echo '  <key>StartCalendarInterval</key>'
  echo '  <array>'
  for d in $days; do
    printf '    <dict><key>Weekday</key><integer>%s</integer><key>Hour</key><integer>%s</integer><key>Minute</key><integer>10</integer></dict>\n' "$d" "$hour"
  done
  echo '  </array>'
}

render() {
  svc=$1
  program "$svc"
  echo '<?xml version="1.0" encoding="UTF-8"?>'
  echo '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
  echo '<plist version="1.0">'
  echo '<dict>'
  printf '  <key>Label</key><string>%s</string>\n' "$(xml "$PREFIX.$svc")"
  echo '  <key>ProgramArguments</key>'
  echo '  <array>'
  old_ifs=$IFS; IFS='|'
  for a in $ARGS; do printf '    <string>%s</string>\n' "$(xml "$a")"; done
  IFS=$old_ifs
  echo '  </array>'
  printf '  <key>WorkingDirectory</key><string>%s</string>\n' "$(xml "$REPO/$DIR")"
  echo '  <key>EnvironmentVariables</key>'
  echo '  <dict>'
  kv PATH "$PATH"
  kv HOME "$HOME"
  # USER·LOGNAME 이 없으면 claude CLI 가 키체인 로그인을 찾지 못한다.
  kv USER "${USER:-$(id -un)}"
  kv LOGNAME "${LOGNAME:-$(id -un)}"
  case "$svc" in swingbot.*) kv PYTHONPATH "$REPO/swing"; kv PYTHONUNBUFFERED 1 ;; esac
  for name in $PASS_ENV; do
    eval "val=\${$name:-}"
    if [ -n "$val" ]; then kv "$name" "$val"; fi
  done
  echo '  </dict>'
  if [ "$KEEP" = 1 ]; then
    echo '  <key>RunAtLoad</key><true/>'
    echo '  <key>KeepAlive</key><true/>'
    echo '  <key>ThrottleInterval</key><integer>10</integer>'
  fi
  printf '  <key>StandardOutPath</key><string>%s</string>\n' "$(xml "$LOG_DIR/$LOG.log")"
  printf '  <key>StandardErrorPath</key><string>%s</string>\n' "$(xml "$LOG_DIR/$LOG.log")"
  schedule "$svc"
  echo '</dict>'
  echo '</plist>'
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  list) for s in $SERVICES; do echo "$s → $PREFIX.$s"; done ;;
  print)
    [ $# -gt 0 ] || die "서비스 이름을 적어 주세요 (가능: $SERVICES)"
    for s in "$@"; do render "$s"; done ;;
  install|uninstall)
    [ "$(uname -s)" = Darwin ] || die "launchd 는 macOS 전용입니다. 다른 운영체제에서는 README 의 직접 실행 방법을 쓰세요."
    [ $# -gt 0 ] || die "서비스 이름을 적어 주세요 (가능: $SERVICES)"
    mkdir -p "$AGENTS" "$LOG_DIR"
    for s in "$@"; do
      label="$PREFIX.$s"; dst="$AGENTS/$label.plist"
      launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
      if [ "$cmd" = uninstall ]; then rm -f "$dst"; echo "해제: $label"; continue; fi
      render "$s" > "$dst.tmp" && mv "$dst.tmp" "$dst"
      launchctl bootstrap "gui/$(id -u)" "$dst"
      echo "등록: $label → $dst"
    done ;;
  *) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
