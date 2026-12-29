"""A warm UI must not need a reload when the local Skill server restarts."""
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.product_application import skill_handler


class Handler:
    path = "/api/candidate-model-structure"
    connection = None
    def __init__(self, provider="codex"):
        self.body = json.dumps({"runtime_snapshot": {"provider": provider, "model": "gpt-6.1-terra"}}).encode()
        self.rfile = io.BytesIO(self.body)
        self.headers = {"Content-Length": str(len(self.body))}
        self.results, self.calls = [], []
    def local_request_allowed(self): return True
    def send_json(self, status, value): self.results.append((status, value))
    def do_POST(self): self.calls.append(json.loads(self.rfile.read()))


class DiscoveryTests(unittest.TestCase):
    def test_cold_catalog_is_loaded_before_authority_check(self):
        events = []
        handler = skill_handler(Handler)()
        original_input = handler.rfile
        def discover(): events.append("discover"); return []
        def qualified(model):
            self.assertEqual(events, ["discover"])
            self.assertEqual(model, "gpt-6.1-terra")
            events.append("qualified"); return True
        with patch("src.product_application.codex_enabled", return_value=True), patch("src.codex_models.discover", side_effect=discover), patch("src.product_application.qualified", side_effect=qualified):
            handler.do_POST()
        self.assertEqual(events, ["discover", "qualified"])
        self.assertEqual(len(handler.calls), 1)
        self.assertEqual(handler.calls[0]["runtime_snapshot"]["model"], "gpt-6.1-terra")
        self.assertIs(handler.rfile, original_input)
        self.assertEqual(handler.results, [])

    def test_unavailable_catalog_does_not_send_material_or_use_history(self):
        handler = skill_handler(Handler)()
        with patch("src.product_application.codex_enabled", return_value=True), patch("src.codex_models.discover", side_effect=ValueError("offline")), patch("src.product_application.qualified") as qualified:
            handler.do_POST()
        self.assertFalse(qualified.called)
        self.assertEqual(handler.calls, [])
        self.assertEqual(handler.results[0][0], 503)
        self.assertEqual(handler.results[0][1]["error"], "CODEX_MODEL_DISCOVERY_UNAVAILABLE")

    def test_unsupported_model_and_foreign_provider_remain_blocked(self):
        with patch("src.product_application.codex_enabled", return_value=True), patch("src.codex_models.discover", return_value=[]), patch("src.product_application.qualified", return_value=False):
            handler = skill_handler(Handler)(); handler.do_POST()
        self.assertEqual(handler.calls, [])
        self.assertEqual(handler.results[0][1]["error"], "CODEX_MODEL_OR_EFFORT_UNAVAILABLE")
        with patch("src.codex_models.discover") as discover:
            handler = skill_handler(Handler)("other"); handler.do_POST()
        self.assertFalse(discover.called)
        self.assertEqual(handler.results[0][1]["error"], "SKILL_AGENT_ONLY")


if __name__ == "__main__": unittest.main()
