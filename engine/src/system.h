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

// For backends of systems that have nothing better (see Backend in backend.h):
std::string systemText(const std::vector<uint8_t>& b);
std::string languageByWords(const std::string& text);
std::vector<std::string> systemFonts(const std::string& name);
std::shared_ptr<void> systemAwake(const char* why);

}  // namespace lp
