
// ============================================================================
// 窗口拖动：端到端实测（复用生产代码本体）
//
// 本文件不是一个独立可编译的程序，而是「测试尾」：
// 它会被 dragtest.swift 追加到 main.swift 的类定义之后一起编译，
// 从而直接运行**未经改写的生产逻辑**（只把 main.swift 末尾的 app.run() 换成测试尾）。
// 通过同文件的 extension 读取 main.swift 里的 private 状态，不需要改动生产代码的访问级别。
// ============================================================================

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate

var failCount = 0
var passCount = 0

func T(_ s: String) {
    FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
}
func check(_ name: String, _ ok: Bool, _ detail: String = "") {
    if ok { passCount += 1 } else { failCount += 1 }
    T((ok ? "PASS  " : "FAIL  ") + name + (detail.isEmpty ? "" : "   [" + detail + "]"))
}
func info(_ s: String) { T("INFO  " + s) }

// 读取生产类里的私有状态（同文件扩展可访问 private 成员，不改动任何逻辑）
extension AppDelegate {
    var tArmed: Bool { dragArmed }
    var tMonitor: Bool { dragMonitor != nil }
    var tAnchorScreen: NSPoint { dragAnchorScreen }
    var tAnchorOrigin: NSPoint { dragAnchorOrigin }
    static func tScreenPoint(of event: NSEvent) -> NSPoint { screenPoint(of: event) }
}

func after(_ s: TimeInterval, _ f: @escaping () -> Void) {
    DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: f)
}

func js(_ code: String, _ done: @escaping (String?) -> Void) {
    delegate.webView.evaluateJavaScript(code) { result, error in
        if let error = error { T("  [js error] " + error.localizedDescription) }
        done(result as? String)
    }
}

/// AppKit 屏幕坐标（左下原点）→ CoreGraphics 显示坐标（左上原点）
func screenToCG(_ p: NSPoint) -> CGPoint {
    let screens = NSScreen.screens
    guard let main = screens.first(where: { $0.frame.contains(NSPoint.zero) }) ?? screens.first else {
        return CGPoint(x: p.x, y: p.y)
    }
    let mainH = main.frame.height
    guard let s = screens.first(where: { $0.frame.contains(p) }) else {
        return CGPoint(x: p.x, y: mainH - p.y)
    }
    return CGPoint(x: p.x - s.frame.minX,
                   y: mainH - (s.frame.minY + s.frame.height) + (s.frame.maxY - p.y))
}

/// 注入窗口坐标系鼠标事件（走 AppKit 正常事件分发，会经过本地事件监视器）
func postAppMouse(_ type: NSEvent.EventType, _ p: NSPoint) {
    let w = delegate.window!
    let winPoint = NSPoint(x: p.x - w.frame.minX, y: p.y - w.frame.minY)
    guard let ev = NSEvent.mouseEvent(with: type,
                                      location: winPoint,
                                      modifierFlags: [],
                                      timestamp: ProcessInfo.processInfo.systemUptime,
                                      windowNumber: w.windowNumber,
                                      context: nil,
                                      eventNumber: 0,
                                      clickCount: 1,
                                      pressure: 1) else { return }
    NSApp.postEvent(ev, atStart: false)
}

func warpRaw(_ p: NSPoint) {
    CGWarpMouseCursorPosition(screenToCG(p))
}

/// 把光标移到目标点并确认生效（系统偶尔会挪动光标，故重试）
func warpThen(_ p: NSPoint, attempts: Int = 8, _ f: @escaping () -> Void) {
    warpRaw(p)
    after(0.25) {
        let m = NSEvent.mouseLocation
        if (abs(m.x - p.x) < 3 && abs(m.y - p.y) < 3) || attempts <= 1 { f() }
        else { warpThen(p, attempts: attempts - 1, f) }
    }
}

