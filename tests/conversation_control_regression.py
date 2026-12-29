"""Control capability lifetime, idempotency, scope and accepted Human grounding."""
import sys
from pathlib import Path
from dataclasses import dataclass
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.conversation_control import Session, CURRENT, control, controllable, effective_request, _sessions, _lock


class ControlTests(unittest.TestCase):
    def setUp(self):
        self.session = Session("a" * 32, "Original Human")
        self.session.active = True
        with _lock: _sessions[self.session.key] = self.session

    def tearDown(self):
        self.session.close()
        with _lock: _sessions.pop(self.session.key, None)

    def test_duplicate_command_and_conflict(self):
        first = self.session.submit("command-1", "steer", "Correction")
        self.assertIs(first, self.session.submit("command-1", "steer", "Correction"))
        self.assertEqual(self.session.submit("command-1", "steer", "Different")["error"], "CONTROL_COMMAND_CONFLICT")
        self.assertIs(self.session.next_command(), first)
        self.assertIsNone(self.session.next_command())
        self.session.accept(first)
        result = control({"token": self.session.key, "id": "command-1", "action": "steer", "text": "Correction"})
        self.assertTrue(result["ok"])
        self.assertEqual(len(self.session.accepted), 1)

    def test_capability_shape_lifetime_and_no_thread_addressing(self):
        self.assertEqual(control({"token": "b" * 32, "id": "command-1", "action": "steer", "text": "Correction"})["error"], "TURN_NOT_ACTIVE")
        self.assertEqual(control({"token": self.session.key, "threadId": "arbitrary", "id": "command-1", "action": "steer", "text": "Correction"})["error"], "CONTROL_REQUEST_INVALID")
        command = self.session.submit("command-1", "steer", "Pending")
        self.session.close()
        self.assertTrue(command.done.is_set())
        self.assertEqual(command.result["error"], "TURN_NOT_ACTIVE")
        self.assertEqual(self.session.submit("command-2", "steer", "Late")["error"], "TURN_NOT_ACTIVE")

    def test_stop_is_not_steering_input(self):
        self.session.human = "x" * 64000
        stop = self.session.submit("command-stop", "stop", "")
        self.assertIs(self.session.next_command(), stop)
        self.assertIs(self.session.submit("command-stop", "stop", ""), stop)
        self.assertEqual(self.session.submit("command-duplicate", "stop", "")["error"], "CONTROL_LIMIT")
        self.assertEqual(self.session.submit("command-late", "steer", "Late")["error"], "TURN_NOT_ACTIVE")
        self.assertIsNone(self.session.next_command())

    def test_stop_is_available_after_steer_budget(self):
        for i in range(32):
            self.session.submit(f"steer-{i:03}", "steer", "ok")
            self.session.accept(self.session.next_command())
        self.assertEqual(self.session.submit("steer-max", "steer", "more")["error"], "CONTROL_LIMIT")
        self.session.submit("stop-now", "stop", "")
        self.assertEqual(self.session.next_command().action, "stop")

    def test_non_string_control_rejected(self):
        payload = {"token": self.session.key, "id": "command-1", "action": [], "text": ""}
        self.assertEqual(control(payload)["error"], "CONTROL_REQUEST_INVALID")

    def test_only_accepted_steers_are_human_grounding(self):
        token = CURRENT.set(self.session)
        try:
            first = self.session.submit("command-1", "steer", "I authored the prototype.")
            self.session.submit("command-2", "steer", "Unaccepted")
            self.session.accept(first)
            self.assertEqual(effective_request({"human_message": "Original Human"})["human_message"], "Original Human\n\nI authored the prototype.")
            @dataclass(frozen=True)
            class Request:
                human_message: str
                scope: str
            original = Request("Original Human", "candidate-A")
            result = effective_request(original)
            self.assertEqual(result.scope, original.scope)
            self.assertNotIn("Unaccepted", result.human_message)
            self.assertEqual(original.human_message, "Original Human")
        finally: CURRENT.reset(token)

    def test_wrapper_rejects_reused_capability_and_other_provider(self):
        @controllable
        def operation(payload): return payload
        payload = {"conversation_control": {"token": self.session.key}, "runtime_snapshot": {"provider": "codex"}, "human_message": "Human"}
        with self.assertRaisesRegex(ValueError, "CONTROL_ALREADY_ACTIVE"): operation(payload)
        with self.assertRaisesRegex(ValueError, "CONTROL_REQUEST_INVALID"): operation({**payload, "runtime_snapshot": {"provider": "other"}})
        self.assertEqual(self.session.submit("command-1", "steer", "x" * 64000)["error"], "HUMAN_MESSAGE_TOO_LONG")


if __name__ == "__main__": unittest.main()
