"""Shared HTTP mechanics retain domain errors, replay, scope and cancellation."""
import io
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app
from src import model_http
from src.candidate_conversation_runtime import CandidateConversationExecutionRegistry
from src.candidate_model_runtime import CandidateModelExecutionRegistry


def handler(payload=None, length=None):
    value = object.__new__(app.JobRadarHandler)
    body = json.dumps(payload or {}).encode()
    value.headers = {"Content-Length": str(len(body) if length is None else length)}
    value.rfile = io.BytesIO(body)
    value.web_request = True
    value.responses = []
    value.send_json = lambda status, body: value.responses.append((int(status), body))
    value.runtime_api_key = lambda *_: "synthetic-key"
    return value


class HttpModelHandlers(unittest.TestCase):
    def test_route_table_keeps_origin_check_and_named_owners(self):
        for path, method in app.POST_ROUTES.items():
            with self.subTest(path=path):
                value = handler()
                value.path = path
                value.local_request_allowed = lambda: True
                with patch.object(value, method) as execute:
                    value._do_POST()
                    execute.assert_called_once_with()
                value.local_request_allowed = lambda: False
                with patch.object(value, method) as execute:
                    value._do_POST()
                    execute.assert_not_called()

    def test_context_domains_preserve_success_size_and_error_codes(self):
        for method, executor, error_type, prefix in [
            ("run_personal_understanding_turn", "execute_personal_understanding", app.PersonalUnderstandingError, "PERSONAL"),
            ("run_job_overview_turn", "execute_job_overview", app.JobOverviewError, "JOB_OVERVIEW"),
        ]:
            with self.subTest(domain=prefix):
                value = handler()
                with patch.object(model_http, executor, return_value={"domain": prefix}) as execute:
                    getattr(value, method)()
                    self.assertEqual(value.responses, [(200, {"domain": prefix})])
                    self.assertEqual(execute.call_count, 1)
                value = handler(length=app.ATTACHMENTS_REQUEST_LIMIT + 1)
                with patch.object(model_http, executor) as execute:
                    getattr(value, method)()
                    execute.assert_not_called()
                    self.assertEqual(value.responses[0][1]["error"], prefix + "_REQUEST_SIZE_INVALID")
                value = handler()
                with patch.object(model_http, executor, side_effect=error_type("SCOPED_FAILURE", "context")):
                    getattr(value, method)()
                self.assertEqual(value.responses, [(422, {"error": "SCOPED_FAILURE", "failure_layer": "context",
                    "network_call_made": False, "persistence": "not_written"})])

    def test_conversation_claims_do_not_leak_or_clear_another_request(self):
        for domain in ("CANDIDATE", "JOB"):
            name = domain.lower()
            validate = "validate_" + name + "_conversation_request"
            execute = "execute_" + name + "_conversation_request"
            registry = CandidateConversationExecutionRegistry()
            value = handler()
            value._execution_registries = {domain + "_CONVERSATION_EXECUTIONS": registry}
            request = SimpleNamespace(execution_id="synthetic-execution", generation="generation-1")
            with patch.object(model_http, validate, return_value=request), patch.object(model_http, execute, return_value={"ok": True}) as call:
                value.run_conversation_turn(domain)
                self.assertEqual(value.responses, [(200, {"ok": True})])
                self.assertEqual(call.call_count, 1)
                self.assertTrue(registry.begin(request.execution_id, "another-generation"))
                value = handler()
                value._execution_registries = {domain + "_CONVERSATION_EXECUTIONS": registry}
                value.run_conversation_turn(domain)
                self.assertEqual(value.responses[0][1]["error"], "TURN_ALREADY_ACTIVE")
                self.assertEqual(call.call_count, 1)
                self.assertFalse(registry.begin(request.execution_id, "third-generation"))
            registry.fail(request.execution_id, "another-generation")
            for error in (RuntimeError("synthetic unexpected failure"), app.URLError("synthetic disconnect")):
                value = handler()
                value._execution_registries = {domain + "_CONVERSATION_EXECUTIONS": registry}
                with patch.object(model_http, validate, return_value=request), patch.object(model_http, execute, side_effect=error):
                    if isinstance(error, RuntimeError):
                        with self.assertRaises(RuntimeError):
                            value.run_conversation_turn(domain)
                    else:
                        value.run_conversation_turn(domain)
                        self.assertEqual(value.responses[0][1]["network_call_made"], True)
                self.assertTrue(registry.begin(request.execution_id, request.generation))
                registry.fail(request.execution_id, request.generation)

    def test_import_replay_and_failed_claims_keep_original_domains(self):
        for domain in ("CANDIDATE", "JOB"):
            prefix = domain.lower()
            registry_name = "CANDIDATE_MODEL_EXECUTIONS" if domain == "CANDIDATE" else "JOB_MODEL_IMPORT_EXECUTIONS"
            registry = CandidateModelExecutionRegistry()
            request = SimpleNamespace(operation_id="operation-1", source_document={"source_document_id": "source-1"})
            def run():
                value = handler()
                value._execution_registries = {registry_name: registry}
                value.run_model_import(domain)
                return value
            with patch.object(model_http, "validate_" + prefix + "_model_request", return_value=request), \
                    patch.object(model_http, "execute_" + prefix + "_model_request", return_value={"domain": domain}) as execute:
                self.assertEqual(run().responses, [(200, {"domain": domain})])
                self.assertEqual(run().responses, [(200, {"domain": domain})])
                self.assertEqual(execute.call_count, 1, "replays cannot spend a second model call")
            registry.forget_source("source-1")
            with patch.object(model_http, "validate_" + prefix + "_model_request", return_value=request), \
                    patch.object(model_http, "execute_" + prefix + "_model_request", side_effect=RuntimeError("synthetic stop")):
                with self.assertRaises(RuntimeError):
                    run()
            self.assertEqual(registry.begin("operation-1", "source-1")[0], "CLAIMED")


if __name__ == "__main__":
    unittest.main()
