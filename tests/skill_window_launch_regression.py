"""Launching reuses one app; isolated states cannot activate the user's window."""
from contextlib import redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("skill_window", ROOT / "skills/ariadne/scripts/skill_window.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class WindowLaunchTests(unittest.TestCase):
    def test_reuse_and_isolation(self):
        output = ROOT / ".cache/native-launch-regression"
        output.mkdir(parents=True, exist_ok=True)
        root = Path(tempfile.mkdtemp(dir=output))
        runtime = root / "runtime"
        (runtime / "scripts").mkdir(parents=True)
        (runtime / "scripts/desktop_macos.swift").write_text("synthetic compile input")
        icons = runtime / "assets/desktop-icon/compiled"
        icons.mkdir(parents=True)
        for name in ("Ariadne.icns", "Assets.car"):
            (icons / name).write_bytes(b"synthetic icon")
        commands = []

        def run(command, **kwargs):
            if command[0] == "/synthetic/swiftc":
                Path(command[command.index("-o") + 1]).write_bytes(b"synthetic binary")
            return type("Result", (), {"returncode": 0})()

        def launch(state, port):
            with redirect_stdout(io.StringIO()) as stdout:
                self.assertEqual(module.open_window(runtime, port, state), 0)
            event = json.loads(stdout.getvalue())
            info = plistlib.loads((Path(event["application"]) / "Contents/Info.plist").read_bytes())
            self.assertEqual(info["CFBundleIdentifier"], event["bundle_identifier"])
            return event

        with patch.object(module.sys, "platform", "darwin"), patch.object(module.platform, "mac_ver", return_value=("14.0", (), "")), \
             patch.object(module.shutil, "which", return_value="/synthetic/swiftc"), patch.object(module.subprocess, "run", side_effect=run), \
             patch.object(module.subprocess, "call", side_effect=lambda cmd: commands.append(cmd) or 0), patch.object(module.Path, "home", return_value=root):
            default = root / "Library/Application Support/Ariadne Skill"
            first = launch(default, 8766)
            second = launch(default, 8766)
            isolated = launch(root / "isolated", 8766)
            other_port = launch(default, 18766)
        self.assertEqual(first["application"], second["application"])
        self.assertEqual(first["bundle_identifier"], "com.kai-nex.ariadne.skill")
        self.assertEqual(len({first["bundle_identifier"], isolated["bundle_identifier"], other_port["bundle_identifier"]}), 3)
        for command in commands:
            self.assertEqual(command[:2], ["/usr/bin/open", "-W"])
            self.assertNotIn("-n", command, "ordinary launch must not force another app instance")


if __name__ == "__main__":
    unittest.main()
