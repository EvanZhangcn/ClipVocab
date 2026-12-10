#!/usr/bin/env bash
# 打包 ClipVocab：生成 dist/ClipVocab-v<version>.zip。
# 同一个 zip 在 Chrome / Edge、Windows / macOS 上都能用（解压后「加载已解压的扩展程序」）。
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
ext="$root/extension"
manifest="$ext/manifest.json"

version="$(sed -nE 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' "$manifest" | head -n 1)"
if [ -z "$version" ]; then
  echo "✗ 在 $manifest 里找不到 version" >&2
  exit 1
fi

# manifest 里引用的文件都得存在，否则浏览器会拒绝加载。
missing=0
while IFS= read -r f; do
  if [ ! -f "$ext/$f" ]; then
    echo "✗ manifest.json 引用的文件不存在：extension/$f" >&2
    missing=1
  fi
done < <(grep -oE '"[^"]+\.(js|css|html|png)"' "$manifest" | tr -d '"' | sort -u)
[ "$missing" -eq 0 ] || exit 1

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

pkg="$stage/ClipVocab"
mkdir -p "$pkg"
cp -R "$ext/." "$pkg/"
cp "$root/docs/安装说明.md" "$root/docs/使用说明.md" "$pkg/"
find "$stage" \( -name '.DS_Store' -o -name '._*' \) -delete

mkdir -p "$root/dist"
out="$root/dist/ClipVocab-v$version.zip"
rm -f "$out"

# 用 Python 打包，让中文文件名在 Windows 的「全部解压缩」里也不会乱码（会写入 UTF-8 文件名标记）。
# 没有 Python 时退回系统自带的 zip。
if command -v python3 >/dev/null 2>&1; then
  python3 -I - "$stage" "$out" <<'PY'
import os, sys, zipfile
stage, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for dirpath, dirnames, filenames in os.walk(stage):
        dirnames.sort()
        for name in sorted(filenames):
            full = os.path.join(dirpath, name)
            z.write(full, os.path.relpath(full, stage))
PY
else
  (cd "$stage" && zip -qrX "$out" ClipVocab)
fi

echo "✓ 已生成 dist/ClipVocab-v$version.zip（Chrome / Edge、Windows / Mac 通用）"
