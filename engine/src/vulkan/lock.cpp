// SPDX-License-Identifier: AGPL-3.0
// Video from web pages is read by an engine of its own, which gives up what it does not need before it reads any: the network,
// the person's files, starting programs. So a file made to break a decoder gets nowhere. Where a system can not do that, the engine
// does not start for the browser at all.
#include "../backend.h"
#include "../system.h"

#if defined(__linux__)
#include <cerrno>
#include <cstddef>
#include <csignal>
#include <cstring>
#include <dirent.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

namespace lp {

namespace {
// Landlock, as its header has it (that of the computer it is built on may be older).
enum : uint64_t { kRun = 1, kWrite = 2, kRead = 4, kList = 8, kRemove = 0x30, kMakeFile = 0x100, kMakeFolder = 0x80, kAll1 = 0x1fff, kMove = 0x2000 /* 2 */, kTruncate = 0x4000 /* 3 */, kControl = 0x8000 /* 5 */ };
struct Rules { uint64_t files = 0, net = 0, scoped = 0; };
struct __attribute__((packed)) Beneath { uint64_t allowed; int32_t at; };

/// Calls to the system that nothing here needs, and that lead out of the lock or change what Landlock does not look after.
const int kNever[] = {
  SYS_execve, SYS_execveat, SYS_socket, SYS_ptrace, SYS_process_vm_readv, SYS_process_vm_writev, SYS_kcmp, SYS_tkill, SYS_rt_sigqueueinfo, SYS_rt_tgsigqueueinfo, SYS_unshare, SYS_setns, SYS_mount, SYS_umount2, SYS_pivot_root, SYS_chroot, SYS_bpf, SYS_perf_event_open, SYS_userfaultfd,
  SYS_add_key, SYS_keyctl, SYS_request_key, SYS_shmget, SYS_shmat, SYS_shmctl, SYS_msgget, SYS_msgsnd, SYS_msgrcv, SYS_msgctl, SYS_semget, SYS_semop, SYS_semtimedop, SYS_semctl, SYS_mq_open, SYS_mq_unlink, SYS_open_by_handle_at, SYS_name_to_handle_at, SYS_inotify_init1, SYS_fanotify_init,
  SYS_truncate, SYS_fchmod, SYS_fchmodat, SYS_fchown, SYS_fchownat, SYS_setxattr, SYS_lsetxattr, SYS_fsetxattr, SYS_removexattr, SYS_lremovexattr, SYS_fremovexattr, SYS_utimensat,
#ifdef __x86_64__
  SYS_fork, SYS_vfork, SYS_chmod, SYS_chown, SYS_lchown, SYS_utime, SYS_utimes, SYS_futimesat, SYS_inotify_init,
#endif
  425, 426, 427 /* io_uring, which would do most of this without being asked */, 424 /* pidfd_send_signal */, 434, 438 /* pidfd_open, _getfd */, 428, 429, 430, 431, 432, 433, 442 /* open_tree, move_mount, fsopen and so on */, 440 /* process_madvise */, 452 /* fchmodat2 */, 463, 466 /* setxattrat, removexattrat */};

bool filter() {
  std::vector<sock_filter> p; auto add = [&](int code, uint32_t k, int yes = 0, int no = 0) { p.push_back({(uint16_t)code, (uint8_t)yes, (uint8_t)no, k}); };
  auto load = [&](size_t at) { add(BPF_LD | BPF_W | BPF_ABS, (uint32_t)at); }; auto number = [&] { load(offsetof(seccomp_data, nr)); }; auto argument = [&](int i) { load(offsetof(seccomp_data, args) + 8 * (size_t)i); }; // (its lower half)
  auto end = [&](uint32_t what) { add(BPF_RET | BPF_K, what); }; const uint32_t no = SECCOMP_RET_ERRNO | EPERM, none = SECCOMP_RET_ERRNO | ENOSYS;
#ifdef __x86_64__
  load(offsetof(seccomp_data, arch)); add(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0); end(SECCOMP_RET_KILL_PROCESS); number(); add(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1); end(SECCOMP_RET_KILL_PROCESS);
#else
  load(offsetof(seccomp_data, arch)); add(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_AARCH64, 1, 0); end(SECCOMP_RET_KILL_PROCESS); number();
#endif
  for (int n : kNever) { add(BPF_JMP | BPF_JEQ | BPF_K, (uint32_t)n, 0, 1); end(no); }
  for (int n : {435 /* clone3: the C library then uses clone, whose flags can be seen here */, 437 /* openat2 */}) { add(BPF_JMP | BPF_JEQ | BPF_K, (uint32_t)n, 0, 1); end(none); }
  add(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone, 0, 5); argument(0); add(BPF_ALU | BPF_AND | BPF_K, 0x7e030000 /* threads, and namespaces */); add(BPF_JMP | BPF_JEQ | BPF_K, 0x00010000 /* a thread, in none of its own */, 1, 0); end(no); end(SECCOMP_RET_ALLOW);
  for (int n : {SYS_kill, SYS_tgkill}) { add(BPF_JMP | BPF_JEQ | BPF_K, (uint32_t)n, 0, 4); argument(0); add(BPF_JMP | BPF_JEQ | BPF_K, (uint32_t)getpid(), 1, 0); end(no); end(SECCOMP_RET_ALLOW); }
  add(BPF_JMP | BPF_JEQ | BPF_K, SYS_ioctl, 0, 5); argument(1); add(BPF_JMP | BPF_JEQ | BPF_K, 0x5412 /* typing into a terminal */, 1, 0); add(BPF_JMP | BPF_JEQ | BPF_K, 0x541c, 0, 1); end(no); end(SECCOMP_RET_ALLOW);
  auto opening = [&](int n, int flags) { add(BPF_JMP | BPF_JEQ | BPF_K, (uint32_t)n, 0, 5); argument(flags); add(BPF_ALU | BPF_AND | BPF_K, O_TRUNC | O_ACCMODE); add(BPF_JMP | BPF_JEQ | BPF_K, O_TRUNC | O_RDONLY /* emptying what may only be read */, 0, 1); end(no); end(SECCOMP_RET_ALLOW); };
#ifdef __x86_64__
  opening(SYS_open, 1);
#endif
  opening(SYS_openat, 2); end(SECCOMP_RET_ALLOW); sock_fprog f{(unsigned short)p.size(), p.data()}; return !prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &f);
}
}  // namespace

