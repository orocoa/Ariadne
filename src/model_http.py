"""HTTP model operations: validation, execution ownership and explicit outcomes.

Material semantics remain in domain adapters; transport owns no business saves.
The host supplies credentials, execution registries and one provider callable.
"""
import json
from http import HTTPStatus
from urllib.error import HTTPError, URLError
from src.codex_runtime import CodexTimeoutError
from src.pdf_delivery import render_complete_pdf_pages
from src.local_attachment_delivery import local_attachment_scope
from src.conversation_attachments import REQUEST_LIMIT as ATTACHMENTS_REQUEST_LIMIT
from src.upload_limits import MAX_FILE_REQUEST_BYTES, MAX_IMAGE_BATCH_REQUEST_BYTES
from src.candidate_model_runtime import CandidateModelRuntimeError, validate_candidate_model_request, execute_candidate_model_request
from src.job_model_runtime import JobModelRuntimeError, validate_job_model_request, execute_job_model_request
from src.candidate_conversation_runtime import CandidateConversationRuntimeError, validate_candidate_conversation_request, execute_candidate_conversation_request
from src.job_conversation_runtime import JobConversationRuntimeError, validate_job_conversation_request, execute_job_conversation_request
from src.job_overview_runtime import execute as execute_job_overview, JobOverviewError
from src.personal_understanding_runtime import execute as execute_personal_understanding, PersonalUnderstandingError

def candidate_conversation_failure_diagnostics(error: CandidateConversationRuntimeError) -> dict:
    """Persistable/public allowlist; never forwards Provider or Candidate payloads."""
    raw = error.diagnostics if isinstance(error.diagnostics, dict) else {}
    result = {
        "stage": raw.get("stage") if isinstance(raw.get("stage"), str) else "RUNTIME",
        "error_code": error.code,
        "provider_called": error.network_call_made is True,
        "provider_response_received": error.network_call_made is True and error.code not in {"PROVIDER_HTTP_ERROR", "PROVIDER_TRANSPORT_ERROR"},
        "json_parse_passed": raw.get("stage") not in {"PROVIDER_ENVELOPE", "MODEL_IDENTITY", "FINISH_REASON", "JSON_PARSE"},
        "semantic_schema_passed": raw.get("stage") not in {"PROVIDER_ENVELOPE", "MODEL_IDENTITY", "FINISH_REASON", "JSON_PARSE", "SEMANTIC_SCHEMA"},
        "resolution_passed": raw.get("stage") not in {"PROVIDER_ENVELOPE", "MODEL_IDENTITY", "FINISH_REASON", "JSON_PARSE", "SEMANTIC_SCHEMA", "RESOLUTION"},
        "canonical_schema_passed": raw.get("stage") not in {"PROVIDER_ENVELOPE", "MODEL_IDENTITY", "FINISH_REASON", "JSON_PARSE", "SEMANTIC_SCHEMA", "RESOLUTION", "CANONICAL_SCHEMA"},
        "semantic_guard_passed": raw.get("stage") not in {"SEMANTIC_GUARD", "STALE", "AUTHORITY"},
        "persistence_reached": False,
        "runtime_signature_compatible": True,
    }
    for key in ("field_category", "action_type"):
        if isinstance(raw.get(key), str): result[key] = raw[key]
    for key in ("provider_http_status", "content_length", "prompt_tokens", "completion_tokens", "total_tokens", "reasoning_content_length"):
        if raw.get(key) is None or isinstance(raw.get(key), int): result[key] = raw.get(key)
    for key in ("exact_returned_model_match", "reasoning_content_present", "refusal_present", "tool_calls_present"):
        if isinstance(raw.get(key), bool): result[key] = raw[key]
    for key in ("finish_reason", "content_type", "empty_response_classification"):
        if isinstance(raw.get(key), str) and len(raw[key]) <= 128: result[key] = raw[key]
    if isinstance(raw.get("message_key_names"), list) and len(raw["message_key_names"]) <= 32:
        key_names = [name for name in raw["message_key_names"] if isinstance(name, str) and len(name) <= 128]
        if len(key_names) == len(raw["message_key_names"]): result["message_key_names"] = key_names
    return result


