// SPDX-License-Identifier: AGPL-3.0
// Apple silicon backend: media engine for video, Neural Engine for convolutions, GPU for sampling and compositing.
#include "apple.h"
#import <Accelerate/Accelerate.h>
#import <CoreText/CoreText.h>
#import <NaturalLanguage/NaturalLanguage.h>
#import <VideoToolbox/VideoToolbox.h>
extern "C" {
#include <libavutil/hwcontext_videotoolbox.h>
}

namespace lp {

// ---- shared memory, textures, models ----------------------------------------------------------------------------------

BufPtr BufPool::get(int c, int h, int w) {
  std::array<int, 3> key{c, h, w}; Buf* b = nullptr;
  { std::lock_guard<std::mutex> l(m_); auto& v = free_[key]; if (!v.empty()) { b = v.back(); v.pop_back(); } }
  if (!b) {
    CVPixelBufferRef pb = nil;
    CVReturn r = CVPixelBufferCreate(nil, w, (size_t)c * h, kCVPixelFormatType_OneComponent16Half, (__bridge CFDictionaryRef) @{(id)kCVPixelBufferIOSurfacePropertiesKey: @{}, (id)kCVPixelBufferMetalCompatibilityKey: @YES}, &pb);
    if (r || !pb) { logf("out of memory for a %dx%dx%d tensor", c, h, w); abort(); }
    IOSurfaceRef s = CVPixelBufferGetIOSurface(pb); void* base = IOSurfaceGetBaseAddress(s); b = new Buf;
    b->arr = [[MLMultiArray alloc] initWithPixelBuffer:pb shape:@[@1, @(c), @(h), @(w)]]; b->mtl = [dev_ newBufferWithBytesNoCopy:base length:IOSurfaceGetAllocSize(s) options:MTLResourceStorageModeShared deallocator:nil];
    b->ptr = (__fp16*)base; b->stride = CVPixelBufferGetBytesPerRow(pb) / 2; b->c = c; b->h = h; b->w = w; CVPixelBufferRelease(pb);
  }
  auto self = shared_from_this(); return BufPtr(b, [self, key](Buf* b) { std::lock_guard<std::mutex> l(self->m_); self->free_[key].push_back(b); });
}

std::shared_ptr<void> TexturePool::get(MTLPixelFormat f, int w, int h, bool shared, id<MTLTexture> __strong& out) {
  std::array<int, 4> key{(int)f, w, h, shared}; id<MTLTexture> t = nil;
  { std::lock_guard<std::mutex> l(m_); auto& v = free_[key]; if (!v.empty()) { t = v.back(); v.pop_back(); } }
  if (!t) { MTLTextureDescriptor* d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:f width:w height:h mipmapped:NO]; d.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite; d.storageMode = shared ? MTLStorageModeShared : MTLStorageModePrivate; t = [dev_ newTextureWithDescriptor:d]; }
  out = t; auto self = shared_from_this(); return std::shared_ptr<void>(nullptr, [self, key, t](void*) { std::lock_guard<std::mutex> l(self->m_); self->free_[key].push_back(t); });
}

bool Gpu::load(const std::string& path, std::string& err) {
  dev = MTLCreateSystemDefaultDevice(); if (!dev) { err = "This Mac has no usable GPU."; return false; }
  NSError* e = nil; lib = [dev newLibraryWithURL:[NSURL fileURLWithPath:@(path.c_str())] error:&e]; if (!lib) { err = e.localizedDescription.UTF8String; return false; }
  bool ok = true; auto P = [&](NSString* n) { NSError* x = nil; id<MTLFunction> f = [lib newFunctionWithName:n]; id<MTLComputePipelineState> p = f ? [dev newComputePipelineStateWithFunction:f error:&x] : nil; if (!p) { ok = false; err = std::string("GPU program ") + n.UTF8String + ": " + (x ? x.localizedDescription.UTF8String : "missing"); } return p; };
  toPlanar = P(@"to_planar"); signature = P(@"signature"); interleave = P(@"interleave"); warp = P(@"warp_feat"); compose = P(@"compose_flow"); dcn = P(@"dcn"); shrink = P(@"shrink");
  workPicture = P(@"work_picture"); planes4 = P(@"planes4"); placeTile = P(@"place_tile"); motionFirst = P(@"motion_first"); motionAdd = P(@"motion_add"); motionNext = P(@"motion_next"); finishPlane = P(@"finish_plane");
  captured = [dev newSharedEvent]; bufs = std::make_shared<BufPool>(dev); textures = std::make_shared<TexturePool>(dev); return ok;
}

bool Model::load(const std::string& path, MLComputeUnits units, const char* function, std::string& err) {
  MLModelConfiguration* c = [MLModelConfiguration new]; c.computeUnits = units; if (function) c.functionName = @(function); NSError* e = nil;
  m = [MLModel modelWithContentsOfURL:[NSURL fileURLWithPath:@(path.c_str())] configuration:c error:&e]; if (!m) { err = std::string("Can't load ") + path + ": " + (e ? e.localizedDescription.UTF8String : "unknown error"); return false; } return true;
}

bool Model::run(NSDictionary* in, NSDictionary* out) const {
  @autoreleasepool {
    NSError* e = nil; MLDictionaryFeatureProvider* f = [[MLDictionaryFeatureProvider alloc] initWithDictionary:in error:&e]; if (!f) { logf("model input: %s", e.localizedDescription.UTF8String); return false; }
    MLPredictionOptions* o = [MLPredictionOptions new]; o.outputBackings = out; id r = [m predictionFromFeatures:f options:o error:&e]; if (!r) { logf("model run: %s", e.localizedDescription.UTF8String); return false; } return true;
  }
}

