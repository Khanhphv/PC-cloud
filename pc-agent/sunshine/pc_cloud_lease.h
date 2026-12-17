#pragma once

#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <limits>
#include <string>
#include <string_view>

#include <nlohmann/json.hpp>

namespace pc_cloud_lease {

inline bool valid(std::string_view contents, std::string_view client, std::int64_t now_ms) {
  auto guard = nlohmann::json::parse(contents, nullptr, false);
  if (!guard.is_object()) {
    return false;
  }

  const auto attempt = guard.find("attempt");
  const auto phase = guard.find("phase");
  const auto until = guard.find("until");
  if (attempt == guard.end() || !attempt->is_string() ||
      phase == guard.end() || !phase->is_string() ||
      until == guard.end() || !until->is_number_integer()) {
    return false;
  }
  const auto &id = attempt->get_ref<const std::string &>();
  const auto &state = phase->get_ref<const std::string &>();
  if (id.size() != 32 || id.find_first_not_of("0123456789abcdef") != std::string::npos ||
      (state != "arming" && state != "committing") ||
      (until->is_number_unsigned() && until->get<std::uint64_t>() > std::numeric_limits<std::int64_t>::max())) {
    return false;
  }

  return client.starts_with("pc-cloud-") && client.substr(9) == id &&
         now_ms < until->get<std::int64_t>();
}

// Read from disk and use UTC wall time for every new connection or protocol
// request. The sleep duration counts even when the agent cannot run.
inline bool permits(std::string_view client) {
#ifdef _WIN32
  const auto *program_files = _wgetenv(L"ProgramFiles");
  if (!program_files || !*program_files) {
    return false;
  }
  const auto path = std::filesystem::path(program_files) / L"PC Cloud Agent" / L"pilot-guard.json";
  std::ifstream file(path, std::ios::binary);
  char bytes[1024];
  file.read(bytes, sizeof(bytes));
  if (!file.eof() || file.bad()) {
    return false;
  }
  const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
    std::chrono::system_clock::now().time_since_epoch()).count();
  return valid(std::string_view(bytes, static_cast<std::size_t>(file.gcount())), client, now);
#else
  (void) client;  // Pilot chỉ chạy host Windows; tránh -Werror=unused-parameter khi build nơi khác.
  return false;
#endif
}

}  // namespace pc_cloud_lease
