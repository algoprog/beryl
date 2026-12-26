// SPDX-License-Identifier: AGPL-3.0
#include "system.h"
#include <algorithm>
#include <csignal>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <io.h>
#include <windows.h>
#elif defined(__APPLE__)
#include <mach-o/dyld.h>
#include <pthread.h>
#else
#include <iconv.h>
#include <sys/resource.h>
#include <sys/wait.h>
#endif

namespace lp {

#ifdef _WIN32

static std::wstring wide(const std::string& s) { std::wstring w((size_t)MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0), 0); MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), (int)w.size()); return w; }
static std::string narrow(const std::wstring& w) { std::string s((size_t)WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr), 0); WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), s.data(), (int)s.size(), nullptr, nullptr); return s; }

void startProgram(bool behind) { for (int fd : {0, 1, 2}) _setmode(fd, _O_BINARY); SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX); SetDllDirectoryW(L""); /* nothing is loaded from the folder it is started in */ if (behind) SetPriorityClass(GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS); }
std::string programFolder() { std::wstring b(32768, 0); b.resize(GetModuleFileNameW(nullptr, b.data(), (DWORD)b.size())); std::string s = narrow(b); std::replace(s.begin(), s.end(), '\\', '/'); return s.substr(0, s.rfind('/')); }
bool replaceFile(const std::string& from, const std::string& to) { return MoveFileExW(wide(from).c_str(), wide(to).c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_COPY_ALLOWED); }
void removeFile(const std::string& path) { DeleteFileW(wide(path).c_str()); }
void becomeAlone(char**) {} // nobody needs it there
bool isFolder(const std::string& path) { const DWORD a = GetFileAttributesW(wide(path).c_str()); return a != INVALID_FILE_ATTRIBUTES && (a & FILE_ATTRIBUTE_DIRECTORY); }
bool fileStamp(const std::string& path, int64_t& size, int64_t& time) {
  WIN32_FILE_ATTRIBUTE_DATA d; if (!GetFileAttributesExW(wide(path).c_str(), GetFileExInfoStandard, &d) || (d.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) return false; size = (int64_t)d.nFileSizeHigh << 32 | d.nFileSizeLow; time = (int64_t)d.ftLastWriteTime.dwHighDateTime << 32 | d.ftLastWriteTime.dwLowDateTime; return true;
}

std::shared_ptr<void> stayAwake(const char* why) {
  static std::wstring reason; reason = wide(why); REASON_CONTEXT c{}; c.Version = POWER_REQUEST_CONTEXT_VERSION; c.Flags = POWER_REQUEST_CONTEXT_SIMPLE_STRING; c.Reason.SimpleReasonString = reason.data(); HANDLE h = PowerCreateRequest(&c); if (h == INVALID_HANDLE_VALUE) return nullptr;
  PowerSetRequest(h, PowerRequestSystemRequired); return {h, [](void* h) { PowerClearRequest(h, PowerRequestSystemRequired); CloseHandle(h); }};
}

/// Windows keeps a list: "Arial Bold (TrueType)" -> arialbd.ttf.
std::vector<std::string> fontFiles(const std::string& name) {
  std::vector<std::string> r; wchar_t dir[MAX_PATH]; if (name.empty() || !GetWindowsDirectoryW(dir, MAX_PATH)) return r; auto low = [](std::string s) { for (char& c : s) c = (char)tolower((unsigned char)c); return s; }; const std::string want = low(name);
  for (HKEY root : {HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER}) {
    HKEY k; if (RegOpenKeyExW(root, L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts", 0, KEY_READ, &k)) continue; std::vector<wchar_t> n(16384), v(16384);
    for (DWORD i = 0;; i++) {
      DWORD nn = (DWORD)n.size(), vn = (DWORD)(v.size() * 2), type = 0; if (RegEnumValueW(k, i, n.data(), &nn, nullptr, &type, (BYTE*)v.data(), &vn)) break; if (type != REG_SZ) continue; std::string label = low(narrow({n.data(), nn})); std::wstring f(v.data(), vn / 2); while (!f.empty() && !f.back()) f.pop_back();
      if (const size_t p = label.rfind(" ("); p != std::string::npos) label.resize(p); bool fits = false; for (size_t a = 0; a <= label.size();) { size_t b = label.find(" & ", a); if (b == std::string::npos) b = label.size(); const std::string one = label.substr(a, b - a); for (const char* s : {"", " regular", " bold"}) fits |= one == want + s; a = b + 3; } // a file can hold several fonts
      if (fits) r.push_back(narrow(f.find(L'\\') == std::wstring::npos ? std::wstring(dir) + L"\\Fonts\\" + f : f));
    }
    RegCloseKey(k);
  }
  return r;
}

static bool decode(const char* page, const std::vector<uint8_t>& b, std::string& out) {
  const UINT cp = (UINT)atoi(page); const int n = MultiByteToWideChar(cp, MB_ERR_INVALID_CHARS, (const char*)b.data(), (int)b.size(), nullptr, 0); if (n <= 0) return false; std::wstring w((size_t)n, 0); MultiByteToWideChar(cp, MB_ERR_INVALID_CHARS, (const char*)b.data(), (int)b.size(), w.data(), n); out = narrow(w); return true;
}
#define PAGE(name, number) number

#else

void startProgram(bool behind) {
  signal(SIGPIPE, SIG_IGN);
#ifdef __APPLE__
  if (behind) pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
#else
  if (behind) setpriority(PRIO_PROCESS, 0, 10);
#endif
}
std::string programFolder() {
  char b[4096] = {0}, r[4096] = {0};
#ifdef __APPLE__
  uint32_t n = sizeof b; _NSGetExecutablePath(b, &n);
#else
  if (readlink("/proc/self/exe", b, sizeof b - 1) < 0) return ".";
#endif
  const std::string s = realpath(b, r) ? r : b; return s.substr(0, s.rfind('/'));
}
bool replaceFile(const std::string& from, const std::string& to) { return !rename(from.c_str(), to.c_str()); }
void removeFile(const std::string& path) { unlink(path.c_str()); }
void becomeAlone(char** program) { for (int i = 3, n = (int)std::clamp(sysconf(_SC_OPEN_MAX), 256L, 65536L); i < n; i++) close(i); execvp(program[0], program); }
bool isFolder(const std::string& path) { struct stat s; return !stat(path.c_str(), &s) && S_ISDIR(s.st_mode); }
bool fileStamp(const std::string& path, int64_t& size, int64_t& time) { struct stat s; if (stat(path.c_str(), &s) || !S_ISREG(s.st_mode)) return false; size = s.st_size; time = (int64_t)s.st_mtime; return true; }

#ifndef __APPLE__
/// Starts a program that is looked for in the usual places. Gives its process, and one end of a pipe: to its input, or from its output.
static pid_t begin(std::vector<const char*> args, bool reads, int& fd) {
  int p[2]; if (pipe(p)) return -1; args.push_back(nullptr); const pid_t c = fork();
  if (!c) { dup2(reads ? p[0] : p[1], reads ? 0 : 1); if (!reads) { const int none = open("/dev/null", O_RDWR); dup2(none, 0); dup2(none, 2); } for (int i = 3; i < 256; i++) close(i); execvp(args[0], (char* const*)args.data()); _exit(127); }
  close(reads ? p[0] : p[1]); fd = reads ? p[1] : p[0]; if (c < 0) close(fd); else fcntl(fd, F_SETFD, FD_CLOEXEC); return c;
}
std::shared_ptr<void> stayAwake(const char* why) { // it lasts as long as its input is open, so it also ends when this program does
  int fd = -1; const std::string w = std::string("--why=") + why; const pid_t c = begin({"systemd-inhibit", "--what=idle:sleep", "--who=Beryl", w.c_str(), "cat"}, true, fd); if (c < 0) return nullptr; return {nullptr, [c, fd](void*) { close(fd); waitpid(c, nullptr, 0); }};
}
/// Fontconfig's list of all fonts, looked through here.
std::vector<std::string> fontFiles(const std::string& name) {
  std::vector<std::string> r; int fd = -1; if (name.empty()) return r; const pid_t c = begin({"fc-list", "--format=%{file}\t%{family}\t%{fullname}\t%{weight}\t%{slant}\n"}, false, fd); if (c < 0) return r; std::string all; char b[65536]; for (ssize_t n; (n = read(fd, b, sizeof b)) > 0;) all.append(b, (size_t)n); close(fd); waitpid(c, nullptr, 0);
  auto low = [](std::string s) { for (char& c : s) c = (char)tolower((unsigned char)c); return s; }; const std::string want = low(name);
  for (size_t a = 0, e; (e = all.find('\n', a)) != std::string::npos; a = e + 1) {
    std::vector<std::string> f{""}; for (size_t i = a; i < e; i++) if (all[i] == '\t') f.emplace_back(); else f.back() += all[i]; if (f.size() < 5) continue; bool family = false, full = false; // names in several languages stand in a row
    for (int k : {1, 2}) { std::string one; for (char c : f[(size_t)k] + ",") if (c == ',') { if (low(one) == want) (k == 1 ? family : full) = true; one.clear(); } else one += c; }
    const int weight = atoi(f[3].c_str()); if (full || (family && (weight == 80 || weight == 200) && atoi(f[4].c_str()) == 0)) r.push_back(f[0]); // of a family, the regular and the bold one are enough
  }
  return r;
}

static bool decode(const char* from, const std::vector<uint8_t>& b, std::string& out) {
  iconv_t c = iconv_open("UTF-8", from); if (c == (iconv_t)-1) return false; out.assign(b.size() * 4 + 16, 0); char *i = (char*)b.data(), *o = out.data(); size_t in = b.size(), on = out.size(); const bool ok = iconv(c, &i, &in, &o, &on) != (size_t)-1; iconv_close(c); out.resize((size_t)(o - out.data())); return ok;
}
#define PAGE(name, number) name
#endif

#endif

int takeOutput() { fflush(stdout); const int fd = dup(1); dup2(2, 1); startProgram();
#ifdef _WIN32
  _setmode(fd, _O_BINARY);
#endif
  return fd;
}
bool writeAll(int fd, const void* p, size_t n) { auto* b = (const char*)p; while (n) { const auto k = ::write(fd, b, (unsigned)std::min(n, (size_t)1 << 30)); if (k < 0 && errno == EINTR) continue; if (k <= 0) return false; b += k; n -= (size_t)k; } return true; }
bool readLine(std::string& s) { s.clear(); for (int c; (c = getc(stdin)) != EOF;) { if (c == '\n') return true; s += (char)c; } return !s.empty(); }

// ---- text ---------------------------------------------------------------------------------------------------------------------

#ifndef __APPLE__ // it has better ones

static std::vector<uint32_t> letters(const std::string& s) { std::vector<uint32_t> r; for (size_t i = 0; i < s.size();) { const auto c = (uint8_t)s[i]; const int n = c < 0x80 ? 1 : c < 0xE0 ? 2 : c < 0xF0 ? 3 : 4; uint32_t u = n == 1 ? c : c & (0x7F >> n); for (int k = 1; k < n && i + k < s.size(); k++) u = u << 6 | ((uint8_t)s[i + k] & 63); r.push_back(u); i += n; } return r; }

/// Text of before there was Unicode. Only in the right encoding does it use the letters that its language uses all the time.
std::string readText(const std::vector<uint8_t>& b) {
  static const struct { const char* page; const char* often; } all[] = {
    {PAGE("SHIFT_JIS", "932"), "のはにをたがでてとしれさいるもなかっうだんこ"}, {PAGE("EUC-JP", "20932"), "のはにをたがでてとしれさいるもなかっうだんこ"}, {PAGE("GB18030", "54936"), "的一是不了在人有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实"},
    {PAGE("BIG5", "950"), "的一是不了在人有我他這個們中來上大為和國地到以說時要就出會可也你對生能而子那得於著下自之年過發後作裡用道行所然家種事成方多經麼去法學如都同現當沒動面起看定天分還進好小部其些主樣理心她本前開但因只從想實"}, {PAGE("CP949", "949"), "이다는을의에가고하지기도로사리자나아한어대서은있그시일해게를라인"},
    {PAGE("WINDOWS-1251", "1251"), "оеаинтсрвлкмдпуяыьгзбчйх"}, {PAGE("WINDOWS-1253", "1253"), "αοιετσνηυρπκμλςάίόέή"}, {PAGE("WINDOWS-1255", "1255"), "יוהלאמרתבשנדקכחעםן"}, {PAGE("WINDOWS-1256", "1256"), "اليرنومتبةدسعفهكحق"}, {PAGE("WINDOWS-874", "874"), "านรอเก่้งมยลวดทสตะปบคี"},
    {PAGE("WINDOWS-1250", "1250"), "ąęłżźćśńóáéíýěščřžůúőűöü"}, {PAGE("WINDOWS-1254", "1254"), "ışğüöçİ"}, {PAGE("WINDOWS-1252", "1252"), "éèàáíóúñüöäßçêâôîãõåæø"}};
  std::vector<uint8_t> part(b.begin(), b.begin() + (long)std::min<size_t>(b.size(), 60000)); if (part.size() < b.size()) while (!part.empty() && part.back() != '\n') part.pop_back(); if (part.empty()) part = b; double best = 0.12; const char* page = nullptr; std::string s;
  for (auto& e : all) {
    if (!decode(e.page, part, s)) continue; const auto often = letters(e.often), has = letters(s); int foreign = 0, known = 0; for (uint32_t c : has) if (c >= 0x80) { foreign++; known += std::find(often.begin(), often.end(), c) != often.end(); if (c < 0xA0 || (c >= 0xE000 && c < 0xF900)) known--; } if (!foreign) return s; // nothing but ASCII
    if (const double share = (double)known / foreign; share > best + 0.02) { best = share; page = e.page; }
  }
  return page && decode(page, b, s) ? s : "";
}

/// The language of a text: by its letters, or by the short words that every sentence of it has.
std::string languageOf(const std::string& text) {
  const auto u = letters(text); int kana = 0, han = 0, hangul = 0, cyrillic = 0, greek = 0, hebrew = 0, arabic = 0, thai = 0, hindi = 0, latin = 0; for (uint32_t c : u) { kana += c >= 0x3040 && c < 0x3100; han += c >= 0x4E00 && c < 0xA000; hangul += c >= 0xAC00 && c < 0xD7A4; cyrillic += c >= 0x400 && c < 0x500; greek += c >= 0x370 && c < 0x400; hebrew += c >= 0x5D0 && c < 0x5EB; arabic += c >= 0x620 && c < 0x700; thai += c >= 0xE00 && c < 0xE80; hindi += c >= 0x900 && c < 0x980; latin += (c | 32) >= 'a' && (c | 32) <= 'z'; }
  const int all = kana + han + hangul + cyrillic + greek + hebrew + arabic + thai + hindi + latin; if (all < 20) return ""; auto most = [&](int n) { return n * 2 > all; };
  if (most(kana + han)) { if (kana * 10 > han) return "ja"; int plain = 0, full = 0; for (uint32_t c : u) { static const auto a = letters("这个们来为国说时会对发后里种经么学现当没动还进样开从实"), b = letters("這個們來為國說時會對發後裡種經麼學現當沒動還進樣開從實"); plain += std::find(a.begin(), a.end(), c) != a.end(); full += std::find(b.begin(), b.end(), c) != b.end(); } return full > plain ? "zh-Hant" : "zh-Hans"; }
  if (most(hangul)) return "ko"; if (most(greek)) return "el"; if (most(hebrew)) return "he"; if (most(thai)) return "th"; if (most(hindi)) return "hi"; if (most(arabic)) { for (uint32_t c : u) if (c == 0x67E || c == 0x686 || c == 0x698 || c == 0x6AF) return "fa"; return "ar"; } if (most(cyrillic)) { for (uint32_t c : u) if (c == 0x456 || c == 0x457 || c == 0x454) return "uk"; return "ru"; }
  static const std::pair<const char*, const char*> words[] = {{"en", " the and you to of is that it in was for on are with he she what this have not "}, {"es", " que de no la el es y en lo un por qué me una te los se con para mi está "}, {"fr", " de je est pas le vous la tu que un il et à les en ce ça une ne des c'est "}, {"de", " ich sie das ist du nicht die und es der was wir zu ein er in mir mit ja wie "}, {"it", " che di non è la il un per sono una mi ho si lo ma ti cosa le con ha "}, {"pt", " que não o de a é um eu você se para uma está com os do me isso em por "}, {"nl", " ik je het de is dat een niet en van we wat ze in op te hij zijn er maar "}, {"pl", " nie to się w na i z co jest do że jak tak mnie ale za mi ja dla po "}, {"tr", " bir bu ne ve için mi de çok ben var ama sen değil evet o da ki iyi "}, {"sv", " jag det är du inte att en och har vi på i för han vad med mig som så "}, {"da", " jeg det er du ikke at en og har vi på i for han hvad med mig som så der "}, {"nb", " jeg det er du ikke å en og har vi på i for han hva med meg som så "}, {"fi", " on ei se ja että hän mitä oli olen en minä sinä tämä mutta niin kun "}, {"cs", " je to se na v že co jsem jak ne ale mi tak si by ty pro jsi s do "}, {"hu", " a nem az hogy és egy ez van is de csak meg mit én ha te igen "}, {"ro", " nu să o de și în a la ce că pe un cu este mai te am din pentru "}, {"id", " yang dan di itu dengan untuk tidak ini dari dalam akan pada juga saya ke karena aku kau "}, {"vi", " không là có tôi và của cho anh một được người này em cô ấy đi "}};
  std::vector<std::string> w{""}; for (char c : text) if (isspace((unsigned char)c) || strchr(".,!?;:\"()-", c)) { if (!w.back().empty()) w.emplace_back(); } else w.back() += (char)((unsigned char)c < 0x80 ? tolower((unsigned char)c) : c); int best = 0, second = 0; const char* lang = "";
  for (auto& [l, list] : words) { int n = 0; for (auto& x : w) n += !x.empty() && strstr(list, (" " + x + " ").c_str()) != nullptr; if (n > best) { second = best; best = n; lang = l; } else second = std::max(second, n); } return best * 8 > (int)w.size() && best * 10 > second * 11 ? lang : "";
}
#endif

}  // namespace lp
