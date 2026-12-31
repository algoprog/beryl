#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0
# Does the driver for Intel's graphics chips on Linux take all of Beryl's programs, whatever the chip?   tests/intel.sh [CHIP...]
#   The driver is the real one, from Debian 13. The chip is not needed: Mesa, which the driver is a part of, has a stand-in for the part of Linux
#   that a driver talks to. It answers like the chip it is told to be, and calculates nothing. So this shows whether the driver crashes over a
#   program, as it did on all chips from Ice Lake to Raptor Lake (https://github.com/algoprog/beryl/issues/1). It does not show whether the
#   numbers are right, which the engine looks at by itself whenever it starts.
#   It needs a Linux with an x86-64 processor, Docker, and what the engine is made with (engine/deps.sh). It takes a few minutes.
set -eo pipefail; cd "$(dirname "$0")/.."
if [ "$1" != inside ]; then
  D=${LADA_DEPS:-$PWD/engine/deps}; mkdir -p build/intel
  g++ -std=c++20 -O1 -DLADA_VULKAN -Wno-misleading-indentation -Wno-psabi -ffunction-sections -fdata-sections "-I$D/include" "-I$D/ncnn/include" tests/intel.cpp engine/src/vulkan/gpu.cpp -o build/intel/intel \
    "-L$D/ncnn/lib" -Wl,--start-group -lncnn -lglslang -lSPIRV -lMachineIndependent -lGenericCodeGen -lOSDependent -lglslang-default-resource-limits -Wl,--end-group -Wl,--gc-sections -ldl -lpthread
  exec docker run --rm --platform linux/amd64 -v "$PWD:/beryl:ro" -v "$(cd engine/resources/models && pwd -P):/models:ro" debian:13 /beryl/tests/intel.sh inside "$@"
fi

shift; chips=("$@"); [ $# -gt 0 ] || chips=(skl kbl icl tgl rkl adl rpl dg2 mtl arl lnl bmg) # as Mesa calls them, from Skylake (2015) to Battlemage
cd /root; export DEBIAN_FRONTEND=noninteractive MESA_SHADER_CACHE_DISABLE=1; quiet() { "$@" >log 2>&1 || { tail -40 log; exit 1; }; }
sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources; quiet apt-get update
quiet apt-get install -y --no-install-recommends mesa-vulkan-drivers libvulkan1 dpkg-dev g++ meson pkgconf bison flex python3-mako python3-yaml python3-packaging libdrm-dev zlib1g-dev libexpat1-dev libelf-dev
quiet apt-get source mesa; off=(); for x in glx egl gbm gles1 gles2 llvm valgrind libunwind; do off+=("-D$x=disabled"); done
quiet meson setup shim mesa-*/ -Dbuildtype=release -Dtools=drm-shim,intel -Dvulkan-drivers= -Dgallium-drivers= -Dplatforms= -Dvideo-codecs= -Dopengl=false -Dintel-elk=false -Dbuild-tests=false "${off[@]}"
quiet ninja -C shim src/intel/tools/libintel_noop_drm_shim.so; dpkg-query -W mesa-vulkan-drivers

export VK_ICD_FILENAMES; VK_ICD_FILENAMES=$(ls /usr/share/vulkan/icd.d/intel_icd*.json); bad=0
printf '%s\n' "${chips[@]}" | xargs -P "$(nproc)" -I{} sh -c 'INTEL_STUB_GPU_PLATFORM={} LD_PRELOAD=/root/shim/src/intel/tools/libintel_noop_drm_shim.so timeout 900 /beryl/build/intel/intel /models >{}.out 2>{}.err; echo $? >{}.exit'
for c in "${chips[@]}"; do # ncnn goes on when a program is not taken, but says so
  if [ "$(cat "$c.exit")" = 0 ] && ! grep -q failed "$c.err"; then echo "ok   $c: $(cut -d, -f1 "$c.out")"; else bad=1; echo "BAD  $c, exit $(cat "$c.exit"): $(cat "$c.out")"; grep failed "$c.err" | sort | uniq -c | head -5 || true; fi
done; exit $bad
