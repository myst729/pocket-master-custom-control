#!/usr/bin/env sh
# 编译 Pocket Master Custom Control（NSH TSX 单源版）。
#
# 用法：
#   sh _build.sh              发布构建（默认，Windows 桌面包）
#   sh _build.sh --web        发布构建 Web 静态站点
#   sh _build.sh --check      仅类型检查
#   sh _build.sh --test       运行无头测试
#
# 说明：nsh CLI 在 Windows 上常装于 ~/AppData/Local/nsh/nsh/bin，不一定在 PATH。

set -e

cd "$(dirname "$0")"

# wgpu/quickjs 等宿主依赖并行编译时偶发 rustc 访问冲突，限制并行度更稳。
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"

NSH="$HOME/AppData/Local/nsh/nsh/bin/nsh.exe"
if command -v nsh >/dev/null 2>&1; then
    NSH=$(command -v nsh)
elif [ ! -f "$NSH" ]; then
    echo "错误：找不到 nsh CLI，请先安装（https://nsh.dev/）" >&2
    exit 1
fi

mode="${1:-release}"

case "$mode" in
    --check)
        echo "==> 类型检查"
        node scripts/build-help.js
        "$NSH" check
        exit 0
        ;;
    --test)
        echo "==> 无头测试"
        node scripts/build-help.js
        "$NSH" test
        exit 0
        ;;
    --web)
        echo "==> 发布构建 Web"
        node scripts/build-help.js
        "$NSH" build --release
        "$NSH" package --target web -o .nsh/out/web
        exit 0
        ;;
    release|--release)
        echo "==> 发布构建（Windows 桌面）"
        node scripts/build-help.js
        "$NSH" build --release
        "$NSH" package --target windows -o .nsh/out/windows
        exit 0
        ;;
    *)
        echo "用法：sh _build.sh [release|--release|--web|--check|--test]" >&2
        exit 1
        ;;
esac
