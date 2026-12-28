// SPDX-License-Identifier: AGPL-3.0
// What system.h leaves to a Mac's own frameworks.
#import <AudioToolbox/AudioToolbox.h>
#import <CoreText/CoreText.h>
#import <Foundation/Foundation.h>
#import <IOKit/IOKitLib.h>
#import <Metal/Metal.h>
#import <NaturalLanguage/NaturalLanguage.h>
#include <algorithm>
#include <cmath>
#include <thread>
#include "../system.h"

namespace lp {

int graphicsCores() {
  const io_service_t s = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("AGXAccelerator")); if (!s) return 0; int n = 0; if (CFTypeRef v = IORegistryEntryCreateCFProperty(s, CFSTR("gpu-core-count"), nullptr, 0)) { if (CFGetTypeID(v) == CFNumberGetTypeID()) CFNumberGetValue((CFNumberRef)v, kCFNumberIntType, &n); CFRelease(v); } IOObjectRelease(s); return n;
}
bool wholeMetal() { @autoreleasepool { for (id<MTLDevice> d in MTLCopyAllDevices()) if ([d supportsFamily:MTLGPUFamilyMac2]) return true; return false; } }
void askForSound() { std::thread([] { const AudioComponentDescription d{kAudioUnitType_Output, kAudioUnitSubType_HALOutput, kAudioUnitManufacturer_Apple, 0, 0}; AudioComponentFindNext(nullptr, &d); }).detach(); }
std::string readText(const std::vector<uint8_t>& b) {
  @autoreleasepool { NSString* s = nil; BOOL lossy = NO; NSData* d = [NSData dataWithBytesNoCopy:(void*)b.data() length:b.size() freeWhenDone:NO]; const NSStringEncoding e = [NSString stringEncodingForData:d encodingOptions:@{NSStringEncodingDetectionAllowLossyKey: @NO} convertedString:&s usedLossyConversion:&lossy]; return e && s ? std::string(s.UTF8String ?: "") : ""; }
}
std::string languageOf(const std::string& text) {
  @autoreleasepool { NLLanguageRecognizer* r = [NLLanguageRecognizer new]; NSString* s = @(text.c_str()); if (!s.length) return ""; [r processString:s]; NLLanguage l = r.dominantLanguage; return l && [r languageHypothesesWithMaximum:1][l].doubleValue > 0.5 ? l.UTF8String : ""; }
}
std::vector<std::string> fontFiles(const std::string& name) {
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
std::shared_ptr<void> stayAwake(const char* why) {
  id<NSObject> t = [[NSProcessInfo processInfo] beginActivityWithOptions:NSActivityUserInitiated | NSActivityIdleSystemSleepDisabled reason:@(why)];
  return std::shared_ptr<void>(nullptr, [t](void*) { [[NSProcessInfo processInfo] endActivity:t]; });
}

}  // namespace lp
