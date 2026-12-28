#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0
# Fetches what the engine is made with, checks it (deps.sha256) and builds it, once, into engine/deps; and the converted models into
# engine/resources/models. build.sh calls this by itself. What it needs:
#   macOS    Xcode's command line tools with the Metal toolchain (xcodebuild -downloadComponent MetalToolchain) and python3. Takes about 5 minutes, on
#            a Mac with an Intel chip 20.
#   Linux    sudo apt install g++ make nasm unzip python3-venv zlib1g-dev libbz2-dev libvulkan-dev   (Ubuntu 22.04 or newer; about 25 minutes)
#   Windows  the CLANG64 shell of MSYS2 (msys2.org), and in it: pacman -S make diffutils unzip python mingw-w64-clang-x86_64-{clang,lld,llvm-tools,cmake,ninja,meson,nasm,pkgconf,zlib,bzip2,vulkan-loader}
set -eo pipefail; cd "$(dirname "$0")"; E=$PWD; D=${LADA_DEPS:-$E/deps}; T=""; trap '[ -z "$T" ] || rm -rf "$T"' EXIT
case $(uname -s) in Darwin) sys=mac J=$(sysctl -n hw.ncpu); export MACOSX_DEPLOYMENT_TARGET=15.0;; Linux) sys=linux J=$(nproc);; *_NT*) sys=windows J=$(nproc); export CC=clang CXX=clang++ AR=llvm-ar RANLIB=llvm-ranlib STRIP=llvm-strip NM=llvm-nm;; *) echo "Beryl's engine runs on macOS, Linux and Windows."; exit 1;; esac
vulkan=1; [ "$sys-$(uname -m)" != mac-arm64 ] || vulkan="" # Apple's own chips do without Vulkan, x264 and x265

say() { echo "==> $*"; }
work() { [ -z "$T" ] || rm -rf "$T"; T=$(mktemp -d); cd "$T"; } # an empty folder for the next part
fetch() { # address, name in deps.sha256
  curl -fsSL --retry 3 -o "$2" "$1"; local sum; sum=$(awk -v f="$2" '$2 == f { print $1 }' "$E/deps.sha256"); [ -n "$sum" ] || { echo "$2 is not in deps.sha256"; exit 1; }
  if command -v sha256sum >/dev/null; then echo "$sum  $2" | sha256sum -c -; else echo "$sum  $2" | shasum -a 256 -c -; fi; case $2 in *.zip) unzip -q "$2" -d "${2%.zip}";; *) tar xf "$2";; esac
}
quiet() { "$@" >log 2>&1 || { grep -m 20 -B 2 -A 6 -iE "error|undefined" log || true; tail -40 log; exit 1; }; } # its words only when it fails
tools() { # what builds things, in a folder of its own; on Windows from MSYS2
  if [ $sys != windows ] && [ -z "$TOOLS" ]; then TOOLS=$(mktemp -d); trap 'rm -rf "$TOOLS"; [ -z "$T" ] || rm -rf "$T"' EXIT; python3 -m venv "$TOOLS"; "$TOOLS/bin/pip" -q install meson==1.13.1 ninja==1.13.2 cmake==4.5.1 pkgconf; export PATH=$TOOLS/bin:$PATH; fi
  if [ -n "$vulkan" ] && [ $sys = mac ] && ! command -v nasm >/dev/null; then say nasm; work; fetch https://www.nasm.us/pub/nasm/releasebuilds/2.16.03/nasm-2.16.03.tar.xz nasm-2.16.03.tar.xz; cd nasm-2.16.03; quiet ./configure; quiet make -j$J nasm; cp nasm "$TOOLS/bin/"; fi
}

# ---- models ---------------------------------------------------------------------------------------------------------------------------

[ -n "$vulkan" ] && M=vulkan-1 tag=v2 || M=core-ml-1 tag=v1 # as docs/building.md converts them
if [ "$(cat resources/models/version 2>/dev/null)" != $M ]; then say "models"; work; fetch https://huggingface.co/algoprog/beryl-models/resolve/$tag/$M.tar.gz $M.tar.gz; mkdir -p "$E/resources"; rm -rf "$E/resources/models"; mv models "$E/resources/"; cd "$E"; fi