void setColour(ToPlanar& p, const ColorInfo& c) {
  const float kr = c.matrix == 709 ? 0.2126f : c.matrix == 2020 ? 0.2627f : 0.299f, kb = c.matrix == 709 ? 0.0722f : c.matrix == 2020 ? 0.0593f : 0.114f, kg = 1 - kr - kb;
  p.coef = {2 * (1 - kr), 2 * kb * (1 - kb) / kg, 2 * kr * (1 - kr) / kg, 2 * (1 - kb)};
  const float code = c.bits > 8 ? 65535.f / 64 : 255.f, u = c.bits > 8 ? 4 : 1, top = c.bits > 8 ? 1023 : 255; // texture value 1.0 in code values
  const float ys = c.full ? top : 219 * u, cs = c.full ? top : 224 * u; p.range = {code / ys, c.full ? 0 : -16 * u / ys, code / cs, -128 * u / cs};
}

// ---- backend ----------------------------------------------------------------------------------------------------------

static bool planar2(OSType t, int* bits) {
  switch (t) {
    case kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange: case kCVPixelFormatType_420YpCbCr8BiPlanarFullRange: case kCVPixelFormatType_422YpCbCr8BiPlanarVideoRange: case kCVPixelFormatType_422YpCbCr8BiPlanarFullRange: case kCVPixelFormatType_444YpCbCr8BiPlanarVideoRange: case kCVPixelFormatType_444YpCbCr8BiPlanarFullRange: *bits = 8; return true;
    case kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange: case kCVPixelFormatType_420YpCbCr10BiPlanarFullRange: case kCVPixelFormatType_422YpCbCr10BiPlanarVideoRange: case kCVPixelFormatType_422YpCbCr10BiPlanarFullRange: case kCVPixelFormatType_444YpCbCr10BiPlanarVideoRange: case kCVPixelFormatType_444YpCbCr10BiPlanarFullRange: case kCVPixelFormatType_422YpCbCr16BiPlanarVideoRange: case kCVPixelFormatType_444YpCbCr16BiPlanarVideoRange: *bits = 16; return true;
    default: return false;
  }
}

static OSType plainFormat(bool deep, bool full) { return deep ? (full ? kCVPixelFormatType_420YpCbCr10BiPlanarFullRange : kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange) : (full ? kCVPixelFormatType_420YpCbCr8BiPlanarFullRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange); }

static AVPixelFormat pickFormat(AVCodecContext* c, const AVPixelFormat* f) {
  const AVPixFmtDescriptor* d = av_pix_fmt_desc_get(c->sw_pix_fmt); const bool fine = d && !(d->flags & (AV_PIX_FMT_FLAG_ALPHA | AV_PIX_FMT_FLAG_RGB | AV_PIX_FMT_FLAG_BAYER)); AVPixelFormat soft = AV_PIX_FMT_NONE;
  for (; *f != AV_PIX_FMT_NONE; f++) { if (*f == AV_PIX_FMT_VIDEOTOOLBOX && fine) return *f; auto* q = av_pix_fmt_desc_get(*f); if (q && !(q->flags & AV_PIX_FMT_FLAG_HWACCEL)) soft = *f; }
  return soft;
}

class AppleBackend : public Backend {
 public:
  explicit AppleBackend(BackendOptions o) : opt_(std::move(o)), enhance_(std::make_shared<EnhanceModels>(opt_.resources + "/models")) {}
  ~AppleBackend() override { if (vt_) av_buffer_unref(&vt_); for (auto& p : pools_) CVPixelBufferPoolRelease(p.second); }
  std::string readText(const std::vector<uint8_t>& b) override {
    @autoreleasepool { NSString* s = nil; BOOL lossy = NO; NSData* d = [NSData dataWithBytesNoCopy:(void*)b.data() length:b.size() freeWhenDone:NO]; const NSStringEncoding e = [NSString stringEncodingForData:d encodingOptions:@{NSStringEncodingDetectionAllowLossyKey: @NO} convertedString:&s usedLossyConversion:&lossy]; return e && s ? std::string(s.UTF8String ?: "") : ""; }
  }
  std::string languageOf(const std::string& text) override {
    @autoreleasepool { NLLanguageRecognizer* r = [NLLanguageRecognizer new]; NSString* s = @(text.c_str()); if (!s.length) return ""; [r processString:s]; NLLanguage l = r.dominantLanguage; return l && [r languageHypothesesWithMaximum:1][l].doubleValue > 0.5 ? l.UTF8String : ""; }
  }
  std::vector<std::string> fontFiles(const std::string& name) override {
    @autoreleasepool {
      std::vector<std::string> o; NSString* n = @(name.c_str()); if (!n.length) return o;
      for (id key in @[(id)kCTFontFamilyNameAttribute, (id)kCTFontDisplayNameAttribute, (id)kCTFontNameAttribute]) {
        CTFontDescriptorRef d = CTFontDescriptorCreateWithAttributes((__bridge CFDictionaryRef) @{key: n}); NSArray* all = CFBridgingRelease(CTFontDescriptorCreateMatchingFontDescriptors(d, (__bridge CFSetRef)[NSSet setWithObject:key])); CFRelease(d);
        for (int pass = 0; pass < 2 && o.empty(); pass++) for (id m in all) { // of families with many weights, the regular and the bold one are enough
          auto* f = (__bridge CTFontDescriptorRef)m; NSURL* u = CFBridgingRelease(CTFontDescriptorCopyAttribute(f, kCTFontURLAttribute)); NSDictionary* t = CFBridgingRelease(CTFontDescriptorCopyAttribute(f, kCTFontTraitsAttribute)); const double w = [t[(id)kCTFontWeightTrait] doubleValue];
          if (u.fileURL && (pass || std::fabs(w) < 0.1 || (w > 0.3 && w < 0.5)) && std::find(o.begin(), o.end(), u.path.UTF8String) == o.end()) o.push_back(u.path.UTF8String);
        }
        if (!o.empty()) break;
      }
      return o;
    }
  }
  std::string name() const override { return std::string("Apple silicon (") + (gpu_.dev ? gpu_.dev.name.UTF8String : "GPU") + " + Neural Engine)"; }

