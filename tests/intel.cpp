// SPDX-License-Identifier: AGPL-3.0
// Hands every program and every network for the graphics chip to its driver, with numbers of 16 bits and then of 32. Nothing is calculated, so the chip may be one that only pretends to be there: see intel.sh.
//   intel MODELS     says what it is at, so that the last word is where a driver has crashed
#include "../engine/src/vulkan/vulkan.h"
#include "../engine/src/vulkan/kernels.h"

using namespace lp;

int main(int, char** v) {
  setvbuf(stdout, nullptr, _IONBF, 0); const std::string dir = std::string(v[1]) + "/"; std::string err;
  for (const bool exact : {false, true}) {
    Gpu g; if (!g.load(err, exact)) { printf("%s\n", err.c_str()); return 1; } printf("%s%s bits:", exact ? "; " : (g.name + ", ").c_str(), g.half ? "16" : "32");
    struct { const char *name, *code; int x, y; } const own[] = {{"compose", kCompose, 8, 8}, {"toI420", kToI420, 64, 1}, {"placeTile", kPlaceTile, 8, 8}, {"motionFirst", kMotionFirst, 8, 8}, {"motionAdd", kMotionAdd, 8, 8}, {"motionNext", kMotionNext, 8, 8}, {"finish", kFinish, 8, 8}};
    for (auto& k : own) { printf(" %s", k.name); if (Kernel p; !p.make(g, k.code, k.x, k.y)) { printf(" is not taken\n"); return 1; } }
    for (const char* n : {"encode", "flow", "upsample", "step0", "step1", "step2", "step3", "detector_fast", "detector_accurate", "up_small", "up_medium", "motion_head", "motion_0", "motion_1", "motion_2", "motion_3", "motion_4", "finer"}) {
      printf(" %s", n); Network w; if (!w.load(g, dir + n + ".param", dir + n + ".bin", err)) { printf(": %s\n", err.c_str()); return 1; }
    }
  }
  printf(". All of it is taken.\n"); _exit(0); // (some drivers do not like it when a program ends in good order)
}