# ---- FFmpeg ---------------------------------------------------------------------------------------------------------------------------

done=$D/lib/ffmpeg-9.1-web # (its last word: it can also read from this computer's own address, where the app passes on videos from the web)
if [ ! -f "$done" ]; then
  tools; mkdir -p "$D"; more=(); encoders=aac,alac,flac,pcm_s16le,movtext,subrip,ass,mjpeg,png; export PKG_CONFIG_PATH=$D/lib/pkgconfig
  say dav1d; work; fetch https://downloads.videolan.org/pub/videolan/dav1d/1.5.5/dav1d-1.5.5.tar.xz dav1d-1.5.5.tar.xz; cd dav1d-1.5.5; quiet meson setup b --prefix="$D" --libdir=lib --buildtype=release --default-library=static -Denable_tools=false -Denable_tests=false; quiet ninja -C b install
  if [ -n "$vulkan" ]; then
    say x264; work; fetch https://code.videolan.org/videolan/x264/-/archive/b35605ace3ddf7c1a5d67a2eb553f034aef41d55/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz x264-b35605a.tar.gz; cd x264-*/; o=(); [ $sys != windows ] || o=(--host=x86_64-w64-mingw32); quiet ./configure --prefix="$D" --enable-static --enable-pic --disable-cli "${o[@]}"; quiet make -j$J install
    say x265; work; fetch https://bitbucket.org/multicoreware/x265_git/downloads/x265_4.2.tar.gz x265_4.2.tar.gz; o=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DENABLE_SHARED=OFF -DENABLE_CLI=OFF -DENABLE_PIC=ON -DENABLE_SVE2=OFF) # one library for 8 bits and one for 10, made into one (SVE2 needs a newer compiler)
    quiet cmake -S x265_4.2/source -B b10 "${o[@]}" -DHIGH_BIT_DEPTH=ON -DEXPORT_C_API=OFF; quiet ninja -C b10; quiet cmake -S x265_4.2/source -B b8 "${o[@]}" -DLINKED_10BIT=ON -DEXTRA_LIB=x265_main10 -DCMAKE_INSTALL_PREFIX="$D"; quiet ninja -C b8 install
    a=libx265.a; [ -f b8/$a ] || a=x265-static.lib; cp "b10/$a" ten.a; cp "b8/$a" eight.a; if [ $sys = mac ]; then libtool -static -o both.a eight.a ten.a; else printf 'CREATE both.a\nADDLIB eight.a\nADDLIB ten.a\nSAVE\nEND\n' | ${AR:-ar} -M; ${RANLIB:-ranlib} both.a; fi; cp both.a "$D/lib/libx265.a"
    more+=(--disable-autodetect --enable-zlib --enable-bzlib --enable-libx264 --enable-libx265); encoders+=,libx264,libx265,prores_ks
    if [ $sys != mac ] && [ "$(uname -m)" = x86_64 ]; then # the encoders in graphics chips: only their descriptions are needed, the driver brings the rest
      say "NVENC and AMF"; work; fetch https://github.com/FFmpeg/nv-codec-headers/releases/download/n12.1.14.1/nv-codec-headers-12.1.14.1.tar.gz nv-codec-headers-12.1.14.1.tar.gz; quiet make -C nv-codec-headers-12.1.14.1 PREFIX="$D" install
      fetch https://github.com/GPUOpen-LibrariesAndSDKs/AMF/releases/download/v1.5.2/AMF-headers-v1.5.2.tar.gz AMF-headers-v1.5.2.tar.gz; rm -rf "$D/include/AMF"; mv "$(find . -type d -name AMF | head -1)" "$D/include/"; more+=(--enable-ffnvcodec --enable-nvenc --enable-amf); encoders+=,h264_nvenc,hevc_nvenc,h264_amf,hevc_amf
    fi
    [ $sys != windows ] || { more+=(--target-os=mingw64 --arch=x86_64 --enable-mediafoundation --enable-w32threads --disable-pthreads --ar=llvm-ar --nm=llvm-nm --ranlib=llvm-ranlib --strip=llvm-strip --extra-ldflags=-static); encoders+=,h264_mf,hevc_mf; }
  fi
  [ $sys != mac ] || { more+=(--enable-iconv --enable-videotoolbox --enable-audiotoolbox --extra-cflags=-mmacosx-version-min=15.0); encoders+=,h264_videotoolbox,hevc_videotoolbox,prores_videotoolbox,aac_at; }
  say FFmpeg; work; fetch https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz ffmpeg-9.1.tar.xz; cd ffmpeg-9.1; [ $sys = linux ] && cc=gcc || cc=clang; [ $sys = windows ] && more+=(--cxx=clang++)
  ./configure --prefix="$D" --cc=$cc --pkg-config=pkgconf --pkg-config-flags=--static --enable-static --disable-shared --enable-pic --disable-programs --disable-doc --disable-debug --enable-gpl --enable-version3 --enable-libdav1d --disable-avdevice --disable-avfilter \
    --disable-protocols --enable-protocol=file,crypto,data,http,tcp --disable-encoders --enable-encoder=$encoders "${more[@]}" >conf.log 2>&1 || { tail -20 conf.log; tail -40 ffbuild/config.log; exit 1; }
  quiet make -j$J; quiet make install; touch "$done"; cd "$E"
