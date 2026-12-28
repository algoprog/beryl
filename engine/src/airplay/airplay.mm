// SPDX-License-Identifier: AGPL-3.0
// AirPlay for the app (app/main/airplay.js): Apple's own player, which hands the address of a video to a TV and is its remote then, and the
// Mac's own list of TVs, which opens above our button. The app loads this into itself, because the list belongs to a window of the program
// that opens it. Everything here runs on the main thread.
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <AppKit/AppKit.h>
#include <cmath>
#include <string>

// The few functions of Node-API that are needed. Electron has them; their names and shapes never change.
extern "C" {
typedef struct napi_env__* napi_env; typedef struct napi_value__* napi_value; typedef struct napi_callback_info__* napi_callback_info; typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
int napi_create_function(napi_env, const char*, size_t, napi_callback, void*, napi_value*); int napi_set_named_property(napi_env, napi_value, const char*, napi_value); int napi_get_cb_info(napi_env, napi_callback_info, size_t*, napi_value*, napi_value*, void**);
int napi_get_value_double(napi_env, napi_value, double*); int napi_get_value_bool(napi_env, napi_value, bool*); int napi_get_value_string_utf8(napi_env, napi_value, char*, size_t, size_t*); int napi_get_buffer_info(napi_env, napi_value, void**, size_t*);
int napi_create_object(napi_env, napi_value*); int napi_create_double(napi_env, double, napi_value*); int napi_get_boolean(napi_env, bool, napi_value*); int napi_create_string_utf8(napi_env, const char*, size_t, napi_value*);
}

@interface BerylAirPlay : NSObject <AVRoutePickerViewDelegate>
@end

