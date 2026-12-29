#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0
# Builds the engine and its small programs (two make subtitles; on a Mac a third one runs JavaScript, and a part for the app is for AirPlay; on Windows
# one is the command `beryl` for a terminal) into engine/dist, for the processor of this computer.   engine/build.sh [--clean] [--test]
#   There are two halves for pictures: src/apple for Apple's own chips, and src/vulkan for all other computers, Macs with Intel chips included.
#   (To build that one on a Mac with an Apple chip: arch -x86_64 /bin/bash engine/build.sh, in a copy of the project of its own.)
#   --test makes engine/dist-test instead: it restores every mosaic the detector finds, because neutral test footage is
#   mostly taken for mosaics over heads, which the real engine leaves alone. On a Mac it also builds the test programs in tests/.
#   What it is made with is fetched and built the first time, which takes 5 to 25 minutes: see deps.sh, also for what that needs.
set -eo pipefail; shopt -s nullglob; cd "$(dirname "$0")"; E=$PWD; D=${LADA_DEPS:-$E/deps}; B=$E/build; O=$E/dist; test=""
for a in "$@"; do case $a in --clean) rm -rf "$E/build" "$E/build-test" "$E/dist" "$E/dist-test";; --test) test=1; B=$E/build-test; O=$E/dist-test;; esac; done
CF=(-std=c++20 -O3 -Wall -Wextra -Wno-unused-parameter -Wno-missing-field-initializers "-I$D/include"); [ -z "$test" ] || CF+=(-DLADA_TEST -DLADA_TEST_CLASSES)
AV=("-L$D/lib" -lavformat -lavcodec -lswscale -lswresample -lavutil -ldav1d); exe=""; src=(src/*.cpp); hdr=(src/*.h build.sh); vulkan=""; net=()
case $(uname -s) in
  Darwin) sys=mac; CXX=clang++; export MACOSX_DEPLOYMENT_TARGET=15.0; CF+=(-fobjc-arc -mmacosx-version-min=15.0 -Wno-deprecated-declarations); hdr+=(src/apple/*.h); LF=(-lz -lbz2 -liconv -Wl,-dead_strip); thin() { strip -x "$1"; }
    for k in Foundation CoreML Metal VideoToolbox AudioToolbox CoreVideo CoreMedia CoreFoundation CoreServices CoreText NaturalLanguage Security Accelerate IOKit IOSurface; do LF+=(-framework $k); done
    if [ "$(uname -m)" = arm64 ]; then CF+=(-mcpu=apple-m1); src+=(src/apple/*.mm); else vulkan=1; CF+=(-march=haswell -mtune=generic); src+=(src/apple/{system,lock}.mm); fi;; # any Mac that can have macOS 15
  Linux) sys=linux; vulkan=1; CXX=g++; CF+=(-fPIE -Wno-misleading-indentation -Wno-psabi); LF=(-l:libz.a -l:libbz2.a -pie -Wl,--gc-sections -ldl -lpthread -lm); thin() { strip "$1"; };;
  *) sys=windows; vulkan=1; exe=.exe; CXX=clang++; CF+=(-DWIN32_LEAN_AND_MEAN= -DNOMINMAX -D_WIN32_WINNT=0x0A00); LF=(-lz -lbz2 -static -Wl,--gc-sections -lmfplat -lmfuuid -lstrmiids -lole32 -luuid -lws2_32 -lbcrypt -lsecur32 -luser32 -ladvapi32 -lshell32 -lpsapi -luserenv); thin() { llvm-strip "$1"; };;
esac
if [ -n "$vulkan" ]; then
  CF+=(-DLADA_VULKAN "-I$D/ncnn/include" -ffunction-sections -fdata-sections); src+=(src/vulkan/*.cpp); hdr+=(src/vulkan/*.h); AV+=(-lx264 -lx265); net=("-L$D/ncnn/lib" -lncnn -lglslang -lSPIRV -lMachineIndependent -lGenericCodeGen -lOSDependent -lglslang-default-resource-limits)
  if [ $sys = mac ]; then net+=(-Wl,-U,_vkGetInstanceProcAddr -Wl,-w); else net=(-Wl,--start-group "${net[@]}" -Wl,--end-group); [ "$(uname -m)" != x86_64 ] || CF+=(-march=x86-64-v2 -mtune=generic); fi # any processor since 2009
fi
LF=("${AV[@]}" "${LF[@]}")
./deps.sh # what it is made with, the first time

mkdir -p "$B" "$O"; rm -f "$B/failed"; newest=$(ls -t "${hdr[@]}" | head -1); all() { wait; [ ! -f "$B/failed" ] || exit 1; }; old() { [ ! -f "$1" ] || [ "$2" -nt "$1" ] || [ "$newest" -nt "$1" ]; } # is it older than its source?
for f in "${src[@]}"; do o=$B/$(basename "$f").o; if old "$o" "$f"; then { "$CXX" "${CF[@]}" -c "$f" -o "$o" || touch "$B/failed"; } & fi; done; all
if [ $sys = windows ]; then llvm-windres -O coff src/windows.rc "$B/windows.o"; also=("$B/windows.o"); else also=(); fi # paths and texts in UTF-8
main=$O/lada-engine$exe
if [ $sys = mac ] && [ -z "$vulkan" ] && { [ ! -f resources/gpu.metallib ] || [ src/apple/gpu.metal -nt resources/gpu.metallib ]; }; then xcrun metal -std=metal3.1 -O3 -mmacosx-version-min=15.0 src/apple/gpu.metal -o resources/gpu.metallib; fi
objs=(); for f in "${src[@]}"; do objs+=("$B/$(basename "$f").o"); done; "$CXX" "${objs[@]}" "${also[@]}" -o "$main" "${net[@]}" "${LF[@]}"; [ $sys != mac ] || [ -z "$vulkan" ] || cp "$D/vulkan/libMoltenVK.dylib" "$O/"
thin "$main"; [ $sys = windows ] || [ -e "$O/resources" ] || ln -s ../resources "$O/resources"

# Each has a folder of its own, because what they use has the same names for both and is looked for beside the program.
for x in "listen whisper" "translate llama"; do
  n=${x% *} l=${x#* } p=$O/${x% *}/beryl-${x% *}$exe; mkdir -p "$(dirname "$p")"; old "$p" "src/speech/$n.cpp" || continue; more=("-I$D/$l" "src/speech/$n.cpp" "$B/system.cpp.o" -o "$p")
  if [ $sys = mac ]; then for f in "$D/$l"/*.metallib; do cp "$f" "$(dirname "$p")/"; done; for f in "$D/$l/lib$l.a" "$D/$l"/libggml*.a; do more+=("$f"); done; more+=(-framework MetalKit -Wl,-w)
  else cp "$D/$l/run"/* "$(dirname "$p")/"; if [ $sys = linux ]; then more+=("$D/$l/run/lib$l.so"* "$D/$l/run/libggml.so"* "$D/$l/run/libggml-base.so"* "-Wl,-rpath,\$ORIGIN"); else more+=("$B/windows.o" "$D/$l/lib$l.dll.a" "$D/$l/libggml.dll.a" "$D/$l/libggml-base.dll.a"); fi; fi
  { { "$CXX" "${CF[@]}" "${more[@]}" "${LF[@]}" && thin "$p"; } || touch "$B/failed"; } &
done; all
if [ $sys = mac ] && [ -z "$vulkan" ]; then # FlashVSR+
  p=$O/redraw/beryl-redraw; mkdir -p "$O/redraw"; cp "$D/mlx/mlx.metallib" "$O/redraw/"; if old "$p" src/redraw/redraw.cpp || [ src/redraw/net.h -nt "$p" ] || [ src/redraw/windows.h -nt "$p" ]; then "$CXX" "${CF[@]}" -Wno-deprecated-copy -DMLX_STATIC "-I$D/mlx/include" src/redraw/redraw.cpp "$B/system.cpp.o" -o "$p" "$D/mlx/libmlx.a" "${LF[@]}" -framework QuartzCore -Wl,-w; thin "$p"; fi
fi
if [ $sys = mac ]; then # it is four times slower without what that file allows
  p=$O/script/beryl-script; if old "$p" src/script/script.mm; then mkdir -p "$O/script"; "$CXX" "${CF[@]}" src/script/script.mm -o "$p" -framework Foundation -framework JavaScriptCore -Wl,-dead_strip; strip -x "$p" 2>/dev/null; codesign --force --sign - --entitlements src/script/entitlements.plist "$p" 2>/dev/null; fi
  p=$O/airplay/beryl-airplay.node; if old "$p" src/airplay/airplay.mm; then mkdir -p "$O/airplay"; "$CXX" "${CF[@]}" -bundle -undefined dynamic_lookup src/airplay/airplay.mm -o "$p" -framework AVFoundation -framework AVKit -framework AppKit -framework CoreMedia -Wl,-dead_strip; strip -x "$p" 2>/dev/null; codesign --force --sign - "$p" 2>/dev/null; fi # the app loads it into itself
  if [ -n "$test" ] && [ -z "$vulkan" ]; then rest=(); for o in "${objs[@]}"; do [ "$o" = "$B/main.cpp.o" ] || rest+=("$o"); done; for t in ../tests/*.mm; do "$CXX" "${CF[@]}" "$t" "${rest[@]}" -o "$O/$(basename "$t" .mm)" "${LF[@]}"; done; fi
fi
if [ $sys = windows ]; then p=$O/terminal/beryl.exe; mkdir -p "$O/terminal"; if old "$p" src/terminal/windows.cpp; then "$CXX" "${CF[@]}" src/terminal/windows.cpp "$B/windows.o" -o "$p" -static -luser32 -ladvapi32; thin "$p"; fi; fi # the command `beryl`. Elsewhere a few lines for the shell are enough (app/assets/terminal)
for f in "$main" "$O"/*/beryl{-*,.exe}; do printf '%s  %.1f MB\n' "$f" "$(awk "BEGIN { print $(wc -c <"$f") / 1048576 }")"; done