fi

# ---- networks on graphics chips with Vulkan ---------------------------------------------------------------------------------------------

done=$D/ncnn/20261020-prelu
if [ -n "$vulkan" ] && [ ! -f "$done" ]; then
  tools; say ncnn; work; fetch https://github.com/Tencent/ncnn/releases/download/20261020/ncnn-20261020-full-source.zip ncnn-20261020-full-source.zip; off=()
  # Only what Beryl's networks are made of.
  keep=" Concat Convolution Crop Deconvolution Flatten Input MemoryData Pooling Reshape Sigmoid Slice Softmax Split BinaryOp UnaryOp ConvolutionDepthWise Padding Permute Interp Clip ReLU PReLU Packing Cast Noop PixelShuffle DeepCopy Swish Gemm MatMul InnerProduct SDPA Scale Squeeze ExpandDims "
  for l in $(sed -n 's/^ *ncnn_add_layer(\([A-Za-z0-9_]*\).*/\1/p' ncnn-*/src/CMakeLists.txt); do case $keep in *" $l "*) ;; *) off+=("-DWITH_LAYER_$(echo "$l" | tr '[:upper:]' '[:lower:]')=OFF");; esac; done
  for x in INT8 BF16 WEIGHT_QUANT C_API PLATFORM_API PIXEL_DRAWING PIXEL_AFFINE PIXEL_ROTATE OPENMP BUILD_TOOLS BUILD_EXAMPLES BUILD_BENCHMARK BUILD_TESTS XOP AVXVNNI AVX512 ARM82DOT ARM82FP16FML ARM84BF16 ARM84I8MM ARM86SVE; do off+=(-DNCNN_$x=OFF); done
  quiet cmake -S ncnn-20261020-full-source -B b -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DCMAKE_INSTALL_PREFIX="$D/ncnn" -DCMAKE_INSTALL_LIBDIR=lib -DNCNN_VULKAN=ON -DNCNN_RUNTIME_CPU=ON "${off[@]}"; rm -rf "$D/ncnn"; quiet ninja -C b install; touch "$done"; cd "$E"
fi

done=$D/vulkan/1.4.2 # Macs have no Vulkan. MoltenVK passes it on to Metal
if [ -n "$vulkan" ] && [ $sys = mac ] && [ ! -f "$done" ]; then
  say MoltenVK; work; fetch https://github.com/KhronosGroup/MoltenVK/releases/download/v1.4.2/MoltenVK-macos.tar MoltenVK-macos.tar; rm -rf "$D/vulkan"; mkdir -p "$D/vulkan"; lipo -thin x86_64 MoltenVK/MoltenVK/dynamic/dylib/macOS/libMoltenVK.dylib -output "$D/vulkan/libMoltenVK.dylib"; touch "$done"; cd "$E"
fi

# ---- FlashVSR+, on Apple's own chips ------------------------------------------------------------------------------------------------------

