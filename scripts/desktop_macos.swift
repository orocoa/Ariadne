// Native window for the existing local UI. No model calls or privileged JS bridge.
import AppKit
import WebKit

private final class FileDropMessages: NSObject, WKScriptMessageHandler {
    weak var view: FileDropWebView?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        view?.updateDropTarget(message)
    }
}

protocol PromisedDropFile {
    var fileNames: [String] { get }
    func receivePromisedFiles(atDestination destination: URL, options: [AnyHashable: Any], operationQueue: OperationQueue, reader: @escaping (URL, Error?) -> Void)
}
extension NSFilePromiseReceiver: PromisedDropFile {}

// Only explicit drops over registered import inputs enter this path. Returning
// staged URLs through WKUIDelegate gives WebKit the normal file-picker grants.
final class FileDropWebView: WKWebView {
    struct Target { let token: String; let frameURL: URL; let rect: NSRect; let maximum: Int }
    var dropOrigin: URL!
    var dropDirectory: URL!
    var dropEvent: ((String) -> Void)?
    private var targets: [String: Target] = [:]
    private let fileQueue: OperationQueue = { let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1; return queue }()
    private var pending: (request: String, frameURL: URL, urls: [URL])?
    private var receiving: String?

    func configureDrops(origin: URL, directory: URL) {
        dropOrigin = origin; dropDirectory = directory
        let messages = FileDropMessages(); messages.view = self
        configuration.userContentController.add(messages, name: "ariadneFileDrop")
        registerForDraggedTypes(Array(Set(registeredDraggedTypes + [.fileURL, .png, NSPasteboard.PasteboardType("public.jpeg")]
            + NSFilePromiseReceiver.readableDraggedTypes.map { NSPasteboard.PasteboardType($0) })))
    }
    func clearDropTargets() { targets.removeAll() }

    func updateDropTarget(_ message: WKScriptMessage) {
        guard message.frameInfo.securityOrigin.protocol == "http", message.frameInfo.securityOrigin.host == "127.0.0.1",
              message.frameInfo.securityOrigin.port == dropOrigin.port,
              let value = message.body as? [String: Any], let token = value["token"] as? String, UUID(uuidString: token) != nil else { return }
        guard value["active"] as? Bool == true else { targets.removeValue(forKey: token); return }
        // pagehide can arrive after WebKit reports the destination URL. Clearing
        // an existing target stays valid; registering one requires an import page.
        guard let url = message.frameInfo.request.url, ["/personal-import.html", "/jd-import.html"].contains(url.path) else { return }
        guard !message.frameInfo.isMainFrame || url == self.url else { return }
        guard let x = value["x"] as? Double, let y = value["y"] as? Double,
              let width = value["width"] as? Double, let height = value["height"] as? Double,
              let maximum = value["maximum_bytes"] as? Int,
              [x, y, width, height].allSatisfy({ $0.isFinite }), width > 0, height > 0, maximum > 0, maximum <= 30_000_000 else { return }
        targets[token] = Target(token: token, frameURL: url, rect: NSRect(x: x, y: y, width: width, height: height), maximum: maximum)
    }

    private func target(_ sender: NSDraggingInfo) -> Target? {
        let point = convert(sender.draggingLocation, from: nil)
        let location = NSPoint(x: point.x, y: isFlipped ? point.y : bounds.height - point.y)
        return targets.values.first { $0.rect.contains(location) }
    }
    private func hasFiles(_ board: NSPasteboard) -> Bool {
        let types = Set(board.types ?? [])
        return !types.intersection(Set([.fileURL, .png, NSPasteboard.PasteboardType("public.jpeg")]
            + NSFilePromiseReceiver.readableDraggedTypes.map { NSPasteboard.PasteboardType($0) })).isEmpty
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        let ordinary = super.draggingEntered(sender)
        return target(sender) != nil && hasFiles(sender.draggingPasteboard) ? .copy : ordinary
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        let ordinary = super.draggingUpdated(sender)
        return target(sender) != nil && hasFiles(sender.draggingPasteboard) ? .copy : ordinary
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        target(sender) != nil && hasFiles(sender.draggingPasteboard) || super.prepareForDragOperation(sender)
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let target = target(sender), hasFiles(sender.draggingPasteboard) else { return super.performDragOperation(sender) }
        receiveDrop(sender.draggingPasteboard, target: target)
        return true
    }

