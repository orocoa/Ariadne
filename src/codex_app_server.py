"""App Server turns with scoped history and explicit read-only material tools.

No shared daemon, user-config writes, auth-file reads or automatic model retries.
The CLI owns login. App Server has no ignore-user-config flag: explicit in-memory
overrides and effective-policy checks replace that exec-only mechanism.
"""
import json
import os
import select
import signal
import subprocess
import time

from src.conversation_events import Preview, emit
from src.codex_account import environment
from src.runtime_cancellation import check_cancelled


class CodexProtocolError(ValueError):
    def __init__(self, code, *, method=None, detail=None):
        super().__init__(code)
        self.code = code
        self.diagnostics = {"provider": "codex"}
        if method: self.diagnostics["method"] = method
        if isinstance(detail, dict):
            if type(detail.get("code")) is int: self.diagnostics["rpc_code"] = detail["code"]
            data = detail.get("data")
            info = detail.get("codexErrorInfo") or (data.get("type") if isinstance(data, dict) else None)
            if isinstance(info, dict): info = info.get("type")
            if isinstance(info, str) and info.replace("_", "").isalnum() and len(info) < 100:
                self.diagnostics["category"] = info


class Channel:
    # A complete original can legitimately return tens of MB of page images.
    # Bound a single protocol frame, not all traffic over a long visual turn.
    def __init__(self, process, timeout, maximum=96_000_000):
        self.process, self.deadline, self.maximum = process, time.monotonic() + timeout, maximum
        self.buffer, self.size, self.counter = bytearray(), 0, 0
        self.pending = []
        self.on_idle = None
        self.on_tool = None

    def send(self, value):
        check_cancelled()
        self.process.stdin.write((json.dumps(value, ensure_ascii=True) + "\n").encode())
        self.process.stdin.flush()

    def read(self):
        while True:
            event = self.read_event()
            if "method" not in event or "id" not in event:
                return event
            if event["method"] == "item/tool/call" and self.on_tool:
                self.send({"id": event["id"], "result": self.on_tool(event.get("params") or {})})
                continue
            self.send({"id": event["id"], "error": {"code": -32601, "message": "Ariadne does not grant interactive permissions or tools"}})
            raise ValueError("CODEX_UNEXPECTED_TOOL_REQUEST")

    def read_event(self):
        check_cancelled()
        scan = 0
        while True:
            boundary = self.buffer.find(b"\n", scan)
            if boundary >= 0:
                if boundary > self.maximum: raise CodexProtocolError("CODEX_PROTOCOL_FRAME_LIMIT", method="stream")
                line = bytes(self.buffer[:boundary])
                del self.buffer[:boundary + 1]
                break
            if len(self.buffer) > self.maximum: raise CodexProtocolError("CODEX_PROTOCOL_FRAME_LIMIT", method="stream")
            scan = len(self.buffer)
            check_cancelled()
            if self.on_idle: self.on_idle()
            remaining = self.deadline - time.monotonic()
            if remaining <= 0: raise TimeoutError("CODEX_TIMEOUT")
            if not select.select([self.process.stdout], [], [], min(remaining, 1))[0]: continue
            chunk = os.read(self.process.stdout.fileno(), 65536)
            if not chunk: raise ValueError("CODEX_STREAM_INCOMPLETE")
            self.size += len(chunk)
            self.buffer.extend(chunk)
        try: event = json.loads(line)
        except (ValueError, UnicodeError) as error:
            raise CodexProtocolError("CODEX_PROTOCOL_JSON_INVALID", method="stream") from error
        if not isinstance(event, dict): raise ValueError("CODEX_EVENT_INVALID")
        return event

    def request(self, method, params):
        self.counter += 1
        self.send({"id": self.counter, "method": method, "params": params})
        while True:
            event = self.read()
            if event.get("id") == self.counter:
                if "error" in event: raise CodexProtocolError("CODEX_APP_SERVER_REQUEST_FAILED", method=method, detail=event["error"])
                if not isinstance(event.get("result"), dict):
                    raise CodexProtocolError("CODEX_APP_SERVER_RESPONSE_INVALID", method=method)
                return event["result"]
            if "method" in event: self.pending.append(event)
            if len(self.pending) > 200: raise ValueError("CODEX_EVENT_LIMIT")


