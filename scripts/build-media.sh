#!/usr/bin/env bash
# Build the two standalone LGPL executables used by the native media boundary.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
target="${1:?pass the Rust target triple}"
archive="${2:?pass the FFmpeg source archive}"
case "$target" in
  x86_64-pc-windows-msvc) suffix=.exe; target_flags=(--arch=x86_64 --target-os=mingw32 --extra-ldexeflags=-static) ;;
  universal-apple-darwin)
    for arch in aarch64 x86_64; do
      bash "$root/scripts/build-media.sh" "$arch-apple-darwin" "$archive"
    done
    for tool in ffmpeg ffprobe; do
      base="$root/src-tauri/.tooling/media-bin/plumb-$tool"
      lipo -create "$base-aarch64-apple-darwin" "$base-x86_64-apple-darwin" -output "$base-$target"
    done
    exit 0 ;;
  aarch64-apple-darwin|x86_64-apple-darwin)
    suffix=
    arch="${target%%-*}"
    cpu="${arch/aarch64/arm64}"
    export MACOSX_DEPLOYMENT_TARGET=13.0
    target_flags=(--arch="$arch" --target-os=darwin "--extra-cflags=-arch $cpu" "--extra-ldflags=-arch $cpu")
    if [[ "$(uname -m)" != "$cpu" ]]; then target_flags+=(--enable-cross-compile); fi
    ;;
  x86_64-unknown-linux-gnu) suffix=; target_flags=(--arch=x86_64 --target-os=linux) ;;
  *) printf 'Unsupported media build target %s\n' "$target" >&2; exit 1 ;;
esac
archive="$(cd "$(dirname "$archive")" && pwd)/$(basename "$archive")"
version=8.1.4
node --input-type=module - "$archive" <<'JS'
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const hash = createHash("sha256").update(readFileSync(process.argv[2])).digest("hex");
if (hash !== "8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac")
  throw Error("FFmpeg source archive checksum mismatch");
JS

stage="$root/.tooling/media-build-$target"
if [ -e "$stage" ]; then
  printf 'Choose a clean build directory by moving %s aside\n' "$stage" >&2
  exit 1
fi
mkdir -p "$stage" "$root/src-tauri/.tooling/media-bin" "$root/src-tauri/.tooling/media-notices"
# Windows build runs in a MinGW-w64 shell. The shipped helper has its own
# executable ABI and communicates with the MSVC app using standard handles.
tar -xf "$archive" -C "$stage" --strip-components=1
cd "$stage"
./configure "${target_flags[@]}" \
  --cc="${CC:-cc}" --ar="${AR:-ar}" --nm="${NM:-nm}" --ranlib="${RANLIB:-ranlib}" --strip="${STRIP:-strip}" \
  --disable-everything --disable-autodetect --disable-network --disable-shared \
  --enable-static --disable-gpl --disable-nonfree --disable-version3 \
  --disable-doc --disable-debug --disable-x86asm --disable-ffplay \
  --enable-ffmpeg --enable-ffprobe \
  --enable-protocol=fd,pipe \
  --enable-demuxer=aac,avi,flac,matroska,mov,mp3,ogg,wav \
  --enable-decoder=aac,ac3,eac3,alac,flac,mp3,opus,vorbis,pcm_* \
  --enable-parser=aac,ac3,flac,mpegaudio,opus,vorbis \
  --enable-filter=asetpts,aresample,aformat \
  --enable-encoder=aac,pcm_s16le --enable-muxer=ipod,pcm_s16le
"${MAKE:-make}" -j"${PLUMB_MEDIA_JOBS:-2}" "ffmpeg$suffix" "ffprobe$suffix"
for tool in ffmpeg ffprobe; do
  cp "$tool$suffix" "$root/src-tauri/.tooling/media-bin/plumb-$tool-$target$suffix"
done
cp COPYING.LGPLv2.1 "$root/src-tauri/.tooling/media-notices/FFmpeg-LGPL-2.1.txt"
printf 'FFmpeg %s corresponding source: https://ffmpeg.org/releases/ffmpeg-%s.tar.xz\n' \
  "$version" "$version" > "$root/src-tauri/.tooling/media-notices/FFmpeg-source.txt"
