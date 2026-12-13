import Foundation

struct RuntimeCheckItem {
    let label: String
    let value: String
    let ok: Bool

    func toDictionary() -> [String: Any] {
        ["label": label, "value": value, "ok": ok]
    }
}

enum RuntimeState {
    case checking(headline: String, detail: String)
    case starting(headline: String, detail: String, logs: [String])
    case ready(url: URL, attachedExisting: Bool)
    case error(headline: String, detail: String, checks: [RuntimeCheckItem], logs: [String], setupCommand: String)
}

final class RuntimeSupervisor {
    private let config: AppConfig
    private let queue = DispatchQueue(label: "app.folio.reader.runtime", qos: .userInitiated)
    private var managedProcess: Process?
    private var managedPGID: pid_t = 0
    private var ownsProcess = false
    private var logLines: [String] = []
    private var logFileHandle: FileHandle?
    private var activeAttemptId = UUID()

    var onStateChange: ((RuntimeState) -> Void)?

    init(config: AppConfig) {
        self.config = config
    }

    func start() {
        let attemptId = UUID()
        queue.async { [weak self] in
            guard let self else { return }
            self.activeAttemptId = attemptId
            self.runStartupSequence(attemptId: attemptId)
        }
    }

    func restart() {
        queue.async { [weak self] in
            guard let self else { return }
            self.terminateManagedProcessSync()
            let attemptId = UUID()
            self.activeAttemptId = attemptId
            self.runStartupSequence(attemptId: attemptId)
        }
    }

    func stopIfOwned() {
        queue.sync {
            terminateManagedProcessSync()
        }
    }

    private func emit(_ state: RuntimeState, attemptId: UUID) {
        guard attemptId == activeAttemptId else { return }
        DispatchQueue.main.async { [weak self] in
            self?.onStateChange?(state)
        }
    }

    private func runStartupSequence(attemptId: UUID) {
        config.ensureDataDirectories()
        let envConfig = config.loadEnvConfig()

        emit(
            .checking(
                headline: "正在检查本机服务",
                detail: "尝试连接 \(envConfig.webURL.absoluteString)"
            ),
            attemptId: attemptId
        )

        // Fast-path: attach directly if the Rust service is already healthy on the local port.
        if let version = probeVersion(url: envConfig.healthURL, timeout: 0.5) {
            ownsProcess = false
            if !version.isEmpty && version != AppConfig.appVersion && isInstalledAgent(envConfig) {
                emit(.checking(headline: "正在切换到新版服务", detail: AppConfig.appVersion), attemptId: attemptId)
                let restart = Process()
                restart.executableURL = URL(fileURLWithPath: "/bin/launchctl")
                restart.arguments = ["kickstart", "-k", "gui/\(getuid())/local.folio.reader"]
                do {
                    try restart.run()
                    restart.waitUntilExit()
                } catch {
                    logLines.append(error.localizedDescription)
                }
                let deadline = Date().addingTimeInterval(12)
                while Date() < deadline {
                    if probeVersion(url: envConfig.healthURL, timeout: 0.5) == AppConfig.appVersion {
                        emit(.ready(url: envConfig.webURL, attachedExisting: true), attemptId: attemptId)
                        return
                    }
                    Thread.sleep(forTimeInterval: 0.25)
                }
                emit(.error(headline: "后台服务尚未更新", detail: "请重试连接，或重新登录 macOS。",
                            checks: [], logs: logLines, setupCommand: ""), attemptId: attemptId)
                return
            }
            emit(.ready(url: envConfig.webURL, attachedExisting: true), attemptId: attemptId)
            return
        }

        // Otherwise locate a built runtime and launch it under supervision.
        guard let runtime = config.discoverRuntime() else {
            let checks = buildDiagnosticChecks(runtime: nil, envConfig: envConfig)
            emit(
                .error(
                    headline: "尚未检测到可用的本机运行时",
                    detail: "未找到已安装的 Folio 版本或已构建的工作区，请先完成一次初始化与构建。",
                    checks: checks,
                    logs: logLines,
                    setupCommand: defaultSetupCommand()
                ),
                attemptId: attemptId
            )
            return
        }

        let refreshedEnv = config.loadEnvConfig()
        emit(
            .starting(
                headline: "正在启动本地文献服务",
                detail: "使用\(runtime.label) · 端口 \(refreshedEnv.webPort)",
                logs: logLines
            ),
            attemptId: attemptId
        )

        guard launchManagedFolio(runtime: runtime) else {
            let checks = buildDiagnosticChecks(runtime: runtime, envConfig: refreshedEnv)
            emit(
                .error(
                    headline: "无法启动 Folio 后台服务",
                    detail: "请检查运行日志或确认端口 \(refreshedEnv.webPort) 未被占用。",
                    checks: checks,
                    logs: logLines,
                    setupCommand: defaultSetupCommand()
                ),
                attemptId: attemptId
            )
            return
        }

        // Poll until the Rust service responds on /api/health.
        let deadline = Date().addingTimeInterval(45.0)
        while Date() < deadline {
            if attemptId != activeAttemptId { return }
            if probeVersion(url: refreshedEnv.healthURL, timeout: 0.5) != nil {
                emit(.ready(url: refreshedEnv.webURL, attachedExisting: false), attemptId: attemptId)
                return
            }
            if let proc = managedProcess, !proc.isRunning {
                break
            }
            Thread.sleep(forTimeInterval: 0.10)
        }

        let exitInfo = managedProcess.map { $0.isRunning ? "启动超时" : "进程已退出 (code \($0.terminationStatus))" } ?? "启动失败"
        terminateManagedProcessSync()
        let checks = buildDiagnosticChecks(runtime: runtime, envConfig: refreshedEnv)
        emit(
            .error(
                headline: "本机服务未能就绪（\(exitInfo)）",
                detail: "可以查看下方日志，或检查 reader.env 中的端口与依赖配置。",
                checks: checks,
                logs: logLines,
                setupCommand: defaultSetupCommand()
            ),
            attemptId: attemptId
        )
    }