def overrides(directory, effort, search, disabled_features):
    values = {
        "model_reasoning_effort": effort, "web_search": "live" if search else "disabled",
        "tools.view_image": False, "project_doc_max_bytes": 0,
        "instructions": "", "developer_instructions": "", "notify": [],
        "model_instructions_file": str(directory / "engine-instructions.txt"),
        "include_apps_instructions": False, "include_environment_context": False,
        "skills.include_instructions": False, "analytics.enabled": False,
        "otel.log_user_prompt": False, "otel.exporter": "none", "otel.trace_exporter": "none",
        "include_collaboration_mode_instructions": False,
        "agents.enabled": False, "history.persistence": "none",
        "log_dir": str(directory / "logs"), "sqlite_home": str(directory / "state"),
        "model_provider": "ariadne-openai",
        "code_mode.direct_only_tool_namespaces": ["ariadne"],
        "model_providers.ariadne-openai": {"name": "OpenAI", "requires_openai_auth": True, "supports_websockets": False},
    }
    values.update({f"features.{feature}": bool(search and feature in ("code_mode", "code_mode_host")) for feature in disabled_features})
    return values


def cli_value(value):
    # The CLI accepts TOML, not JSON inline objects.
    if isinstance(value, dict): return "{" + ",".join(json.dumps(k) + "=" + cli_value(v) for k, v in value.items()) + "}"
    return json.dumps(value, ensure_ascii=True)


def check_policy(result, model, directory, effort, *, persistent=False):
    if (result.get("model") != model or result.get("modelProvider") != "ariadne-openai"
            or result.get("cwd") != str(directory) or result.get("approvalPolicy") != "never"
            or result.get("sandbox", {}).get("type") != "readOnly"
            or result.get("instructionSources") or result.get("thread", {}).get("ephemeral") is not (not persistent)
            or result.get("reasoningEffort") != effort):
        raise ValueError("CODEX_ISOLATION_NOT_CONFIRMED")