bool lockDown(const std::string& resources, std::string& err) {
  const long version = syscall(444, nullptr, 0, 1); if (version < 1) { err = "Videos from web pages are only opened where Linux can lock the engine in. That needs Linux 5.13 or newer, with Landlock switched on."; return false; }
  // What a graphics driver compiles is kept in a place of its own: other programs use what is in the usual one.
  const char *cache = getenv("XDG_CACHE_HOME"), *home = getenv("HOME"); std::string own = cache && *cache == '/' ? cache : std::string(home && *home ? home : "/var/empty") + "/.cache"; mkdir(own.c_str(), 0700); own += "/beryl-engine"; mkdir(own.c_str(), 0700); setenv("XDG_CACHE_HOME", own.c_str(), 1); setenv("MESA_SHADER_CACHE_DIR", own.c_str(), 1); setenv("__GL_SHADER_DISK_CACHE_PATH", own.c_str(), 1);

  uint64_t known = kAll1; if (version >= 2) known |= kMove; if (version >= 3) known |= kTruncate; if (version >= 5) known |= kControl;
  Rules r; r.files = known; if (version >= 4) r.net = 3; if (version >= 6) r.scoped = 3; const int set = (int)syscall(444, &r, sizeof r, 0); auto failed = [&](const char* what) { err = std::string("The engine for the browser could not be locked: ") + what + ": " + strerror(errno); return false; }; if (set < 0) return failed("Landlock");
  auto allow = [&](const std::string& path, uint64_t what) { const int at = open(path.c_str(), O_PATH | O_CLOEXEC); if (at < 0) return; struct stat s; if (!fstat(at, &s) && !S_ISDIR(s.st_mode)) what &= kRun | kWrite | kRead | kTruncate | kControl; Beneath b{what & known, at}; syscall(445, set, 1, &b, 0); close(at); };
  for (const char* p : {"/usr", "/lib", "/lib32", "/lib64", "/etc", "/opt", "/nix", "/gnu", "/run/opengl-driver", "/run/current-system", "/sys", "/proc/self", "/proc/cpuinfo", "/proc/meminfo", "/proc/stat", "/proc/version", "/proc/filesystems", "/proc/devices", "/proc/modules", "/proc/driver", "/proc/sys"}) allow(p, kRead | kList);
  allow(programFolder(), kRead | kList); allow(resources, kRead | kList); allow(own, kRead | kList | kWrite | kMakeFile | kMakeFolder | kRemove | kMove | kTruncate); if (const char* driver = getenv("BERYL_VULKAN")) allow(driver, kRead);
  for (const char* p : {"/dev/null", "/dev/zero", "/dev/full", "/dev/random", "/dev/urandom"}) allow(p, kRead | kWrite);
  if (DIR* d = opendir("/dev")) { while (dirent* e = readdir(d)) for (const char* chip : {"dri", "nvidia", "nvhost", "nvmap", "kfd", "dxg", "mali", "kgsl", "udmabuf", "dma_heap"}) if (!strncmp(e->d_name, chip, strlen(chip))) { allow(std::string("/dev/") + e->d_name, kRead | kList | kWrite | kControl); break; } closedir(d); }
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) return failed("no new rights"); if (syscall(446, set, 0)) return failed("Landlock"); close(set); if (!filter()) return failed("seccomp");
  if (open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC) >= 0 || socket(AF_INET, SOCK_STREAM, 0) >= 0) { err = "The engine for the browser could not be locked."; return false; } return true; // does it hold?
}

}  // namespace lp

