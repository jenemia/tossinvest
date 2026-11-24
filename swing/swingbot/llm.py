"""프롬프트 조립과 Claude 호출.

API 키 대신 이 맥에 로그인된 `claude` CLI(-p 비대화 모드)를 쓴다. 도구는 모두 끈다(데이터는 프롬프트로만 준다).
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Dict

CLAUDE = os.environ.get("CLAUDE") or shutil.which("claude") or "claude"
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
    args = [CLAUDE, "-p", user, "--system-prompt", p["system"], "--output-format", "json",
            "--no-session-persistence", "--tools", ""]
    if model:
        args += ["--model", model]
    proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0:
        raise RuntimeError(f"claude 실패: {(proc.stderr or proc.stdout)[:400]}")
    envelope = json.loads(proc.stdout)
    text = envelope.get("result", "") if isinstance(envelope, dict) else str(envelope)
    out = parse_json(text)
    out["_cost_usd"] = envelope.get("total_cost_usd") if isinstance(envelope, dict) else None
    return out


def parse_json(text: str) -> Dict:
    text = re.sub(r"^```(?:json)?|```$", "", text.strip(), flags=re.M).strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        raise ValueError(f"JSON 없음: {text[:200]}")
    return json.loads(text[start:end + 1])
