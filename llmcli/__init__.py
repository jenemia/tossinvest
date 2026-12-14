"""LLM CLI 어댑터 (Python). swing·value 봇이 쓴다. Node 쪽 analyst/core/llm.mjs 와 같은 규칙이다.

LLM CLI adapter for the Python bots (swing, value). Mirrors analyst/core/llm.mjs.

환경변수 / environment:
  LLM_PROVIDER   claude(기본) | codex | gemini | command
  LLM_BIN        실행 파일 (기본: 공급자 이름을 PATH 에서). 예전 이름 CLAUDE 도 읽는다.
  LLM_MODEL      모델 이름 (호출할 때 model 인자를 주면 그것이 우선)
  LLM_COMMAND    command 공급자의 명령 (예: "ollama run qwen3")
  LLM_EXTRA_ARGS CLI 에 덧붙일 인자

이 모듈은 도구 없이(웹 검색·파일·셸 없이) 프롬프트에 대한 답만 받는다.
"""
from __future__ import annotations

import json
import os
import shlex
import subprocess
from dataclasses import dataclass, field
from typing import List, Mapping, Optional, Tuple

PROVIDERS = ("claude", "codex", "gemini", "command")


@dataclass
class Config:
    provider: str = "claude"
    bin: str = "claude"
    model: str = ""
    command: str = ""
    extra_args: List[str] = field(default_factory=list)


def config_from_env(env: Optional[Mapping[str, str]] = None) -> Config:
    env = os.environ if env is None else env
    provider = (env.get("LLM_PROVIDER") or "claude").lower()
    if provider not in PROVIDERS:
        raise ValueError(f"알 수 없는 LLM_PROVIDER: {provider} (가능: {', '.join(PROVIDERS)})")
    default_bin = (env.get("CLAUDE") if provider == "claude" else "") or provider
    return Config(
        provider=provider,
        bin=env.get("LLM_BIN") or default_bin,
        model=env.get("LLM_MODEL", ""),
        command=env.get("LLM_COMMAND", ""),
        extra_args=shlex.split(env.get("LLM_EXTRA_ARGS", "")),
    )


def _inline(prompt: str, system: str) -> str:
    return f"{system}\n\n---\n\n{prompt}" if system else prompt


def build_invocation(cfg: Config, prompt: str, system: str = "", model: str = "") -> Tuple[List[str], Optional[str]]:
    """(실행 인자, 표준입력) 을 돌려준다. 실제로 실행하지 않는다."""
    model = model or cfg.model
    if cfg.provider == "claude":
        args = [cfg.bin, "-p", prompt, "--output-format", "json", "--no-session-persistence", "--tools", ""]
        if system:
            args += ["--system-prompt", system]
        if model:
            args += ["--model", model]
        return args + cfg.extra_args, None
    if cfg.provider == "codex":
        args = [cfg.bin, "exec", "--skip-git-repo-check", "--ephemeral", "--sandbox", "read-only"]
        if model:
            args += ["--model", model]
        return args + cfg.extra_args + ["-"], _inline(prompt, system)
    if cfg.provider == "gemini":
        args = [cfg.bin, "--output-format", "json", "--approval-mode", "default"]
        if model:
            args += ["--model", model]
        return args + cfg.extra_args + ["-p", "위 내용에 답하세요."], _inline(prompt, system)
    if cfg.provider == "command":
        cmd = shlex.split(cfg.command)
        if not cmd:
            raise ValueError('LLM_PROVIDER=command 이면 LLM_COMMAND 가 필요합니다 (예: "ollama run qwen3")')
        return cmd + cfg.extra_args, _inline(prompt, system)
    raise ValueError(f"알 수 없는 LLM_PROVIDER: {cfg.provider}")


def parse_output(provider: str, returncode: int, stdout: str, stderr: str) -> Tuple[str, Optional[float]]:
    """(답, 비용 추정 USD 또는 None). 실패하면 RuntimeError."""
    def first(s: str) -> str:
        return (s or "").strip().split("\n")[0][:400]

    if provider in ("claude", "gemini"):
        try:
            envelope = json.loads(stdout)
        except (json.JSONDecodeError, TypeError):
            raise RuntimeError(f"{provider} 실패: {first(stderr) or first(stdout) or f'종료 코드 {returncode}'}")
        if provider == "claude":
            if not isinstance(envelope, dict):
                return str(envelope), None
            if envelope.get("is_error") or not envelope.get("result"):
                raise RuntimeError(f"claude 실패: {envelope.get('result') or envelope.get('subtype') or '응답 생성 실패'}")
            return envelope["result"], envelope.get("total_cost_usd")
        if envelope.get("error"):
            err = envelope["error"]
            raise RuntimeError(f"gemini 실패: {err.get('message') if isinstance(err, dict) else err}")
        if not envelope.get("response"):
            raise RuntimeError("gemini 실패: 응답 생성 실패")
        return envelope["response"], None
    if returncode != 0:
        raise RuntimeError(f"{provider} 실패: {first(stderr) or first(stdout) or f'종료 코드 {returncode}'}")
    text = (stdout or "").strip()
    if not text:
        raise RuntimeError(f"{provider} 실패: 응답 생성 실패")
    return text, None


def run(prompt: str, system: str = "", model: str = "", timeout: int = 300,
        cfg: Optional[Config] = None) -> Tuple[str, Optional[float]]:
    """프롬프트를 LLM CLI 로 보내고 (답, 비용) 을 돌려준다."""
    cfg = cfg or config_from_env()
    args, stdin = build_invocation(cfg, prompt, system, model)
    proc = subprocess.run(args, input=stdin, capture_output=True, text=True, timeout=timeout)
    return parse_output(cfg.provider, proc.returncode, proc.stdout, proc.stderr)


__all__: List[str] = ["Config", "PROVIDERS", "build_invocation", "config_from_env", "parse_output", "run"]