#elif defined(_WIN32)
#include <windows.h>
#include <aclapi.h>
#include <userenv.h>

namespace lp {

namespace {
std::wstring wide(const std::string& s) { std::wstring w((size_t)MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0), 0); MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), (int)w.size()); for (auto& c : w) if (c == L'/') c = L'\\'; return w; }

bool inside() { HANDLE t; DWORD in = 0, n = 0; if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &t)) return false; const bool ok = GetTokenInformation(t, TokenIsAppContainer, &in, sizeof in, &n); CloseHandle(t); return ok && in; }

/// Lets the container read what is in a folder of the app, unless it can already.
void show(const std::wstring& dir, PSID who) {
  PACL old = nullptr, more = nullptr; PSECURITY_DESCRIPTOR d = nullptr; if (GetNamedSecurityInfoW(dir.c_str(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, nullptr, nullptr, &old, nullptr, &d)) return;
  bool there = false; for (DWORD i = 0; old && i < old->AceCount; i++) { ACCESS_ALLOWED_ACE* a = nullptr; if (GetAce(old, i, (void**)&a) && a->Header.AceType == ACCESS_ALLOWED_ACE_TYPE && EqualSid(&a->SidStart, who)) there = true; }
  EXPLICIT_ACCESSW e{}; e.grfAccessPermissions = GENERIC_READ | GENERIC_EXECUTE; e.grfAccessMode = GRANT_ACCESS; e.grfInheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT; e.Trustee.TrusteeForm = TRUSTEE_IS_SID; e.Trustee.ptstrName = (LPWSTR)who;
  if (!there && !SetEntriesInAclW(1, &e, old, &more)) { SetNamedSecurityInfoW((LPWSTR)dir.c_str(), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, nullptr, nullptr, more, nullptr); LocalFree(more); } LocalFree(d);
}
}  // namespace

