// 生成 App 图标（1024×1024 PNG），用 CoreGraphics 直接绘制。
// 用法: swift makeicon.swift <输出png路径>
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let outPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
let S: CGFloat = 1024

let cs = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(data: nil, width: Int(S), height: Int(S), bitsPerComponent: 8,
                          bytesPerRow: 0, space: cs,
                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
    fatalError("无法创建绘图上下文")
}

// 背景：圆角方块 + 靛蓝渐变
let inset: CGFloat = 64
let box = CGRect(x: inset, y: inset, width: S - inset * 2, height: S - inset * 2)
let radius: CGFloat = 224
let path = CGPath(roundedRect: box, cornerWidth: radius, cornerHeight: radius, transform: nil)
ctx.saveGState()
ctx.addPath(path)
ctx.clip()
let colors = [CGColor(red: 0.42, green: 0.42, blue: 0.98, alpha: 1),
               CGColor(red: 0.20, green: 0.18, blue: 0.72, alpha: 1)] as CFArray
if let grad = CGGradient(colorsSpace: cs, colors: colors, locations: [0, 1]) {
    ctx.drawLinearGradient(grad,
                           start: CGPoint(x: box.minX, y: box.maxY),
                           end: CGPoint(x: box.maxX, y: box.minY),
                           options: [])
}
ctx.restoreGState()

// 高光
ctx.saveGState()
ctx.addPath(path)
ctx.clip()
ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.10))
ctx.fill(CGRect(x: box.minX, y: box.midY, width: box.width, height: box.height / 2))
ctx.restoreGState()

// 图形：白色相框 + 斜线水印（对应页面里的 Logo）
ctx.saveGState()
ctx.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.95))
ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.95))
ctx.setLineWidth(34)
ctx.setLineCap(.round)

// 相框
let frame = CGRect(x: 268, y: 268, width: 488, height: 488)
ctx.addPath(CGPath(roundedRect: frame, cornerWidth: 56, cornerHeight: 56, transform: nil))
ctx.strokePath()

// 左上角的小圆
ctx.fillEllipse(in: CGRect(x: 340, y: 620, width: 72, height: 72))

// 斜向水印线
ctx.move(to: CGPoint(x: 330, y: 360))
ctx.addLine(to: CGPoint(x: 694, y: 660))
ctx.strokePath()
ctx.restoreGState()

guard let image = ctx.makeImage() else { fatalError("渲染失败") }
let url = URL(fileURLWithPath: outPath)
guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
    fatalError("无法创建 PNG")
}
CGImageDestinationAddImage(dest, image, nil)
guard CGImageDestinationFinalize(dest) else { fatalError("写入失败") }
print("已生成 \(outPath) (\(Int(S))×\(Int(S)))")
