#pragma once

#include <functional>
#include <string>
#include <vector>

namespace folio::runtime {

enum class StateKind {
  Checking,
  Starting,
  Ready,
  Error,
};

struct CheckItem {
  std::wstring label;
  std::wstring value;
  bool ok = false;
};

struct Status {
  StateKind kind = StateKind::Checking;
  std::wstring headline;
  std::wstring detail;
  std::wstring readyUrl;
  bool attachedExisting = false;
  std::vector<CheckItem> checks;
  std::vector<std::wstring> logs;
  std::wstring setupCommand;
};

// Cross-platform supervisor contract matching desktop/macos/Sources/RuntimeSupervisor.swift.
// Windows implementation should bind child processes to a Win32 Job Object configured with
// JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE so the Rust service and OCR helper always exit cleanly with Folio.exe.
class RuntimeSupervisor {
 public:
  using Listener = std::function<void(const Status&)>;

  virtual ~RuntimeSupervisor() = default;
  virtual void SetListener(Listener listener) = 0;
  virtual void Start() = 0;
  virtual void Restart() = 0;
  virtual void StopIfOwned() = 0;
};

}  // namespace folio::runtime