  bool load(std::string& err, const std::function<void(double, const char*)>& progress) override {
    if (!gpu_.load(opt_.resources + "/gpu.metallib", err)) return false;
    av_hwdevice_ctx_create(&vt_, AV_HWDEVICE_TYPE_VIDEOTOOLBOX, nullptr, nullptr, 0);
    detQ_ = [gpu_.dev newCommandQueue]; capQ_ = [gpu_.dev newCommandQueue]; outQ_ = [gpu_.dev newCommandQueue];
    for (int k = 0; k < 4; k++) { // planes: luma or chroma, 8 or 16 bit; copy or patch
      MTLRenderPipelineDescriptor* d = [MTLRenderPipelineDescriptor new]; d.vertexFunction = [gpu_.lib newFunctionWithName:@"quad_v"]; auto* a = d.colorAttachments[0];
      a.pixelFormat = k == 0 ? MTLPixelFormatR8Unorm : k == 1 ? MTLPixelFormatRG8Unorm : k == 2 ? MTLPixelFormatR16Unorm : MTLPixelFormatRG16Unorm; NSError* e = nil;
      d.fragmentFunction = [gpu_.lib newFunctionWithName:@"copy_f"]; copy_[k] = [gpu_.dev newRenderPipelineStateWithDescriptor:d error:&e];
      a.blendingEnabled = YES; a.sourceRGBBlendFactor = MTLBlendFactorSourceAlpha; a.destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha; a.sourceAlphaBlendFactor = MTLBlendFactorZero; a.destinationAlphaBlendFactor = MTLBlendFactorOne;
      d.fragmentFunction = [gpu_.lib newFunctionWithName:@"patch_f"]; patch_[k] = [gpu_.dev newRenderPipelineStateWithDescriptor:d error:&e]; if (!copy_[k] || !patch_[k]) { err = "GPU compositing set-up failed"; return false; }
    }
    restorer_ = std::make_unique<Restorer>(gpu_, opt_.lanes); std::atomic<int> done{0}; const double total = 10;
    std::string e1, e2; bool ok1 = false, ok2 = false;
    std::thread a([&] { @autoreleasepool { ok1 = restorer_->load(opt_.resources + "/models", e1, [&](const char* w) { progress(++done / total, w); }); } });
    std::thread b([&] { @autoreleasepool { ok2 = setDetector(opt_.detector, e2); progress(++done / total, "detector"); } });
    a.join(); b.join(); if (!ok1) err = e1; else if (!ok2) err = e2; if (ok1 && ok2) warmUp(); return ok1 && ok2;
  }
  /// The first use of everything takes several times as long as the second, so let it not be the person's first video.
  void warmUp() {
    @autoreleasepool {
      auto f = std::make_shared<AppleFrame>(); f->width = 1280; f->height = 720; f->pb = fresh(1280, 720, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange); if (!f->pb) return; textures(f->pb, 8, false, f->y, f->c);
      std::thread vt([&] { wakeVideoToolbox(*this); }), look([&] { for (int i = 0; i < 3; i++) analyse(*f, 0.06f); }); Window w; w.count = 13; for (int i = 0; i < 13; i++) { WindowFrame q; q.index = i; q.crop = {400, 200, 300, 300}; q.cap = capture(*f, q.crop); w.frames.push_back(std::move(q)); }
      restorer_->restore(w, [](int, std::vector<uint8_t>&&) {}, std::atomic<bool>{false}); look.join(); vt.join();
    }
  }

  bool setDetector(const std::string& which, std::string& err) override {
    auto d = std::make_shared<Detector>(); d->name = which; d->path = opt_.resources + "/models/detector_" + which + ".mlmodelc";
    if (!d->shape(0, err)) return false; // landscape first, the others when a video needs them
    std::lock_guard<std::mutex> l(m_); det_ = d; return true;
  }

