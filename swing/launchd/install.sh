#!/bin/sh
# 장 마감 후 자동 실행(daily = run + review) 등록/해제.  사용: sh launchd/install.sh [uninstall]
set -e
cd "$(dirname "$0")"
for f in com.sean.swingbot.kr com.sean.swingbot.us; do
  dst="$HOME/Library/LaunchAgents/$f.plist"
  launchctl bootout "gui/$(id -u)/$f" 2>/dev/null || true
  if [ "$1" = "uninstall" ]; then rm -f "$dst"; echo "해제: $f"; continue; fi
  cp "$f.plist" "$dst"
  launchctl bootstrap "gui/$(id -u)" "$dst"
  echo "등록: $f"
done
