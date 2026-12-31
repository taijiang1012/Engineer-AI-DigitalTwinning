#!/bin/sh
# Keep the final invocation last. An interrupted curl | sh must not start setup.
main() {
    set -eu
    umask 077
    fail() { printf '%s\n' "$1" >&2; exit 1; }
    verified() {
        [ -f "$1" ] && digest=$(shasum -a 256 < "$1") && [ "${digest%% *}" = "$sha" ]
    }
    download() {
        curl -q -fsSL --proto "$1" --retry 2 --connect-timeout 20 --max-time 300 -o "$2" "$3"
    }

    version=0.14.0
    case "$(uname -m)" in
        arm64) arch=aarch64; sha=9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1 ;;
        x86_64) arch=x86_64; sha=07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45 ;;
        *) fail 'Unsupported Mac / 不支持此 Mac' ;;
    esac
    site=https://smartbridge-michigan-lab.thankfulolive16.chatgpt.site
    protocol='=https'
    archive=
    if [ "${SMARTBRIDGE_TEST_NO_STARTUP:-}" = 1 ] && [ -n "${SMARTBRIDGE_TEST_PORT:-}" ]; then
        case "${SMARTBRIDGE_TEST_SITE:-}" in
            http://127.0.0.1:*) site=$SMARTBRIDGE_TEST_SITE; protocol='=http' ;;
        esac
        archive=${SMARTBRIDGE_TEST_UV_ARCHIVE:-}
    fi

    root="$HOME/.local/share/Engineer-AI-DigitalTwinning"
    mkdir -p "$root" || fail 'Cannot create assistant folder / 无法创建助手目录'
    tmp=$(mktemp -d "$root/install.XXXXXXXX") || fail 'Cannot create temporary folder / 无法创建临时目录'
    trap 'rm -rf "$tmp"' 0
    trap 'exit 1' 1 2 15

    printf '%s\n' 'Checking uv / 正在检查 uv'
    name="uv-$arch-apple-darwin"
    cache="$root/$name-$version.tar.gz"
    if [ -n "$archive" ]; then
        verified "$archive" || fail 'uv checksum mismatch / uv 校验失败'
    elif ! verified "$cache"; then
        download '=https' "$tmp/uv.tar.gz" "https://github.com/astral-sh/uv/releases/download/$version/$name.tar.gz" ||
            fail 'Cannot download uv. Check your network / uv 下载失败，请检查网络'
        verified "$tmp/uv.tar.gz" || fail 'uv checksum mismatch / uv 校验失败'
        mv "$tmp/uv.tar.gz" "$cache"
    fi
    tar -xzf "${archive:-$cache}" -C "$tmp" "$name/uv" || fail 'Cannot extract uv / 无法解压 uv'
    uv="$tmp/$name/uv"

    printf '%s\n' 'Setting up private Python 3.12 / 正在配置独立的 Python 3.12'
    unset PYTHONHOME PYTHONPATH VIRTUAL_ENV
    export UV_PYTHON_INSTALL_DIR="$root/python" UV_CACHE_DIR="$root/uv-cache"
    "$uv" python install --no-config --no-bin 3.12 ||
        fail 'Cannot install Python. Check your network / Python 安装失败，请检查网络'
    python=$("$uv" python find --no-config --no-project --system --managed-python 3.12) ||
        fail 'Cannot locate private Python / 找不到独立的 Python'

    printf '%s\n' 'Starting the assistant installer / 正在启动本机助手安装程序'
    if [ "${1:-}" = --bundled ]; then
        payload=$(dirname "$0")
        shift
    else
        download "$protocol" "$tmp/assistant.zip" "$site/abaqus/local-assistant.zip" ||
            fail 'Cannot download assistant. Check your network / 助手下载失败，请检查网络'
        unzip -q "$tmp/assistant.zip" -d "$tmp" || fail 'Cannot extract assistant / 助手解压失败'
        payload="$tmp/Engineer-AI-Assistant"
        set -- --from-site
    fi
    "$python" -Es "$payload/install.py" "$@"
}
main "$@"
