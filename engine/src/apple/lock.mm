// SPDX-License-Identifier: AGPL-3.0
// Video from web pages is read by an engine of its own, which gives up what it does not need before it reads any: the network,
// the person's files, starting programs. So a file made to break a decoder gets nowhere.
#import <Foundation/Foundation.h>
#include <sandbox.h>
#include <unistd.h>
#include "../backend.h"

namespace lp {

bool lockDown(const std::string& resources, std::string& err) {
  auto real = [](NSString* p) { char b[PATH_MAX]; return [NSString stringWithUTF8String:realpath(p.fileSystemRepresentation, b) ? b : p.fileSystemRepresentation]; };
  auto quoted = [&](NSString* p) { return [[real(p) stringByReplacingOccurrencesOfString:@"\\" withString:@"\\\\"] stringByReplacingOccurrencesOfString:@"\"" withString:@"\\\""]; };
  char t[PATH_MAX] = {0}, c[PATH_MAX] = {0}; confstr(_CS_DARWIN_USER_TEMP_DIR, t, sizeof t); confstr(_CS_DARWIN_USER_CACHE_DIR, c, sizeof c); NSString* library = NSSearchPathForDirectoriesInDomains(NSLibraryDirectory, NSUserDomainMask, YES).firstObject;
  NSString* own = [library stringByAppendingPathComponent:[@"Caches/" stringByAppendingString:NSProcessInfo.processInfo.processName]]; [NSFileManager.defaultManager createDirectoryAtPath:own withIntermediateDirectories:YES attributes:nil error:nil]; // compiled models are kept there
  NSString* rules = [NSString stringWithFormat:@"(version 1)(allow default)(deny network*)(deny process-exec*)(deny process-fork)(deny appleevent-send)(deny signal (target others))(deny job-creation)"
    "(deny file-read* (subpath \"/Users\") (subpath \"/Volumes\") (subpath \"/private/tmp\") (subpath \"/private/var/root\"))(deny file-write*)"
    "(allow file-read-metadata)(allow file-read* (subpath \"%@\") (subpath \"%@\") (subpath \"%@\"))(allow file-write* (subpath \"%@\") (subpath \"%@\") (subpath \"%@\") (literal \"/dev/null\") (literal \"/dev/dtracehelper\"))"
    "(deny mach-lookup (global-name \"com.apple.pasteboard.1\") (global-name \"com.apple.coreservices.launchservicesd\") (global-name \"com.apple.securityd.xpc\") (global-name \"com.apple.SecurityServer\") (global-name \"com.apple.tccd.system\"))",
    quoted([NSString stringWithUTF8String:resources.c_str()]), quoted(NSBundle.mainBundle.bundlePath), quoted(own), quoted(own), quoted([NSString stringWithUTF8String:t]), quoted([NSString stringWithUTF8String:c])];
  char* why = nullptr; if (sandbox_init(rules.UTF8String, 0, &why) == 0) return true; err = std::string("The engine for the browser could not be locked: ") + (why ? why : "unknown"); sandbox_free_error(why); return false;
}

}  // namespace lp
