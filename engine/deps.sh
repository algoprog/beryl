#!/bin/zsh
# SPDX-License-Identifier: AGPL-3.0
# Fetches what the engine is made with, checks it (deps.sha256) and builds it, once: FFmpeg, dav1d, whisper.cpp and llama.cpp into engine/deps,
# which takes about 5 minutes, and the converted models (75 MB) into engine/resources/models. build.sh calls this by itself.
#   Needs Xcode's command line tools with the Metal toolchain (xcodebuild -downloadComponent MetalToolchain) and python3.
set -e; setopt null_glob; cd "${0:A:h}"; E=$PWD; D=${LADA_DEPS:-$E/deps}; export MACOSX_DEPLOYMENT_TARGET=15.0; J=$(sysctl -n hw.ncpu)
fetch() { curl -fsSL --retry 3 -o ${1:t} $1; echo "$(awk -v f=$2 '$2 == f { print $1 }' $E/deps.sha256)  ${1:t}" | shasum -a 256 -c -; tar xf ${1:t}; } # address, name in deps.sha256
W=""; clean() { [ -z "$W" ] || rm -rf $W; W=""; }; trap clean EXIT; work() { clean; W=$(mktemp -d); cd $W; }

M=core-ml-1 # the models as docs/building.md converts them
if [ "$(cat resources/models/version 2>/dev/null)" != $M ]; then work; fetch https://huggingface.co/algoprog/beryl-models/resolve/v1/$M.tar.gz $M.tar.gz; mkdir -p $E/resources; rm -rf $E/resources/models; mv models $E/resources/; cd $E; clean; fi
if [ ! -f $D/lib/ffmpeg-9.1-web ]; then # (its last words: it can also read from this computer's own address, where the app passes on videos from the web)
  work; mkdir -p $D; fetch https://downloads.videolan.org/pub/videolan/dav1d/1.5.5/dav1d-1.5.5.tar.xz dav1d-1.5.5.tar.xz; fetch https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz ffmpeg-9.1.tar.xz
  python3 -m venv v; v/bin/pip -q install meson ninja pkgconf; P=$PATH; export PATH=$W/v/bin:$PATH
  (cd dav1d-1.5.5; meson setup b --prefix=$D --buildtype=release --default-library=static -Denable_tools=false -Denable_tests=false >/dev/null; ninja -C b install >/dev/null)
  cd ffmpeg-9.1; PKG_CONFIG_PATH=$D/lib/pkgconfig ./configure --prefix=$D --pkg-config=pkgconf --pkg-config-flags=--static --cc=clang --enable-static --disable-shared --disable-programs --disable-doc --disable-debug \
    --enable-gpl --enable-version3 --enable-videotoolbox --enable-audiotoolbox --enable-libdav1d --disable-avdevice --disable-avfilter --disable-protocols --enable-protocol=file,crypto,data,http,tcp --disable-encoders \
    --enable-encoder=h264_videotoolbox,hevc_videotoolbox,prores_videotoolbox,aac,aac_at,alac,flac,pcm_s16le,movtext,subrip,ass,mjpeg,png --extra-cflags=-mmacosx-version-min=15.0 >conf.log || { tail -20 conf.log; exit 1; }
  make -j$J >make.log 2>&1 || { grep error make.log | head; exit 1; }; make install >/dev/null; touch $D/lib/ffmpeg-9.1-web; export PATH=$P; cd $E; clean
fi
# Each of these two comes with a version of ggml of its own, so they are kept apart, and used by a program each.
for x in "whisper 1.9.6" "llama 1.2.0"; do
  n=${x% *} v=${x#* }; [ ! -f $D/$n/lib$n.a ] || continue; work; fetch https://github.com/ggml-org/$n.cpp/archive/refs/tags/v$v.tar.gz $n.cpp-$v.tar.gz; python3 -m venv v; v/bin/pip -q install cmake ninja; up=${(U)n}
  PATH=$W/v/bin:$PATH cmake -S $n.cpp-$v -B b -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 -DCMAKE_OSX_ARCHITECTURES=arm64 -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DGGML_METAL_EMBED_LIBRARY=OFF -DGGML_METAL_NDEBUG=ON \
    -D${up}_BUILD_TESTS=OFF -D${up}_BUILD_SERVER=OFF -D${up}_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_OPENSSL=OFF >cmake.log 2>&1 || { tail -20 cmake.log; exit 1; }
  PATH=$W/v/bin:$PATH ninja -C b $n ggml-metal-lib >ninja.log 2>&1 || { tail -20 ninja.log; exit 1; }; mkdir -p $D/$n; cp $n.cpp-$v/include/*.h $n.cpp-$v/ggml/include/*.h b/src/lib$n.a b/ggml/src/**/*.a b/bin/*.metallib $D/$n/; cd $E; clean
done
