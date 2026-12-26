#!/bin/zsh
# SPDX-License-Identifier: AGPL-3.0
# Builds the engine and its three small programs (two make subtitles, one runs JavaScript) for Apple silicon into engine/dist.   engine/build.sh [--clean] [--test]
#   --test makes engine/dist-test instead: it restores every mosaic the detector finds, because neutral test footage is
#   mostly taken for mosaics over heads, which the real engine leaves alone. Also builds the test programs in tests/.
#   What it is made with is fetched and built the first time, which takes about 5 minutes: see deps.sh, also for what that needs.
set -e; setopt null_glob; cd "${0:A:h}"; E=$PWD; D=${LADA_DEPS:-$E/deps}; B=$E/build; O=$E/dist; flags=""
for a in "$@"; do case $a in --clean) rm -rf $E/build $E/build-test $E/dist $E/dist-test;; --test) flags="-DLADA_TEST -DLADA_TEST_CLASSES"; B=$E/build-test; O=$E/dist-test;; esac; done
export MACOSX_DEPLOYMENT_TARGET=15.0
./deps.sh # what it is made with, the first time

mkdir -p $B $O; CF=(-std=c++20 -O3 -fobjc-arc -mcpu=apple-m1 -mmacosx-version-min=15.0 -Wall -Wextra -Wno-unused-parameter -Wno-missing-field-initializers -Wno-deprecated-declarations -I$D/include ${=flags})
newest=$(stat -f %m src/*.h src/apple/*.h build.sh | sort -n | tail -1); rm -f $B/failed
for f in src/*.cpp src/apple/*.mm; do o=$B/${f:t}.o; if [ ! -f $o ] || [ $f -nt $o ] || [ $(stat -f %m $o) -lt $newest ]; then { clang++ $CF -c $f -o $o || touch $B/failed; } & fi; done; wait; [ ! -f $B/failed ] || exit 1
if [ ! -f resources/gpu.metallib ] || [ src/apple/gpu.metal -nt resources/gpu.metallib ]; then xcrun metal -std=metal3.1 -O3 -mmacosx-version-min=15.0 src/apple/gpu.metal -o resources/gpu.metallib; fi
libs=(-lavformat -lavcodec -lswscale -lswresample -lavutil -ldav1d -lz -lbz2 -liconv); fw=(); for k in Foundation CoreML Metal VideoToolbox AudioToolbox CoreVideo CoreMedia CoreFoundation CoreServices CoreText NaturalLanguage Security Accelerate IOSurface; do fw+=(-framework $k); done
clang++ $B/*.o -o $O/lada-engine -L$D/lib $libs $fw -Wl,-dead_strip; strip -x $O/lada-engine; [ -e $O/resources ] || ln -s ../resources $O/resources
# Each has a folder of its own, because the code for the graphics chip has the same name for both and is looked for beside the program.
for x in "listen whisper" "translate llama"; do n=${x% *} l=${x#* } p=$O/${x% *}/beryl-${x% *}; mkdir -p ${p:h}; rsync -a $D/$l/*.metallib ${p:h}/; if [ ! -f $p ] || [ src/speech/$n.cpp -nt $p ] || [ $(stat -f %m $p) -lt $newest ]; then { clang++ $CF -I$D/$l src/speech/$n.cpp -o $p $D/$l/lib{$l,ggml,ggml-cpu,ggml-metal,ggml-blas,ggml-base}.a -L$D/lib $libs $fw -framework MetalKit -Wl,-dead_strip -Wl,-w && strip -x $p || touch $B/failed; } & fi; done; wait; [ ! -f $B/failed ] || exit 1
p=$O/script/beryl-script; if [ ! -f $p ] || [ src/script/script.mm -nt $p ] || [ build.sh -nt $p ]; then mkdir -p ${p:h}; clang++ $CF src/script/script.mm -o $p -framework Foundation -framework JavaScriptCore -Wl,-dead_strip; strip -x $p 2>/dev/null; codesign --force --sign - --entitlements src/script/entitlements.plist $p 2>/dev/null; fi # without that permission it is four times slower
if [[ $flags == *LADA_TEST* ]]; then objs=($B/*.o); for t in ../tests/*.mm; do clang++ $CF $t ${objs:#*/main.cpp.o} -o $O/${t:t:r} -L$D/lib $libs $fw; done; fi
ls -la $O/{lada-engine,listen/beryl-listen,translate/beryl-translate,script/beryl-script} | awk '{printf "%s  %.1f MB\n", $NF, $5/1048576}'