/// 让本 App 成为前台应用
func focusApp(attempts: Int = 6, _ done: @escaping (Bool) -> Void) {
    let myID = Bundle.main.bundleIdentifier ?? ""
    let isFront = (NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "") == myID
    if isFront { done(true); return }
    if let r = NSRunningApplication(processIdentifier: getpid()) {
        r.activate(options: [.activateAllWindows])
    }
    after(0.5) {
        if attempts <= 1 {
            done((NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "") == myID)
        } else {
            focusApp(attempts: attempts - 1, done)
        }
    }
}

// ---- 固定窗口位置（顶栏必须留在屏幕内：屏幕 1680×1050） ----
let FIXED = NSRect(x: 150, y: 0, width: 1280, height: 860)

var topBlank = NSPoint.zero   // 顶栏空白处（屏幕坐标）
var btnPoint = NSPoint.zero   // 顶栏「重置设置」按钮（屏幕坐标）

func step1_pageReady() {
    js("document.readyState") { r in
        if r == "complete" { after(1.0) { step2_env() } } else { after(0.4) { step1_pageReady() } }
    }
}

func step2_env() {
    js("(function(){return JSON.stringify({bar:!!document.querySelector('.topbar'),shell:document.documentElement.classList.contains('desktop-shell'),bridge:!!(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.watermarkDrag)});})()") { r in
        let d = r ?? ""
        check("页面顶栏存在", d.contains("\"bar\":true"), d)
        check("桌面外壳标记 desktop-shell 已注入", d.contains("\"shell\":true"), d)
        check("原生拖动桥 watermarkDrag 可用", d.contains("\"bridge\":true"), d)

        delegate.window.setFrame(FIXED, display: true)
        focusApp { front in
            info("本 App 成为前台：" + (front ? "成功" : "失败（系统限制）"))
            after(0.3) { step3_points() }
        }
    }
}

/// 取顶栏空白处与「重置设置」按钮的位置
func step3_points() {
    js("(function(){var bar=document.querySelector('.topbar');var r=bar.getBoundingClientRect();var tr=document.querySelector('.topbar-right').getBoundingClientRect();var btn=document.getElementById('resetAll').getBoundingClientRect();return JSON.stringify({px:tr.left-40,py:r.top+Math.min(28,r.height/2),bx:btn.left+btn.width/2,by:btn.top+btn.height/2});})()") { r in
        guard let d = r else { check("读取顶栏坐标", false, "nil"); return }
        func num(_ key: String) -> Double? {
            guard let range = d.range(of: "\"\(key)\":") else { return nil }
            let rest = d[range.upperBound...].prefix { $0 == "-" || $0.isNumber || $0 == "." }
            return Double(rest)
        }
        guard let px = num("px"), let py = num("py"),
              let bx = num("bx"), let by = num("by") else {
            check("解析顶栏坐标", false, d); return
        }
        let o = delegate.window.frame
        func toScreen(_ cx: Double, _ cy: Double) -> NSPoint {
            NSPoint(x: o.minX + CGFloat(cx), y: o.maxY - CGFloat(cy))
        }
        topBlank = toScreen(px, py)
        btnPoint = toScreen(bx, by)
        check("顶栏空白点落在窗口内", o.contains(topBlank), "point=\(topBlank)")
        check("重置按钮点落在窗口内", o.contains(btnPoint), "point=\(btnPoint)")
        after(0.3) { step4_coordMath() }
    }
}

/// 坐标换算单测（修复前的编译错误就出在这里）
func step4_coordMath() {
    let w = delegate.window!
    let target = NSPoint(x: 700, y: 800)
    let winPoint = NSPoint(x: target.x - w.frame.minX, y: target.y - w.frame.minY)
    if let ev = NSEvent.mouseEvent(with: .leftMouseDragged,
                                   location: winPoint,
                                   modifierFlags: [],
                                   timestamp: ProcessInfo.processInfo.systemUptime,
                                   windowNumber: w.windowNumber,
                                   context: nil,
                                   eventNumber: 0,
                                   clickCount: 1,
                                   pressure: 1) {
        let got = AppDelegate.tScreenPoint(of: ev)
        check("鼠标事件 → 屏幕坐标换算正确", abs(got.x - target.x) < 0.5 && abs(got.y - target.y) < 0.5,
              "期望=\(target) 实得=\(got)")
    } else {
        check("鼠标事件 → 屏幕坐标换算正确", false, "无法构造 NSEvent")
    }
    after(0.3) { step5_pagePath() }
}

