// SPDX-License-Identifier: AGPL-3.0
#include "vulkan.h"
#include "../system.h"
#include "kernels.h"

namespace lp {

#ifdef __APPLE__
static const char kNone[] = "Beryl can not use this Mac's graphics chip.", kSlow[] = "This Mac has no graphics chip that Beryl can use.";
#else
static const char kNone[] = "No graphics chip with Vulkan was found. Installing the newest driver of the graphics card usually helps.", kSlow[] = "No graphics chip with Vulkan was found, only a program that does its work, which is far too slow. Installing the driver of the graphics card usually helps.";
#endif

bool Gpu::load(std::string& err, bool exact) {
  if (leaveAlone()) { err = kNone; return false; } static std::once_flag once; static bool ok = false;
  std::call_once(once, [] {
    const char* own = getenv("BERYL_VULKAN"); std::string driver = own ? own : ""; // (a driver of one's own, for tests)
#ifdef __APPLE__
    if (driver.empty()) { if (!wholeMetal()) return; driver = programFolder() + "/libMoltenVK.dylib"; } setenv("MVK_CONFIG_LOG_LEVEL", "1", 0); // a Mac has no Vulkan: this passes everything on to Metal, and tells of errors only
#endif
    ok = !ncnn::create_gpu_instance(driver.empty() ? nullptr : driver.c_str()) && ncnn::get_gpu_count() > 0;
  });
  if (!ok) { err = kNone; return false; }
  const char* want = getenv("BERYL_GPU"); const int i = want && *want ? clampv(atoi(want), 0, ncnn::get_gpu_count() - 1) : ncnn::get_default_gpu_index(); dev = ncnn::get_gpu_device(i);
  if (!dev || !dev->is_valid()) { err = "The graphics chip could not be used."; return false; }
  if (dev->info.type() == 3 && !(want && *want)) { err = kSlow; return false; }
  auto& d = dev->info; name = d.device_name(); opt.num_threads = 1; opt.vulkan_device_index = i; opt.use_vulkan_compute = true; opt.use_bf16_packed = opt.use_bf16_storage = false;
  opt.use_fp16_packed = !exact && d.support_fp16_packed(); opt.use_fp16_storage = !exact && d.support_fp16_storage(); opt.use_fp16_arithmetic = d.support_fp16_arithmetic() && (opt.use_fp16_packed || opt.use_fp16_storage); opt.use_fp16_uniform = d.support_fp16_uniform() && opt.use_fp16_arithmetic;
  opt.use_cooperative_matrix = d.support_cooperative_matrix(); opt.use_subgroup_ops = d.support_subgroup_ops(); opt.use_shader_local_memory = d.prefer_shader_local_memory(); half = opt.use_fp16_packed || opt.use_fp16_storage;
  // ncnn demands programs that work on 32 numbers at a time. On Intel's chips the larger ones then run out of registers, and the way Mesa's driver helps itself is faulty: it crashes, or numbers get lost. Left alone it takes a width
  // that fits. Then nothing may count on a width: no network here needs subgroups, and the matrices of these chips are imitated, or lack the sums in 16 bits that ncnn takes for granted. Those of Xe2 (never less than 16 at a time) are whole.
  if (d.vendor_id() == 0x8086 && d.driver_id() == VK_DRIVER_ID_INTEL_OPEN_SOURCE_MESA && d.min_subgroup_size() < 16) { const_cast<VkPhysicalDeviceSubgroupSizeControlPropertiesEXT&>(d.querySubgroupSizeControlProperties()).requiredSubgroupSizeStages = 0; opt.use_cooperative_matrix = opt.use_subgroup_ops = false; }
  if (toPlanar.make(*this, kToPlanar) && signature.make(*this, kSignature)) return true; err = "The graphics chip does not take Beryl's programs."; return false;
}

bool Kernel::make(const Gpu& g, const char* code, int x, int y, int z, const std::vector<int>& constants) {
  std::vector<uint32_t> spirv; if (ncnn::compile_spirv_module(code, g.opt, spirv)) { logf("a program for the graphics chip could not be compiled"); return false; }
  std::vector<ncnn::vk_specialization_type> k(constants.size()); for (size_t i = 0; i < k.size(); i++) k[i].i = constants[i];
  p_ = std::make_unique<ncnn::Pipeline>(g.dev); p_->set_local_size_xyz(x, y, z); if (!p_->create(spirv.data(), spirv.size() * 4, k)) return true; p_.reset(); return false;
}
void Kernel::run(ncnn::VkCompute& c, const std::vector<VkMat>& b, const std::vector<ncnn::vk_constant_type>& k, int w, int h, int d) const { VkMat n; n.w = w; n.h = h; n.c = d; c.record_pipeline(p_.get(), b, k, n); }

// ---- operations ncnn does not have ------------------------------------------------------------------------------------------

namespace {
/// Room for the result like that of ncnn's own layers.
VkMat room(int w, int h, int c, const ncnn::Option& o) { VkMat m; m.create(w, h, c, o.use_fp16_packed || o.use_fp16_storage ? 8u : 16u, 4, o.blob_vkallocator); return m; }
struct Own : ncnn::Layer { Kernel k; Own() { support_vulkan = support_vulkan_packing = true; } bool make(const ncnn::Option& o, const char* code, int x, int y, int z, const std::vector<int>& c = {}) { Gpu g; g.dev = const_cast<ncnn::VulkanDevice*>(vkdev); g.opt = o; return k.make(g, code, x, y, z, c); } };
struct Warp : Own {
  int second = 0; int load_param(const ncnn::ParamDict& d) override { second = d.get(0, 0); return 0; } int create_pipeline(const ncnn::Option& o) override { return make(o, kWarp, 8, 8, 1, {second}) ? 0 : -1; }
  int forward(const std::vector<VkMat>& in, std::vector<VkMat>& out, ncnn::VkCompute& cmd, const ncnn::Option& o) const override {
    auto& a = in[0]; if ((out[0] = room(a.w, a.h, a.c, o)).empty()) return -100; struct { int w, h, c, from, to; } p{a.w, a.h, a.c, (int)a.cstep, (int)out[0].cstep}; k(cmd, {a, in[1], out[0]}, p, a.w, a.h, a.c); return 0;
  }
};
struct DeformSample : Own {
  int create_pipeline(const ncnn::Option& o) override { return make(o, kDeform, 8, 8, 1) ? 0 : -1; }
  int forward(const std::vector<VkMat>& in, std::vector<VkMat>& out, ncnn::VkCompute& cmd, const ncnn::Option& o) const override {
    auto& a = in[0]; if ((out[0] = room(a.w, a.h, 288, o)).empty()) return -100; struct { int w, h, step1, step2, stepO, to; } p{a.w, a.h, (int)a.cstep, (int)in[1].cstep, (int)in[2].cstep, (int)out[0].cstep}; k(cmd, {a, in[1], in[2], in[3], out[0]}, p, a.w, a.h, 144); return 0;
  }
};
struct SpyIn : Own {
  int create_pipeline(const ncnn::Option& o) override { return make(o, kSpyIn, 8, 8, 1, {bottoms.size() > 2}) ? 0 : -1; }
  int forward(const std::vector<VkMat>& in, std::vector<VkMat>& out, ncnn::VkCompute& cmd, const ncnn::Option& o) const override {
    const int n = in[0].w; out[0] = room(n, n, 2, o); out[1] = room(n, n, 1, o); if (out[0].empty() || out[1].empty()) return -100; struct { int n, step; } p{n, (int)out[0].cstep}; k(cmd, {in[0], in[1], in.size() > 2 ? in[2] : in[0], out[0], out[1]}, p, n, n); return 0;
  }
};
struct Attend : Own {
  int heads = 0; int load_param(const ncnn::ParamDict& d) override { heads = d.get(0, 0); return d.get(1, 0) == 32 && d.get(2, 0) == 64 ? 0 : -1; } int create_pipeline(const ncnn::Option& o) override { return make(o, kAttend, 32, 1, 1) ? 0 : -1; }
  int forward(const std::vector<VkMat>& in, std::vector<VkMat>& out, ncnn::VkCompute& cmd, const ncnn::Option& o) const override {
    auto& a = in[0]; for (auto& m : out) if ((m = room(a.w, a.h, heads * 16, o)).empty()) return -100; struct { int n, heads, from, to; float scale; } p{a.w * a.h, heads, (int)a.cstep, (int)out[0].cstep, 1 / std::sqrt(32.f)}; k(cmd, {a, out[0], out[1]}, p, p.n, heads); return 0;
  }
};
template <class L> ncnn::Layer* make(void*) { return new L; }
}  // namespace

bool Network::load(const Gpu& g, const std::string& param, const std::string& bin, std::string& err) {
  net.opt = g.opt; net.set_vulkan_device(g.dev); net.register_custom_layer("Warp", make<Warp>); net.register_custom_layer("DeformSample", make<DeformSample>); net.register_custom_layer("SpyIn", make<SpyIn>); net.register_custom_layer("Attend", make<Attend>);
  if (net.load_param(param.c_str()) || net.load_model(bin.c_str())) { err = "Can't load " + param; return false; } return true;
}

bool Network::run(Recorder& q, std::initializer_list<std::pair<const char*, VkMat>> in, std::initializer_list<std::pair<const char*, VkMat*>> out) const {
  ncnn::Extractor e = net.create_extractor(); e.set_blob_vkallocator(&q.pool); e.set_workspace_vkallocator(&q.pool); e.set_staging_vkallocator(&q.staging);
  for (auto& i : in) if (e.input(i.first, i.second)) return false; for (auto& o : out) if (e.extract(o.first, *o.second, q.cmd)) return false; return true;
}

// ---- pictures ---------------------------------------------------------------------------------------------------------------

ToPlanar viewOf(const Layout& at, const ColorInfo& c, const float* shift) {
  ToPlanar p{}; const float kr = c.matrix == 709 ? 0.2126f : c.matrix == 2020 ? 0.2627f : 0.299f, kb = c.matrix == 709 ? 0.0722f : c.matrix == 2020 ? 0.0593f : 0.114f, kg = 1 - kr - kb;
  p.coef[0] = 2 * (1 - kr); p.coef[1] = 2 * kb * (1 - kb) / kg; p.coef[2] = 2 * kr * (1 - kr) / kg; p.coef[3] = 2 * (1 - kb);
  const bool deep = at.bits > 8; const float code = deep ? 65535.f / 64 : 255.f, u = deep ? 4 : 1, top = deep ? 1023 : 255, ys = c.full ? top : 219 * u, cs = c.full ? top : 224 * u; // 1.0 in code values
  p.range[0] = code / ys; p.range[1] = c.full ? 0 : -16 * u / ys; p.range[2] = code / cs; p.range[3] = -128 * u / cs;
  p.scale[0] = p.scale[1] = 1; p.chromaMul[0] = p.chromaMul[1] = 0.5f; p.chromaAdd[0] = shift[0]; p.chromaAdd[1] = shift[1]; p.how = deep ? kDeepLuma | kDeepChroma : 0; p.stride = p.cstride = at.stride; p.chroma = (int)at.chroma(); p.luma[0] = at.w; p.luma[1] = at.h; p.half[0] = at.cw(); p.half[1] = at.ch(); return p;
}

}  // namespace lp