/// Windows can not lock a program that runs, so it starts itself once more, in an app container without any permission: there it has no
/// network and sees no file of the person. This process only waits for the other one then, which speaks with the app in its place and goes when it goes.
bool lockDown(const std::string& resources, std::string& err) {
  if (inside()) return true; auto failed = [&](const char* what, long code) { err = std::string("The engine for the browser could not be locked: ") + what + " (" + std::to_string(code) + ")"; return false; };
  PSID who = nullptr; HRESULT r = CreateAppContainerProfile(L"Beryl.Engine", L"Beryl", L"Improves videos from web pages", nullptr, 0, &who); if (r == HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)) r = DeriveAppContainerSidFromAppContainerName(L"Beryl.Engine", &who); if (FAILED(r)) return failed("no app container", r);
  const std::wstring dir = wide(programFolder()); show(dir, who); if (const std::wstring w = wide(resources); w.rfind(dir + L"\\", 0) != 0) show(w, who); if (const char* driver = getenv("BERYL_VULKAN")) { const std::wstring w = wide(driver); show(w.substr(0, w.rfind(L'\\')), who); }

  HANDLE job = CreateJobObjectW(nullptr, nullptr); JOBOBJECT_EXTENDED_LIMIT_INFORMATION l{}; l.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS; l.BasicLimitInformation.ActiveProcessLimit = 1; JOBOBJECT_BASIC_UI_RESTRICTIONS u{JOB_OBJECT_UILIMIT_HANDLES | JOB_OBJECT_UILIMIT_READCLIPBOARD | JOB_OBJECT_UILIMIT_WRITECLIPBOARD | JOB_OBJECT_UILIMIT_EXITWINDOWS};
  if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &l, sizeof l) || !SetInformationJobObject(job, JobObjectBasicUIRestrictions, &u, sizeof u)) return failed("no job", (long)GetLastError());
  STARTUPINFOEXW s{}; s.StartupInfo.cb = sizeof s; s.StartupInfo.dwFlags = STARTF_USESTDHANDLES; HANDLE io[3] = {GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE)}; s.StartupInfo.hStdInput = io[0]; s.StartupInfo.hStdOutput = io[1]; s.StartupInfo.hStdError = io[2];
  std::vector<HANDLE> pass; for (HANDLE h : io) if (h && h != INVALID_HANDLE_VALUE && std::find(pass.begin(), pass.end(), h) == pass.end() && SetHandleInformation(h, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) pass.push_back(h);
  SECURITY_CAPABILITIES c{}; c.AppContainerSid = who; DWORD children = 1; /* none */ DWORD64 more = 1ull << 32 /* nothing of other programs in it */ | 1ull << 52 /* nothing loaded from other computers */; SIZE_T size = 0; InitializeProcThreadAttributeList(nullptr, 5, 0, &size); std::vector<uint8_t> room(size); s.lpAttributeList = (LPPROC_THREAD_ATTRIBUTE_LIST)room.data(); PROCESS_INFORMATION p{};
  auto set = [&](DWORD_PTR what, void* v, SIZE_T n) { return UpdateProcThreadAttribute(s.lpAttributeList, 0, what, v, n, nullptr, nullptr); }; constexpr DWORD_PTR input = 0x20000; std::wstring line = GetCommandLineW(), name(32768, 0); name.resize(GetModuleFileNameW(nullptr, name.data(), (DWORD)name.size()));
  if (!InitializeProcThreadAttributeList(s.lpAttributeList, 5, 0, &size) || !set(input | 9 /* security capabilities */, &c, sizeof c) || !set(input | 2 /* handles */, pass.data(), pass.size() * sizeof(HANDLE)) || !set(input | 13 /* job */, &job, sizeof job) || !set(input | 14 /* child processes */, &children, sizeof children) || !set(input | 7 /* mitigations */, &more, sizeof more)
      || !CreateProcessW(name.c_str(), line.data(), nullptr, nullptr, TRUE, EXTENDED_STARTUPINFO_PRESENT | DETACHED_PROCESS, nullptr, nullptr, &s.StartupInfo, &p)) return failed("it did not start", (long)GetLastError());
  WaitForSingleObject(p.hProcess, INFINITE); DWORD code = 1; GetExitCodeProcess(p.hProcess, &code); ExitProcess(code);
}

}  // namespace lp
#endif