/// 路径 A：页面事件驱动（顶栏 mousedown → 原生接管 → 页面 mousemove → 窗口跟手）
func step5_pagePath() {
    focusApp { _ in
        warpThen(topBlank) {
            let origin0 = delegate.window.frame.origin
            js("(function(){var bar=document.querySelector('.topbar');var r=bar.getBoundingClientRect();bar.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,clientX:r.width/2,clientY:20,button:0}));return 'ok';})()") { _ in
                after(0.45) {
                    check("【页面路径】顶栏按下 → 原生进入拖动态", delegate.tArmed, "armed=\(delegate.tArmed)")
                    check("【页面路径】原生事件监视器已装载", delegate.tMonitor, "monitor=\(delegate.tMonitor)")
                    check("【页面路径】锚点=按下时真实光标位置", abs(delegate.tAnchorScreen.x - topBlank.x) < 3 && abs(delegate.tAnchorScreen.y - topBlank.y) < 3,
                          "anchor=\(delegate.tAnchorScreen) 光标=\(topBlank)")
                    check("【页面路径】锚点窗口原点=按下时窗口原点", abs(delegate.tAnchorOrigin.x - origin0.x) < 1 && abs(delegate.tAnchorOrigin.y - origin0.y) < 1,
                          "anchorOrigin=\(delegate.tAnchorOrigin) origin0=\(origin0)")
                    step6_pageMove(origin0: origin0)
                }
            }
        }
    }
}

func step6_pageMove(origin0: NSPoint) {
    let target = NSPoint(x: topBlank.x + 140, y: topBlank.y + 70)
    warpThen(target) {
        let mBefore = NSEvent.mouseLocation
        js("window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,button:0}));'ok'") { _ in
            after(0.5) {
                let origin1 = delegate.window.frame.origin
                let expected = NSPoint(x: delegate.tAnchorOrigin.x + (mBefore.x - delegate.tAnchorScreen.x),
                                       y: delegate.tAnchorOrigin.y + (mBefore.y - delegate.tAnchorScreen.y))
                check("【页面路径】窗口原点 = 按下锚点 + 光标位移", abs(origin1.x - expected.x) < 3 && abs(origin1.y - expected.y) < 3,
                      "期望=\(expected) 实得=\(origin1)")
                check("【页面路径】窗口确实发生了位移", origin1 != origin0, "origin0=\(origin0) origin1=\(origin1)")
                step7_pageMoveAgain()
            }
        }
    }
}

func step7_pageMoveAgain() {
    let target2 = NSPoint(x: topBlank.x + 240, y: topBlank.y - 30)
    warpThen(target2) {
        let mBefore = NSEvent.mouseLocation
        js("window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,button:0}));'ok'") { _ in
            after(0.5) {
                let origin2 = delegate.window.frame.origin
                let expected = NSPoint(x: delegate.tAnchorOrigin.x + (mBefore.x - delegate.tAnchorScreen.x),
                                       y: delegate.tAnchorOrigin.y + (mBefore.y - delegate.tAnchorScreen.y))
                check("【页面路径】二次移动后仍满足锚点+位移公式", abs(origin2.x - expected.x) < 3 && abs(origin2.y - expected.y) < 3,
                      "期望=\(expected) 实得=\(origin2)")
                js("window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0}));'ok'") { _ in
                    after(0.45) {
                        check("【页面路径】抬起后退出拖动态", !delegate.tArmed, "armed=\(delegate.tArmed)")
                        check("【页面路径】抬起后移除事件监视器", !delegate.tMonitor, "monitor=\(delegate.tMonitor)")
                        step8_release()
                    }
                }
            }
        }
    }
}

