#!/bin/bash
# 打包 macOS 桌面应用：水印工具.app + 水印工具.dmg
# 用法: ./build.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
DIST="$ROOT/dist"
APP_NAME="水印工具"
EXE_NAME="WatermarkTool"
APP="$DIST/$APP_NAME.app"
STAGE="$DIST/.stage"

echo "==> 清理"
rm -rf "$DIST"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$STAGE"

echo "==> 生成图标"
swift "$HERE/makeicon.swift" "$DIST/icon-1024.png"
ICONSET="$DIST/AppIcon.iconset"
mkdir -p "$ICONSET"
for size in 16 32 64 128 256 512; do
  sips -Z $size "$DIST/icon-1024.png" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
  d=$((size * 2))
  sips -Z $d "$DIST/icon-1024.png" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
cp "$DIST/icon-1024.png" "$ICONSET/icon_512x512@2x.png"
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$ICONSET" "$DIST/icon-1024.png"

echo "==> 编译主程序（Universal: x86_64 + arm64）"
swiftc -O -target x86_64-apple-macos12.0 -o "$DIST/.exe-x86" "$HERE/main.swift"
swiftc -O -target arm64-apple-macos12.0 -o "$DIST/.exe-arm" "$HERE/main.swift"
lipo -create "$DIST/.exe-x86" "$DIST/.exe-arm" -output "$APP/Contents/MacOS/$EXE_NAME"
rm -f "$DIST/.exe-x86" "$DIST/.exe-arm"

echo "==> 写入 Bundle 信息与资源"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"
cp "$ROOT/index.html" "$ROOT/styles.css" "$ROOT/app.js" "$APP/Contents/Resources/"

echo "==> 签名（ad-hoc）"
codesign --force --sign - --timestamp=none "$APP" 2>/dev/null
codesign --verify --deep --strict "$APP" && echo "    签名校验通过"

echo "==> 生成 DMG"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
cat > "$STAGE/安装说明.txt" <<'EOF'
水印工具 —— 安装说明

1. 把「水印工具」拖到左边的 Applications（应用程序）文件夹里。
2. 打开「应用程序」→ 双击「水印工具」。

首次打开如果提示「无法验证开发者」：
  · 右键点击 App → 选择「打开」→ 再点「打开」，即可。
  · 或者在终端执行：xattr -dr com.apple.quarantine "/Applications/水印工具.app"

导出的文件默认保存在「下载」文件夹。
EOF
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -ov -format UDZO "$DIST/$APP_NAME.dmg" >/dev/null
rm -rf "$STAGE"

echo "==> 完成"
echo "    App:  $APP"
echo "    DMG:  $DIST/$APP_NAME.dmg"
du -sh "$APP" "$DIST/$APP_NAME.dmg"
