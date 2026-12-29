"""One-click local launcher. No model calls, storage migration or port fallback."""
from __future__ import annotations

import argparse
import fcntl
import json
import os
from pathlib import Path
import shlex
import socket
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener

ORIGIN = "http://127.0.0.1:8000/"
# Keep ownership handles until launcher exit; the service deliberately outlives it.
STARTED_PROCESSES = {}


class LaunchError(RuntimeError):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise URLError("Local readiness must not follow redirects")


def listener_pids(port=8000):
    result = subprocess.run(
        ["/usr/sbin/lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
        capture_output=True, text=True, timeout=5,
    )
    if result.returncode not in (0, 1):
        raise LaunchError("无法检查本机端口，请稍后重试。")
    return {int(value) for value in result.stdout.split() if value.isdigit()}


def belongs_to_project(pid, project):
    cwd = subprocess.run(
        ["/usr/sbin/lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"],
        capture_output=True, text=True, timeout=5,
    )
    directories = [line[1:] for line in cwd.stdout.splitlines() if line.startswith("n")]
    if len(directories) != 1 or Path(directories[0]).resolve() != project:
        return False
    command = subprocess.run(
        ["/bin/ps", "-p", str(pid), "-o", "command="],
        capture_output=True, text=True, timeout=5,
    )
    try:
        args = shlex.split(command.stdout.strip())
    except ValueError:
        return False
    if not args or not Path(args[0]).name.lower().startswith("python"):
        return False
    args = args[1:]
    while args and args[0] in ("-u", "-B"):
        args.pop(0)
    return len(args) == 1 and (project / args[0]).resolve() == project / "app.py"


def is_ready(project, origin=ORIGIN):
    try:
        # Ignore proxy environment: readiness must never leave this computer.
        with build_opener(ProxyHandler({}), NoRedirect()).open(origin, timeout=1) as response:
            return response.status == 200 and response.read(2_000_000) == (
                project / "public" / "index.html"
            ).read_bytes()
    except (OSError, ValueError):
        return False


def ensure_server(project, python, environment, port=8000, timeout=20):
    origin = f"http://127.0.0.1:{port}/"
    pids = listener_pids(port)
    if pids:
        if len(pids) != 1 or not belongs_to_project(next(iter(pids)), project):
            raise LaunchError(f"端口 {port} 被其他服务占用。请先自行关闭该服务；Ariadne 不会结束其他进程或更换资料地址。")
        if not is_ready(project, origin):
            raise LaunchError("本项目服务正在运行，但页面暂不可用。请稍后重试；已有服务未被中断。")
        return "reused", next(iter(pids))

    # lsof may not expose a different user's process; bind checks that case too.
    try:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(("127.0.0.1", port))
    except OSError as exc:
        raise LaunchError(f"端口 {port} 不可用，未启动或关闭任何其他服务。") from exc

    log_path = project / ".cache" / "macos-app" / "server.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with os.fdopen(os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "ab") as log:
        child = subprocess.Popen(
            [python, "-B", "-u", str(project / "app.py")], cwd=project,
            env=environment, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
            start_new_session=True,
        )
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise LaunchError(f"本地服务启动失败。诊断日志：{log_path}")
        if is_ready(project, origin) and listener_pids(port) == {child.pid}:
            STARTED_PROCESSES[child.pid] = child
            return "started", child.pid
        time.sleep(0.2)
    # Only stop our own not-yet-ready child, never a pre-existing service.
    child.terminate()
    try:
        child.wait(timeout=3)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait(timeout=3)
    raise LaunchError(f"本地服务启动超时。诊断日志：{log_path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--no-open", action="store_true", help="检查/启动服务，但不打开浏览器")
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8"))
    project = Path(config["project"]).resolve()
    if not (project / "app.py").is_file() or not (project / "public" / "index.html").is_file():
        raise LaunchError("找不到原项目目录。请恢复项目位置，或在新位置重新生成 Ariadne.app。")
    python = config["python"]
    if not Path(python).is_file() or not os.access(python, os.X_OK):
        raise LaunchError("Python 运行环境已移动或不可用，请重新生成 Ariadne.app。")
    environment = dict(os.environ, PATH=config["path"], PYTHONDONTWRITEBYTECODE="1")
    runtime = project / ".cache" / "macos-app"
    runtime.mkdir(parents=True, exist_ok=True)
    with (runtime / "launch.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            # The first double-click is already starting/opening the same app.
            return
        status, pid = ensure_server(project, python, environment)
        if not args.no_open:
            result = subprocess.run(["/usr/bin/open", ORIGIN], capture_output=True, timeout=10)
            if result.returncode:
                raise LaunchError(f"服务已就绪，但浏览器未打开。请手动访问 {ORIGIN}")
        print(f"Ariadne {status}; pid={pid}; {ORIGIN}")


if __name__ == "__main__":
    try:
        main()
    except (LaunchError, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print(f"Ariadne：{error}", file=sys.stderr)
        sys.exit(1)
