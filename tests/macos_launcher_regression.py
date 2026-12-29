"""Launcher tests use isolated synthetic servers; never stop the user's :8000."""
from pathlib import Path
import importlib.util
import os
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("launcher", ROOT / "scripts" / "launch_macos.py")
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


@unittest.skipUnless(sys.platform == "darwin", "macOS launcher requires macOS process tools")
class LauncherTests(unittest.TestCase):
    def setUp(self):
        output = ROOT / ".cache" / "macos-app" / "tests"
        output.mkdir(parents=True, exist_ok=True)
        self.project = Path(tempfile.mkdtemp(prefix="fixture-", dir=output)).resolve()
        (self.project / "public").mkdir()
        (self.project / "public" / "index.html").write_text("<title>Ariadne test</title>")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]

    def fixture(self):
        # Keep process cwd at the project root, like production.
        (self.project / "app.py").write_text(
            "import sys\n"
            f"sys.path.insert(0, {str(ROOT)!r})\n"
            "from http.server import SimpleHTTPRequestHandler\n"
            "from src.loopback_server import LoopbackHTTPServer\n"
            "from functools import partial\n"
            f"LoopbackHTTPServer(('127.0.0.1', {self.port}), partial(SimpleHTTPRequestHandler, directory='public')).serve_forever()\n"
        )

    def test_cold_start_reuse_and_identity(self):
        self.fixture()
        status, pid = launcher.ensure_server(self.project, sys.executable, os.environ.copy(), self.port)
        try:
            self.assertEqual(status, "started")
            self.assertTrue(launcher.belongs_to_project(pid, self.project))
            self.assertFalse(launcher.belongs_to_project(pid, ROOT))
            self.assertEqual(launcher.ensure_server(self.project, sys.executable, os.environ.copy(), self.port), ("reused", pid))
            self.assertEqual(launcher.listener_pids(self.port), {pid})
            self.assertTrue(launcher.is_ready(self.project, f"http://127.0.0.1:{self.port}/"))
        finally:
            os.kill(pid, 15)
            launcher.STARTED_PROCESSES.pop(pid).wait(timeout=3)

    def test_foreign_listener_not_stopped_or_replaced(self):
        with patch.object(launcher, "listener_pids", return_value={123}), patch.object(launcher, "belongs_to_project", return_value=False), patch.object(launcher.subprocess, "Popen") as spawn:
            with self.assertRaisesRegex(launcher.LaunchError, "其他服务"):
                launcher.ensure_server(self.project, sys.executable, {}, self.port)
            spawn.assert_not_called()

    def test_actual_backend_cold_start_with_isolated_database(self):
        (self.project / "public" / "index.html").write_bytes((ROOT / "public" / "index.html").read_bytes())
        (self.project / "app.py").write_text(
            "import sys\nfrom pathlib import Path\n"
            f"sys.path.insert(0, {str(ROOT)!r})\nimport app as backend\n"
            f"backend.DATABASE_PATH = Path({str(self.project / 'test.db')!r})\n"
            f"backend.DATA_PATH = Path({str(self.project / 'no-private-seed.json')!r})\n"
            "backend.initialize_database()\n"
            f"backend.ThreadingHTTPServer(('127.0.0.1', {self.port}), backend.JobRadarHandler).serve_forever()\n"
        )
        status, pid = launcher.ensure_server(self.project, sys.executable, os.environ.copy(), self.port)
        try:
            self.assertEqual(status, "started")
            self.assertTrue((self.project / "test.db").is_file())
            self.assertTrue(launcher.is_ready(self.project, f"http://127.0.0.1:{self.port}/"))
        finally:
            os.kill(pid, 15)
            launcher.STARTED_PROCESSES.pop(pid).wait(timeout=3)

    def test_existing_unready_server_preserved(self):
        with patch.object(launcher, "listener_pids", return_value={123}), patch.object(launcher, "belongs_to_project", return_value=True), patch.object(launcher, "is_ready", return_value=False), patch.object(launcher.subprocess, "Popen") as spawn:
            with self.assertRaisesRegex(launcher.LaunchError, "未被中断"):
                launcher.ensure_server(self.project, sys.executable, {}, self.port)
            spawn.assert_not_called()

    def test_invisible_port_occupant_preserved(self):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", self.port))
            with patch.object(launcher, "listener_pids", return_value=set()), patch.object(launcher.subprocess, "Popen") as spawn:
                with self.assertRaisesRegex(launcher.LaunchError, "不可用"):
                    launcher.ensure_server(self.project, sys.executable, {}, self.port)
                spawn.assert_not_called()

    def test_child_failure_reported(self):
        (self.project / "app.py").write_text("raise RuntimeError('synthetic failure')\n")
        with self.assertRaisesRegex(launcher.LaunchError, "启动失败"):
            launcher.ensure_server(self.project, sys.executable, os.environ.copy(), self.port)

    def test_timeout_stops_only_owned_child(self):
        child = Mock(pid=456)
        with patch.object(launcher, "listener_pids", return_value=set()), patch.object(launcher.subprocess, "Popen", return_value=child):
            with self.assertRaisesRegex(launcher.LaunchError, "超时"):
                launcher.ensure_server(self.project, sys.executable, {}, self.port, timeout=0)
            child.terminate.assert_called_once()
            child.wait.assert_called_once_with(timeout=3)

    def test_readiness_rejects_different_content(self):
        response = Mock(status=200)
        response.read.return_value = b"not Ariadne"
        context = Mock()
        context.__enter__ = Mock(return_value=response)
        context.__exit__ = Mock(return_value=False)
        with patch.object(launcher, "build_opener") as opener:
            opener.return_value.open.return_value = context
            self.assertFalse(launcher.is_ready(self.project))

    def test_production_origin_fixed(self):
        self.assertEqual(launcher.ORIGIN, "http://127.0.0.1:8000/")

    def test_redirects_rejected(self):
        with self.assertRaises(launcher.URLError):
            launcher.NoRedirect().redirect_request(None, None, 302, "", {}, "https://example.com/")


if __name__ == "__main__":
    unittest.main(verbosity=2)
