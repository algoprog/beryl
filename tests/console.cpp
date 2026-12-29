// SPDX-License-Identifier: AGPL-3.0
// A terminal for tests on Windows, like terminal.py elsewhere: runs a command in one of its own, 90 letters wide, hands on what comes out of it, and presses
// Ctrl+C once a text has come. Ends with the command's result, or with 4 when it never came.      console.exe TEXT PROGRAM [WORDS]      (TEXT: "" for none)
//   clang++ -std=c++20 -O2 -static tests/console.cpp -o build/console.exe
#define _WIN32_WINNT 0x0A00
#define NTDDI_VERSION 0x0A000006
#include <windows.h>

#include <cstdio>
#include <string>
#include <thread>
#include <vector>

int main() {
  // The words as they were given: after the program's name comes the text, and the rest is the command.
  auto word = [](const wchar_t*& w) { std::wstring s; bool in = false; while (*w && (in || *w > L' ')) { if (*w == L'"') in = !in; else s += *w; w++; } while (*w && *w <= L' ') w++; return s; };
  const wchar_t* w = GetCommandLineW(); word(w); const std::wstring text = word(w); std::wstring line = w; std::string wanted(text.begin(), text.end()), seen;
  HANDLE keys, press, out, screen; HPCON console; if (!CreatePipe(&keys, &press, nullptr, 0) || !CreatePipe(&out, &screen, nullptr, 0) || FAILED(CreatePseudoConsole({90, 30}, keys, screen, 0, &console))) { fprintf(stderr, "there is no terminal here\n"); return 3; }
  CloseHandle(keys); CloseHandle(screen); SIZE_T size = 0; InitializeProcThreadAttributeList(nullptr, 1, 0, &size); std::vector<char> room(size); STARTUPINFOEXW s{}; s.StartupInfo.cb = sizeof s; s.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(room.data());
  InitializeProcThreadAttributeList(s.lpAttributeList, 1, 0, &size); UpdateProcThreadAttribute(s.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, console, sizeof console, nullptr, nullptr); s.StartupInfo.dwFlags = STARTF_USESTDHANDLES; // none of its own: it takes the terminal's, not those of this program
  SetConsoleCtrlHandler(nullptr, FALSE); // whoever started this may ignore Ctrl+C (Git's shell does, where it has no terminal), and that is handed down
  PROCESS_INFORMATION p{}; if (!CreateProcessW(nullptr, line.data(), nullptr, nullptr, FALSE, EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr, &s.StartupInfo, &p)) { fprintf(stderr, "it could not be started: %lu\n", GetLastError()); return 3; }
  std::thread read([&] { char b[4096]; DWORD n, k; while (ReadFile(out, b, sizeof b, &n, nullptr) && n) { fwrite(b, 1, n, stdout); fflush(stdout); seen.append(b, n); if (!wanted.empty() && seen.find(wanted) != std::string::npos) { wanted.clear(); WriteFile(press, "\x03", 1, &k, nullptr); } } });
  WaitForSingleObject(p.hProcess, INFINITE); DWORD code = 1; GetExitCodeProcess(p.hProcess, &code); Sleep(300); ClosePseudoConsole(console); read.join(); if (!wanted.empty()) { fprintf(stderr, "the text never came, and the command ended with %lu\n", code); return 4; } return int(code);
}
