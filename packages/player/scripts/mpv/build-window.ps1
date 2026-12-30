#Requires -Version 7.3
param(
    [Parameter(Mandatory)] [string] $SourceDir,
    [Parameter(Mandatory)] [string] $BuildDir,
    [Parameter(Mandatory)] [string] $Prefix,
    [Parameter(Mandatory)] [ValidateSet("x64", "arm64")] [string] $Architecture,
    [Parameter(Mandatory)] [string] $ConfigFile
)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $true
Set-StrictMode -Version Latest

$vcArch = if ($Architecture -eq "x64") { "amd64" } else { "arm64" }
if ($env:VSCMD_ARG_TGT_ARCH -notin @($vcArch, $Architecture)) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio/Installer/vswhere.exe"
    if (!(Test-Path -LiteralPath $vswhere)) {
        throw "Install Visual Studio Build Tools with Clang, CMake Tools, and the Windows SDK."
    }
    $vswhereArgs = @("-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Llvm.Clang",
        "-find", "Common7\Tools\Launch-VsDevShell.ps1")
    $devShell = & $vswhere @vswhereArgs
    if (!$devShell) {
        throw "Could not find a Visual Studio developer shell with Clang installed."
    }
    & $devShell -Arch $vcArch -HostArch $vcArch -SkipAutomaticLocation | Out-Null
}

$tools = @("clang", "clang++", "lld-link", "llvm-rc", "meson", "ninja")
if ($Architecture -eq "x64") {
    $tools += "nasm"
}
foreach ($tool in $tools) {
    if (!(Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "Missing libmpv build tool: $tool."
    }
}

$triplet = if ($Architecture -eq "x64") { "x86_64-pc-windows-msvc" } else { "aarch64-pc-windows-msvc" }
$env:CC = "clang --target=$triplet"
$env:CXX = "clang++ --target=$triplet"
$env:CC_LD = "lld-link"
$env:CXX_LD = "lld-link"
$env:WINDRES = "llvm-rc"

$config = Get-Content -LiteralPath $ConfigFile -Raw | ConvertFrom-Json -AsHashtable
$subprojects = Join-Path $SourceDir "subprojects"
if (!(Test-Path -LiteralPath (Join-Path $BuildDir "build.ninja"))) {
    New-Item -Path $subprojects -ItemType Directory -Force | Out-Null

    # 固定 WrapDB 的版本。先下载到临时文件，失败重试时不会复用未下载完整的 wrap。
    foreach ($name in $config.windows.wraps.Keys) {
        $version = $config.windows.wraps[$name]
        $wrap = Join-Path $subprojects "$name.wrap"
        if (!(Test-Path -LiteralPath $wrap)) {
            Invoke-WebRequest -Uri "https://wrapdb.mesonbuild.com/v2/${name}_$version/$name.wrap" -OutFile "$wrap.tmp"
            Move-Item -LiteralPath "$wrap.tmp" -Destination $wrap
        }
    }

    # mpv 要求多个 FFmpeg 组件。显式声明它们由同一个 Meson 子项目提供。
    $ffmpeg = $config.windows.ffmpeg
    @"
[wrap-git]
url = $($ffmpeg.url)
revision = $($ffmpeg.revision)
depth = 1
[provide]
libavcodec = libavcodec_dep
libavdevice = libavdevice_dep
libavfilter = libavfilter_dep
libavformat = libavformat_dep
libavutil = libavutil_dep
libswresample = libswresample_dep
libswscale = libswscale_dep
"@ | Set-Content -LiteralPath (Join-Path $subprojects "ffmpeg.wrap")

    foreach ($name in @("libass", "libplacebo")) {
        $source = $config[$name]
        @"
[wrap-git]
url = $($source.url)
revision = $($source.revision)
depth = 1
clone-recursive = true
[provide]
dependency_names = $name
"@ | Set-Content -LiteralPath (Join-Path $subprojects "$name.wrap")
    }

    $mesonOptions = $config.mesonOptions
    # 依赖静态链接到 libmpv，FFmpeg 的 Schannel 提供 HTTPS 播放所需的 TLS 支持。
    $windowsOptions = @(
        "--buildtype=release",
        "--wrap-mode=forcefallback",
        "-Dwasapi=enabled",
        "-Dlibcurl=disabled",
        "-Dsubrandr=disabled",
        "-Dffmpeg:default_library=static",
        "-Dffmpeg:gpl=enabled",
        "-Dffmpeg:schannel=enabled",
        "-Dffmpeg:programs=disabled",
        "-Dffmpeg:tests=disabled",
        "-Dffmpeg:zlib=enabled",
        "-Dlibass:default_library=static",
        "-Dlibass:directwrite=enabled",
        "-Dlibass:fontconfig=disabled",
        "-Dlibplacebo:default_library=static",
        "-Dlibplacebo:demos=false",
        "-Dlibplacebo:vulkan=disabled",
        "-Dlibplacebo:d3d11=disabled",
        "-Dfreetype2:default_library=static",
        "-Dfreetype2:harfbuzz=disabled",
        "-Dfribidi:default_library=static",
        "-Dharfbuzz:default_library=static",
        "-Dlibpng:default_library=static",
        "-Dzlib:default_library=static",
        "-Dexpat:default_library=static"
    )
    & meson setup $BuildDir $SourceDir "--prefix=$Prefix" @mesonOptions @windowsOptions
}
& meson compile -C $BuildDir
if (Test-Path -LiteralPath $Prefix) {
    Remove-Item -LiteralPath $Prefix -Recurse -Force
}
& meson install -C $BuildDir --no-rebuild --skip-subprojects

$importLibrary = Join-Path $Prefix "lib/mpv.lib"
if (!(Test-Path -LiteralPath $importLibrary)) {
    # 某些 Meson 版本只把 .lib 放在构建目录。rsmpv-sys 在 lib 目录按 mpv.lib 查找。
    Copy-Item -LiteralPath (Join-Path $BuildDir "mpv.lib") -Destination $importLibrary
}
