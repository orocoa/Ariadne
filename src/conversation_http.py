"""Origin checks, route dispatch and one streaming lifecycle for all model turns."""
import json
from http import HTTPStatus
from urllib.parse import urlparse


class ConversationHTTPTransport:
    def do_POST(self) -> None:  # noqa: N802 - required by the standard library
        from src.conversation_events import CONTENT_TYPE, PATHS, SINK, encode
        from src.runtime_cancellation import CANCEL, ExecutionCancelled, socket_cancellation
        if (not getattr(self, "web_request", False) and urlparse(self.path).path in PATHS
                and self.headers.get("Accept") == CONTENT_TYPE):
            if not self.local_request_allowed():
                return
            self.send_response(200)
            self.send_header("Content-Type", CONTENT_TYPE)
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            cancellation = CANCEL.get() or socket_cancellation(self.connection)
            cancel_token = CANCEL.set(cancellation)
            sequence = 0
            def send(event):
                nonlocal sequence
                cancellation.check()
                sequence += 1
                self.wfile.write(encode({**event, "seq": sequence}))
                self.wfile.flush()
            original = self.send_json
            self.send_json = lambda status, payload: send({"type": "result", "status": int(status), "result": payload})
            token = SINK.set(send)
            try:
                send({"type": "received"})
                self._do_POST()
            except (BrokenPipeError, ConnectionResetError, ExecutionCancelled):
                cancellation.cancel()
            except Exception:
                try: self.send_json(500, {"error": "CONVERSATION_STREAM_FAILED", "persistence": "not_written"})
                except (BrokenPipeError, ConnectionResetError, ExecutionCancelled): cancellation.cancel()
            finally:
                SINK.reset(token)
                CANCEL.reset(cancel_token)
                self.send_json = original
            return
        self._do_POST()

    def _do_POST(self) -> None:
        if not self.local_request_allowed():
            return
        path = urlparse(self.path).path
        if path in self.legacy_provider_action_paths:
            self.legacy_provider_action_unavailable()
            return
        provider_routes = {f"/api/runtime-providers/{provider}/connection-check": provider for provider in self.external_providers}
        if path in provider_routes:
            self.connect_external_provider(provider_routes[path])
            return
        method = self.post_routes.get(path)
        if method:
            getattr(self, method)()
            return
        prefix, suffix = "/api/jobs/", "/application-status"
        if path.startswith(prefix) and path.endswith(suffix):
            self.update_application_status(path[len(prefix):-len(suffix)])
            return
        self.send_json(HTTPStatus.NOT_FOUND, {"error": "route_not_found"})

    def handle_conversation_control(self):
        from src.conversation_control import control
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 400000:
                raise ValueError()
            result = control(json.loads(self.rfile.read(length).decode("utf-8")))
            self.send_json(200 if result.get("ok") else 409, result)
        except (ValueError, TypeError, UnicodeError):
            self.send_json(400, {"error": "CONTROL_REQUEST_INVALID"})
