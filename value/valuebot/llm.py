"""LLM 호출. API 키 대신 로그인된 LLM CLI(기본 `claude -p`)를 쓰고, 도구는 모두 끈다.
CLI 는 LLM_PROVIDER 로 고른다(저장소 루트 llmcli/ 참고).

프롬프트 파일(prompts/*.md)은 `## [SYSTEM]` / `## [USER]` 두 부분이고, [USER]의 {{키}} 를 코드가 채운다.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Dict

try:  # 저장소 루트의 llmcli (swing·value 가 같이 쓰는 LLM CLI 어댑터)
    import llmcli
except ImportError:  # pragma: no cover - PYTHONPATH 에 루트가 없을 때
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    import llmcli

PROMPTS = Path(__file__).resolve().parent.parent / "prompts"


def load_prompt(name: str) -> Dict[str, str]:
    text = re.sub(r"<!--.*?-->", "", (PROMPTS / name).read_text(encoding="utf-8"), flags=re.S)
    sys_part = text.split("## [SYSTEM]", 1)[1].split("## [USER]", 1)[0].strip()
    return {"system": sys_part, "user": text.split("## [USER]", 1)[1].strip()}


def render(template: str, values: Dict[str, str]) -> str:
    return re.sub(r"\{\{(\w+)\}\}", lambda m: str(values.get(m.group(1), "데이터 없음")), template)


def ask(prompt_name: str, values: Dict[str, str], model: str = "", timeout: int = 300) -> Dict:
    p = load_prompt(prompt_name)
    text, cost = llmcli.run(render(p["user"], values), system=p["system"], model=model, timeout=timeout)
    out = parse_json(text)
    out["_cost_usd"] = cost
    return out


def parse_json(text: str) -> Dict:
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        raise ValueError(f"JSON 없음: {text[:200]}")
    return json.loads(text[start:end + 1])
