// 窗口拖动回归测试
//
// 用法：swift desktop/dragtest.swift "dist/水印工具.app"
//
// 做法：把生产代码 desktop/main.swift 与测试尾 desktop/dragtest-tail.swift 拼成一份源码，
// 编译成临时 App 并运行，直接验证**未经改写的生产逻辑**——
// 顶栏按下 → 原生接管 → 窗口跟随光标 → 松手结束。
//
// 这样做的原因：拖动逻辑只有真正跑起来才会暴露问题。
// 上一轮就出现过「代码逻辑看起来对、但引用了不存在的 API 导致整个 App 编译不过」的情况，
// 单靠阅读代码发现不了，必须真的把它跑起来。
//
// 退出码 0 = 全部通过，1 = 有失败项。

import Foundation

let root = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()      // desktop/
    .deletingLastPathComponent()      // 项目根

let mainSwift = root.appendingPathComponent("desktop/main.swift")
let tailSwift = root.appendingPathComponent("desktop/dragtest-tail.swift")

guard FileManager.default.fileExists(atPath: mainSwift.path),
      FileManager.default.fileExists(atPath: tailSwift.path) else {
    FileHandle.standardError.write("找不到 main.swift 或 dragtest-tail.swift\n".data(using: .utf8)!)
    exit(2)
}

// 1. 取 App 包（提供 Info.plist 与页面资源），默认用 dist/水印工具.app
let appArg = CommandLine.arguments.count > 1
    ? CommandLine.arguments[1]
    : root.appendingPathComponent("dist/水印工具.app").path
let appURL = URL(fileURLWithPath: appArg)
let infoPlist = appURL.appendingPathComponent("Contents/Info.plist")
let resources = appURL.appendingPathComponent("Contents/Resources")
guard FileManager.default.fileExists(atPath: infoPlist.path),
      FileManager.default.fileExists(atPath: resources.path) else {
    FileHandle.standardError.write("App 包不完整：\(appURL.path)\n".data(using: .utf8)!)
    exit(2)
}

// 2. 拼源码：main.swift 的类定义 + 测试尾（替换掉 main.swift 末尾的启动代码）
var main = try! String(contentsOf: mainSwift, encoding: .utf8)
let tail = try! String(contentsOf: tailSwift, encoding: .utf8)
let marker = "let app = NSApplication.shared"
guard let cut = main.range(of: marker) else {
    FileHandle.standardError.write("main.swift 结构变了，找不到启动代码\n".data(using: .utf8)!)
    exit(2)
}
main = String(main[..<cut.lowerBound]) + tail

// 3. 编译
let work = URL(fileURLWithPath: NSTemporaryDirectory())
    .appendingPathComponent("wm-dragtest-\(ProcessInfo.processInfo.processIdentifier)")
try? FileManager.default.createDirectory(at: work, withIntermediateDirectories: true)
let combined = work.appendingPathComponent("combined.swift")
try! main.write(to: combined, atomically: true, encoding: .utf8)

// 4. 组装一个临时 App 包（复制页面资源与 Info.plist）
let testApp = work.appendingPathComponent("WMDragTest.app")
try! FileManager.default.createDirectory(at: testApp.appendingPathComponent("Contents/MacOS"),
                                         withIntermediateDirectories: true)
try! FileManager.default.createDirectory(at: testApp.appendingPathComponent("Contents/Resources"),
                                         withIntermediateDirectories: true)
try! FileManager.default.copyItem(at: infoPlist, to: testApp.appendingPathComponent("Contents/Info.plist"))
for f in try! FileManager.default.contentsOfDirectory(atPath: resources.path) {
    try! FileManager.default.copyItem(at: resources.appendingPathComponent(f),
                                      to: testApp.appendingPathComponent("Contents/Resources").appendingPathComponent(f))
}
try! "APPL????".write(to: testApp.appendingPathComponent("Contents/PkgInfo"), atomically: true, encoding: .utf8)

let binary = testApp.appendingPathComponent("Contents/MacOS/WatermarkTool")
print("==> 编译测试程序")
let compile = Process()
compile.executableURL = URL(fileURLWithPath: "/usr/bin/swiftc")
compile.arguments = ["-O", "-o", binary.path, combined.path]
compile.standardError = FileHandle.standardError
try! compile.run()
compile.waitUntilExit()
guard compile.terminationStatus == 0 else {
    print("❌ 编译失败（生产代码本身可能编译不过）")
    exit(1)
}

// 5. 跑起来
print("==> 运行拖动测试")
let run = Process()
run.executableURL = binary
try! run.run()
run.waitUntilExit()
let code = run.terminationStatus

// 6. 清理
try? FileManager.default.removeItem(at: work)

exit(code == 0 ? 0 : 1)
