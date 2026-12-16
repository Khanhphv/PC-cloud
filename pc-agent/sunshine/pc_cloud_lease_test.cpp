#include "pc_cloud_lease.h"

#include <cstdlib>
#include <iostream>

int main() {
  constexpr std::string_view client = "pc-cloud-0123456789abcdef0123456789abcdef";
  constexpr std::string_view waiting =
    R"({"attempt":"0123456789abcdef0123456789abcdef","phase":"arming","until":1000})";
  constexpr std::string_view committed =
    R"({"attempt":"0123456789abcdef0123456789abcdef","phase":"committing","until":2000})";
  constexpr std::string_view cleaning =
    R"({"attempt":"0123456789abcdef0123456789abcdef","phase":"cleanup","until":2000})";
  using pc_cloud_lease::valid;

  if (!valid(waiting, client, 999) || valid(waiting, client, 1000) ||
      !valid(committed, client, 1999) || valid(committed, client, 2000) ||
      valid(committed, client, 5000) || valid(cleaning, client, 1001) ||
      valid(waiting, "another-client", 999) || valid({}, client, 1) ||
      valid(R"({"attempt":"0123456789abcdef0123456789abcdef","phase":"arming","until":18446744073709551615})", client, 1)) {
    std::cerr << "PC Cloud admission lease check failed\n";
    return EXIT_FAILURE;
  }
  return EXIT_SUCCESS;
}
