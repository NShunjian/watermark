// 冒烟测试：在离屏 WKWebView 中加载 App 包里的页面，验证
//   1) 页面能正常初始化（控件、预览、设置）
//   2) 原生保存桥 watermarkSave 会被调用（桌面 App 的导出落盘通道）
// 用法: swift smoketest.swift <App.app 路径>
import Cocoa
import WebKit

final class Tester: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    var webView: WKWebView!
    var bridgeCalled = false
    var bridgeName = ""

    func start() {
        let appPath = CommandLine.arguments[1]
        let index = URL(fileURLWithPath: appPath)
            .appendingPathComponent("Contents/Resources/index.html")
        guard FileManager.default.fileExists(atPath: index.path) else {
            print("❌ 找不到 index.html"); exit(1)
        }
        let cfg = WKWebViewConfiguration()
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 800), configuration: cfg)
        webView.navigationDelegate = self
        webView.configuration.userContentController.add(self, name: "watermarkSave")
        webView.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // 异步任务在页面内跑，结果写到 window.__check，再轮询取回（比 callAsyncJavaScript 稳）
        let js = """
        (async () => {
          try {
            const c = document.createElement('canvas'); c.width = 64; c.height = 64;
            const g = c.getContext('2d'); g.fillStyle = '#123456'; g.fillRect(0, 0, 64, 64);
            const blob = await new Promise(r => c.toBlob(r, 'image/png'));
            const file = new File([blob], 'bridge-test.png', { type: 'image/png' });
            const dt = new DataTransfer(); dt.items.add(file);
            const input = document.getElementById('fileInput');
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise(r => setTimeout(r, 900));
            const preview = document.getElementById('preview');
            const hasBridge = !!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.watermarkSave);
            document.getElementById('downloadOne').click();
            await new Promise(r => setTimeout(r, 1200));
            window.__check = JSON.stringify({
              标题: document.title,
              控件数: document.querySelectorAll('input,select,button').length,
              预览已渲染: !preview.hidden && preview.width > 0,
              预览尺寸: preview.width + 'x' + preview.height,
              文件数: document.querySelectorAll('.file-item').length,
              原生桥存在: hasBridge,
              导出按钮可用: !document.getElementById('downloadOne').disabled,
              签名显示: document.getElementById('fpHex').textContent
            });
          } catch (e) {
            window.__check = JSON.stringify({ 错误: String(e) });
          }
        })()
        """
        webView.evaluateJavaScript(js, completionHandler: nil)
        poll(attempts: 12)
    }

    func poll(attempts: Int) {
        webView.evaluateJavaScript("window.__check || ''") { value, _ in
            if let json = value as? String, !json.isEmpty,
               let data = json.data(using: .utf8),
               let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                print("── 页面自检 ──")
                for (k, v) in dict.sorted(by: { $0.key < $1.key }) { print("  \(k): \(v)") }
                self.finish()
                return
            }
            if attempts <= 0 {
                print("── 页面自检 ──\n  ❌ 超时，页面未返回结果")
                self.finish()
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.poll(attempts: attempts - 1) }
        }
    }

    func finish() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
            print(self.bridgeCalled ? "── 原生保存桥 ──\n  ✅ 已收到导出请求: \(self.bridgeName)" : "── 原生保存桥 ──\n  ❌ 未收到导出请求")
            exit(0)
        }
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        bridgeCalled = true
        bridgeName = (message.body as? [String: Any])?["name"] as? String ?? "?"
    }
}

let t = Tester()
t.start()
RunLoop.main.run()