class ModelHTTPHandlers:
    def structure_model_candidate_proposal(self) -> None:
        self.run_model_import("CANDIDATE")

    def structure_model_job_proposal(self) -> None:
        self.run_model_import("JOB")

    def run_model_import(self, domain):
        candidate = domain == "CANDIDATE"
        error_type = CandidateModelRuntimeError if candidate else JobModelRuntimeError
        validate = validate_candidate_model_request if candidate else validate_job_model_request
        prefix = "candidate_model" if candidate else "job_model"
        limit = MAX_FILE_REQUEST_BYTES if candidate else MAX_IMAGE_BATCH_REQUEST_BYTES
        claimed = None
        result_ready = False
        try:
            payload = self.read_model_request(limit, error_type, prefix + "_request_size_invalid")
            validated = validate(payload)
            registry = self.execution_registry("CANDIDATE_MODEL_EXECUTIONS" if candidate else "JOB_MODEL_IMPORT_EXECUTIONS")
            state, cached = registry.begin(validated.operation_id, validated.source_document["source_document_id"])
            if state == "COMPLETED":
                self.send_json(HTTPStatus.OK, cached)
                return
            if state == "ACTIVE":
                self.send_model_failure(HTTPStatus.CONFLICT, prefix + "_execution_in_progress", layer="idempotency")
                return
            claimed = validated.operation_id

            def provider_call(key, body):
                if not candidate:
                    print(f"job_model_import_provider_call model={body['model']}", flush=True)
                try:
                    return self.model_provider(key, body, response_limit=8_000_000 if candidate else 2_000_000)
                except CodexTimeoutError as error:
                    if not candidate:
                        raise
                    raise CandidateModelRuntimeError("codex_timeout", "transport", True, error.diagnostics) from error
                except ValueError as error:
                    code = "deepseek_response_too_large" if str(error) == "provider_response_too_large" else "deepseek_response_malformed"
                    raise error_type(code, "parsing", True) from error

            result = (execute_candidate_model_request(payload, self.runtime_api_key, render_complete_pdf_pages, provider_call)
                      if candidate else execute_job_model_request(payload, self.runtime_api_key, provider_call))
            result_ready = True
        except error_type as error:
            details = {"diagnostics": error.diagnostics} if candidate else {}
            if candidate and not getattr(self, "web_request", False):
                diagnostic = {"error": error.code, "failure_layer": error.failure_layer,
                    "network_call_made": error.network_call_made, **details}
                print(f"candidate_model_failure_diagnostic {json.dumps(diagnostic, ensure_ascii=False, sort_keys=True)}", flush=True)
            layers = {"provider", "transport"} if candidate else {"provider", "transport", "model"}
            status = HTTPStatus.PRECONDITION_REQUIRED if error.failure_layer == "credential" else HTTPStatus.BAD_GATEWAY if error.failure_layer in layers else HTTPStatus.UNPROCESSABLE_ENTITY
            self.send_model_failure(status, error.code, layer=error.failure_layer, network=error.network_call_made, **details)
            return
        except HTTPError as error:
            layer = "credential" if error.code in {401, 403} else "model" if candidate and error.code == 404 else "provider"
            self.send_model_failure(HTTPStatus.BAD_GATEWAY, "deepseek_provider_http_error", layer=layer,
                network=True, provider_http_status=error.code)
            return
        except (URLError, TimeoutError, OSError):
            self.send_model_failure(HTTPStatus.BAD_GATEWAY, "deepseek_network_error", layer="transport", network=True)
            return
        except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError):
            self.send_model_failure(HTTPStatus.BAD_REQUEST, prefix + "_request_invalid", layer="request")
            return
        finally:
            # Success is finalized below; all exceptional exits release ownership.
            if claimed and not result_ready:
                registry.fail(claimed)
        if not registry.succeed(claimed, result):
            self.send_model_failure(HTTPStatus.CONFLICT, prefix + "_processing_run_stale", layer="idempotency", network=True)
            return
        self.send_json(HTTPStatus.OK, result)

    @local_attachment_scope("CANDIDATE")
    def run_candidate_conversation_turn(self) -> None:
        self.run_conversation_turn("CANDIDATE")

    @local_attachment_scope("JOB")
    def run_job_conversation_turn(self) -> None:
        self.run_conversation_turn("JOB")

    def run_conversation_turn(self, domain):
        candidate = domain == "CANDIDATE"
        error_type = CandidateConversationRuntimeError if candidate else JobConversationRuntimeError
        validate = validate_candidate_conversation_request if candidate else validate_job_conversation_request
        execute = execute_candidate_conversation_request if candidate else execute_job_conversation_request
        claimed = None
        try:
            payload = self.read_model_request(ATTACHMENTS_REQUEST_LIMIT, error_type, "REQUEST_SIZE_INVALID")
            from src.conversation_delivery import domain_payload
            validated = validate(domain_payload(payload))
            registry = self.execution_registry(domain + "_CONVERSATION_EXECUTIONS")
            execution_id, generation = validated.execution_id, validated.generation
            if not registry.begin(execution_id, generation):
                self.send_model_failure(HTTPStatus.CONFLICT, "TURN_ALREADY_ACTIVE", layer="generation")
                return
            claimed = (execution_id, generation)

            def provider_call(key, body):
                try:
                    return self.model_provider(key, body, response_limit=2_000_000)
                except ValueError as error:
                    if str(error).startswith("CODEX_"):
                        raise error_type(str(error), "provider", True, getattr(error, "diagnostics", None)) from error
                    raise error_type("MALFORMED_RESPONSE", "parsing", True) from error

            result = execute(payload, self.runtime_api_key, provider_call)
            if not registry.accept(execution_id, generation):
                details = {"provider_request_may_have_completed": True} if candidate else {}
                self.send_model_failure(HTTPStatus.CONFLICT, "CANCELLED_TURN", layer="generation", network=True, **details)
                return
            claimed = None
        except error_type as error:
            diagnostic = candidate_conversation_failure_diagnostics(error) if candidate else getattr(error, "diagnostics", None)
            if error.code.startswith("CODEX_"): diagnostic = getattr(error, "diagnostics", None)
            suffix = (f" field_category={diagnostic.get('field_category', 'unknown')}"
                      f" action_type={diagnostic.get('action_type', 'unknown')}") if candidate else ""
            print(f"{domain.lower()}_conversation_failure provider_called={str(error.network_call_made).lower()} "
                  f"stage={error.failure_layer} error_code={error.code}{suffix} assistant_copy_source=NONE", flush=True)
            layers = {"provider", "transport"} if candidate else {"provider", "transport", "model"}
            status = HTTPStatus.PRECONDITION_REQUIRED if error.failure_layer == "credential" else HTTPStatus.BAD_GATEWAY if error.failure_layer in layers else HTTPStatus.UNPROCESSABLE_ENTITY
            self.send_model_failure(status, error.code, layer=error.failure_layer, network=error.network_call_made,
                **({"diagnostics": diagnostic} if diagnostic else {}))
            return
        except HTTPError as error:
            layer = "credential" if error.code in {401, 403} else "model" if candidate and error.code == 404 else "provider"
            self.send_model_failure(HTTPStatus.BAD_GATEWAY, "PROVIDER_HTTP_ERROR", layer=layer,
                network=True, provider_http_status=error.code)
            return
        except (URLError, TimeoutError, OSError):
            self.send_model_failure(HTTPStatus.BAD_GATEWAY, "PROVIDER_TRANSPORT_ERROR", layer="transport", network=True)
            return
        except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError):
            self.send_model_failure(HTTPStatus.BAD_REQUEST, "REQUEST_INVALID", layer="request")
            return
        finally:
            # Cancellation or a disconnected stream must also release our claim.
            # A rejected duplicate never owns (and cannot clear) another turn.
            if claimed:
                registry.fail(*claimed)
        self.send_json(HTTPStatus.OK, result)

    def read_model_request(self, maximum, error_type, size_code):
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 < length <= maximum:
            raise error_type(size_code, "request")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def send_model_failure(self, status, code, *, layer=None, network=False, **details):
        payload = {"error": code, "network_call_made": network, "persistence": "not_written", **details}
        if layer is not None:
            payload["failure_layer"] = layer
        self.send_json(status, payload)

    def run_context_turn(self, execute, error_type, prefix):
        try:
            payload = self.read_model_request(ATTACHMENTS_REQUEST_LIMIT, error_type, prefix + "_REQUEST_SIZE_INVALID")
            result = execute(payload, self.runtime_api_key,
                lambda key, body: self.model_provider(key, body, response_limit=2_000_000))
        except error_type as error:
            self.send_model_failure(HTTPStatus.UNPROCESSABLE_ENTITY, error.code,
                layer=error.failure_layer, network=error.network_call_made,
                **({"diagnostics": error.diagnostics} if getattr(error, "diagnostics", None) else {}))
        except (HTTPError, URLError, TimeoutError, OSError):
            self.send_model_failure(HTTPStatus.BAD_GATEWAY, prefix + "_PROVIDER_TRANSPORT_ERROR", network=True)
        except (ValueError, TypeError, UnicodeDecodeError):
            self.send_model_failure(HTTPStatus.BAD_REQUEST, prefix + "_REQUEST_INVALID")
        else:
            self.send_json(HTTPStatus.OK, result)

    @local_attachment_scope("JOB_OVERVIEW")
    def run_job_overview_turn(self) -> None:
        self.run_context_turn(execute_job_overview, JobOverviewError, "JOB_OVERVIEW")

    @local_attachment_scope("PERSONAL")
    def run_personal_understanding_turn(self) -> None:
        self.run_context_turn(execute_personal_understanding, PersonalUnderstandingError, "PERSONAL")

    def cancel_candidate_conversation_turn(self) -> None:
        """Invalidate one generation; this does not promise Provider-side abort."""
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > 2_000:
                raise ValueError
            payload = json.loads(self.rfile.read(content_length).decode("utf-8"))
            if set(payload) != {"execution_id", "generation"}:
                raise ValueError
            execution_id = str(payload["execution_id"]).strip()
            generation = str(payload["generation"]).strip()
            if not execution_id or not generation:
                raise ValueError
        except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "TURN_CANCEL_REQUEST_INVALID", "network_call_made": False})
            return
        invalidated = self.execution_registry("CANDIDATE_CONVERSATION_EXECUTIONS").cancel(execution_id, generation)
        self.send_json(HTTPStatus.OK, {
            "execution_id": execution_id, "generation": generation,
            "state": "CANCELLED" if invalidated else "NOT_ACTIVE",
            "working_mutation": "NONE", "provider_abort_guaranteed": False,
            "persistence": "not_written", "network_call_made": False,
        })

    def delete_candidate_model_operation_state(self) -> None:
        """Forget consent-scoped server idempotency state during source hard delete."""
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > 1_000:
                raise ValueError
            body = json.loads(self.rfile.read(content_length).decode("utf-8"))
            source_id = str(body["source_document_id"]).strip()
            if not source_id.startswith("source-candidate-") or len(source_id) > 180:
                raise ValueError
        except (KeyError, ValueError, UnicodeDecodeError, json.JSONDecodeError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "candidate_model_source_invalid", "network_call_made": False})
            return
        cleared = self.execution_registry("CANDIDATE_MODEL_EXECUTIONS").forget_source(source_id)
        self.send_json(HTTPStatus.OK, {"source_document_id": source_id, "operation_states_cleared": cleared, "network_call_made": False})
