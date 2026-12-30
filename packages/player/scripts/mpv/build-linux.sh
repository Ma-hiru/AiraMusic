#!/usr/bin/env bash
set -euo pipefail

helper_dir=$1
prefix=$2
shift 2

for tool in cc c++ make meson ninja pkg-config python3 nasm autoconf automake libtoolize; do
  if ! command -v "$tool" >/dev/null; then
    printf '%s\n' "缺少 Linux 构建工具 $tool。Debian/Ubuntu 可安装 build-essential meson ninja-build pkg-config python3 nasm autoconf automake libtool。" >&2
    exit 1
  fi
done
if ! pkg-config --print-errors --exists alsa fontconfig freetype2 fribidi harfbuzz gnutls; then
  printf '%s\n' '缺少 Linux 开发库。Debian/Ubuntu 可安装 libasound2-dev libfontconfig-dev libfreetype-dev libfribidi-dev libharfbuzz-dev libgnutls28-dev。' >&2
  exit 1
fi

cd "$helper_dir"
jobs=$(getconf _NPROCESSORS_ONLN)

# 复用 mpv-build 的静态依赖构建步骤。固定 TLS 后端，保证 FFmpeg 支持 HTTPS。
printf '%s\n' --enable-gnutls --disable-programs > ffmpeg_options
# mpv-build 的 mpv-config 已指定 release，mpv_options 只传其余构建选项。
printf '%s\n' "$@" "--prefix=$prefix" -Dalsa=enabled > mpv_options
if [[ ! -f .dependencies-ready ]]; then
  git -C libplacebo submodule update --init --recursive --depth=1
  scripts/libplacebo-config
  scripts/libplacebo-build "-j$jobs"
  scripts/libass-config
  scripts/libass-build "-j$jobs"
  scripts/ffmpeg-config
  scripts/ffmpeg-build "-j$jobs"
  touch .dependencies-ready
fi

if [[ ! -f mpv/build/build.ninja ]]; then
  scripts/mpv-config
fi
scripts/mpv-build "-j$jobs"
rm -rf -- "$prefix"
./install --no-rebuild
ldd "$prefix/lib/libmpv.so"