@implementation BerylAirPlay {
 @public
  AVPlayer* player; AVRoutePickerView* list; AVMediaSelectionGroup* texts; NSString *error, *text /* the name of the subtitles that are shown */; bool open /* the list of TVs is */, ended, seeking;
}
- (instancetype)init {
  if (!(self = [super init])) return nil; player = [AVPlayer new]; player.allowsExternalPlayback = YES; player.muted = YES; player.preventsDisplaySleepDuringVideoPlayback = NO; player.appliesMediaSelectionCriteriaAutomatically = NO;
  [player addObserver:self forKeyPath:@"externalPlaybackActive" options:0 context:nil]; return self;
}
/// It is only heard on a TV, never on the Mac.
- (void)observeValueForKeyPath:(NSString*)key ofObject:(id)object change:(NSDictionary*)change context:(void*)context { player.muted = !player.externalPlaybackActive; }
- (void)close {
  [player removeObserver:self forKeyPath:@"externalPlaybackActive"]; player.muted = YES; [NSNotificationCenter.defaultCenter removeObserver:self]; [player pause]; [player replaceCurrentItemWithPlayerItem:nil]; player.allowsExternalPlayback = NO; list.delegate = nil; [list removeFromSuperview]; list = nil;
}
/// The Mac's list of TVs, above the place `at` of the window. It belongs to a button of Apple's; ours is the one that is seen.
- (bool)choose:(NSView*)in at:(NSRect)at {
  [list removeFromSuperview]; if (!in.flipped) at.origin.y = in.bounds.size.height - at.origin.y - at.size.height; list = [[AVRoutePickerView alloc] initWithFrame:at]; list.player = player; list.delegate = self; list.alphaValue = 0; [in addSubview:list]; [list layoutSubtreeIfNeeded];
  NSMutableArray<NSView*>* all = [NSMutableArray arrayWithObject:list]; NSButton* button = nil; for (NSUInteger i = 0; i < all.count && !button; i++) { if ([all[i] isKindOfClass:NSButton.class]) button = (NSButton*)all[i]; else [all addObjectsFromArray:all[i].subviews]; }
  if (!button) { [list removeFromSuperview]; list = nil; return false; } dispatch_async(dispatch_get_main_queue(), ^{ [button performClick:nil]; }); return true;
}
- (void)routePickerViewWillBeginPresentingRoutes:(AVRoutePickerView*)v { open = true; }
- (void)routePickerViewDidEndPresentingRoutes:(AVRoutePickerView*)v { open = false; dispatch_async(dispatch_get_main_queue(), ^{ if (self->list == v && !self->open) { [v removeFromSuperview]; self->list = nil; } }); } // unseen it would still take the clicks
- (void)load:(NSURL*)url rate:(double)rate {
  NSNotificationCenter* c = NSNotificationCenter.defaultCenter; [c removeObserver:self]; error = nil; ended = seeking = false; texts = nil; AVPlayerItem* item = [AVPlayerItem playerItemWithURL:url]; [player replaceCurrentItemWithPlayerItem:item];
  [c addObserver:self selector:@selector(over:) name:AVPlayerItemDidPlayToEndTimeNotification object:item]; [c addObserver:self selector:@selector(broken:) name:AVPlayerItemFailedToPlayToEndTimeNotification object:item]; __weak BerylAirPlay* me = self;
  [item.asset loadMediaSelectionGroupForMediaCharacteristic:AVMediaCharacteristicLegible completionHandler:^(AVMediaSelectionGroup* g, NSError*) { dispatch_async(dispatch_get_main_queue(), ^{ BerylAirPlay* it = me; if (!it || it->player.currentItem != item) return; it->texts = g; [it show]; }); }]; if (rate > 0) player.rate = rate;
}
- (void)show {
  AVPlayerItem* item = player.currentItem; if (!texts || !item) return; AVMediaSelectionOption* found = nil;
  for (AVMediaSelectionOption* o in texts.options) if (text.length && [[AVMetadataItem metadataItemsFromArray:o.commonMetadata withKey:AVMetadataCommonKeyTitle keySpace:AVMetadataKeySpaceCommon].firstObject.stringValue isEqualToString:text]) found = o; [item selectMediaOption:found inMediaSelectionGroup:texts];
}
- (void)seek:(double)t { ended = false; seeking = true; AVPlayerItem* item = player.currentItem; [player seekToTime:CMTimeMakeWithSeconds(t, 48000) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero completionHandler:^(BOOL done) { dispatch_async(dispatch_get_main_queue(), ^{ if (done && self->player.currentItem == item) self->seeking = false; }); }]; }
- (void)over:(NSNotification*)n { ended = true; }
- (void)broken:(NSNotification*)n { error = [self say:n.userInfo[AVPlayerItemFailedToPlayToEndTimeErrorKey]]; }
- (NSString*)say:(NSError*)e { return e ? [NSString stringWithFormat:@"%@ (%@ %ld)", e.localizedDescription, e.domain, (long)e.code] : @"unknown"; }
@end

static BerylAirPlay* it; static AVRouteDetector* detector;

