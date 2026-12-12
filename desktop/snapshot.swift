// 界面快照工具：在本进程内用 WKWebView 渲染 App 包里的真实页面并截图。
// 不依赖「屏幕录制」权限，因此终端里也能拿到准确的应用界面。
//
// 用法: swift desktop/snapshot.swift <App.app> <样图> <输出png> [宽] [高]
// 输出: <输出png> = 整窗合成图（含系统红绿灯与标题），<输出png>.webview.png = 仅页面内容
import Cocoa
import WebKit
import CoreImage

final class Shooter: NSObject, WKNavigationDelegate {
    var webView: WKWebView!
    var window: NSWindow!
    var outPath = ""
    var webOutPath = ""
    var sampleB64 = ""
    let tmpDir = URL(fileURLWithPath: "/tmp/wm_snapshot_dir")

    func start() {
        let appPath = CommandLine.arguments[1]
        let imgPath = CommandLine.arguments[2]
        outPath = CommandLine.arguments[3]
        let w = CommandLine.arguments.count > 4 ? Int(CommandLine.arguments[4])! : 1280
        let h = CommandLine.arguments.count > 5 ? Int(CommandLine.arguments[5])! : 860
        webOutPath = outPath + ".webview.png"

        // 传 .app 走桌面外壳（含 desktop-shell 标记）；传站点目录则模拟网页版
        let isDesktopShell = appPath.hasSuffix(".app")
        var index: URL
        if isDesktopShell {
            // 把 App 包里的 Resources 原样复制到临时目录，渲染的就是 App 包里真实的静态资源
            let res = URL(fileURLWithPath: appPath).appendingPathComponent("Contents/Resources")
            try? FileManager.default.removeItem(at: tmpDir)
            try? FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
            let copy = Process()
            copy.executableURL = URL(fileURLWithPath: "/bin/cp")
            copy.arguments = ["-R", res.path + "/.", tmpDir.path]
            try? copy.run()
            copy.waitUntilExit()
            index = tmpDir.appendingPathComponent("index.html")
        } else {
            index = URL(fileURLWithPath: appPath).appendingPathComponent("index.html")
        }

        // 样图转 base64，直接注入页面（file:// 下 fetch 被 WKWebView 拦截）
        if let d = try? Data(contentsOf: URL(fileURLWithPath: imgPath)) {
            sampleB64 = d.base64EncodedString()
        }

        guard FileManager.default.fileExists(atPath: index.path) else {
            print("❌ 找不到 index.html"); exit(1)
        }

        let cfg = WKWebViewConfiguration()
        // 与真实 App 保持一致：注入 desktop-shell 标记
        if isDesktopShell {
            cfg.userContentController.addUserScript(WKUserScript(
                source: """
                (function () {
                  function mark() { document.documentElement.classList.add('desktop-shell'); }
                  if (document.documentElement) mark();
                  document.addEventListener('DOMContentLoaded', mark);
                })();
                """,
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true))
        }

        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: w, height: h), configuration: cfg)
        webView.navigationDelegate = self

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: w, height: h),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "水印工具"
        window.contentView = webView
        window.titlebarAppearsTransparent = true
        window.orderFrontRegardless()
        NSApp.activate(ignoringOtherApps: true)

        webView.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        let b64 = sampleB64
        let js = """
        (async () => {
          try {
            const bin = Uint8Array.from(atob("\(b64)"), c => c.charCodeAt(0));
            const file = new File([bin], 'sample.png', { type: 'image/png' });
            const dt = new DataTransfer(); dt.items.add(file);
            const input = document.getElementById('fileInput');
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(r => setTimeout(r, 1500));

            const set = (id, v, ev) => {
              const el = document.getElementById(id);
              el.value = v;
              el.dispatchEvent(new Event(ev || 'input', { bubbles: true }));
            };
            set('wmText', '© MCode Studio');
            set('wmFontSize', '4', 'input');
            set('wmOpacity', '45', 'input');
            set('wmRotation', '-24', 'input');
            set('resistLayers', '3', 'input');
            set('resistSeed', 'WM-DEMO1', 'change');
            const fp = document.getElementById('optFingerprint');
            fp.checked = true; fp.dispatchEvent(new Event('change', { bubbles: true }));
            const tile = document.getElementById('optTile');
            tile.checked = true; tile.dispatchEvent(new Event('change', { bubbles: true }));
            // 模拟原生保存回传：显示「在访达中显示」按钮
            window.__wmSaved && window.__wmSaved('sample_watermarked.png', '/Users/apple/Downloads/sample_watermarked.png');
            await new Promise(r => setTimeout(r, 1800));
            window.__done = JSON.stringify({
              标题: document.title,
              桌面标记: document.documentElement.classList.contains('desktop-shell'),
              文件数: document.querySelectorAll('.file-item').length,
              预览: (() => { const p = document.getElementById('preview'); return p.width + 'x' + p.height; })(),
              签名: document.getElementById('fpHex').textContent,
              导出可用: !document.getElementById('downloadOne').disabled,
              跳转按钮可见: !document.getElementById('revealSaved').hidden,
              顶栏左内边距: getComputedStyle(document.querySelector('.topbar')).paddingLeft
            });
          } catch (e) { window.__done = 'ERR: ' + String(e); }
        })()
        """
        webView.evaluateJavaScript(js, completionHandler: nil)
        poll(attempts: 20)
    }

    func poll(attempts: Int) {
        webView.evaluateJavaScript("window.__done || ''") { value, _ in
            if let s = value as? String, !s.isEmpty {
                print("── 页面状态 ──\n  \(s)")
                self.shoot()
                return
            }
            if attempts <= 0 {
                print("❌ 页面未在超时前完成渲染")
                exit(1)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.poll(attempts: attempts - 1) }
        }
    }

    func shoot() {
        webView.takeSnapshot(with: nil) { image, error in
            guard let image = image,
                  let tiff = image.tiffRepresentation,
                  let pageRep = NSBitmapImageRep(data: tiff),
                  let pageData = pageRep.representation(using: .png, properties: [:]) else {
                print("⚠️ 页面截图失败: \(error?.localizedDescription ?? "unknown")")
                exit(1)
            }
            try? pageData.write(to: URL(fileURLWithPath: self.webOutPath))
            print("✅ 页面截图: \(self.webOutPath)")

            // 系统窗口外壳（红绿灯 + 标题栏）
            var chromeRep: NSBitmapImageRep?
            if let frame = self.window.contentView?.superview {
                let r = frame.bitmapImageRepForCachingDisplay(in: frame.bounds)!
                frame.cacheDisplay(in: frame.bounds, to: r)
                chromeRep = r
            }

            // 合成整窗图：页面内容 + 顶部标题栏（含红绿灯）
            guard let pageCG = pageRep.cgImage else { print("⚠️ 合成失败"); exit(1) }
            let ciCtx = CIContext()
            let pageCI = CIImage(cgImage: pageCG)
            var result = pageCI
            if let cr = chromeRep, let chromeCG = cr.cgImage {
                let w = min(pageCG.width, chromeCG.width)
                let strip = min(60, pageCG.height)          // 标题栏像素高度
                let cropped = CIImage(cgImage: chromeCG)
                    .cropped(to: CGRect(x: 0, y: CGFloat(pageCG.height - strip),
                                        width: CGFloat(w), height: CGFloat(strip)))
                result = cropped.composited(over: pageCI)
            }
            if let outCG = ciCtx.createCGImage(result, from: result.extent) {
                let outRep = NSBitmapImageRep(cgImage: outCG)
                if let d = outRep.representation(using: .png, properties: [:]) {
                    try? d.write(to: URL(fileURLWithPath: self.outPath))
                    print("✅ 整窗截图: \(self.outPath)")
                }
            }
            exit(0)
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let s = Shooter()
s.start()
app.run()
