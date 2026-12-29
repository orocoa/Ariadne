"""Build a machine-local macOS launcher, not a redistributable runtime bundle."""
from __future__ import annotations

import json
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile

PROJECT = Path(__file__).resolve().parents[1]


def build():
    if sys.platform != "darwin":
        raise SystemExit("此启动器仅适用于 macOS。")
    # Check imports only: no database initialization or model execution.
    subprocess.run([sys.executable, "-B", "-c", "import app"], cwd=PROJECT, check=True)
    output = PROJECT / ".cache" / "macos-app"
    output.mkdir(parents=True, exist_ok=True)
    # Never overwrite an earlier generated app. Each build is retained.
    directory = Path(tempfile.mkdtemp(prefix="build-", dir=output))
    app = directory / "Ariadne.app"
    config_path = directory / "launcher.json"
    paths = [str(Path(sys.executable).parent)]
    for tool in ("codex", "pdftoppm", "swift"):
        executable = shutil.which(tool)
        if executable:
            paths.append(str(Path(executable).parent))
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])
    config_path.write_text(json.dumps({
        "project": str(PROJECT), "python": sys.executable,
        "path": ":".join(dict.fromkeys(paths)),
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    command = shlex.join([sys.executable, "-B", str(PROJECT / "scripts" / "launch_macos.py"),
                          "--config", str(config_path)])
    # JSON string escaping is compatible with these AppleScript string literals.
    script = '\n'.join([
        "on run", "try", f"do shell script {json.dumps(command, ensure_ascii=False)}",
        "on error messageText",
        'display dialog messageText with title "Ariadne 无法启动" buttons {"好"} default button "好" with icon caution',
        "end try", "end run",
    ])
    subprocess.run(["/usr/bin/osacompile", "-o", str(app), "-e", script], check=True)
    print(app)
    return app


if __name__ == "__main__":
    build()