class PublicEvents:
    def __init__(self, thread, turn, search, limit, material_tools=()):
        self.thread, self.turn, self.search, self.limit = thread, turn, search, limit
        self.items, self.messages, self.previews, self.commentaries = {}, {}, {}, {}
        self.final, self.usage, self.completed = None, {}, False
        self.searches = set()
        self.material_tools = set(material_tools)
        self.legacy = [{"type": "thread.started", "thread_id": thread}]

    def commentary(self, ident, text):
        text = text[:6000]
        previous = self.commentaries.get(ident, "")
        if not text.strip() or text == previous: return
        if previous and text.startswith(previous): emit("commentary_delta", id=ident, text=text[len(previous):])
        else: emit("commentary", id=ident, text=text)
        self.commentaries[ident] = text

    def accept(self, event):
        method, p = event.get("method"), event.get("params") or {}
        if not isinstance(p, dict): raise ValueError("CODEX_EVENT_INVALID")
        if method in {"item/agentMessage/delta", "item/started", "item/completed", "turn/completed"}:
            if p.get("threadId") != self.thread: raise ValueError("CODEX_THREAD_MISMATCH")
            if method != "turn/completed" and p.get("turnId") != self.turn: raise ValueError("CODEX_TURN_MISMATCH")
        if p.get("threadId") not in (None, self.thread): raise ValueError("CODEX_THREAD_MISMATCH")
        if p.get("turnId") not in (None, self.turn): raise ValueError("CODEX_TURN_MISMATCH")
        if method == "item/agentMessage/delta":
            ident, delta = p.get("itemId"), p.get("delta")
            if not isinstance(ident, str) or not isinstance(delta, str): raise ValueError("CODEX_DELTA_INVALID")
            if self.items.get(ident, {}).get("type") != "agentMessage": raise ValueError("CODEX_DELTA_WITHOUT_ITEM")
            value = self.messages.get(ident, "") + delta
            if len(value) > 160000: raise ValueError("CODEX_OUTPUT_LIMIT")
            self.messages[ident] = value
            if self.items[ident].get("phase") != "commentary" or value.lstrip().startswith("{"):
                self.previews.setdefault(ident, Preview()).append(delta)
            elif value.strip():
                # Public commentary, never reasoning/summaryTextDelta.
                self.commentary(ident, value)
        elif method in {"item/started", "item/completed"}:
            item = p.get("item", {})
            if not isinstance(item, dict): raise ValueError("CODEX_ITEM_INVALID")
            kind, ident = item.get("type"), item.get("id")
            if not isinstance(ident, str) or not ident or len(ident) > 200: raise ValueError("CODEX_ITEM_INVALID")
            if kind == "dynamicToolCall" and item.get("namespace") == "ariadne" and item.get("tool") in self.material_tools:
                emit("activity", id=ident, activity="material", state="completed" if method.endswith("completed") else "started")
                return
            if kind not in {"userMessage", "agentMessage", "reasoning", "webSearch", "contextCompaction"}:
                raise ValueError("CODEX_UNEXPECTED_TOOL_ACTIVITY")
            self.items[ident] = item
            if kind == "reasoning":
                # Expose lifecycle only, never summaries, deltas, or private reasoning.
                emit("activity", id=ident, activity="thinking", state="completed" if method.endswith("completed") else "started")
            if kind == "contextCompaction":
                emit("activity", id=ident, activity="compacting", state="completed" if method.endswith("completed") else "started")
            if kind == "webSearch":
                if not self.search: raise ValueError("CODEX_UNEXPECTED_TOOL_ACTIVITY")
                self.searches.add(ident)
                if len(self.searches) > self.limit: raise ValueError("CODEX_SEARCH_LIMIT")
                action = dict(item.get("action") or {})
                action["type"] = {"openPage": "open_page", "findInPage": "find_in_page"}.get(action.get("type"), action.get("type", "other"))
                self.legacy.append({"type": "item.completed" if method.endswith("completed") else "item.started", "item": {"id": ident, "type": "web_search", "action": action}})
                activity = {"open_page": "reading", "find_in_page": "finding"}.get(action["type"], "search")
                emit("activity", id=ident, activity=activity, state="completed" if method.endswith("completed") else "started")
            if kind == "agentMessage" and method == "item/completed":
                text = item.get("text", "")
                if not isinstance(text, str): raise ValueError("CODEX_MESSAGE_INVALID")
                if item.get("phase") == "final_answer" or text.lstrip().startswith("{"):
                    self.final = text
                    self.previews.setdefault(ident, Preview()).update(text)
                elif item.get("phase") == "commentary" and text.strip(): self.commentary(ident, text)
        elif method == "thread/tokenUsage/updated":
            total = p.get("tokenUsage", {}).get("last", {})
            self.usage = {"input_tokens": total.get("inputTokens", 0), "output_tokens": total.get("outputTokens", 0)}
        elif method == "turn/completed":
            turn = p.get("turn", {})
            if turn.get("id") != self.turn or turn.get("status") != "completed" or turn.get("error"):
                raise CodexProtocolError("CODEX_TURN_FAILED", method="turn/completed", detail=turn.get("error"))
            if not self.final: raise ValueError("CODEX_STREAM_INCOMPLETE")
            self.completed = True
        elif method == "error": raise CodexProtocolError("CODEX_TURN_FAILED", method=method, detail=p.get("error"))

    def result_events(self):
        if not self.completed: raise ValueError("CODEX_STREAM_INCOMPLETE")
        events = self.legacy + [{"type": "item.completed", "item": {"type": "agent_message", "text": self.final}}, {"type": "turn.completed", "usage": self.usage}]
        return b"\n".join(json.dumps(e, ensure_ascii=True).encode() for e in events)


