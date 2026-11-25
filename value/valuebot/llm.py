"""Claude 호출. API 키 대신 이 맥에 로그인된 `claude` CLI(-p 비대화 모드)를 쓰고, 도구는 모두 끈다.

프롬프트 파일(prompts/*.md)은 `## [SYSTEM]` / `## [USER]` 두 부분이고, [USER]의 {{키}} 를 코드가 채운다.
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


def load_prompt(name: str) -> Dict[str, str]:
    text = re.sub(r"<!--.*?-->", "", (PROMPTS / name).read_text(encoding="utf-8"), flags=re.S)
    sys_part = text.split("## [SYSTEM]", 1)[1].split("## [USER]", 1)[0].strip()
    return {"system": sys_part, "user": text.split("## [USER]", 1)[1].strip()}


def render(template: str, values: Dict[str, str]) -> str:
    return re.sub(r"\{\{(\w+)\}\}", lambda m: str(values.get(m.group(1), "데이터 없음")), template)


def ask(prompt_name: str, values: Dict[str, str], model: str = "", timeout: int = 300) -> Dict:
    p = load_prompt(prompt_name)
    args = [CLAUDE, "-p", render(p["user"], values), "--system-prompt", p["system"], "--output-format", "json",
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
