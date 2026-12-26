// SPDX-License-Identifier: AGPL-3.0
// Runs a piece of JavaScript with what macOS has for it, for the program that finds videos (app/main/program.js): YouTube gives out its videos
// only to those who can work something out with its own code. That code comes from the web, so it gets the language and nothing else here:
// no files, no network, no other programs.
//   beryl-script --script FILE   runs it; what it says with console.log goes to the standard output, what goes wrong to the other one
//   beryl-script --help          says what it is, so that yt-dlp takes it for the program it knows this way of asking from (QuickJS)
#import <JavaScriptCore/JavaScriptCore.h>
#include <sandbox.h>

static bool locked() {
  char* why = nullptr; if (!sandbox_init("(version 1)(allow default)(deny network*)(deny file-read* (subpath \"/Users\") (subpath \"/Volumes\") (subpath \"/private/var\"))(allow file-read-metadata)(deny file-write*)(deny process-exec*)(deny process-fork)(deny appleevent-send)(deny signal (target others))(deny job-creation)(deny mach-lookup)", 0, &why)) return true;
  fprintf(stderr, "It could not be locked: %s\n", why ? why : "unknown"); return false;
}

int main(int argc, char** argv) {
  @autoreleasepool {
    if (argc != 3 || strcmp(argv[1], "--script")) { puts("QuickJS version 2026-12-26 (not itself: macOS's own JavaScript, for Beryl)\nusage: beryl-script --script FILE"); return 1; }
    NSError* error = nil; NSString* code = [NSString stringWithContentsOfFile:@(argv[2]) encoding:NSUTF8StringEncoding error:&error]; if (!code) { fprintf(stderr, "%s\n", error.localizedDescription.UTF8String); return 1; }
    if (!locked()) return 1;
    JSContext* c = [JSContext new]; __block bool failed = false; c.exceptionHandler = ^(JSContext*, JSValue* e) { failed = true; fprintf(stderr, "%s\n%s\n", e.toString.UTF8String, e.isObject ? e[@"stack"].toString.UTF8String : ""); };
    void (^say)(void) = ^{ NSMutableArray* words = [NSMutableArray new]; for (JSValue* v in JSContext.currentArguments) [words addObject:v.toString ?: @""]; puts([words componentsJoinedByString:@" "].UTF8String); };
    JSValue* console = c[@"console"] = [JSValue valueWithNewObjectInContext:c]; console[@"log"] = say; [c evaluateScript:code]; fflush(stdout); return failed;
  }
}
