"""llmcli: 명령 조립과 출력 해석(실제 CLI 는 부르지 않음, 마지막 시험은 가짜 명령).  실행: python3 -m unittest llmcli.test_llmcli"""
import os
import stat
import tempfile
import unittest

import llmcli


class LlmCliTest(unittest.TestCase):
    def test_defaults_and_legacy_env(self):
        self.assertEqual(llmcli.config_from_env({}), llmcli.Config())
        self.assertEqual(llmcli.config_from_env({"CLAUDE": "/x/claude"}).bin, "/x/claude")
        self.assertEqual(llmcli.config_from_env({"LLM_PROVIDER": "codex", "CLAUDE": "/x/claude"}).bin, "codex")
        with self.assertRaises(ValueError):
            llmcli.config_from_env({"LLM_PROVIDER": "gpt"})

    def test_claude_args_no_tools(self):
        args, stdin = llmcli.build_invocation(llmcli.Config(model="sonnet"), "Q", system="S")
        self.assertIsNone(stdin)
        self.assertEqual(args, ["claude", "-p", "Q", "--output-format", "json", "--no-session-persistence", "--tools", "",
                                "--system-prompt", "S", "--model", "sonnet"])

    def test_call_model_overrides_env_model(self):
        args, _ = llmcli.build_invocation(llmcli.Config(model="env"), "Q", model="call")
        self.assertEqual(args[-1], "call")

    def test_codex_gemini_command_use_stdin(self):
        args, stdin = llmcli.build_invocation(llmcli.config_from_env({"LLM_PROVIDER": "codex"}), "Q", system="S")
        self.assertEqual(args, ["codex", "exec", "--skip-git-repo-check", "--ephemeral", "--sandbox", "read-only", "-"])
        self.assertEqual(stdin, "S\n\n---\n\nQ")
        args, _ = llmcli.build_invocation(llmcli.config_from_env({"LLM_PROVIDER": "gemini"}), "Q")
        self.assertEqual(args[:5], ["gemini", "--output-format", "json", "--approval-mode", "default"])
        env = {"LLM_PROVIDER": "command", "LLM_COMMAND": "ollama run 'qwen3:8b'"}
        args, _ = llmcli.build_invocation(llmcli.config_from_env(env), "Q")
        self.assertEqual(args, ["ollama", "run", "qwen3:8b"])
        with self.assertRaises(ValueError):
            llmcli.build_invocation(llmcli.config_from_env({"LLM_PROVIDER": "command"}), "Q")

    def test_parse_output(self):
        self.assertEqual(llmcli.parse_output("claude", 0, '{"result":"A","total_cost_usd":0.1}', ""), ("A", 0.1))
        self.assertEqual(llmcli.parse_output("gemini", 0, '{"response":"B"}', ""), ("B", None))
        self.assertEqual(llmcli.parse_output("codex", 0, " C\n", ""), ("C", None))
        for provider, code, out, err in [("claude", 1, '{"is_error":true,"result":"x"}', ""),
                                         ("gemini", 1, '{"error":{"message":"q"}}', ""),
                                         ("codex", 2, "", "not logged in"), ("claude", 1, "garbage", "boom")]:
            with self.assertRaises(RuntimeError):
                llmcli.parse_output(provider, code, out, err)

    def test_run_command_provider_end_to_end(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "echo-llm")
            with open(path, "w") as f:
                f.write('#!/bin/sh\nprintf "got:"; cat\n')
            os.chmod(path, os.stat(path).st_mode | stat.S_IEXEC)
            cfg = llmcli.config_from_env({"LLM_PROVIDER": "command", "LLM_COMMAND": path})
            self.assertEqual(llmcli.run("Q", system="S", cfg=cfg), ("got:S\n\n---\n\nQ", None))


if __name__ == "__main__":
    unittest.main()