/// 松手后窗口不应再被移动
func step8_release() {
    let origin3 = delegate.window.frame.origin
    warpThen(NSPoint(x: topBlank.x + 320, y: topBlank.y + 120)) {
        js("window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,button:0}));'ok'") { _ in
            after(0.5) {
                check("【页面路径】拖动结束后窗口不再移动", origin3 == delegate.window.frame.origin,
                      "松手前=\(origin3) 松手后=\(delegate.window.frame.origin)")
                step9_nativePath()
            }
        }
    }
}

/// 路径 B：原生事件监视器驱动（系统级鼠标事件 → 监视器 → 窗口跟手）
func step9_nativePath() {
    delegate.window.setFrame(FIXED, display: true)
    focusApp { _ in
        warpThen(topBlank) {
            let origin0 = delegate.window.frame.origin
            postAppMouse(.leftMouseDown, topBlank)
            after(0.5) {
                check("【原生路径】系统级按下触发拖动", delegate.tArmed, "armed=\(delegate.tArmed)")
                check("【原生路径】监视器已装载", delegate.tMonitor, "monitor=\(delegate.tMonitor)")
                guard delegate.tArmed else { step10_button(); return }
                check("【原生路径】锚点=按下时真实光标位置", abs(delegate.tAnchorScreen.x - topBlank.x) < 3 && abs(delegate.tAnchorScreen.y - topBlank.y) < 3,
                      "anchor=\(delegate.tAnchorScreen) 光标=\(topBlank)")
                let target = NSPoint(x: topBlank.x + 150, y: topBlank.y + 80)
                warpThen(target) {
                    postAppMouse(.leftMouseDragged, target)
                    after(0.5) {
                        let origin1 = delegate.window.frame.origin
                        let dx = origin1.x - origin0.x
                        let dy = origin1.y - origin0.y
                        check("【原生路径】系统级拖动使窗口位移", abs(dx - 150) < 3 && abs(dy - 80) < 3,
                              "origin0=\(origin0) origin1=\(origin1) 期望(+150,+80) 实际(+\(Int(dx)),+\(Int(dy)))")
                        postAppMouse(.leftMouseUp, target)
                        after(0.45) {
                            check("【原生路径】系统级抬起结束拖动", !delegate.tArmed, "armed=\(delegate.tArmed)")
                            check("【原生路径】抬起后移除监视器", !delegate.tMonitor, "monitor=\(delegate.tMonitor)")
                            step10_button()
                        }
                    }
                }
            }
        }
    }
}

/// 负例：顶栏按钮按下不触发拖动，按钮上拖动也不移动窗口
func step10_button() {
    delegate.window.setFrame(FIXED, display: true)
    focusApp { _ in
        warpThen(btnPoint) {
            let origin0 = delegate.window.frame.origin
            js("(function(){var b=document.getElementById('resetAll');var r=b.getBoundingClientRect();b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,clientX:r.width/2,clientY:r.height/2,button:0}));return 'ok';})()") { _ in
                after(0.45) {
                    check("【负例】顶栏按钮按下不触发拖动", !delegate.tArmed, "armed=\(delegate.tArmed)")
                    warpThen(NSPoint(x: btnPoint.x + 150, y: btnPoint.y + 30)) {
                        js("window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,button:0}));'ok'") { _ in
                            after(0.5) {
                                check("【负例】顶栏按钮上拖动不会移动窗口", origin0 == delegate.window.frame.origin,
                                      "按前=\(origin0) 按后=\(delegate.window.frame.origin)")
                                step11_done()
                            }
                        }
                    }
                }
            }
        }
    }
}

func step11_done() {
    js("(function(){var s=window.getSelection();return JSON.stringify({len:(s?s.toString().length:0)});})()") { r in
        let d = r ?? ""
        check("【负例】拖动顶栏未产生文本选中", d.contains("\"len\":0"), d)
        after(0.3) {
            T("")
            T("=== 结果：PASS \(passCount) / FAIL \(failCount) ===")
            T(failCount == 0 ? "ALL TESTS PASSED" : "THERE ARE FAILURES")
            exit(failCount == 0 ? 0 : 1)
        }
    }
}

after(2.0) { step1_pageReady() }
app.run()
