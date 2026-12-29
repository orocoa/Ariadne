"""The new library uses native file grants, without acquiring desktop input."""
import importlib.util
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
if sys.platform != "darwin" or not shutil.which("swiftc"):
    print("SKIP library native drop: macOS Swift required")
    raise SystemExit(0)
spec = importlib.util.spec_from_file_location("qa", ROOT / "scripts/browser_qa_server.py")
qa = importlib.util.module_from_spec(spec); spec.loader.exec_module(qa)
work = ROOT / "work"
work.mkdir(parents=True, exist_ok=True)
out = Path(tempfile.mkdtemp(prefix="library-native-", dir=work))
source = (ROOT / "scripts/desktop_macos.swift").read_text().split("final class AriadneApp:")[0]
(out / "native-test.swift").write_text(source + (ROOT / "tests/helpers/file-library-native.swift").read_text())
subprocess.run(["swiftc", str(out / "native-test.swift"), "-o", str(out / "native-test")], check=True)
server = qa.BrowserQAServer(("127.0.0.1", 0), qa.Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    result = subprocess.run([str(out / "native-test"), f"http://127.0.0.1:{server.server_port}", str(out), str(ROOT / "public/icons/favicon-32.png")], capture_output=True, timeout=35)
    (out / "run.log").write_bytes(result.stdout + result.stderr)
    print(str(out)); print((result.stdout + result.stderr).decode(errors="replace")); raise SystemExit(result.returncode)
finally:
    server.shutdown(); server.server_close()
