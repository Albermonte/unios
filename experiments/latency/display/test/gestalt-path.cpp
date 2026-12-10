#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#include "darwin.h"
#include "log.h"
#include "path.h"

namespace idroid {
uint32_t g_log_mask = 0;
void logf(const char*, ...) {}
namespace darwin {
int err(int linux_errno) { return linux_errno; }
}  // namespace darwin
}  // namespace idroid

using namespace idroid;

static int failures = 0;

static void expect_host(const char* guest, const std::string& root, const char* canonical_guest, const char* expected_guest_suffix) {
  char host[path::kMax], resolved[path::kMax];
  if (int e = path::resolve(guest, true, host, resolved)) {
    printf("FAIL %s: errno %d\n", guest, e);
    ++failures;
    return;
  }
  const std::string want = root + expected_guest_suffix;
  const bool ok = want == host && strcmp(resolved, canonical_guest) == 0;
  printf("%s %s -> %s\n", ok ? "ok" : "FAIL", guest, host);
  failures += !ok;
}

int main() {
  char dir[] = "/tmp/gestalt-path.XXXXXX";
  if (!mkdtemp(dir)) return 2;
  char real[path::kMax];
  if (!realpath(dir, real)) return 2;
  const std::string root = real;
  const char* cache = "/private/var/containers/Shared/SystemGroup/systemgroup.com.apple.mobilegestaltcache/Library/Caches";
  std::string mkdir = "mkdir -p '" + root + cache + "'";
  if (system(mkdir.c_str()) != 0) return 2;
  path::set_root(dir);
  const std::string file = std::string(cache) + "/com.apple.MobileGestalt.plist";
  const std::string other = std::string(cache) + "/com.apple.MobileGestalt.plist.tmp";
  const char* elsewhere = "/private/var/mobile/Library/com.apple.MobileGestalt.plist";

  expect_host(file.c_str(), root, file.c_str(), file.c_str());
  path::set_mobilegestalt_variant(2);
  expect_host(file.c_str(), root, file.c_str(), (std::string(cache) + "/com.apple.MobileGestalt.scale2.plist").c_str());
  expect_host(other.c_str(), root, other.c_str(), other.c_str());
  expect_host(elsewhere, root, elsewhere, elsewhere);
  if (symlink("private/var", (root + "/var").c_str()) != 0) return 2;
  expect_host((std::string("/var") + (file.c_str() + strlen("/private/var"))).c_str(), root, file.c_str(),
              (std::string(cache) + "/com.apple.MobileGestalt.scale2.plist").c_str());
  path::set_mobilegestalt_variant(1);
  expect_host(file.c_str(), root, file.c_str(), (std::string(cache) + "/com.apple.MobileGestalt.scale1.plist").c_str());

  std::string cleanup = "rm -rf '" + root + "'";
  if (system(cleanup.c_str()) != 0) return 2;
  printf("%s\n", failures ? "FAILED" : "PASSED");
  return failures != 0;
}
