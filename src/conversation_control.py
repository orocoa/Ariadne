"""Ephemeral, request-owned control of one Codex turn.

Only an unguessable client capability can address a live request. Codex thread
IDs never cross this boundary; commands cannot change model, tools or scope.
The owner thread alone reads/writes App Server and publishes stream events.
"""
from contextvars import ContextVar
from dataclasses import is_dataclass, replace
from functools import wraps
from threading import Event, Lock
import re

from src.conversation_events import emit

CURRENT = ContextVar("ariadne_conversation_control", default=None)
_sessions, _lock = {}, Lock()
MAX_HUMAN = 64000
MAX_STEERS = 32


class Command:
    def __init__(self, ident, action, text):
        self.ident, self.action, self.text = ident, action, text
        self.done, self.result = Event(), None

    def finish(self, result):
        self.result = result
        self.done.set()


class Session:
    def __init__(self, key, human):
        self.key, self.human = key, human
        self.lock, self.pending, self.commands = Lock(), [], {}
        self.accepted, self.active, self.bound = [], False, False
        self.stopping = False

    def submit(self, ident, action, text):
        with self.lock:
            previous = self.commands.get(ident)
            if previous:
                if (previous.action, previous.text) != (action, text):
                    return {"error": "CONTROL_COMMAND_CONFLICT"}
                return previous
            if not self.active: return {"error": "TURN_NOT_ACTIVE"}
            if self.stopping:
                return {"error": "CONTROL_LIMIT" if action == "stop" else "TURN_NOT_ACTIVE"}
            # Interrupt has no Human text. Reserve it even when the prompt
            # or steering budget is full, and keep retries idempotent above.
            if action == "stop":
                self.stopping = True
            else:
                if len(self.commands) >= MAX_STEERS: return {"error": "CONTROL_LIMIT"}
                total = len(self.human) + sum(len(c.text) + 2 for c in self.commands.values())
                if total + len(text) + 2 > MAX_HUMAN: return {"error": "HUMAN_MESSAGE_TOO_LONG"}
            command = Command(ident, action, text)
            self.commands[ident] = command
            self.pending.append(command)
            return command

    def next_command(self):
        with self.lock:
            return self.pending.pop(0) if self.pending else None

    def accept(self, command):
        if command.action == "steer":
            self.accepted.append({"id": command.ident, "text": command.text})
            emit("steer_accepted", id=command.ident, text=command.text)
        command.finish({"ok": True, "id": command.ident, "action": command.action})

    def close(self):
        with self.lock:
            self.active = False
            for command in self.commands.values():
                if not command.done.is_set(): command.finish({"error": "TURN_NOT_ACTIVE"})


def control(payload):
    if not isinstance(payload, dict) or set(payload) != {"token", "id", "action", "text"}:
        return {"error": "CONTROL_REQUEST_INVALID"}
    token, ident, action, text = (payload[k] for k in ("token", "id", "action", "text"))
    if (not isinstance(token, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{32,100}", token)
            or not isinstance(ident, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{8,100}", ident)
            or not isinstance(action, str) or action not in {"steer", "stop"} or not isinstance(text, str)
            or len(text) > MAX_HUMAN or (action == "steer" and not text.strip()) or (action == "stop" and text)):
        return {"error": "CONTROL_REQUEST_INVALID"}
    with _lock: session = _sessions.get(token)
    if session is None: return {"error": "TURN_NOT_ACTIVE"}
    command = session.submit(ident, action, text)
    if isinstance(command, dict): return command
    if not command.done.wait(15): return {"error": "CONTROL_PENDING", "id": ident}
    return command.result


def effective_human(human):
    session = CURRENT.get()
    return human + "".join("\n\n" + item["text"] for item in session.accepted) if session else human


def effective_request(request):
    human = request.get("human_message") if isinstance(request, dict) else request.human_message
    human = effective_human(human)
    if isinstance(request, dict): return {**request, "human_message": human}
    if is_dataclass(request): return replace(request, human_message=human)
    raise TypeError("CONTROL_REQUEST_INVALID")


def controllable(function):
    @wraps(function)
    def run(payload, *args, **kwargs):
        if not isinstance(payload, dict) or "conversation_control" not in payload:
            return function(payload, *args, **kwargs)
        setting = payload["conversation_control"]
        if (not isinstance(setting, dict) or set(setting) != {"token"}
                or not isinstance(setting["token"], str) or not re.fullmatch(r"[a-zA-Z0-9_-]{32,100}", setting["token"])
                or payload.get("runtime_snapshot", {}).get("provider") != "codex"
                or payload.get("phase", "DISCUSS") != "DISCUSS"):
            raise ValueError("CONTROL_REQUEST_INVALID")
        payload = {k: v for k, v in payload.items() if k != "conversation_control"}
        session = Session(setting["token"], payload.get("human_message", ""))
        with _lock:
            if session.key in _sessions: raise ValueError("CONTROL_ALREADY_ACTIVE")
            _sessions[session.key] = session
        context_token = CURRENT.set(session)
        try:
            result = function(payload, *args, **kwargs)
            if session.accepted: result = {**result, "steering": list(session.accepted)}
            return result
        finally:
            session.close()
            CURRENT.reset(context_token)
            with _lock: _sessions.pop(session.key, None)
    return run
