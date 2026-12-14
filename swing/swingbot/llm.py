"""프롬프트 조립과 Claude 호출.

API 키 대신 로그인된 LLM CLI(기본 `claude -p`)를 쓴다. 도구는 모두 끈다(데이터는 프롬프트로만 준다).
어떤 CLI 를 쓸지는 LLM_PROVIDER 로 고른다(저장소 루트 llmcli/ 참고).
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
DECIDE_PROMPT = "swing_trader_ko.md"
REVIEW_PROMPT = "review_ko.md"


def load_prompt(name: str = DECIDE_PROMPT) -> Dict[str, str]:
    text = (PROMPTS / name).read_text(encoding="utf-8")
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    sys_part = text.split("## [SYSTEM]", 1)[1].split("## [USER]", 1)[0].strip()
    user_part = text.split("## [USER]", 1)[1].strip()
    return {"system": sys_part, "user": user_part}


def render(template: str, values: Dict[str, str]) -> str:
    def rep(m: "re.Match[str]") -> str:
        return str(values.get(m.group(1), "데이터 없음"))
    return re.sub(r"\{\{(\w+)\}\}", rep, template)


def decide(values: Dict[str, str], model: str = "", timeout: int = 300) -> Dict:
    return ask(DECIDE_PROMPT, values, model, timeout)


def ask(prompt_name: str, values: Dict[str, str], model: str = "", timeout: int = 300) -> Dict:
    """prompts/<prompt_name> 의 [SYSTEM]/[USER] 로 claude 를 호출하고 JSON 을 돌려준다."""
    p = load_prompt(prompt_name)
    user = render(p["user"], values)
    text, cost = llmcli.run(user, system=p["system"], model=model, timeout=timeout)
    out = parse_json(text)
    out["_cost_usd"] = cost
    return out


def parse_json(text: str) -> Dict:
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        raise ValueError(f"JSON 없음: {text[:200]}")
    return json.loads(text[start:end + 1])
