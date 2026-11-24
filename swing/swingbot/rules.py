"""지침(.md) 3단계 로더.

  rules/_common.md            : 모든 종목 공통 추가 지침 (기본 원칙은 prompts/swing_trader_ko.md)
  rules/markets/<kr|us>.md    : 시장별 지침
  rules/symbols/<SYMBOL>.md   : 종목별 지침

각 파일 맨 위의 front matter(--- 사이 key: value)는 코드가 강제하는 수치 덮어쓰기다.
  enabled: false              → 이 종목은 판단·주문 안 함
  max_stop_pct: 12            → config.risk 같은 이름의 키를 이 종목에만 덮어씀
본문은 판단 프롬프트에 그대로 들어간다. 우선순위: 종목 > 시장 > 공통 > config.json.
"""
from __future__ import annotations

import copy
import hashlib
import json
import re
from pathlib import Path
from typing import Dict, Tuple

RULES_DIR = Path(__file__).resolve().parent.parent / "rules"

SYMBOL_TEMPLATE = """---
# 이 종목에만 적용할 수치(필요한 줄만 남기고 # 지우기). 키 이름은 config.json 의 risk 와 같다.
enabled: true
# max_stop_pct: 12
# min_rr: 2.5
# risk_per_trade_pct: 0.5
# max_position_pct: 10
---
# {name} ({symbol}) 종목 지침

<!-- HTML 주석 안의 예시는 프롬프트에 들어가지 않는다. 실제 규칙은 주석 밖에 "- " 로 쓴다. -->

## 성격
<!-- 예: 변동성이 큰 편, ATR 5% 안팎. 실적 발표 전후 갭이 크다. -->

## 진입 규칙
<!-- 예: 돌파보다 20일선 눌림목만 노린다. -->

## 피할 상황
<!-- 예: 업종 대장주가 50일선 아래면 진입하지 않는다. -->

## 청산·관리
<!-- 예: 1차 목표 도달 전이라도 종가가 20일선을 깨면 TIGHTEN_STOP 을 검토한다. -->
"""


def _parse(path: Path) -> Tuple[Dict, str]:
    if not path.exists():
        return {}, ""
    text = path.read_text(encoding="utf-8")
    meta: Dict = {}
    if text.startswith("---"):
        _, fm, text = text.split("---", 2)
        for line in fm.splitlines():
            line = line.split("#", 1)[0].strip()
            if not line or ":" not in line:
                continue
            k, v = (s.strip() for s in line.split(":", 1))
            try:
                meta[k] = json.loads(v)
            except json.JSONDecodeError:
                meta[k] = v
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S).strip()
    # 제목만 있고 내용이 없는 파일(템플릿 그대로)은 빈 지침으로 본다
    if not any(l.strip() and not l.lstrip().startswith("#") for l in text.splitlines()):
        text = ""
    return meta, text


def symbol_path(symbol: str) -> Path:
    return RULES_DIR / "symbols" / f"{symbol}.md"


def load(item: Dict, cfg: Dict) -> Dict:
    """종목에 적용할 최종 규칙: {"enabled", "cfg"(risk 덮어쓴 설정), "text"(프롬프트용), "digest"}."""
    layers = [("공통", RULES_DIR / "_common.md"),
              (f"시장({item['market'].upper()})", RULES_DIR / "markets" / f"{item['market']}.md"),
              (f"종목({item['symbol']})", symbol_path(item["symbol"]))]
    merged = copy.deepcopy(cfg)
    enabled = True
    parts, raw = [], []
    for label, path in layers:
        meta, body = _parse(path)
        raw.append(path.read_text(encoding="utf-8") if path.exists() else "")
        if meta.get("enabled") is False:
            enabled = False
        for k, v in meta.items():
            if k in merged["risk"]:
                merged["risk"][k] = v
        if body:
            parts.append(f"### {label} 지침\n{body}")
    return {
        "enabled": enabled,
        "cfg": merged,
        "text": "\n\n".join(parts) or "추가 지침 없음",
        "digest": hashlib.sha1("\0".join(raw).encode()).hexdigest()[:10],
    }


def new_symbol_file(symbol: str, name: str) -> Path:
    p = symbol_path(symbol)
    if p.exists():
        return p
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(SYMBOL_TEMPLATE.format(symbol=symbol, name=name), encoding="utf-8")
    return p
