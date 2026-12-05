#pragma once

#include <string>
#include <vector>

namespace milf {

struct ProcessResult {
  int exit_code = -1;
  std::string output;  // Captured standard output (when requested).
};

// Runs a program without a shell (arguments are passed verbatim), waiting for it to exit.
ProcessResult run_process(const std::vector<std::string>& args, bool capture_output = false);

// True when `program` can be found on PATH.
bool program_available(const std::string& program);

}  // namespace milf
