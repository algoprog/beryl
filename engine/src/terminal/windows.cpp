// SPDX-License-Identifier: AGPL-3.0
// The command `beryl` on Windows. The app itself does the work (app/main/command.js), but it is a program with windows: a terminal neither waits for
// such a one, nor shows what it says. So this small one starts it, hands on what it says, and ends with its result. What is none of its commands opens
// the app, as usual.
//   beryl --path add|remove   puts the folder of this program where a terminal looks for programs, or takes it out again (app/assets/installer.nsh)
#include <windows.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

namespace {
using Text = std::wstring;
Text own() { Text s(32768, 0); s.resize(GetModuleFileNameW(nullptr, s.data(), DWORD(s.size()))); return s.substr(0, s.find_last_of(L'\\')); }
bool same(const Text& a, const Text& b) { return CompareStringOrdinal(a.data(), int(a.size()), b.data(), int(b.size()), TRUE) == CSTR_EQUAL; }
int fail(const char* why) { DWORD n; WriteFile(GetStdHandle(STD_ERROR_HANDLE), why, DWORD(strlen(why)), &n, nullptr); return 1; }

// ---- where a terminal looks for programs ----
/// The person's own list of folders in the registry. Everything else in it stays as it is, and it is only written when it could be read.
int path(bool add) {
  HKEY key; if (RegCreateKeyExW(HKEY_CURRENT_USER, L"Environment", 0, nullptr, 0, KEY_QUERY_VALUE | KEY_SET_VALUE, nullptr, &key, nullptr)) return fail("The list of folders with programs could not be opened.\n");
  DWORD kind = REG_EXPAND_SZ, size = 0; Text was; LSTATUS s = RegQueryValueExW(key, L"Path", nullptr, &kind, nullptr, &size);
  if (!s) { was.assign(size / 2 + 1, 0); size = DWORD(was.size() * 2); s = RegQueryValueExW(key, L"Path", nullptr, &kind, reinterpret_cast<BYTE*>(was.data()), &size); was.resize(s ? 0 : size / 2); while (!was.empty() && !was.back()) was.pop_back(); }
  else if (s == ERROR_FILE_NOT_FOUND) { s = 0; kind = REG_EXPAND_SZ; }
  const Text here = own(); Text now; bool there = false; if (s || (kind != REG_SZ && kind != REG_EXPAND_SZ) || here.find(L';') != Text::npos) { RegCloseKey(key); return fail("The list of folders with programs could not be read.\n"); }
  for (size_t a = 0; a <= was.size();) {
    const size_t b = std::min(was.find(L';', a), was.size()); const Text entry = was.substr(a, b - a); Text plain = entry; while (!plain.empty() && (plain.back() == L'\\' || plain.back() == L'"')) plain.pop_back(); if (!plain.empty() && plain[0] == L'"') plain.erase(0, 1);
    if (same(plain, here)) there = true; else { if (a && !(now.empty() && there)) now += L';'; now += entry; } a = b + 1;
  }
  if (add) { now = was; const bool open = !was.empty() && was.back() == L';'; if (!there) { if (!was.empty() && !open) now += L';'; now += here; if (open) now += L';'; } /* so that it is as before once this is taken out again */ } if (add == there) { RegCloseKey(key); return 0; } // nothing to do
  s = RegSetValueExW(key, L"Path", 0, kind, reinterpret_cast<const BYTE*>(now.c_str()), DWORD((now.size() + 1) * 2)); RegCloseKey(key); if (s) return fail("The list of folders with programs could not be changed.\n");
  SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, reinterpret_cast<LPARAM>(L"Environment"), SMTO_ABORTIFHUNG, 2000, nullptr); return 0; // terminals opened from now on know it
}

