// Isolated WKWebView integration test. No visible window, desktop input or global pasteboard.
extension FileDropWebView { func fixtureTarget() -> Target? { targets.values.first } }

final class FixturePromise: PromisedDropFile {
    var fileNames: [String] = []
    var called = false
    let source: URL, partial: Bool
    init(_ source: URL, partial: Bool = false) { self.source = source; self.partial = partial }
    func receivePromisedFiles(atDestination destination: URL, options: [AnyHashable: Any], operationQueue: OperationQueue, reader: @escaping (URL, Error?) -> Void) {
        precondition(Thread.isMainThread, "promises must start in the drop callback")
        called = true; fileNames = partial ? ["partial.png", "failed.png"] : ["promised-1.png", "promised-2.png"]
        // Deliver in reverse order, including an error whose URL must be ignored.
        for (index, name) in fileNames.enumerated().reversed() {
            operationQueue.addOperation {
                if self.partial && index == 1 { reader(self.source, CocoaError(.fileReadNoPermission)); return }
                do {
                    let url = destination.appendingPathComponent(name)
                    let source = !self.partial && index == 1 ? self.source.deletingLastPathComponent().appendingPathComponent("apple-touch-icon.png") : self.source
                    try FileManager.default.copyItem(at: source, to: url); reader(url, nil)
                } catch { reader(destination, error) }
            }
        }
    }
}

final class Harness: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var view: FileDropWebView!
    var window: NSWindow!
    var phase = 0, polls = 0, panels = 0
    var selectionCounts: [Int] = []
    var lastState = ""
    let args = CommandLine.arguments
    var base: URL { URL(string: args[1])! }
    var output: URL { URL(fileURLWithPath: args[2], isDirectory: true) }
    var icons: URL { URL(fileURLWithPath: args[3], isDirectory: true) }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.prohibited)
        let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()
        // Hidden pages throttle animation frames; geometry is still measured by the real page.
        config.userContentController.addUserScript(WKUserScript(source: "window.requestAnimationFrame=f=>setTimeout(f,0);window.cancelAnimationFrame=clearTimeout;", injectionTime: .atDocumentStart, forMainFrameOnly: false))
        view = FileDropWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 800), configuration: config)
        view.configureDrops(origin: base, directory: output.appendingPathComponent("received"))
        view.navigationDelegate = self; view.uiDelegate = self
        view.dropEvent = { print($0); fflush(stdout) }
        window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = view
        view.load(URLRequest(url: base.appendingPathComponent("__qa/native-drop.html")))
        poll()
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard let files = view.takeDroppedSelection(for: frame) else { fail("unexpected_file_panel"); completionHandler(nil); return }
        panels += 1; selectionCounts.append(files.count); completionHandler(files)
    }
    func board() -> NSPasteboard { NSPasteboard(name: NSPasteboard.Name(UUID().uuidString)) }
    func promise(_ target: FileDropWebView.Target, partial: Bool) {
        let fixture = FixturePromise(icons.appendingPathComponent("favicon-48.png"), partial: partial)
        view.receiveDrop(target: target, receivers: [fixture], urls: [])
        guard fixture.called else { fail("promise_started_after_drop_returned"); return }
    }
    func poll() {
        polls += 1
        if polls > 250 { fail("phase_\(phase)_timeout \(lastState)"); return }
        if phase == 0, let target = view.fixtureTarget() {
            phase = 1
            let pasteboard = board(); pasteboard.writeObjects([icons.appendingPathComponent("favicon-32.png") as NSURL])
            view.receiveDrop(pasteboard, target: target)
        }
        view.evaluateJavaScript("JSON.stringify((()=>{const d=document.querySelector('iframe')?.contentDocument;if(!d)return {};return {count:d.querySelectorAll('#job-source-preview-list li').length,message:d.querySelector('#job-page-message')?.textContent,names:[...d.querySelectorAll('#job-source-preview-list li > span')].map(e=>e.textContent)}})())") { value, _ in
            if let text = value as? String, let data = text.data(using: .utf8), let state = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let target = self.view.fixtureTarget() {
                self.lastState = text
                let count = state["count"] as? Int ?? 0, message = state["message"] as? String ?? ""
                if self.phase == 1 && count == 1 {
                    self.phase = 2
                    let pasteboard = self.board(); pasteboard.setData(try! Data(contentsOf: self.icons.appendingPathComponent("favicon-16.png")), forType: .png)
                    self.view.receiveDrop(pasteboard, target: target)
                } else if self.phase == 2 && count == 2 {
                    self.phase = 3; self.promise(target, partial: false)
                } else if self.phase == 3 && count == 4 {
                    let names = state["names"] as? [String] ?? []
                    guard names[2].contains("promised-1.png") && names[3].contains("promised-2.png") else { self.fail("promise_order"); return }
                    self.phase = 4; self.promise(target, partial: true)
                } else if self.phase == 4 && count == 4 && message.contains("部分拖入") {
                    self.phase = 5
                    let pasteboard = self.board(); pasteboard.writeObjects([self.output.appendingPathComponent("missing.png") as NSURL])
                    self.view.receiveDrop(pasteboard, target: target)
                } else if self.phase == 5 && message.contains("未能接收") {
                    guard count == 4 && self.selectionCounts == [1, 1, 2, 1] && !self.window.isVisible else { self.fail("failed_drop_discarded_selection"); return }
                    var result = state; result["panels"] = self.panels; result["window_visible"] = self.window.isVisible
                    result["promise_fixture"] = true
                    try! JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys]).write(to: self.output.appendingPathComponent("result.json"))
                    print("PASS native file grants, URL/PNG bytes, synchronous promise fixture, ordering, partial/all failure and selection preservation")
                    exit(0)
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.poll() }
        }
    }
    func fail(_ message: String) { fputs("FAIL \(message)\n", stderr); exit(1) }
}
let app = NSApplication.shared
let harness = Harness(); app.delegate = harness; app.run()