def execute(directory, prompt, images, schema, payload, timeout, runtime):
    # App Server returns an absolute canonical cwd. Use that representation for
    # our own generated directory too; equivalent paths must not fail isolation.
    directory = directory.resolve()
    from src.codex_conversations import CURRENT as CONVERSATION
    conversation = CONVERSATION.get() if payload.get("_conversation_enabled") else None
    search = runtime.Search.enabled(payload)
    effort = payload["reasoning_effort"]
    # A fixed instruction file prevents inherited model instruction-file content.
    base = "You are the assistant in Ariadne. Answer the Human naturally and completely using current supplied evidence and the explicit read tools. No arbitrary shell, file, app, MCP or record access. Keep saved facts, user preferences and model interpretations distinct. Return the required response object as final output; its message is the actual answer, not a status summary."
    (directory / "engine-instructions.txt").write_text(base)
    settings = overrides(directory, effort, search, runtime.DISABLED_FEATURES)
    if conversation:
        # Code-mode-only models route dynamic read tools through their V8 host.
        # Shell, filesystem, MCP, apps and all write-capable tools stay disabled.
        settings.update({"features.code_mode": True, "features.code_mode_host": True})
    args = [runtime.codex_binary(), "app-server", "--stdio"]
    for key, value in settings.items(): args.extend(["-c", f"{key}={cli_value(value)}"])
    process = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               cwd=directory, env=environment(), start_new_session=True)
    channel = Channel(process, timeout)
    try:
        channel.request("initialize", {"clientInfo": {"name": "ariadne", "version": "2"}, "capabilities": {"experimentalApi": True}})
        channel.send({"method": "initialized"})
        if payload.get('_verification_identity'):
            from src.codex_models import identity_for_account
            if identity_for_account(channel.request('account/read', {'refreshToken': False}).get('account')) != payload['_verification_identity']:
                raise ValueError('ACCOUNT_CHANGED')
        config = channel.request("config/read", {"includeLayers": False})["config"]
        if any(config.get("features", {}).get(k) != settings[f"features.{k}"] for k in runtime.DISABLED_FEATURES):
            raise ValueError("CODEX_ISOLATION_NOT_CONFIRMED")
        # Discovery is local metadata only. Disable every inherited server/skill
        # in this thread's in-memory config, before a model turn can start.
        settings.update({f'mcp_servers.{json.dumps(name)}.enabled': False for name in config.get("mcp_servers", {})})
        skills = channel.request("skills/list", {"cwds": [str(directory)], "forceReload": True})
        settings["skills.config"] = [{"path": item["path"], "enabled": False} for group in skills.get("data", []) for item in group.get("skills", [])]
        thread_options = {"model": payload["model"], "modelProvider": "ariadne-openai",
            "cwd": str(directory), "runtimeWorkspaceRoots": [str(directory)], "approvalPolicy": "never", "sandbox": "read-only",
            "baseInstructions": base, "developerInstructions": "", "config": settings}
        saved = conversation.saved_thread(directory) if conversation else None
        if saved:
            started = channel.request("thread/resume", {**thread_options, "threadId": saved, "excludeTurns": True})
        else:
            started = channel.request("thread/start", {**thread_options, "ephemeral": not bool(conversation), "allowProviderModelFallback": False,
                "dynamicTools": conversation.tools if conversation else [], "environments": [], "selectedCapabilityRoots": []})
        check_policy(started, payload["model"], directory, effort, persistent=bool(conversation))
        servers = channel.request("mcpServerStatus/list", {"limit": 100})
        if servers.get("data") or servers.get("nextCursor"):
            raise ValueError("CODEX_MCP_ISOLATION_NOT_CONFIRMED")
        thread = started["thread"]["id"]
        active_turn = None
        if conversation:
            conversation.save_thread(directory, thread)
            def material_call(params):
                if (params.get("threadId") != thread or params.get("namespace") != "ariadne"
                        or active_turn is None or params.get("turnId") != active_turn):
                    raise CodexProtocolError("CODEX_THREAD_MISMATCH", method="item/tool/call")
                arguments = params.get("arguments")
                if isinstance(arguments, str): arguments = json.loads(arguments)
                return conversation.call(params.get("tool"), arguments)
            channel.on_tool = material_call
        inputs = [{"type": "text", "text": prompt}] + [{"type": "localImage", "path": str(path)} for path in images]
        # Resume may replay lifecycle notifications from older turns. Only
        # notifications received after this turn/start belong to this execution.
        channel.pending.clear()
        params = {"threadId": thread, "input": inputs, "model": payload["model"], "effort": effort,
                  "approvalPolicy": "never", "sandboxPolicy": {"type": "readOnly"}}
        if schema: params["outputSchema"] = json.loads(schema.read_text())
        emit("model_started", model=payload["model"], reasoning_effort=effort)
        turn = channel.request("turn/start", params)["turn"]["id"]
        active_turn = turn
        events = PublicEvents(thread, turn, search, runtime.Search.MAX_CALLS, [tool["name"] for tool in conversation.tools[0]["tools"]] if conversation else ())
        for event in channel.pending: events.accept(event)
        from src.conversation_control import CURRENT
        session = CURRENT.get()
        commands = {}
        if session and not session.bound and not events.completed:
            session.bound = session.active = True
            emit("control_ready")
            def pump():
                # Serialize acknowledgements so an unaccepted command can never
                # enter another command's Human grounding or cumulative prompt.
                if commands: return
                command = session.next_command()
                if command is None: return
                channel.counter += 1
                commands[channel.counter] = command
                method = "turn/steer" if command.action == "steer" else "turn/interrupt"
                params = {"threadId": thread}
                if command.action == "steer":
                    human = session.human + "".join("\n\n" + item["text"] for item in session.accepted) + "\n\n" + command.text
                    params.update(expectedTurnId=turn, input=[{"type": "text", "text":
                        "Additional Human input for this SAME turn. This updates the current human_message; existing source, scope, output and manual Save rules still apply. "
                        "Use the following exact combined human_message wherever the contract requires the current Human's verbatim instruction (including RESUME_INTENT.instruction). "
                        "It is unsaved Human self-report, never confirmed or externally verified data.\n"
                        + json.dumps({"human_message": human, "latest_addition": command.text}, ensure_ascii=False)}])
                else: params["turnId"] = turn
                channel.send({"id": channel.counter, "method": method, "params": params})
            channel.on_idle = pump
        while not events.completed:
            event = channel.read()
            command = commands.pop(event.get("id"), None)
            if command:
                result = event.get("result", {})
                if "error" in event or (command.action == "steer" and result.get("turnId") != turn):
                    command.finish({"error": "TURN_NOT_ACTIVE"})
                else: session.accept(command)
            else: events.accept(event)
        if session: session.close()
        emit("checking")
        output_schema = payload["tools"][0]["function"]["parameters"] if schema else None
        name = payload["tools"][0]["function"]["name"] if schema else None
        result = runtime.parse_events(events.result_events(), name, output_schema, allow_search=search, model=payload["model"])
        if conversation: conversation.save_thread(directory, thread, commit_context=True)
        result["execution_receipt"] = {"model": started["model"], "reasoning_effort": effort, "session_resumed": bool(saved)}
        return 200, result
    except TimeoutError:
        raise runtime.CodexTimeoutError(timeout, len(images)) from None
    finally:
        from src.conversation_control import CURRENT
        session = CURRENT.get()
        if session: session.close()
        if process.poll() is None:
            try: os.killpg(process.pid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError):
                # macOS may retire the child's group between poll and killpg.
                # Fall back only to this Popen-owned child, never another group.
                if process.poll() is None: process.terminate()
            try: process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                try: os.killpg(process.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    if process.poll() is None: process.kill()
                process.wait()
        process.stdin.close(); process.stdout.close()
