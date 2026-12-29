"""Real hidden WKWebView; promise delivery uses a fixture, never desktop input."""
import importlib.util
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]

def main():
    if sys.platform != "darwin" or not shutil.which("swiftc"):
        print("SKIP native file drop: macOS Swift required")
        return 0
    spec = importlib.util.spec_from_file_location("qa", ROOT / "scripts/browser_qa_server.py")
    qa = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(qa)

    class Handler(qa.Handler):
        def do_GET(self):
            if self.path == "/__qa/native-drop.html":
                body = b'<!doctype html><iframe src="/jd-import.html?embed=1" style="position:absolute;inset:0;width:100%;height:100%;border:0"></iframe>'
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(body)
            else:
                super().do_GET()

    work = ROOT / "work"
    work.mkdir(exist_ok=True)
    out = Path(tempfile.mkdtemp(prefix="native-file-drop-", dir=work))
    print(f"Native evidence: {out}", flush=True)
    source = (ROOT / "scripts/desktop_macos.swift").read_text().split("final class AriadneApp:")[0]
    (out / "native-test.swift").write_text(source + (ROOT / "tests/helpers/native-file-drop.swift").read_text())
    subprocess.run(["swiftc", str(out / "native-test.swift"), "-o", str(out / "native-test")], check=True)
    server = qa.BrowserQAServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        result = subprocess.run([str(out / "native-test"), f"http://127.0.0.1:{server.server_port}", str(out), str(ROOT / "public/icons")], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=40)
        (out / "run.log").write_bytes(result.stdout)
        print(result.stdout.decode(errors="replace"))
        return result.returncode
    finally:
        server.shutdown()
        server.server_close()

if __name__ == "__main__":
    raise SystemExit(main())