    private func notify(_ target: Target, request: String, action: String, completion: ((Bool) -> Void)? = nil) {
        let arguments = String(data: try! JSONSerialization.data(withJSONObject: [target.token, action, request]), encoding: .utf8)!
        let script = """
        (function visit(view) {
          try {
            if (view.location.origin !== location.origin) return false;
            if (view.AriadneSourceInput?.nativeDrop(...\(arguments))) return true;
            for (const child of view.document.querySelectorAll('iframe')) if (visit(child.contentWindow)) return true;
          } catch (_) {}
          return false;
        })(window)
        """
        evaluateJavaScript(script) { result, _ in completion?(result as? Bool == true) }
    }

    func receiveDrop(_ board: NSPasteboard, target: Target) {
        let receivers = board.readObjects(forClasses: [NSFilePromiseReceiver.self]) as? [NSFilePromiseReceiver] ?? []
        let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        let imageType = [NSPasteboard.PasteboardType.png, NSPasteboard.PasteboardType("public.jpeg")].first { board.types?.contains($0) == true }
        let image = receivers.isEmpty && urls.isEmpty ? imageType.flatMap { type in board.data(forType: type).map { ($0, type == .png ? "png" : "jpg") } } : nil
        receiveDrop(target: target, receivers: receivers, urls: urls, image: image)
    }

    func receiveDrop(target: Target, receivers: [PromisedDropFile], urls: [URL], image: (Data, String)? = nil) {
        let request = UUID().uuidString
        receiving = request; pending = nil
        let destination = dropDirectory.appendingPathComponent(request, isDirectory: true)
        dropEvent?("native_drop_received urls=\(urls.count) promises=\(receivers.count)")
        notify(target, request: request, action: "receiving")
        do { try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) }
        catch { finishDrop(target, request: request, urls: [], error: true); return }
        if !receivers.isEmpty {
            let group = DispatchGroup(), lock = NSLock()
            var files = Array(repeating: [URL](), count: receivers.count), completed = Array(repeating: 0, count: receivers.count), failed = false
            // AppKit requires requesting promises synchronously inside the drop
            // callback. Only the delivered bytes are read on the operation queue.
            for (index, receiver) in receivers.enumerated() {
                group.enter()
                receiver.receivePromisedFiles(atDestination: destination, options: [:], operationQueue: fileQueue) { url, error in
                    lock.lock()
                    if error != nil { failed = true } else { files[index].append(url) }
                    completed[index] += 1
                    let complete = completed[index] == max(1, receiver.fileNames.count)
                    lock.unlock()
                    if complete { group.leave() }
                }
            }
            group.notify(queue: .global(qos: .userInitiated)) {
                let ordered = receivers.enumerated().flatMap { index, receiver in
                    files[index].sorted { (receiver.fileNames.firstIndex(of: $0.lastPathComponent) ?? 0) < (receiver.fileNames.firstIndex(of: $1.lastPathComponent) ?? 0) }
                }
                self.validateDrop(target, request: request, urls: ordered, error: failed)
            }
        } else {
            fileQueue.addOperation {
                if !urls.isEmpty {
                    var staged: [URL] = [], failed = false
                    for (index, source) in urls.enumerated() {
                        var coordinationError: NSError?
                        let scope = source.startAccessingSecurityScopedResource()
                        NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: &coordinationError) { readable in
                            do {
                                try self.validateFile(readable, maximum: target.maximum)
                                let folder = destination.appendingPathComponent(String(index), isDirectory: true)
                                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                                let copy = folder.appendingPathComponent(source.lastPathComponent)
                                try FileManager.default.copyItem(at: readable, to: copy); staged.append(copy)
                            } catch { failed = true }
                        }
                        if scope { source.stopAccessingSecurityScopedResource() }
                        if coordinationError != nil { failed = true }
                    }
                    self.validateDrop(target, request: request, urls: staged, error: failed)
                } else if let (data, extensionName) = image, !data.isEmpty, data.count <= target.maximum {
                    let file = destination.appendingPathComponent("dropped-image.\(extensionName)")
                    do { try data.write(to: file, options: .atomic); self.finishDrop(target, request: request, urls: [file], error: false) }
                    catch { self.finishDrop(target, request: request, urls: [], error: true) }
                } else { self.finishDrop(target, request: request, urls: [], error: true) }
            }
        }
    }

    private func validateFile(_ url: URL, maximum: Int) throws {
        let value = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard value.isRegularFile == true, let size = value.fileSize, size > 0, size <= maximum else {
            throw CocoaError(.fileReadCorruptFile)
        }
    }
    private func validateDrop(_ target: Target, request: String, urls: [URL], error: Bool) {
        let valid = urls.filter { (try? validateFile($0, maximum: target.maximum)) != nil }
        finishDrop(target, request: request, urls: valid, error: error || valid.count != urls.count)
    }
    private func finishDrop(_ target: Target, request: String, urls: [URL], error: Bool) {
        DispatchQueue.main.async { [weak self] in
            guard let self, self.receiving == request else { return }
            if urls.isEmpty { self.receiving = nil; self.dropEvent?("native_drop_failed"); self.notify(target, request: request, action: "failed"); return }
            self.pending = (request, target.frameURL, urls)
            self.notify(target, request: request, action: error ? "choose_partial" : "choose") { chosen in
                if !chosen && self.pending?.request == request { self.pending = nil; self.dropEvent?("native_drop_target_changed") }
            }
        }
    }
    func takeDroppedSelection(for frame: WKFrameInfo) -> [URL]? {
        guard let selection = pending, frame.request.url == selection.frameURL else { return nil }
        pending = nil; receiving = nil
        dropEvent?("native_drop_selected files=\(selection.urls.count)")
        return selection.urls
    }
}