// ---- the app at work ----
HANDLE child = nullptr, input = nullptr /* of the app: when it ends, that means Ctrl+C there */, terminal = nullptr; DWORD mode = 0; std::atomic<int> asked{0};
void stop() { if (!asked++) CloseHandle(input); else TerminateProcess(child, 130); }
BOOL WINAPI pressed(DWORD what) { if (what == CTRL_C_EVENT || what == CTRL_BREAK_EVENT) { stop(); return TRUE; } if (!asked) stop(); WaitForSingleObject(child, 4500); return TRUE; /* its window was closed, and Windows gives it five seconds */ }
/// Hands on what the app says, to a file or another program as it is. A window of a terminal takes letters, whatever code page it is set to.
/// `skip`: what it may begin with, and is left out.
void copy(HANDLE from, HANDLE to, const char* skip) {
  DWORD m, n, k; const bool window = GetConsoleMode(to, &m); std::string left; char room[16384]; while (ReadFile(from, room, sizeof room, &n, nullptr) && n) {
    const char* b = room; for (; n && *skip; skip++) if (*b == *skip) { b++; n--; }
    if (!window) { for (DWORD at = 0; at < n; at += k) if (!WriteFile(to, b + at, n - at, &k, nullptr) || !k) break; continue; } // (when nobody reads it any more, the app still ends its work)
    left.append(b, n); size_t whole = left.size(); for (size_t i = 1; i <= 3 && i <= left.size(); i++) { const uint8_t c = uint8_t(left[left.size() - i]); if (c < 0x80) break; if (c >= 0xC0) { if (i < size_t(c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : 2)) whole = left.size() - i; break; } } // the last letter may not be all there yet
    Text t(whole, 0); t.resize(size_t(MultiByteToWideChar(CP_UTF8, 0, left.data(), int(whole), t.data(), int(t.size())))); left.erase(0, whole); for (size_t at = 0; at < t.size(); at += k) if (!WriteConsoleW(to, t.data() + at, DWORD(std::min(t.size() - at, size_t(8000))), &k, nullptr) || !k) break;
  }
}
/// Starts the app with these words. `ends`: its three ends of the pipes, or none when it is not waited for.
bool start(const Text& app, const Text& words, HANDLE* ends, PROCESS_INFORMATION& p) {
  Text line = L"\"" + app + L"\"" + (words.empty() ? L"" : L" ") + words; STARTUPINFOEXW s{}; s.StartupInfo.cb = ends ? sizeof s : sizeof s.StartupInfo; std::vector<char> room; DWORD flags = CREATE_UNICODE_ENVIRONMENT;
  if (ends) { // it gets these and nothing else that is open here
    SIZE_T size = 0; InitializeProcThreadAttributeList(nullptr, 1, 0, &size); room.resize(size); s.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(room.data()); if (!InitializeProcThreadAttributeList(s.lpAttributeList, 1, 0, &size) || !UpdateProcThreadAttribute(s.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, ends, 3 * sizeof *ends, nullptr, nullptr)) return false;
    s.StartupInfo.dwFlags = STARTF_USESTDHANDLES; s.StartupInfo.hStdInput = ends[0]; s.StartupInfo.hStdOutput = ends[1]; s.StartupInfo.hStdError = ends[2]; flags |= EXTENDED_STARTUPINFO_PRESENT;
  } return CreateProcessW(app.c_str(), line.data(), nullptr, nullptr, !!ends, flags, nullptr, nullptr, &s.StartupInfo, &p);
}
int work(const Text& app, const Text& words) {
  SECURITY_ATTRIBUTES open{sizeof open, nullptr, TRUE}; HANDLE ends[3], out, err; if (!CreatePipe(&ends[0], &input, &open, 0) || !CreatePipe(&out, &ends[1], &open, 0) || !CreatePipe(&err, &ends[2], &open, 0)) return fail("Beryl could not be started.\n");
  // How wide the terminal is, for the line there that changes. Without one, or in an old one that can't do that, there is none.
  int wide = 0; terminal = GetStdHandle(STD_ERROR_HANDLE); CONSOLE_SCREEN_BUFFER_INFO w; if (!GetConsoleMode(terminal, &mode)) terminal = nullptr; else if (SetConsoleMode(terminal, mode | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING) && GetConsoleScreenBufferInfo(terminal, &w)) wide = w.srWindow.Right - w.srWindow.Left + 1;
  SetEnvironmentVariableW(L"BERYL_TERMINAL", std::to_wstring(wide).c_str()); SetEnvironmentVariableW(L"ELECTRON_NO_ATTACH_CONSOLE", L"1"); PROCESS_INFORMATION p{}; if (!start(app, L"--log-level=3 -- " + words, ends, p)) return fail("Beryl could not be started.\n");
  child = p.hProcess; for (HANDLE h : ends) CloseHandle(h); SetConsoleCtrlHandler(pressed, TRUE); std::atomic<int> done{0}; const HANDLE to[2] = {GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE)}; std::thread a([&] { copy(out, to[0], "\r\n" /* Electron begins with an empty line, for terminals that do not wait */); done++; }), b([&] { copy(err, to[1], ""); done++; });
  WaitForSingleObject(child, INFINITE); DWORD code = 1; GetExitCodeProcess(child, &code); for (int i = 0; i < 100 && done < 2; i++) Sleep(20); // what it said last. A program it has started may still hold on to the pipes
  if (terminal) SetConsoleMode(terminal, mode); ExitProcess(code); // (the two may still be reading)
}
} // namespace

int main() {
  // The words as they were typed, without the name of this program: they are handed on like that.
  const wchar_t* w = GetCommandLineW(); if (*w == L'"') { w++; while (*w && *w != L'"') w++; if (*w) w++; } else while (*w > L' ') w++; while (*w && *w <= L' ') w++; const Text words = w;
  size_t n = 0; Text first; for (bool in = false; n < words.size() && (in || words[n] > L' '); n++) { if (words[n] == L'"') in = !in; else first += words[n]; } while (n < words.size() && words[n] <= L' ') n++; if (first == L"--path") return path(words.substr(n, 3) == L"add");
  SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE", nullptr); // a program that starts this one may be made with Electron too, and have it set for itself
  Text app(32768, 0); app.resize(GetFullPathNameW((own() + L"\\..\\..\\Beryl.exe").c_str(), DWORD(app.size()), app.data(), nullptr)); for (const wchar_t* c : {L"convert", L"enhance", L"download", L"help", L"version", L"-h", L"--help", L"-v", L"--version"}) if (first == c) return work(app, words);
  PROCESS_INFORMATION p{}; return start(app, words, nullptr, p) ? 0 : fail("Beryl could not be started.\n");
}