    private func launchManagedFolio(runtime: RuntimeCandidate) -> Bool {
        terminateManagedProcessSync()
        logLines.removeAll()
        prepareLogFile()

        let proc = Process()
        proc.executableURL = runtime.rootURL.appendingPathComponent("bin/folio")
        proc.currentDirectoryURL = runtime.rootURL
        proc.environment = config.augmentedEnvironment(runtimeRoot: runtime.rootURL)

        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = pipe

        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let self else { return }
            self.queue.async {
                self.appendLogData(data)
            }
        }

        do {
            try proc.run()
            // Isolate into its own process group so shutdown terminates the service and optional OCR process cleanly.
            _ = setpgid(proc.processIdentifier, proc.processIdentifier)
            managedProcess = proc
            managedPGID = proc.processIdentifier
            ownsProcess = true
            return true
        } catch {
            appendLogLine("[Folio.app] spawn failed: \(error.localizedDescription)")
            return false
        }
    }

    private func prepareLogFile() {
        let fm = FileManager.default
        if !fm.fileExists(atPath: config.runtimeLogURL.path) {
            fm.createFile(atPath: config.runtimeLogURL.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        logFileHandle?.closeFile()
        logFileHandle = try? FileHandle(forWritingTo: config.runtimeLogURL)
        logFileHandle?.seekToEndOfFile()
        let header = "\n=== Folio Desktop launch \(ISO8601DateFormatter().string(from: Date())) ===\n"
        if let data = header.data(using: .utf8) {
            logFileHandle?.write(data)
        }
    }

    private func appendLogData(_ data: Data) {
        logFileHandle?.write(data)
        guard let text = String(data: data, encoding: .utf8) else { return }
        for line in text.components(separatedBy: .newlines) where !line.isEmpty {
            appendLogLine(line)
        }
    }

    private func appendLogLine(_ line: String) {
        logLines.append(line)
        if logLines.count > 80 {
            logLines.removeFirst(logLines.count - 80)
        }
    }

    private func terminateManagedProcessSync() {
        guard ownsProcess, let proc = managedProcess else {
            managedProcess = nil
            managedPGID = 0
            ownsProcess = false
            return
        }

        if let pipe = proc.standardOutput as? Pipe {
            pipe.fileHandleForReading.readabilityHandler = nil
        }

        if proc.isRunning {
            let pid = proc.processIdentifier
            if managedPGID > 0 {
                _ = kill(-managedPGID, SIGTERM)
            }
            proc.terminate()

            let deadline = Date().addingTimeInterval(4.0)
            while proc.isRunning && Date() < deadline {
                Thread.sleep(forTimeInterval: 0.1)
            }
            if proc.isRunning {
                if managedPGID > 0 {
                    _ = kill(-managedPGID, SIGKILL)
                }
                _ = kill(pid, SIGKILL)
            }
        }

        logFileHandle?.closeFile()
        logFileHandle = nil
        managedProcess = nil
        managedPGID = 0
        ownsProcess = false
    }

    // Only refresh our own installed launch agent, never a dev server or
    // another instance connected on a user-specified port.
    private func isInstalledAgent(_ env: FolioEnvConfig) -> Bool {
        let root = "/Applications/Folio.app"
        let home = FileManager.default.homeDirectoryForCurrentUser
        let plist = home.appendingPathComponent("Library/LaunchAgents/local.folio.reader.plist")
        guard Bundle.main.bundlePath == root, env.webPort == 17321,
              config.homeDirectory.standardizedFileURL.path == home.appendingPathComponent(".local/share/folio").path,
              let data = try? Data(contentsOf: plist),
              let job = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              job["Label"] as? String == "local.folio.reader",
              let args = job["ProgramArguments"] as? [String] else { return false }
        return args.first == root + "/Contents/Resources/runtime/bin/folio"
    }

    private func probeVersion(url: URL, timeout: TimeInterval) -> String? {
        let semaphore = DispatchSemaphore(value: 0)
        var version: String?

        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.timeoutIntervalForRequest = timeout
        sessionConfig.timeoutIntervalForResource = timeout
        sessionConfig.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let session = URLSession(configuration: sessionConfig)

        var req = URLRequest(url: url)
        req.httpMethod = "GET"

        let task = session.dataTask(with: req) { data, response, error in
            if error == nil, let http = response as? HTTPURLResponse, http.statusCode == 200,
               let data, let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               body["backend"] as? String == "folio-rust" {
                version = body["version"] as? String ?? ""
            }
            semaphore.signal()
        }
        task.resume()
        _ = semaphore.wait(timeout: .now() + timeout + 0.25)
        session.invalidateAndCancel()
        return version
    }

    private func buildDiagnosticChecks(runtime: RuntimeCandidate?, envConfig: FolioEnvConfig) -> [RuntimeCheckItem] {
        let envExists = FileManager.default.fileExists(atPath: config.envFileURL.path)

        return [
            RuntimeCheckItem(
                label: "数据目录",
                value: config.homeDirectory.path,
                ok: FileManager.default.fileExists(atPath: config.homeDirectory.path)
            ),
            RuntimeCheckItem(
                label: "配置文件",
                value: envExists ? "reader.env (端口 \(envConfig.webPort))" : "未创建 reader.env",
                ok: envExists
            ),
            RuntimeCheckItem(
                label: "运行时来源",
                value: runtime.map { "\($0.label) (\($0.rootURL.lastPathComponent))" } ?? "未检测到 Folio Rust 服务、PDFium 或前端资源",
                ok: runtime != nil
            ),
        ]
    }

    private func defaultSetupCommand() -> String {
        if let repo = config.manifest?.checkoutRoot, !repo.isEmpty {
            return "cd \"\(repo)\" && npm ci && npm run desktop:build"
        }
        return "npm ci && npm run desktop:macos:release"
    }
}