final class AriadneApp: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    var windows: [NSWindow] = []
    var service: Process?
    var input: Pipe?
    var output = Data()
    var ready = false
    var quitting = false
    var showingError = false
    var loadingLabels: [ObjectIdentifier: NSTextField] = [:]
    var navigations: [ObjectIdentifier: UUID] = [:]
    var origin = URL(string: "http://127.0.0.1:8000")!
    var home = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/Ariadne Local")
    var runtime: URL { Bundle.main.resourceURL!.appendingPathComponent("runtime") }
    var logURL: URL { home.appendingPathComponent("desktop.log") }

    func recordLifecycle(_ event: String) {
        let file = home.appendingPathComponent("window.log")
        if !FileManager.default.fileExists(atPath: file.path) {
            FileManager.default.createFile(atPath: file.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        guard let handle = try? FileHandle(forWritingTo: file) else { return }
        defer { try? handle.close() }
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: Data("\(ISO8601DateFormatter().string(from: Date())) \(event)\n".utf8))
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if let identifier = Bundle.main.bundleIdentifier,
           let owner = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
            .filter({ !$0.isTerminated })
            .min(by: { ($0.launchDate ?? .distantFuture, $0.processIdentifier) < ($1.launchDate ?? .distantFuture, $1.processIdentifier) }),
           owner.processIdentifier != ProcessInfo.processInfo.processIdentifier {
            owner.activate(options: [.activateAllWindows])
            NSApp.terminate(nil)
            return
        }
        NSApp.setActivationPolicy(.regular)
        makeMenus()
        let view = makeWindow(configuration: WKWebViewConfiguration())
        let loading = NSTextField(labelWithString: "正在打开 Ariadne…")
        loading.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(loading)
        loadingLabels[ObjectIdentifier(view)] = loading
        NSLayoutConstraint.activate([loading.centerXAnchor.constraint(equalTo: view.centerXAnchor), loading.centerYAnchor.constraint(equalTo: view.centerYAnchor)])
        // An explicit launch may activate once. Service readiness never does.
        NSApp.activate(ignoringOtherApps: true)
        do {
            #if DESKTOP_QA
            home = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("qa-home")
            origin = URL(string: "http://127.0.0.1:18761")!
            let args = CommandLine.arguments
            if let index = args.firstIndex(of: "--home"), index + 1 < args.count { home = URL(fileURLWithPath: args[index + 1]) }
            if let index = args.firstIndex(of: "--port"), index + 1 < args.count, let port = Int(args[index + 1]), (1024...65535).contains(port) {
                origin = URL(string: "http://127.0.0.1:\(port)")!
            }
            #endif
            #if SKILL_WINDOW
            var args = CommandLine.arguments
            if args.count == 1 {
                let file = Bundle.main.resourceURL!.appendingPathComponent("skill-launch.json")
                if let settings = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: String],
                   let python = settings["python"], let launcher = settings["launcher"],
                   let state = settings["home"], let port = settings["port"] {
                    args += [python, launcher, state, port]
                }
            }
            guard args.count == 5, let port = Int(args[4]), (1024...65535).contains(port) else {
                throw NSError(domain: "Ariadne", code: 2, userInfo: [NSLocalizedDescriptionKey: "Skill 启动参数无效"])
            }
            home = URL(fileURLWithPath: args[3])
            origin = URL(string: "http://127.0.0.1:\(port)")!
            #endif
            try configureWorkspace(view.configuration)
            (view as? FileDropWebView)?.dropOrigin = origin
            (view as? FileDropWebView)?.dropDirectory = home.appendingPathComponent("incoming-drops", isDirectory: true)
            try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            if !FileManager.default.fileExists(atPath: logURL.path) { FileManager.default.createFile(atPath: logURL.path, contents: nil, attributes: [.posixPermissions: 0o600]) }
            let log = try FileHandle(forWritingTo: logURL)
            try log.seekToEnd()
            let process = Process()
            #if SKILL_WINDOW
            process.executableURL = URL(fileURLWithPath: args[1])
            let launchFile = Bundle.main.resourceURL!.appendingPathComponent("skill-launch.json")
            if let settings = try JSONSerialization.jsonObject(with: Data(contentsOf: launchFile)) as? [String: String] {
                var environment = ProcessInfo.processInfo.environment
                for key in ["PATH", "CODEX_HOME", "ARIADNE_CODEX_BINARY"] {
                    environment[key] = settings[key]
                }
                process.environment = environment
            }
            process.arguments = ["-B", args[2], "desktop", "--data-dir", home.path, "--port", String(origin.port!)]
            #else
            process.executableURL = runtime.appendingPathComponent("python/bin/python3")
            process.arguments = ["-I", "-B", runtime.appendingPathComponent("local_package.py").path, "desktop", "--home", home.path, "--port", String(origin.port!)]
            #endif
            let parentPipe = Pipe()
            let stdout = Pipe()
            process.standardInput = parentPipe
            process.standardOutput = stdout
            process.standardError = log
            process.terminationHandler = { [weak self] ended in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.recordLifecycle("service_stopped status=\(ended.terminationStatus)")
                    guard !self.quitting, !self.showingError else { return }
                    self.fail("本地服务已停止（退出码 \(ended.terminationStatus)）。请重新打开 Ariadne。\n日志：\(self.logURL.path)")
                }
            }
            stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let data = handle.availableData
                if data.isEmpty { handle.readabilityHandler = nil; return }
                DispatchQueue.main.async { self?.received(data, loading: loading, view: view) }
            }
            input = parentPipe
            service = process
            try process.run()
            recordLifecycle("service_started")
            // Closing this copy is important: only the native App owns the writer.
            try? parentPipe.fileHandleForReading.close()
            DispatchQueue.main.asyncAfter(deadline: .now() + 90) { [weak self] in
                guard let self, !self.ready, !self.quitting else { return }
                self.fail("启动超时。请重新打开 Ariadne。\n日志：\(self.logURL.path)")
            }
        } catch { fail("无法启动 Ariadne：\(error.localizedDescription)") }
    }

    func configureWorkspace(_ configuration: WKWebViewConfiguration) throws {
        // This per-user file is never included in the distributable App.
        let file = home.appendingPathComponent("desktop-workspace.json")
        guard FileManager.default.fileExists(atPath: file.path) else { return }
        let settings = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: String]
        #if SKILL_WINDOW
        let workspaceRoot = home.appendingPathComponent("workspaces")
        #else
        let workspaceRoot = home.appendingPathComponent("data/workspaces")
        #endif
        let explicit = settings?["binding"] == "explicit"
        guard let id = settings?["workspace"], id.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil,
              settings?["origin"] == origin.absoluteString,
              (!explicit || settings?["contract_id"] == "ariadne-desktop-workspace-binding-v1"),
              FileManager.default.fileExists(atPath: workspaceRoot.appendingPathComponent("\(id)/HEAD.json").path) else {
            throw NSError(domain: "Ariadne", code: 1, userInfo: [NSLocalizedDescriptionKey: "资料库映射无效，未打开其他资料库。"])
        }
        // Legacy App mappings only seed a new profile. A Skill import writes an
        // explicit, validated binding and may intentionally replace an empty
        // native profile identity without changing or deleting that old folder.
        let condition = explicit ? "location.origin==='\(origin.absoluteString)'" : "location.origin==='\(origin.absoluteString)'&&!localStorage.getItem('ariadne-content-workspace-v1')"
        let script = "if(\(condition)){localStorage.setItem('ariadne-content-workspace-v1','\(id)')}"
        configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func received(_ data: Data, loading: NSTextField, view: WKWebView) {
        guard !quitting, !ready, !showingError else { return }
        output.append(data)
        if output.count > 65_536 { fail("本地启动响应异常，请查看日志。"); return }
        while let range = output.range(of: Data([10])) {
            let line = output.subdata(in: output.startIndex..<range.lowerBound)
            output.removeSubrange(output.startIndex..<range.upperBound)
            if let state = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
               state["status"] as? String == "ready", state["origin"] as? String == origin.absoluteString {
                ready = true
                recordLifecycle("service_ready")
                view.load(URLRequest(url: origin))
            } else if let state = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
                      state["error"] as? String == "SKILL_PORT_UNAVAILABLE" {
                fail("本地端口已被占用。请返回已运行的 Ariadne；当前没有替换其他服务。")
                return
            }
        }
    }

    func makeMenus() {
        let bar = NSMenu()
        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 Ariadne", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        #if !SKILL_WINDOW
        let login = appMenu.addItem(withTitle: "登录 Codex…", action: #selector(loginCodex), keyEquivalent: "")
        login.target = self
        #endif
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 Ariadne", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "退出 Ariadne", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        bar.addItem(appItem)
        let file = NSMenuItem(title: "文件", action: nil, keyEquivalent: "")
        let fileMenu = NSMenu(title: "文件")
        fileMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        file.submenu = fileMenu
        bar.addItem(file)
        let edit = NSMenuItem(title: "编辑", action: nil, keyEquivalent: "")
        let menu = NSMenu(title: "编辑")
        for (title, selector, key) in [("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            menu.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key)
        }
        edit.submenu = menu
        bar.addItem(edit)
        NSApp.mainMenu = bar
    }

    @objc func loginCodex() {
        // Explicit user action opens the existing official login flow in Terminal.
        NSWorkspace.shared.open(runtime.appendingPathComponent("登录 Codex.command"))
    }

    @discardableResult func makeWindow(configuration: WKWebViewConfiguration) -> WKWebView {
        #if DESKTOP_QA
        // Native automation captures occluded windows; WebKit pauses their
        // animation clock. Finish finite animations only in this test build.
        configuration.userContentController.addUserScript(WKUserScript(source: "setInterval(()=>document.getAnimations().forEach(a=>{if(a.effect?.getTiming().iterations!==Infinity){try{a.finish()}catch(e){}}}),100)", injectionTime: .atDocumentEnd, forMainFrameOnly: false))
        #endif
        // Preserve the original 1180:800 canvas ratio while giving embedded
        // detail/workspace views enough width to keep information and chat side by side.
        let view = FileDropWebView(frame: NSRect(x: 0, y: 0, width: 1392, height: 944), configuration: configuration)
        view.configureDrops(origin: origin, directory: home.appendingPathComponent("incoming-drops", isDirectory: true))
        view.dropEvent = { [weak self] event in self?.recordLifecycle(event) }
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsBackForwardNavigationGestures = true
        let window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Ariadne · 衡"
        window.minSize = NSSize(width: 1080, height: 720)
        let controller = NSViewController()
        controller.view = view
        window.contentViewController = controller
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.collectionBehavior.insert(.moveToActiveSpace)
        window.center()
        windows.append(window)
        window.makeKeyAndOrderFront(nil)
        return view
    }

    func windowWillClose(_ notification: Notification) {
        if let window = notification.object as? NSWindow { windows.removeAll { $0 === window } }
        if windows.isEmpty { recordLifecycle("last_window_closed"); NSApp.terminate(nil) }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationDidBecomeActive(_ notification: Notification) { recordLifecycle("became_active") }
    func applicationDidResignActive(_ notification: Notification) { recordLifecycle("resigned_active") }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if windows.first?.isMiniaturized == true { windows.first?.deminiaturize(nil) }
        windows.first?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        return true
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if quitting { return .terminateNow }
        quitting = true
        recordLifecycle("quit_requested")
        try? input?.fileHandleForWriting.close()
        guard let service, service.isRunning else { return .terminateNow }
        DispatchQueue.global().async {
            service.waitUntilExit()
            DispatchQueue.main.async { NSApp.reply(toApplicationShouldTerminate: true) }
        }
        return .terminateLater
    }
    func fail(_ message: String) {
        guard !quitting, !showingError else { return }
        showingError = true
        recordLifecycle("window_failed")
        // Stop our service even while an error dialog is visible.
        try? input?.fileHandleForWriting.close()
        let alert = NSAlert()
        alert.messageText = "Ariadne 无法继续运行"
        alert.informativeText = message
        alert.addButton(withTitle: "退出")
        guard let window = windows.first else { NSApp.terminate(nil); return }
        alert.beginSheetModal(for: window) { _ in NSApp.terminate(nil) }
    }

    func isLocal(_ url: URL) -> Bool {
        (url.scheme == "http" && url.host == "127.0.0.1" && url.port == origin.port)
        || url.absoluteString == "about:blank"
        || url.absoluteString.hasPrefix("blob:\(origin.absoluteString)/")
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if isLocal(url) { decisionHandler(action.shouldPerformDownload ? .download : .allow); return }
        if action.targetFrame?.isMainFrame != false && ["http", "https", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url, isLocal(url) else { return nil }
        return makeWindow(configuration: configuration)
    }
    func webViewDidClose(_ webView: WKWebView) { webView.window?.close() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        fail("页面进程意外停止，请重新打开 Ariadne。已保存的资料保留。")
    }
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        (webView as? FileDropWebView)?.clearDropTargets()
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        (webView as? FileDropWebView)?.clearDropTargets()
        let key = ObjectIdentifier(webView), token = UUID()
        navigations[key] = token
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self, weak webView] in
            guard let self, let webView, self.navigations[key] == token,
                  webView.window != nil, !self.quitting else { return }
            self.fail("页面加载超时。请重新打开 Ariadne。已保存的资料与对话保留。")
        }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        navigationFailed(webView, error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        navigationFailed(webView, error)
    }
    func navigationFailed(_ webView: WKWebView, _ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        navigations.removeValue(forKey: ObjectIdentifier(webView))
        recordLifecycle("page_failed domain=\((error as NSError).domain) code=\((error as NSError).code)")
        fail("页面未能加载，请重新打开 Ariadne。已保存的资料与对话保留。")
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView.url?.absoluteString != "about:blank" else { return }
        let key = ObjectIdentifier(webView)
        navigations.removeValue(forKey: key)
        loadingLabels.removeValue(forKey: key)?.removeFromSuperview()
        recordLifecycle("page_ready")
        #if DESKTOP_QA
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
            try? "visible=\(webView.window?.isVisible ?? false) occlusion=\(String(describing: webView.window?.occlusionState)) active=\(NSApp.isActive) frame=\(webView.frame)".write(to: self.home.appendingPathComponent("native-state.txt"), atomically: true, encoding: .utf8)
            webView.evaluateJavaScript("JSON.stringify({visibility:document.visibilityState,focused:document.hasFocus(),time:document.timeline.currentTime,url:location.href,body:document.body.className,styles:[document.documentElement,document.body,...document.querySelectorAll('.runtime-shell,.runtime-selector,.runtime-menu-item')].map(e=>({tag:e.tagName,id:e.id,rect:e.getBoundingClientRect().toJSON(),opacity:getComputedStyle(e).opacity,display:getComputedStyle(e).display,visibility:getComputedStyle(e).visibility,background:getComputedStyle(e).backgroundColor})),errors:document.querySelector('#runtime-message')?.textContent})") { value, error in
                try? String(describing: value ?? error as Any).write(to: self.home.appendingPathComponent("webview-state.txt"), atomically: true, encoding: .utf8)
            }
            webView.takeSnapshot(with: nil) { image, _ in
                if let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) {
                    try? png.write(to: self.home.appendingPathComponent("webview.png"))
                }
            }
        }
        #endif
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        if let files = (webView as? FileDropWebView)?.takeDroppedSelection(for: frame) { completionHandler(files); return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        guard let window = webView.window else { completionHandler(nil); return }
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert(); alert.messageText = message; alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: webView.window!) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert(); alert.messageText = message
        alert.addButton(withTitle: "确定"); alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: webView.window!) { completionHandler($0 == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert(); alert.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24)); field.stringValue = defaultText ?? ""
        alert.accessoryView = field; alert.addButton(withTitle: "确定"); alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: webView.window!) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel(); panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
        guard let window = download.webView?.window else { completionHandler(nil); return }
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
}

let app = NSApplication.shared
let delegate = AriadneApp()
app.delegate = delegate
app.run()
