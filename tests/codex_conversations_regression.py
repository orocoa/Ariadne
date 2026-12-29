"""Scoped continuity and read tools; synthetic protocol, zero model calls."""
import copy
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.codex_conversations import Conversation, context, validate_data
from src.codex_app_server import CodexProtocolError, PublicEvents
from src import codex_runtime as runtime

SNAPSHOT = {"provider": "codex", "model": "gpt-6.1-sol", "operation": "JOB_OVERVIEW_TURN", "execution_settings": {"scope": "overview"}}
DATA = {"workspace": "a" * 32, "scope": "overview", "version": "sha256:" + "a" * 64,
        "materials": [{"candidate_ref": "confirmed-candidate-1", "authority": "CONFIRMED", "item_type": "EDUCATION", "title": "Synthetic college", "summary": "Design master, full detail"}],
        "user_utterances": [{"text": "Mention design education, not architecture", "created_at": None}],
        "history": [{"human": "earlier choice", "assistant": "original complete reply"}]}


class ConversationTests(unittest.TestCase):
    def test_context_sync_avoids_resending_unchanged_sources_and_never_omits_human(self):
        from src.markdown_context import render_context
        document = {"context": {"candidate": "complete evidence " * 3000, "history": [{"human": "old", "assistant": "old reply"}], "version": "first"}, "human_message": "exact latest Human"}
        with tempfile.TemporaryDirectory() as directory, patch("src.codex_models.discovery_identity", return_value={"account": "account"}):
            with context(DATA, SNAPSHOT) as first:
                original = render_context(document)
                self.assertIn("complete evidence", first.compact_content(original, "main"))
                first.save_thread(Path(directory), "thread", commit_context=True)
            with context(DATA, SNAPSHOT) as second:
                self.assertEqual(second.saved_thread(Path(directory)), "thread")
                document["context"]["version"] = "updated"
                compact = second.compact_content(render_context(document), "main")
                self.assertLess(len(compact), len(original) / 10)
                self.assertIn('version: "updated"', compact)
                self.assertIn("exact latest Human", compact)
                self.assertNotIn("old reply", compact)
                self.assertNotIn("complete evidence", compact)

    def test_only_current_supplied_records_and_partition_history(self):
        conversation = Conversation(copy.deepcopy(DATA), SNAPSHOT)
        result = conversation.call("read_materials", {"refs": ["confirmed-candidate-1"]})
        self.assertTrue(result["success"])
        self.assertIn("full detail", result["contentItems"][0]["text"])
        self.assertFalse(conversation.call("read_materials", {"refs": ["/etc/passwd"]})["success"])
        for name in ("write_materials", "exec_command", "read_file"):
            with self.assertRaises(ValueError): conversation.call(name, {})
        history = conversation.call("read_conversation", {})
        self.assertIn("original complete reply", history["contentItems"][0]["text"])
        with self.assertRaises(ValueError): conversation.call("read_conversation", {"before": -1})
        self.assertEqual(DATA["materials"][0]["summary"], "Design master, full detail")

    def test_scope_version_and_authority_validation(self):
        for key, value in [("workspace", "../other"), ("scope", "other-job"), ("version", "stale"), ("history", None)]:
            with self.assertRaises(ValueError): validate_data({**DATA, key: value}, SNAPSHOT)
        bad = copy.deepcopy(DATA); bad["materials"][0]["authority"] = "MODEL_CONFIRMED"
        with self.assertRaises(ValueError): validate_data(bad, SNAPSHOT)
        with patch("src.codex_models.discovery_identity", return_value={"account": "account-a"}):
            first = Conversation(DATA, SNAPSHOT).identity()
            self.assertNotEqual(first, Conversation({**DATA, "workspace": "b" * 32}, SNAPSHOT).identity())
            self.assertNotEqual(first, Conversation(DATA, {**SNAPSHOT, "model": "another-model"}).identity())
            self.assertNotEqual(first, Conversation({**DATA, "scope": "other-card"}, SNAPSHOT).identity())
        with patch("src.codex_models.discovery_identity", return_value={"account": "account-b"}):
            self.assertNotEqual(first, Conversation(DATA, SNAPSHOT).identity())

    def test_error_diagnostics_never_copy_provider_text(self):
        error = CodexProtocolError("CODEX_APP_SERVER_REQUEST_FAILED", method="turn/start",
            detail={"code": -32600, "message": "PRIVATE MATERIAL", "data": {"type": "modelProviderMismatch"}})
        self.assertEqual(error.diagnostics, {"provider": "codex", "method": "turn/start", "rpc_code": -32600, "category": "modelProviderMismatch"})
        self.assertNotIn("PRIVATE", json.dumps(error.diagnostics))
        CodexProtocolError("CODEX_TURN_FAILED", detail={"data": "not-an-object"})

    def test_tool_activity_must_belong_to_the_current_thread_and_namespace(self):
        events = PublicEvents("thread", "turn", False, 12, ["read_materials"])
        good = {"method": "item/started", "params": {"threadId": "thread", "turnId": "turn", "item": {"id": "call", "type": "dynamicToolCall", "namespace": "ariadne", "tool": "read_materials"}}}
        events.accept(good)
        for field, value in [("threadId", "foreign"), ("turnId", "old-turn")]:
            bad = copy.deepcopy(good); bad["params"][field] = value
            with self.assertRaises(ValueError): events.accept(bad)
        bad = copy.deepcopy(good); bad["params"]["item"]["namespace"] = "foreign"
        with self.assertRaises(ValueError): events.accept(bad)

    def test_resume_and_effective_effort_with_old_lifecycle_events(self):
        calls = []
        class Process:
            def __init__(self, *args, **kwargs): self.stdin, self.stdout = io.BytesIO(), io.BytesIO()
            def poll(self): return 0
        class Channel:
            def __init__(self, *args): self.pending = []; self.on_tool = None; self.stage = 0
            def send(self, value): pass
            def request(self, method, params):
                calls.append((method, copy.deepcopy(params)))
                if method == "initialize": return {}
                if method == "config/read": return {"config": {"features": {key: key in {"code_mode", "code_mode_host"} for key in runtime.DISABLED_FEATURES}}}
                if method in {"skills/list", "mcpServerStatus/list"}: return {"data": []}
                if method in {"thread/start", "thread/resume"}:
                    if method == "thread/resume": self.pending.append({"method": "turn/started", "params": {"threadId": "thread", "turnId": "old-turn"}})
                    return {"thread": {"id": "thread", "ephemeral": False}, "model": params["model"], "modelProvider": params["modelProvider"], "cwd": params["cwd"], "approvalPolicy": "never", "sandbox": {"type": "readOnly"}, "instructionSources": [], "reasoningEffort": params["config"]["model_reasoning_effort"]}
                if method == "turn/start": self.turn = "new-turn"; return {"turn": {"id": self.turn}}
                raise AssertionError(method)
            def read(self):
                self.stage += 1
                if self.stage == 1:
                    result = self.on_tool({"threadId": "thread", "turnId": self.turn, "namespace": "ariadne", "tool": "read_materials", "arguments": {"refs": ["confirmed-candidate-1"]}})
                    assert result["success"]
                    return {"method": "item/completed", "params": {"threadId": "thread", "turnId": self.turn, "item": {"id": "reply", "type": "agentMessage", "phase": "final_answer", "text": '{"message":"complete answer"}'}}}
                return {"method": "turn/completed", "params": {"threadId": "thread", "turn": {"id": self.turn, "status": "completed"}}}
        payload = {"model": "gpt-6.1-sol", "reasoning_effort": "max", "_conversation_enabled": True,
            "messages": [{"role": "user", "content": "synthetic"}], "tools": []}
        with tempfile.TemporaryDirectory() as temporary, patch.dict(os.environ, {"ARIADNE_WORKSPACE_ROOT": temporary}), patch("src.codex_models.discovery_identity", return_value={"account": "account"}), patch("src.codex_app_server.subprocess.Popen", Process), patch("src.codex_app_server.Channel", Channel):
            for resumed, effort in [(False, "max"), (True, "high")]:
                with context(DATA, SNAPSHOT) as conversation:
                    _, result = runtime._execute({**payload, "reasoning_effort": effort}, 10)
                    self.assertEqual(result["execution_receipt"], {"model": "gpt-6.1-sol", "reasoning_effort": effort, "session_resumed": resumed})
                    self.assertIn("confirmed-candidate-1", conversation.read_refs)
        self.assertEqual(sum(method == "thread/start" for method, _ in calls), 1)
        self.assertEqual(sum(method == "thread/resume" for method, _ in calls), 1)
        self.assertEqual([params["effort"] for method, params in calls if method == "turn/start"], ["max", "high"])


if __name__ == "__main__": unittest.main()
