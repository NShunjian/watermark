// 水印工具 —— macOS 桌面应用（WKWebView 壳）
// 纯本地运行：加载 App Bundle 内的静态页面，处理文件选择与导出下载。
import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {

    var window: NSWindow!
    var webView: WKWebView!
    var savedPaths: Set<String> = []   // 只允许跳转到本 App 自己保存过的文件
    var lastDownloadTarget: URL?

    // 窗口拖动：页面顶栏按下时由原生接管
    private var dragArmed = false
    private var dragAnchorScreen: NSPoint = .zero
    private var dragAnchorOrigin: NSPoint = .zero
    private var dragMonitor: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        // 允许页面里的 <a download> 走原生下载通道
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        // 标记为桌面外壳：页面据此给系统红绿灯按钮让位
        config.userContentController.addUserScript(WKUserScript(
            source: """
            (function () {
              function mark() { document.documentElement.classList.add('desktop-shell'); }
              if (document.documentElement) mark();
              document.addEventListener('DOMContentLoaded', mark);
            })();
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true))

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false

        // 原生保存桥：页面导出时优先调用它写文件
        webView.configuration.userContentController.add(self, name: "watermarkSave")
        // 在访达中定位已保存文件
        webView.configuration.userContentController.add(self, name: "watermarkReveal")
        // 拖动窗口
        webView.configuration.userContentController.add(self, name: "watermarkDrag")

        let rect = NSRect(x: 0, y: 0, width: 1280, height: 860)
        window = NSWindow(contentRect: rect,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "水印工具"
        window.contentView = webView
        // 页面顶栏即窗口工具栏：标题栏透明，内容顶到底，红绿灯浮在顶栏之上
        window.titlebarAppearsTransparent = true
        // 最小宽度保持在 980px 断点之上，桌面端始终使用「左控制面板 + 右预览」双栏布局
        window.minSize = NSSize(width: 1000, height: 640)
        window.center()
        window.makeKeyAndOrderFront(nil)

        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)

        if let index = Bundle.main.url(forResource: "index", withExtension: "html") {
            webView.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
        } else {
            showError("找不到 index.html，App 包可能不完整。")
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // MARK: - 文件选择（页面里的 <input type="file">）

    func webView(_ webView: WKWebView,
                 runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frameInfo: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.image]
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.title = "选择要加水印的图片"
        panel.begin { response in
            if response == .OK {
                completionHandler(panel.urls)
            } else {
                completionHandler(nil)
            }
        }
    }

    // MARK: - 下载

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download)
        } else {
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView,
                 navigationAction: WKNavigationAction,
                 didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView,
                 navigationResponse: WKNavigationResponse,
                 didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload,
                  decideDestinationUsing response: URLResponse,
                  suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let dir = downloadsFolder()
        var target = dir.appendingPathComponent(suggestedFilename)
        var n = 1
        while FileManager.default.fileExists(atPath: target.path) {
            let ext = target.pathExtension
            let base = target.deletingPathExtension().lastPathComponent
            target = dir.appendingPathComponent("\(base)-\(n).\(ext)")
            n += 1
        }
        lastDownloadTarget = target
        completionHandler(target)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let target = lastDownloadTarget {
            savedPaths.insert(target.path)
            let js = "window.__wmSaved && window.__wmSaved(\(Self.jsString(target.lastPathComponent)), \(Self.jsString(target.path)))"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
        toast("已保存到「下载」文件夹")
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        toast("保存失败：\(error.localizedDescription)")
    }

    // MARK: - 窗口拖动

    /// 页面顶栏按下：开始拖动窗口
    func beginDrag() {
        guard !dragArmed else { return }
        dragArmed = true
        // 记录按下时的屏幕坐标与窗口原点，后续按位移量移动窗口
        dragAnchorScreen = NSEvent.mouseLocation
        dragAnchorOrigin = window.frame.origin

        // 本地监视器接管后续的拖动与抬起事件：
        // 用它而不是 JS 转发 mousemove，鼠标移出窗口也能继续跟手。
        dragMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDragged, .leftMouseUp]) { [weak self] event in
            guard let self = self else { return event }
            if event.type == .leftMouseDragged {
                self.updateDrag(screenPoint: Self.screenPoint(of: event))
            } else {
                self.endDrag()
            }
            return event
        }
    }

    /// 鼠标事件所在的屏幕坐标。
    /// NSEvent 没有 locationInScreen，只有 locationInWindow，需要经所属窗口换算；
    /// 换不到时退回当前的鼠标位置。
    private static func screenPoint(of event: NSEvent) -> NSPoint {
        if let w = event.window {
            return w.convertPoint(toScreen: event.locationInWindow)
        }
        return NSEvent.mouseLocation
    }

    /// 拖动过程中：根据鼠标当前屏幕坐标更新窗口位置
    func updateDrag(screenPoint: NSPoint? = nil) {
        guard dragArmed else { return }
        let now = screenPoint ?? NSEvent.mouseLocation
        let dx = now.x - dragAnchorScreen.x
        let dy = now.y - dragAnchorScreen.y
        window.setFrameOrigin(NSPoint(x: dragAnchorOrigin.x + dx, y: dragAnchorOrigin.y + dy))
    }

    /// 结束拖动
    func endDrag() {
        dragArmed = false
        if let m = dragMonitor {
            NSEvent.removeMonitor(m)
            dragMonitor = nil
        }
    }

    // MARK: - 原生保存桥（页面主动调用，保证导出一定落盘）

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        switch message.name {
        case "watermarkReveal":
            revealSavedFile(message.body as? [String: Any])
        case "watermarkDrag":
            dragCommand(message.body as? [String: Any])
        default:
            guard message.name == "watermarkSave",
                  let body = message.body as? [String: Any],
                  let filename = body["name"] as? String,
                  let b64 = body["data"] as? String,
                  let data = Data(base64Encoded: b64) else { return }
            save(data: data, filename: filename)
        }
    }

    /// 页面发来的拖动指令：start / move / end
    private func dragCommand(_ body: [String: Any]?) {
        switch body?["action"] as? String {
        case "start": beginDrag()
        case "move": updateDrag()
        case "end": endDrag()
        default: break
        }
    }

    /// 在访达中选中已保存的文件（只允许本 App 保存过的路径）
    private func revealSavedFile(_ body: [String: Any]?) {
        guard let path = body?["path"] as? String,
              savedPaths.contains(path) else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    private func save(data: Data, filename: String) {
        let dir = downloadsFolder()
        var target = dir.appendingPathComponent(filename)
        var n = 1
        while FileManager.default.fileExists(atPath: target.path) {
            let ext = target.pathExtension
            let base = target.deletingPathExtension().lastPathComponent
            target = dir.appendingPathComponent("\(base)-\(n).\(ext)")
            n += 1
        }
        do {
            try data.write(to: target)
            savedPaths.insert(target.path)
            // 回传真实路径，页面据此显示「在访达中显示」
            let js = "window.__wmSaved && window.__wmSaved(\(Self.jsString(target.lastPathComponent)), \(Self.jsString(target.path)))"
            webView.evaluateJavaScript(js, completionHandler: nil)
            toast("已保存：\(target.lastPathComponent)")
        } catch {
            toast("保存失败：\(error.localizedDescription)")
        }
    }

    // MARK: - 工具

    private func downloadsFolder() -> URL {
        if let d = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first {
            return d
        }
        return FileManager.default.urls(for: .desktopDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory())
    }

    private func toast(_ message: String) {
        let js = "window.__wmToast && window.__wmToast(\(Self.jsString(message)))"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    private func showError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "水印工具"
        alert.informativeText = message
        alert.alertStyle = .warning
        alert.runModal()
    }

    private static func jsString(_ s: String) -> String {
        let data = try? JSONSerialization.data(withJSONObject: [s], options: [])
        guard let d = data, let arr = String(data: d, encoding: .utf8) else { return "\"\"" }
        return String(arr.dropFirst().dropLast())
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