done=$D/mlx/0.33.0 # (its kernels are made when they are first used: made beforehand, all that it has would be 150 MB)
if [ -z "$vulkan" ] && [ ! -f "$done" ]; then
  tools; say MLX; work; fetch https://github.com/ml-explore/mlx/archive/refs/tags/v0.33.0.tar.gz mlx-0.33.0.tar.gz; fetch https://developer.apple.com/metal/cpp/files/metal-cpp_26.zip metal-cpp_26.zip; fetch https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz json-3.11.3.tar.xz; fetch https://github.com/fmtlib/fmt/archive/refs/tags/12.1.0.tar.gz fmt-12.1.0.tar.gz; off=()
  for x in CPU GGUF SAFETENSORS TESTS EXAMPLES; do off+=(-DMLX_BUILD_$x=OFF); done
  quiet cmake -S mlx-0.33.0 -B b -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 -DMLX_METAL_JIT=ON -DMLX_USE_CCACHE=OFF "${off[@]}" -DFETCHCONTENT_FULLY_DISCONNECTED=ON "-DFETCHCONTENT_SOURCE_DIR_METAL_CPP=$T/metal-cpp_26/metal-cpp" "-DFETCHCONTENT_SOURCE_DIR_JSON=$T/json" "-DFETCHCONTENT_SOURCE_DIR_FMT=$T/fmt-12.1.0"
  quiet ninja -C b; rm -rf "$D/mlx"; mkdir -p "$D/mlx/include"; (cd mlx-0.33.0; find mlx -name '*.h' ! -path '*/kernels/*' | cpio -pdm "$D/mlx/include" 2>/dev/null); cp b/libmlx.a "$(find b -name mlx.metallib | head -1)" "$D/mlx/"; touch "$done"; cd "$E"
fi

# ---- subtitles from speech, and their translation ----------------------------------------------------------------------------------------