namespace {
struct Call {
  napi_env env; napi_value args[6]; size_t count = 6; Call(napi_env e, napi_callback_info i) : env(e) { napi_get_cb_info(e, i, &count, args, nullptr, nullptr); }
  double number(size_t i, double other = 0) const { double v = other; if (i < count) napi_get_value_double(env, args[i], &v); return v; }
  bool yes(size_t i) const { bool v = false; if (i < count) napi_get_value_bool(env, args[i], &v); return v; }
  NSString* text(size_t i) const { size_t n = 0; if (i >= count || napi_get_value_string_utf8(env, args[i], nullptr, 0, &n)) return @""; std::string s(n + 1, 0); napi_get_value_string_utf8(env, args[i], s.data(), n + 1, &n); return [NSString stringWithUTF8String:s.c_str()] ?: @""; }
  NSView* view(size_t i) const { void* p = nullptr; size_t n = 0; return i < count && !napi_get_buffer_info(env, args[i], &p, &n) && n == sizeof(void*) ? (__bridge NSView*)*(void**)p : nil; }
};
napi_value yes(napi_env e, bool v) { napi_value r = nullptr; napi_get_boolean(e, v, &r); return r; }

/// Is there a TV? Only looked for while it is asked.
napi_value look(napi_env e, napi_callback_info i) { const Call c(e, i); if (c.yes(0)) { if (!detector) detector = [AVRouteDetector new]; detector.routeDetectionEnabled = YES; } else { detector.routeDetectionEnabled = NO; detector = nil; } return nullptr; }
napi_value begin(napi_env, napi_callback_info) { [it close]; it = [BerylAirPlay new]; return nullptr; }
/// (window, x, y, width, height): the place of our button.
napi_value choose(napi_env e, napi_callback_info i) { const Call c(e, i); NSView* v = c.view(0); return yes(e, it && v.window && [it choose:v at:NSMakeRect(c.number(1), c.number(2), c.number(3), c.number(4))]); }
/// (address, speed; 0: it waits)
napi_value load(napi_env e, napi_callback_info i) { const Call c(e, i); NSURL* u = [NSURL URLWithString:c.text(0)]; if (it && u) [it load:u rate:c.number(1)]; return nullptr; }
napi_value unload(napi_env, napi_callback_info) { if (it) { [it->player pause]; [it->player replaceCurrentItemWithPlayerItem:nil]; } return nullptr; }
napi_value rate(napi_env e, napi_callback_info i) { const Call c(e, i); const double r = c.number(0); if (it) { if (r > 0) { it->ended = false; it->player.rate = r; } else [it->player pause]; } return nullptr; }
napi_value seek(napi_env e, napi_callback_info i) { const Call c(e, i); [it seek:c.number(0)]; return nullptr; }
/// The name of the subtitles that are shown, or nothing.
napi_value text(napi_env e, napi_callback_info i) { const Call c(e, i); if (it) { it->text = c.text(0); [it show]; } return nullptr; }
napi_value state(napi_env e, napi_callback_info) {
  napi_value o; napi_create_object(e, &o); auto put = [&](const char* k, napi_value v) { napi_set_named_property(e, o, k, v); }; auto number = [&](const char* k, double d) { napi_value v; napi_create_double(e, std::isfinite(d) ? d : 0, &v); put(k, v); }; put("tv", yes(e, detector.multipleRoutesDetected)); if (!it) return o;
  AVPlayer* p = it->player; AVPlayerItem* item = p.currentItem; put("open", yes(e, it->open)); put("away" /* it plays on a TV */, yes(e, p.externalPlaybackActive)); number("time", CMTimeGetSeconds(p.currentTime)); number("length", item ? CMTimeGetSeconds(item.duration) : 0); number("rate", p.rate); number("moving" /* 0 paused, 1 it waits, 2 it plays */, p.timeControlStatus);
  put("ready", yes(e, item.status == AVPlayerItemStatusReadyToPlay)); put("ended", yes(e, it->ended)); put("seeking", yes(e, it->seeking)); number("texts", it->texts.options.count); NSString* why = item.status == AVPlayerItemStatusFailed ? [it say:item.error] : it->error; if (why) { napi_value v; napi_create_string_utf8(e, why.UTF8String, SIZE_MAX, &v); put("error", v); } return o;
}
napi_value end(napi_env, napi_callback_info) { [it close]; it = nil; return nullptr; }
}  // namespace

extern "C" __attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env e, napi_value exports) {
  const struct { const char* name; napi_callback run; } all[] = {{"look", look}, {"begin", begin}, {"choose", choose}, {"load", load}, {"unload", unload}, {"rate", rate}, {"seek", seek}, {"text", text}, {"state", state}, {"end", end}};
  for (auto& f : all) { napi_value v; napi_create_function(e, f.name, SIZE_MAX, f.run, nullptr, &v); napi_set_named_property(e, exports, f.name, v); } return exports;
}
