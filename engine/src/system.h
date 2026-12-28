// SPDX-License-Identifier: AGPL-3.0
// What macOS, Linux and Windows each do in their own way, outside of pictures: programs, files, text.
#pragma once
#include "util.h"

namespace lp {

/// The first thing every program does: data goes in and out as it is, and a reader that has gone away is no reason to die. `behind`: other
/// programs come first.
void startProgram(bool behind = false);
/// The folder this program is in.
std::string programFolder();
/// Where the protocol goes. What else is printed ends up among the messages from now on, so that nothing gets in between.
int takeOutput();
bool writeAll(int fd, const void* p, size_t n);
/// The next line of the input, without its end. False: there are no more.
bool readLine(std::string& s);
/// Becomes another program, which gets nothing of what is open here but its input and output. It only comes back when that did not work.
void becomeAlone(char** program);

/// Gives a file another name, also where there is one with that name already.
bool replaceFile(const std::string& from, const std::string& to);
void removeFile(const std::string& path);
bool isFolder(const std::string& path);
/// Size and time of an ordinary file; false when there is none.
bool fileStamp(const std::string& path, int64_t& size, int64_t& time);

// On a Mac these four are in apple/system.mm.
/// Text in an old encoding as UTF-8; empty when it can not tell.
std::string readText(const std::vector<uint8_t>& b);
/// The language a text is in ("en", "pt", "zh-Hans"); empty when it can not tell.
std::string languageOf(const std::string& text);
/// The files of a font that is installed: all of its family, whichever of its names is given.
std::vector<std::string> fontFiles(const std::string& name);
/// Keeps the computer awake while the result is held, and on a Mac this process at full speed.
std::shared_ptr<void> stayAwake(const char* why);
#ifdef __APPLE__
/// Whether this Mac has a graphics chip with all of Metal, as every one with macOS 15 does. A virtual machine has only a stand-in for one,
/// and there Metal itself ends a program that wants to know more about it, as MoltenVK does.
bool wholeMetal();
/// How many cores the graphics chip of a Mac has; 0 when it does not say.
int graphicsCores();
/// Lets macOS list its sound components, in the background and without touching any speaker or headphones. It ends the program that keeps this
/// list whenever memory is short, and the next one that wants to be heard waits until the list is made again: some seconds, on a busy Mac ten
/// and more. The first video would stand still for that long.
void askForSound();
#endif

}  // namespace lp