  std::unique_ptr<PacketDecoder> makeDecoder(const AVStream* s) override { return makeVtDecoder(*this, s); }
  const AVCodec* findDecoder(int id) override {
    if (id == AV_CODEC_ID_AV1 && VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1)) if (auto* c = avcodec_find_decoder_by_name("av1")) return c;
    return avcodec_find_decoder((AVCodecID)id);
  }
  bool setupDecoder(AVCodecContext* c, const AVCodec* codec) override {
    CMVideoCodecType t = 0;
    switch (codec->id) { case AV_CODEC_ID_H264: t = kCMVideoCodecType_H264; break; case AV_CODEC_ID_HEVC: t = kCMVideoCodecType_HEVC; break; case AV_CODEC_ID_PRORES: t = kCMVideoCodecType_AppleProRes422; break; case AV_CODEC_ID_VP9: t = kCMVideoCodecType_VP9; if (__builtin_available(macOS 11, *)) VTRegisterSupplementalVideoDecoderIfAvailable(t); break; case AV_CODEC_ID_AV1: t = kCMVideoCodecType_AV1; break; default: return false; }
    if (!vt_ || !VTIsHardwareDecodeSupported(t)) return false;
    for (int i = 0;; i++) { const AVCodecHWConfig* h = avcodec_get_hw_config(codec, i); if (!h) return false; if (h->device_type == AV_HWDEVICE_TYPE_VIDEOTOOLBOX && (h->methods & AV_CODEC_HW_CONFIG_METHOD_HW_DEVICE_CTX)) break; }
    c->hw_device_ctx = av_buffer_ref(vt_); c->get_format = pickFormat; return true;
  }

  FramePtr wrap(const AVFrame* f) override {
    auto r = std::make_shared<AppleFrame>(); r->color = colorOf(f); r->width = f->width; r->height = f->height; int bits = 8;
    if (f->format == AV_PIX_FMT_VIDEOTOOLBOX) {
      auto pb = (CVPixelBufferRef)f->data[3]; r->hardware = true;
      r->pb = planar2(CVPixelBufferGetPixelFormatType(pb), &bits) && CVPixelBufferGetIOSurface(pb) ? CVPixelBufferRetain(pb) : transfer(pb, r->color);
    } else r->pb = upload(f, r->color);
    if (!r->pb) return nullptr;
    planar2(CVPixelBufferGetPixelFormatType(r->pb), &bits); r->color.bits = bits > 8 ? 10 : 8;
    if (f->chroma_location == AVCHROMA_LOC_CENTER) r->chromaShift[0] = 0; else if (f->chroma_location == AVCHROMA_LOC_TOPLEFT) r->chromaShift[1] = 0.25f;
    textures(r->pb, bits, false, r->y, r->c); return r->y && r->c ? r : nullptr;
  }

  Analysis analyse(const Frame& fr, float minConf) override {
    @autoreleasepool {
      auto& f = static_cast<const AppleFrame&>(fr); std::shared_ptr<Detector> det; { std::lock_guard<std::mutex> l(m_); det = det_; }
      const int k = f.width * 3 >= f.height * 5 ? 0 : f.width * 5 <= f.height * 3 ? 1 : 2; std::string err; Shape* s = det->shape(k, err); Analysis a; if (!s) { logf("%s", err.c_str()); return a; }
      auto &pool = *gpu_.bufs; const int W = s->w, H = s->h; BufPtr img = pool.get(3, H, W), p[3], proto = pool.get(32, H / 4, W / 4); for (int i = 0; i < 3; i++) p[i] = pool.get(98, H >> (3 + i), W >> (3 + i));
      const float scale = std::min((float)W / f.width, (float)H / f.height); const int nw = std::min(W, (int)std::lround(f.width * scale)), nh = std::min(H, (int)std::lround(f.height * scale)), px = (W - nw) / 2, py = (H - nh) / 2;
      { ToPlanar q{}; setColour(q, f.color); const float cw = f.c.width, ch = f.c.height; q.scale = {(float)f.width / nw, (float)f.height / nh}; q.offset = {0, 0}; q.lumaInv = {1.f / f.y.width, 1.f / f.y.height}; const float rx = cw / f.y.width, ry = ch / f.y.height;
        q.chromaMul = {rx / cw, ry / ch}; q.chromaAdd = {rx < 1 ? f.chromaShift[0] / cw : 0, ry < 1 ? f.chromaShift[1] / ch : 0}; q.size = {(uint32_t)W, (uint32_t)H}; q.lo = {(uint32_t)px, (uint32_t)py}; q.hi = {(uint32_t)(px + nw), (uint32_t)(py + nh)}; q.pad = 114 / 255.f; q.bgr = bgr_;
        const int gw = W / 16, gh = H / 16; id<MTLBuffer> sig = [gpu_.dev newBufferWithLength:gw * gh * 4 options:0]; simd_uint2 size = {(uint32_t)W, (uint32_t)H};
        id<MTLCommandBuffer> c = [detQ_ commandBuffer]; id<MTLComputeCommandEncoder> e = [c computeCommandEncoder]; [e setComputePipelineState:gpu_.toPlanar]; [e setTexture:f.y atIndex:0]; [e setTexture:f.c atIndex:1]; [e setBytes:&q length:sizeof q atIndex:0]; [e setBuffer:img->mtl offset:0 atIndex:1];
        [e dispatchThreads:MTLSizeMake(W, H, 1) threadsPerThreadgroup:MTLSizeMake(32, 8, 1)]; [e setComputePipelineState:gpu_.signature]; [e setBuffer:img->mtl offset:0 atIndex:0]; [e setBuffer:sig offset:0 atIndex:1]; [e setBytes:&size length:8 atIndex:2]; [e dispatchThreads:MTLSizeMake(gw, gh, 1) threadsPerThreadgroup:MTLSizeMake(8, 4, 1)];
        [e endEncoding]; [c commit]; [c waitUntilCompleted]; const int y0 = (py + 15) / 16, y1 = (py + nh) / 16, x0 = (px + 15) / 16, x1 = (px + nw) / 16; for (int y = y0; y < y1; y++) for (int x = x0; x < x1; x++) a.signature.push_back(((float*)sig.contents)[y * gw + x]); }
      if (minConf >= 1) { a.skipped = true; return a; }
      if (!s->model.run(@{@"image": img->arr}, @{@"p3": p[0]->arr, @"p4": p[1]->arr, @"p5": p[2]->arr, @"proto": proto->arr})) return a;
      a.found = decode(p, *proto, minConf, W, H, px, py, (float)nw / f.width, (float)nh / f.height, f.width, f.height); return a;
    }
  }

  CapturePtr capture(const Frame& fr, IRect r) override {
    @autoreleasepool {
      auto& f = static_cast<const AppleFrame&>(fr); auto c = std::make_shared<AppleCapture>(); c->roi = r; std::copy(f.chromaShift, f.chromaShift + 2, c->chromaShift);
      const int sx = (int)(f.y.width / f.c.width), sy = (int)(f.y.height / f.c.height), longest = std::max(r.w, r.h), k = longest > 2048 ? 4 : longest > 1024 ? 2 : 1; c->scale = 1.f / k;
      auto up = [](int v) { return (v + 63) / 64 * 64; }; const int w = up((r.w + k - 1) / k), h = up((r.h + k - 1) / k); // texture sizes in steps, so the pool can reuse them
      c->keepY = gpu_.textures->get(f.y.pixelFormat, w, h, false, c->y); c->keepC = gpu_.textures->get(f.c.pixelFormat, w / sx, h / sy, false, c->c);
      id<MTLCommandBuffer> b; { std::lock_guard<std::mutex> l(capM_); c->ticket = ++ticket_; b = [capQ_ commandBuffer]; [b enqueue]; }
      if (k == 1) {
        id<MTLBlitCommandEncoder> e = [b blitCommandEncoder]; auto copy = [&](id<MTLTexture> s, id<MTLTexture> d, int x, int y) { const int cw = std::min<int>((int)d.width, (int)s.width - x), ch = std::min<int>((int)d.height, (int)s.height - y); [e copyFromTexture:s sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(x, y, 0) sourceSize:MTLSizeMake(cw, ch, 1) toTexture:d destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0, 0, 0)]; };
        copy(f.y, c->y, r.x, r.y); copy(f.c, c->c, r.x / sx, r.y / sy); [e endEncoding];
      } else {
        id<MTLComputeCommandEncoder> e = [b computeCommandEncoder]; [e setComputePipelineState:gpu_.shrink]; auto put = [&](id<MTLTexture> s, id<MTLTexture> d, float x, float y) { simd_float4 q = {x, y, (float)k, 0}; [e setTexture:s atIndex:0]; [e setTexture:d atIndex:1]; [e setBytes:&q length:16 atIndex:0]; [e dispatchThreads:MTLSizeMake(d.width, d.height, 1) threadsPerThreadgroup:MTLSizeMake(16, 16, 1)]; };
        put(f.y, c->y, r.x, r.y); put(f.c, c->c, (float)r.x / sx, (float)r.y / sy); [e endEncoding];
      }
      [b encodeSignalEvent:gpu_.captured value:c->ticket]; CVPixelBufferRef pb = CVPixelBufferRetain(f.pb); [b addCompletedHandler:^(id<MTLCommandBuffer>) { CVPixelBufferRelease(pb); }]; [b commit]; return c;
    }
  }

  std::shared_ptr<Chain> makeChain() override { return restorer_->makeChain(); }
  bool restore(Window& w, const std::function<void(int, std::vector<uint8_t>&&)>& out, const std::atomic<bool>& cancel, int) override { return restorer_->restore(w, out, cancel); }

  FramePtr composite(const FramePtr& fp, const std::vector<PatchPtr>& patches, int bits) override {
    @autoreleasepool {
      auto& f = static_cast<const AppleFrame&>(*fp); const OSType t = CVPixelBufferGetPixelFormatType(f.pb), want = plainFormat(bits > 8, f.color.full);
      if (patches.empty() && t == want) return fp;
      auto o = blank(f, (int)CVPixelBufferGetWidth(f.pb), (int)CVPixelBufferGetHeight(f.pb), bits); if (!o) return nullptr;
      std::vector<std::shared_ptr<void>> keep; struct T { id<MTLTexture> y, c, m; }; std::vector<T> tx;
      for (auto& p : patches) {
        T q; const bool wide = p->bits > 8; const int S = kModelSize, H = S / 2, by = wide ? 2 : 1; keep.push_back(gpu_.textures->get(wide ? MTLPixelFormatR16Unorm : MTLPixelFormatR8Unorm, S, S, true, q.y)); keep.push_back(gpu_.textures->get(wide ? MTLPixelFormatRG16Unorm : MTLPixelFormatRG8Unorm, H, H, true, q.c)); keep.push_back(gpu_.textures->get(MTLPixelFormatR8Unorm, kMaskSize, kMaskSize, true, q.m));
        [q.y replaceRegion:MTLRegionMake2D(0, 0, S, S) mipmapLevel:0 withBytes:p->yuv.data() bytesPerRow:S * by]; std::vector<uint8_t> uv(H * H * 2 * by); const uint8_t *u = p->yuv.data() + S * S * by, *v = u + H * H * by;
        if (wide) { auto *a = (const uint16_t*)u, *b = (const uint16_t*)v; auto* d = (uint16_t*)uv.data(); for (int i = 0; i < H * H; i++) { d[2 * i] = a[i]; d[2 * i + 1] = b[i]; } } else for (int i = 0; i < H * H; i++) { uv[2 * i] = u[i]; uv[2 * i + 1] = v[i]; }
        [q.c replaceRegion:MTLRegionMake2D(0, 0, H, H) mipmapLevel:0 withBytes:uv.data() bytesPerRow:H * 2 * by]; [q.m replaceRegion:MTLRegionMake2D(0, 0, kMaskSize, kMaskSize) mipmapLevel:0 withBytes:p->mask.data() bytesPerRow:kMaskSize]; tx.push_back(q);
      }
      id<MTLCommandBuffer> b = [outQ_ commandBuffer]; struct Quad { simd_float4 rect, uv; }; struct Copy { simd_float2 step, shift; float gain; }; // as in gpu.metal
      auto gain = [bits](int from) { return bits > 8 && from <= 8 ? 65280 / 65535.f : bits <= 8 && from > 8 ? 65535 / 65280.f : 1.f; }; int deep = 8; planar2(t, &deep); // 10-bit numbers sit at the top of 16
      for (int plane = 0; plane < 2; plane++) {
        id<MTLTexture> dst = plane ? o->c : o->y, src = plane ? f.c : f.y; MTLRenderPassDescriptor* d = [MTLRenderPassDescriptor renderPassDescriptor]; d.colorAttachments[0].texture = dst; d.colorAttachments[0].loadAction = MTLLoadActionDontCare; d.colorAttachments[0].storeAction = MTLStoreActionStore;
        id<MTLRenderCommandEncoder> e = [b renderCommandEncoderWithDescriptor:d]; const int k = (bits > 8 ? 2 : 0) + plane; Quad q{{-1, 1, 1, -1}, {0, 0, 1, 1}}; Copy how{{(float)(src.width / dst.width), (float)(src.height / dst.height)}, {0, 0}, gain(deep)}; if (how.step.x > 1) how.shift.x = 2 * f.chromaShift[0]; if (how.step.y > 1) how.shift.y = 2 * f.chromaShift[1];
        [e setRenderPipelineState:copy_[k]]; [e setVertexBytes:&q length:sizeof q atIndex:0]; [e setFragmentBytes:&how length:sizeof how atIndex:0]; [e setFragmentTexture:src atIndex:0]; [e drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4];
        if (tx.size()) [e setRenderPipelineState:patch_[k]];
        for (size_t i = 0; i < tx.size(); i++) { // chroma samples sit left of centre, the patch's own are centred
          const IRect r = patches[i]->rect; const float W = f.y.width, H = f.y.height, ux = plane ? (0.5f - f.chromaShift[0] * 2 - 0.5f) / r.w : 0, uy = plane ? -f.chromaShift[1] * 2 / r.h : 0; q.rect = {2 * r.x / W - 1, 1 - 2 * r.y / H, 2 * (r.x + r.w) / W - 1, 1 - 2 * (r.y + r.h) / H}; q.uv = {ux, uy, 1 + ux, 1 + uy};
          const float g = gain(patches[i]->bits); [e setVertexBytes:&q length:sizeof q atIndex:0]; [e setFragmentBytes:&g length:sizeof g atIndex:0]; [e setFragmentTexture:plane ? tx[i].c : tx[i].y atIndex:0]; [e setFragmentTexture:tx[i].m atIndex:1]; [e drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4];
        }
        [e endEncoding];
      }
      [b commit]; [b waitUntilCompleted]; return o;
    }
  }

  std::unique_ptr<PictureMaker> makePictures(const EnhanceOptions& o, std::string& err) override {
    if (!enhance_->load(o.upscale, o.between, err)) return nullptr; return makeAppleMaker(gpu_, enhance_, o, [this](const AppleFrame& like, int w, int h, int bits) { return blank(like, w, h, bits); });
  }

  void warm(bool upscale, bool between) override {
    @autoreleasepool {
      EnhanceOptions o; o.width = 2560; o.height = 1440; o.upscale = upscale; o.between = between; o.rate = 30; std::string err; auto maker = makePictures(o, err); if (!maker) return; EnhancedPtr last;
      for (int h : {720, 1080}) { auto f = std::make_shared<AppleFrame>(); f->width = h * 16 / 9; f->height = h; f->pb = fresh(f->width, h, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange); if (!f->pb) return; textures(f->pb, 8, false, f->y, f->c); auto e = maker->prepare(f); if (!e) return; if (between && last) maker->between(*last, *e, 0.5f); else maker->finish(*e); last = e; }
    }
  }

  AVFrame* toEncoder(const Frame& fr, const AVCodecContext* c) override {
    auto& f = static_cast<const AppleFrame&>(fr); AVFrame* a = av_frame_alloc(); a->format = AV_PIX_FMT_VIDEOTOOLBOX; a->width = f.width; a->height = f.height; a->data[3] = (uint8_t*)CVPixelBufferRetain(f.pb);
    a->buf[0] = av_buffer_create(a->data[3], 1, [](void*, uint8_t* p) { CVPixelBufferRelease((CVPixelBufferRef)p); }, nullptr, 0);
    a->colorspace = c->colorspace; a->color_primaries = c->color_primaries; a->color_trc = c->color_trc; a->chroma_location = c->chroma_sample_location; a->sample_aspect_ratio = c->sample_aspect_ratio; av_vt_pixbuf_set_attachments(nullptr, f.pb, a); return a; // with other labels than the encoder's own, VideoToolbox would convert the colours
  }
  const AVCodec* setupEncoder(AVCodecContext*& c, const std::string& codec, int bits, double quality) override {
    const AVCodec* k = avcodec_find_encoder_by_name(codec == "h264" ? "h264_videotoolbox" : codec == "prores" ? "prores_videotoolbox" : "hevc_videotoolbox"); if (!k) return nullptr;
    c = avcodec_alloc_context3(k); c->pix_fmt = AV_PIX_FMT_VIDEOTOOLBOX; c->sw_pix_fmt = bits > 8 ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12;
    if (codec != "prores") { c->flags |= AV_CODEC_FLAG_QSCALE; c->global_quality = (int)std::lround(clampv(quality, 0.01, 1.0) * 100) * FF_QP2LAMBDA; }
    if (codec == "h264") { av_opt_set(c->priv_data, "profile", "high", 0); av_opt_set(c->priv_data, "coder", "cabac", 0); } else if (codec == "hevc") { av_opt_set(c->priv_data, "profile", bits > 8 ? "main10" : "main", 0); c->codec_tag = MKTAG('h', 'v', 'c', '1'); } else av_opt_set(c->priv_data, "profile", "hq", 0);
    if (codec == "hevc" && quality < 0.7) av_opt_set_int(c->priv_data, "prio_speed", 1, 0); // half as fast again, for half a decibel
    av_opt_set_int(c->priv_data, "allow_sw", 1, 0); return k;
  }
  std::shared_ptr<void> stayAwake(const char* why) override {
    id<NSObject> t = [[NSProcessInfo processInfo] beginActivityWithOptions:NSActivityUserInitiated | NSActivityIdleSystemSleepDisabled reason:@(why)];
    return std::shared_ptr<void>(nullptr, [t](void*) { [[NSProcessInfo processInfo] endActivity:t]; });
  }
  void trim() override { gpu_.bufs->trim(); gpu_.textures->trim(); }
  Restorer& restorer() { return *restorer_; }

 private:
  struct Shape { int w, h; Model model; };
  struct Detector {
    std::string name, path; std::mutex m; std::unique_ptr<Shape> s[3];
    Shape* shape(int k, std::string& err) {
      std::lock_guard<std::mutex> l(m); if (s[k]) return s[k].get(); static const int W[] = {640, 384, 640}, H[] = {384, 640, 640}; auto n = std::make_unique<Shape>(); n->w = W[k]; n->h = H[k];
      if (!n->model.load(path, MLComputeUnitsCPUAndNeuralEngine, ("s" + std::to_string(n->w) + "x" + std::to_string(n->h)).c_str(), err)) return nullptr; s[k] = std::move(n); return s[k].get();
    }
  };
  BackendOptions opt_; Gpu gpu_; std::unique_ptr<Restorer> restorer_; std::shared_ptr<EnhanceModels> enhance_; std::mutex m_, capM_, poolM_; std::shared_ptr<Detector> det_; AVBufferRef* vt_ = nullptr; id<MTLCommandQueue> detQ_, capQ_, outQ_; uint64_t ticket_ = 0; id<MTLRenderPipelineState> copy_[4], patch_[4];
  std::map<std::array<int, 3>, CVPixelBufferPoolRef> pools_; uint32_t bgr_ = 1; // the detector is fed BGR, as Lada does

  void textures(CVPixelBufferRef pb, int bits, bool target, id<MTLTexture> __strong& y, id<MTLTexture> __strong& c) {
    IOSurfaceRef s = CVPixelBufferGetIOSurface(pb); auto make = [&](int plane, MTLPixelFormat f) { MTLTextureDescriptor* d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:f width:CVPixelBufferGetWidthOfPlane(pb, plane) height:CVPixelBufferGetHeightOfPlane(pb, plane) mipmapped:NO]; d.usage = MTLTextureUsageShaderRead | (target ? MTLTextureUsageRenderTarget | MTLTextureUsageShaderWrite : 0); d.storageMode = MTLStorageModeShared; return [gpu_.dev newTextureWithDescriptor:d iosurface:s plane:plane]; };
    y = make(0, bits > 8 ? MTLPixelFormatR16Unorm : MTLPixelFormatR8Unorm); c = make(1, bits > 8 ? MTLPixelFormatRG16Unorm : MTLPixelFormatRG8Unorm);
  }
  /// An empty picture with the colours of another one.
  std::shared_ptr<AppleFrame> blank(const AppleFrame& like, int w, int h, int bits) {
    auto o = std::make_shared<AppleFrame>(); static_cast<Frame&>(*o) = like; o->width = w; o->height = h; o->color.bits = bits; std::copy(like.chromaShift, like.chromaShift + 2, o->chromaShift); o->pb = fresh(w, h, plainFormat(bits > 8, like.color.full)); if (!o->pb) return nullptr;
    CVBufferPropagateAttachments(like.pb, o->pb); textures(o->pb, bits, true, o->y, o->c); return o;
  }
  /// A new picture from a pool.
  CVPixelBufferRef fresh(int w, int h, OSType f) {
    std::lock_guard<std::mutex> l(poolM_); auto& p = pools_[{w, h, (int)f}];
    if (!p) CVPixelBufferPoolCreate(nil, nil, (__bridge CFDictionaryRef) @{(id)kCVPixelBufferPixelFormatTypeKey: @(f), (id)kCVPixelBufferWidthKey: @(w), (id)kCVPixelBufferHeightKey: @(h), (id)kCVPixelBufferIOSurfacePropertiesKey: @{}, (id)kCVPixelBufferMetalCompatibilityKey: @YES}, &p);
    CVPixelBufferRef b = nil; CVPixelBufferPoolCreatePixelBuffer(nil, p, &b); return b;
  }
  CVPixelBufferRef transfer(CVPixelBufferRef src, const ColorInfo& ci) { // unusual surface layouts: let VideoToolbox convert
    static VTPixelTransferSessionRef s = nil; static std::mutex m; std::lock_guard<std::mutex> l(m); if (!s) VTPixelTransferSessionCreate(nil, &s);
    CVPixelBufferRef d = fresh((int)CVPixelBufferGetWidth(src), (int)CVPixelBufferGetHeight(src), plainFormat(ci.bits > 8, ci.full)); if (d && VTPixelTransferSessionTransferImage(s, src, d)) { CVPixelBufferRelease(d); d = nil; } return d;
  }
  CVPixelBufferRef upload(const AVFrame* f, const ColorInfo& ci) { // pictures decoded in software
    const bool deep = ci.bits > 8; CVPixelBufferRef d = fresh(f->width, f->height, plainFormat(deep, ci.full)); if (!d) return nil;
    thread_local std::unique_ptr<SwsContext, void (*)(SwsContext*)> sws(nullptr, sws_freeContext); const AVPixelFormat out = deep ? AV_PIX_FMT_P010 : AV_PIX_FMT_NV12;
    SwsContext* c = sws_getCachedContext(sws.release(), f->width, f->height, (AVPixelFormat)f->format, f->width, f->height, out, SWS_BILINEAR | SWS_ACCURATE_RND, nullptr, nullptr, nullptr); sws.reset(c); if (!c) { CVPixelBufferRelease(d); return nil; }
    const int* co = sws_getCoefficients(ci.matrix == 709 ? SWS_CS_ITU709 : ci.matrix == 2020 ? SWS_CS_BT2020 : SWS_CS_ITU601); const AVPixFmtDescriptor* pd = av_pix_fmt_desc_get((AVPixelFormat)f->format); sws_setColorspaceDetails(c, co, pd->flags & AV_PIX_FMT_FLAG_RGB ? 1 : ci.full, co, ci.full, 0, 1 << 16, 1 << 16);
    CVPixelBufferLockBaseAddress(d, 0); uint8_t* dst[4] = {(uint8_t*)CVPixelBufferGetBaseAddressOfPlane(d, 0), (uint8_t*)CVPixelBufferGetBaseAddressOfPlane(d, 1)}; int ls[4] = {(int)CVPixelBufferGetBytesPerRowOfPlane(d, 0), (int)CVPixelBufferGetBytesPerRowOfPlane(d, 1)};
    sws_scale(c, f->data, f->linesize, 0, f->height, dst, ls); CVPixelBufferUnlockBaseAddress(d, 0); return d;
  }

  /// YOLO11-seg output -> boxes in frame pixels with a small probability map each.
  static std::vector<Detection> decode(const BufPtr* p, const Buf& proto, float minConf, int W, int H, int px, int py, float sx, float sy, int fw, int fh) {
    struct Cand { Box b; float conf; int cls, lvl, x, y; }; std::vector<Cand> cs; const float t = std::log(minConf / (1 - minConf));
    for (int l = 0; l < 3; l++) {
      const Buf& a = *p[l]; const int w = a.w, h = a.h, s = 8 << l; auto at = [&](int c, int y, int x) { return (float)a.ptr[((size_t)c * h + y) * a.stride + x]; };
      for (int c = 0; c < 2; c++) for (int y = 0; y < h; y++) { const __fp16* row = a.ptr + ((size_t)(64 + c) * h + y) * a.stride; for (int x = 0; x < w; x++) if (row[x] > t && row[x] >= at(65 - c, y, x)) {
        float d[4]; for (int k = 0; k < 4; k++) { float e[16], m = -1e9f, z = 0, v = 0; for (int i = 0; i < 16; i++) { e[i] = at(k * 16 + i, y, x); m = std::max(m, e[i]); } for (int i = 0; i < 16; i++) { const float q = std::exp(e[i] - m); z += q; v += q * i; } d[k] = v / z * s; }
        const float cx = (x + 0.5f) * s, cy = (y + 0.5f) * s; cs.push_back({{cx - d[0], cy - d[1], cx + d[2], cy + d[3]}, 1 / (1 + std::exp(-(float)row[x])), c, l, x, y}); } }
    }
    std::sort(cs.begin(), cs.end(), [](const Cand& a, const Cand& b) { return a.conf > b.conf; }); std::vector<Cand> keep;
    for (auto& c : cs) { bool ok = true; for (auto& k : keep) if (k.cls == c.cls) { const float iw = std::min(k.b.r, c.b.r) - std::max(k.b.l, c.b.l), ih = std::min(k.b.b, c.b.b) - std::max(k.b.t, c.b.t); if (iw > 0 && ih > 0 && iw * ih > 0.7f * (k.b.w() * k.b.h() + c.b.w() * c.b.h() - iw * ih)) { ok = false; break; } } if (ok) keep.push_back(c); if (keep.size() >= 50) break; }
    std::vector<Detection> r;
    for (auto& c : keep) {
      Detection d; d.conf = c.conf; d.cls = c.cls; d.box = {clampv((c.b.l - px) / sx, 0.f, (float)fw), clampv((c.b.t - py) / sy, 0.f, (float)fh), clampv((c.b.r - px) / sx, 0.f, (float)fw), clampv((c.b.b - py) / sy, 0.f, (float)fh)}; if (d.box.w() < 4 || d.box.h() < 4) continue;
      const Buf& a = *p[c.lvl]; float co[32]; for (int i = 0; i < 32; i++) co[i] = a.ptr[((size_t)(66 + i) * a.h + c.y) * a.stride + c.x];
      const int x0 = clampv((int)std::floor(c.b.l / 4), 0, W / 4 - 1), x1 = clampv((int)std::ceil(c.b.r / 4), x0 + 1, W / 4), y0 = clampv((int)std::floor(c.b.t / 4), 0, H / 4 - 1), y1 = clampv((int)std::ceil(c.b.b / 4), y0 + 1, H / 4);
      auto m = std::make_shared<MaskMap>(); m->w = x1 - x0; m->h = y1 - y0; m->sx = 4 / sx; m->sy = 4 / sy; m->ox = ((x0 + 0.5f) * 4 - px) / sx; m->oy = ((y0 + 0.5f) * 4 - py) / sy; m->v.resize((size_t)m->w * m->h); std::vector<float> row(m->w);
      for (int y = y0; y < y1; y++) { std::fill(row.begin(), row.end(), 0.f); for (int i = 0; i < 32; i++) { const __fp16* q = proto.ptr + ((size_t)i * proto.h + y) * proto.stride + x0; for (int x = 0; x < m->w; x++) row[x] += co[i] * q[x]; } for (int x = 0; x < m->w; x++) m->v[(size_t)(y - y0) * m->w + x] = (uint8_t)(255 / (1 + std::exp(-row[x])) + 0.5f); }
      d.mask = m; r.push_back(std::move(d));
    }
    return r;
  }
};

std::unique_ptr<Backend> makeBackend(const BackendOptions& o) { return std::make_unique<AppleBackend>(o); }
#ifdef LADA_TEST
Restorer& testRestorer(Backend& b) { return static_cast<AppleBackend&>(b).restorer(); }
#endif

}  // namespace lp
