#!/usr/bin/env bash
set -euo pipefail

source_dir=$1
build_dir=$2
prefix=$3
arch=$4
shift 4

if ! command -v brew >/dev/null; then
  printf '%s\n' '构建 libmpv 需要 Homebrew。' >&2
  exit 1
fi
if ! xcrun --find clang >/dev/null || ! xcrun --find swiftc >/dev/null; then
  printf '%s\n' '构建 libmpv 需要 Xcode Command Line Tools，可用 xcode-select --install 安装。' >&2
  exit 1
fi

formulae=(meson ninja pkgconf ffmpeg libass libplacebo)
missing=()
for formula in "${formulae[@]}"; do
  if ! brew list --versions "$formula" >/dev/null; then
    missing+=("$formula")
  fi
done
if (( ${#missing[@]} > 0 )); then
  HOMEBREW_NO_ASK=1 brew install "${missing[@]}" </dev/null
fi

brew_prefix=$(brew --prefix)
export PATH="$brew_prefix/bin:$PATH"
ffmpeg_prefix=$(brew --prefix ffmpeg)
libass_prefix=$(brew --prefix libass)
libplacebo_prefix=$(brew --prefix libplacebo)
export PKG_CONFIG_PATH="$ffmpeg_prefix/lib/pkgconfig:$libass_prefix/lib/pkgconfig:$libplacebo_prefix/lib/pkgconfig:$brew_prefix/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"

# Node、Homebrew 和生成的 dylib 必须是同一架构。Rosetta 下也采用 Node 的架构。
if [[ "$arch" == x64 ]]; then
  arch=x86_64
fi
if ! lipo -verify_arch "$arch" "$ffmpeg_prefix/lib/libavcodec.dylib"; then
  printf '%s\n' "Homebrew FFmpeg 的架构与构建目标 $arch 不匹配。" >&2
  exit 1
fi

if [[ ! -f "$build_dir/build.ninja" ]]; then
  # macOS 剪贴板实现会引用 Swift 生成的 osdep/mac/swift.h，动态库也需要启用 Swift。
  meson setup "$build_dir" "$source_dir" --prefix="$prefix" --buildtype=release --wrap-mode=nofallback \
    "-Dc_args=-arch $arch" "-Dc_link_args=-arch $arch" \
    -Dcoreaudio=enabled -Dswift-build=enabled "$@"
fi
meson compile -C "$build_dir"
rm -rf -- "$prefix"
meson install -C "$build_dir" --no-rebuild
lipo -verify_arch "$arch" "$prefix/lib/libmpv.dylib"
otool -L "$prefix/lib/libmpv.dylib"
