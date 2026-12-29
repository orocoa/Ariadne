// Hidden WKWebView: adding from the personal cards uses the existing import grant.
extension FileDropWebView { func fixtureTarget() -> Target? { targets.values.first } }
final class LibraryDropHarness: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
    var view: FileDropWebView!
    var window: NSWindow!
    var phase = 0, polls = 0, panels = 0
    let args = CommandLine.arguments
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.prohibited)
        let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()
        config.userContentController.addUserScript(WKUserScript(source: "window.requestAnimationFrame=f=>setTimeout(f,0);window.cancelAnimationFrame=clearTimeout;", injectionTime: .atDocumentStart, forMainFrameOnly: false))
        view = FileDropWebView(frame: NSRect(x: 0, y: 0, width: 1080, height: 720), configuration: config)
        view.configureDrops(origin: URL(string: args[1])!, directory: URL(fileURLWithPath: args[2]).appendingPathComponent("received"))
        view.uiDelegate = self
        view.navigationDelegate = self
        window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: false); window.contentView = view
        view.load(URLRequest(url: URL(string: args[1])!.appendingPathComponent("personal-import.html")))
        poll()
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard let files = view.takeDroppedSelection(for: frame) else { fail("unexpected_panel"); return }
        panels += 1; completionHandler(files)
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { view.clearDropTargets() }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { view.clearDropTargets() }
    func poll() {
        polls += 1; if polls > 200 { fail("library_drop_timeout_phase_\(phase)"); return }
        if phase == 1, let target = view.fixtureTarget() {
            phase = 2
            let board = NSPasteboard(name: NSPasteboard.Name(UUID().uuidString))
            board.writeObjects([URL(fileURLWithPath: args[3]) as NSURL]); view.receiveDrop(board, target: target)
        }
        if phase == 3 && view.fixtureTarget() == nil {
            guard panels == 1 && !window.isVisible else { fail("window_or_grant_invalid"); return }
            print("PASS card import file grant, 1080px target geometry and target removal after returning to cards; no visible window or desktop input")
            exit(0)
        }
        view.evaluateJavaScript("JSON.stringify({ready:!!document.querySelector('#personal-file-input'),selected:document.querySelectorAll('#personal-source-preview-list li').length})") { value, _ in
            if let text = value as? String, let data = text.data(using: .utf8), let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if self.phase == 0 && state["ready"] as? Bool == true {
                    self.phase = 1
                } else if self.phase == 2 && state["selected"] as? Int == 1 {
                    self.phase = 3; self.view.load(URLRequest(url: URL(string: self.args[1])!.appendingPathComponent("personal-information.html")))
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.poll() }
        }
    }
    func fail(_ message: String) { fputs("FAIL \(message)\n", stderr); exit(1) }
}
let app = NSApplication.shared
let harness = LibraryDropHarness(); app.delegate = harness; app.run()