# Each of these two comes with a version of ggml of its own, so they are kept apart, and used by a program each.
speech=("whisper 1.9.6" "llama 1.2.0"); common=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF)
if [ $sys = mac ]; then
  [ -n "$vulkan" ] && chip=(-DCMAKE_OSX_ARCHITECTURES=x86_64 -DGGML_METAL=OFF -DGGML_SSE42=ON -DGGML_AVX=ON -DGGML_AVX2=ON -DGGML_BMI2=ON -DGGML_FMA=ON -DGGML_F16C=ON) || chip=(-DCMAKE_OSX_ARCHITECTURES=arm64 -DGGML_METAL_EMBED_LIBRARY=OFF -DGGML_METAL_NDEBUG=ON) # (their Metal is made for Apple's own chips)
  for x in "${speech[@]}"; do
    n=${x% *} v=${x#* }; [ ! -f "$D/$n/$v" ] || continue; tools; say $n; work; fetch https://github.com/ggml-org/$n.cpp/archive/refs/tags/v$v.tar.gz $n.cpp-$v.tar.gz; up=$(echo $n | tr '[:lower:]' '[:upper:]')
    quiet cmake -S $n.cpp-$v -B b "${common[@]}" -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 "${chip[@]}" -DBUILD_SHARED_LIBS=OFF -D${up}_BUILD_TESTS=OFF -D${up}_BUILD_SERVER=OFF -D${up}_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_OPENSSL=OFF
    if [ -n "$vulkan" ]; then quiet ninja -C b $n; else quiet ninja -C b $n ggml-metal-lib; fi; rm -rf "${D:?}/$n"; mkdir -p "$D/$n"; cp $n.cpp-$v/include/*.h $n.cpp-$v/ggml/include/*.h b/src/lib$n.a "$D/$n/"; [ -n "$vulkan" ] || cp b/bin/*.metallib "$D/$n/"; find b/ggml/src -name '*.a' -exec cp {} "$D/$n/" \;; touch "$D/$n/$v"; cd "$E"
  done
elif [ ! -f "$D/whisper/1.9.6" ] || [ ! -f "$D/llama/1.2.0" ]; then
  # Libraries that are looked for while the program runs: one for the graphics chip, which some computers do not have, and one for each kind of processor.
  tools; say "the compiler for Vulkan"; S=$(mktemp -d); cd "$S"; g=https://codeload.github.com
  fetch $g/google/shaderc/tar.gz/b64fd42c4a2a9d501c47aca5d3571f7673a5e9cc shaderc-b64fd42.tar.gz; fetch $g/KhronosGroup/glslang/tar.gz/e1b562a8bed273a02f30b59b66a5d499793cede5 glslang-e1b562a.tar.gz; fetch $g/KhronosGroup/SPIRV-Tools/tar.gz/ef96ed763b43b59b33b31b362f09a02b729fa1c9 SPIRV-Tools-ef96ed7.tar.gz; fetch $g/KhronosGroup/SPIRV-Headers/tar.gz/04fd3caa1e8267e4d95c806cad901181728e1006 SPIRV-Headers-04fd3ca.tar.gz
  fetch https://github.com/KhronosGroup/Vulkan-Headers/archive/refs/tags/vulkan-sdk-1.4.370.0.tar.gz Vulkan-Headers-vulkan-sdk-1.4.370.0.tar.gz; mv shaderc-*/ shaderc; mv glslang-*/ shaderc/third_party/glslang; mv SPIRV-Tools-*/ shaderc/third_party/spirv-tools; mv SPIRV-Headers-*/ shaderc/third_party/spirv-headers; mv Vulkan-Headers-*/ vulkan
  quiet cmake -S shaderc/third_party/spirv-headers -B h -G Ninja -DSPIRV_HEADERS_ENABLE_TESTS=OFF -DCMAKE_INSTALL_PREFIX="$S/headers"; quiet cmake --install h; cp -R headers/include/spirv vulkan/include/; [ $sys = linux ] && exe="" || exe=.exe
  quiet cmake -S shaderc -B g -G Ninja -DCMAKE_BUILD_TYPE=Release -DSHADERC_SKIP_TESTS=ON -DSHADERC_SKIP_EXAMPLES=ON -DSHADERC_SKIP_COPYRIGHT_CHECK=ON -DSHADERC_ENABLE_WERROR_COMPILE=OFF -DSPIRV_WERROR=OFF; quiet ninja -C g glslc_exe
  # shellcheck disable=SC2016
  [ $sys = linux ] && own=('-DCMAKE_INSTALL_RPATH=$ORIGIN' -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON) || own=(-DCMAKE_SHARED_LINKER_FLAGS=-static -DCMAKE_MODULE_LINKER_FLAGS=-static)
  for x in "${speech[@]}"; do
    n=${x% *} v=${x#* }; [ ! -f "$D/$n/$v" ] || continue; say $n; work; fetch https://github.com/ggml-org/$n.cpp/archive/refs/tags/v$v.tar.gz $n.cpp-$v.tar.gz; up=$(echo $n | tr '[:lower:]' '[:upper:]'); sed -i '/ggml_add_cpu_backend_variant(armv9/d' $n.cpp-$v/ggml/src/CMakeLists.txt # (for those a newer compiler is needed)
    quiet cmake -S $n.cpp-$v -B b "${common[@]}" -DBUILD_SHARED_LIBS=ON -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON -DGGML_VULKAN=ON -DVulkan_INCLUDE_DIR="$S/vulkan/include" -DVulkan_GLSLC_EXECUTABLE="$S/g/glslc/glslc$exe" -DCMAKE_PREFIX_PATH="$S/headers" -DGGML_VULKAN_SHADERC_SOURCE_DIR="$S/shaderc" "${own[@]}" \
      -D${up}_BUILD_TESTS=OFF -D${up}_BUILD_SERVER=OFF -D${up}_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_COMMON=OFF -DLLAMA_BUILD_TOOLS=OFF -DLLAMA_BUILD_APP=OFF -DLLAMA_OPENSSL=OFF; quiet ninja -C b; rm -rf "${D:?}/$n"; mkdir -p "$D/$n/run"; cp $n.cpp-$v/include/*.h $n.cpp-$v/ggml/include/*.h "$D/$n/"
    if [ $sys = linux ]; then for f in $(find b -type f -name 'lib*.so*'); do so=$(objdump -p "$f" | awk '/SONAME/ { print $2 }'); cp "$f" "$D/$n/run/${so:-$(basename "$f")}"; done; strip --strip-unneeded "$D/$n/run/"*
    else find b -name '*.dll' -exec cp {} "$D/$n/run/" \;; find b -name '*.dll.a' -exec cp {} "$D/$n/" \;; llvm-strip --strip-unneeded "$D/$n/run/"*; fi; ls -la "$D/$n/run"; touch "$D/$n/$v"; cd "$E"
  done
  rm -rf "$S"
fi
