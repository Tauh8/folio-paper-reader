import Foundation
import Security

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

        // Fast-path: attach directly if both web + library backend are already healthy on the local port.
        if probeHealthy(url: envConfig.healthURL, timeout: 0.25) {
            ownsProcess = false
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

        let bundledPython = runtime.rootURL.appendingPathComponent("python/bin/python3").path
        let venvPython = runtime.rootURL.appendingPathComponent(".venv-reader/bin/python").path
        let pythonPath: String?
        if FileManager.default.isExecutableFile(atPath: bundledPython) {
            pythonPath = bundledPython
        } else if FileManager.default.isExecutableFile(atPath: venvPython) {
            pythonPath = venvPython
        } else {
            pythonPath = config.findExecutable(named: ["python3.12", "python3"], runtimeRoot: runtime.rootURL)
        }

        let bundledNode = runtime.rootURL.appendingPathComponent("bin/node").path
        let nodePath: String?
        if FileManager.default.isExecutableFile(atPath: bundledNode) {
            nodePath = bundledNode
        } else {
            nodePath = config.findExecutable(named: ["node"], runtimeRoot: runtime.rootURL)
        }

        guard let python = pythonPath, nodePath != nil else {
            let checks = buildDiagnosticChecks(runtime: runtime, envConfig: envConfig)
            emit(
                .error(
                    headline: "缺少 Python 3.12 或 Node.js 22+ 运行环境",
                    detail: "Folio 本地文献服务需要 Python 3.12 与 Node.js 22.13+。",
                    checks: checks,
                    logs: logLines,
                    setupCommand: defaultSetupCommand()
                ),
                attemptId: attemptId
            )
            return
        }

        // Initialize FOLIO_HOME/reader.env if missing.
        if !FileManager.default.fileExists(atPath: config.envFileURL.path) {
            emit(
                .starting(
                    headline: "正在初始化文献库配置",
                    detail: "创建 \(config.envFileURL.path)",
                    logs: logLines
                ),
                attemptId: attemptId
            )
            runOneShotInit(python: python, runtime: runtime)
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

        guard launchManagedFolio(python: python, runtime: runtime) else {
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

        // Poll until both web server and Python library service report healthy on /api/library/catalog.
        let deadline = Date().addingTimeInterval(45.0)
        while Date() < deadline {
            if attemptId != activeAttemptId { return }
            if probeHealthy(url: refreshedEnv.healthURL, timeout: 0.5) {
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

    private func runOneShotInit(python: String, runtime: RuntimeCandidate) {
        // Fast native initialization avoids spawning an extra Python interpreter on first launch.
        if createEnvFileNatively(runtime: runtime) {
            return
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: python)
        proc.arguments = ["scripts/folio.py", "init"]
        proc.currentDirectoryURL = runtime.rootURL
        proc.environment = config.augmentedEnvironment(runtimeRoot: runtime.rootURL)
        try? proc.run()
        proc.waitUntilExit()

        // Enable desktop actions by default when initialized from Folio.app.
        if var text = try? String(contentsOf: config.envFileURL, encoding: .utf8),
           text.contains("READER_DESKTOP=0")
        {
            text = text.replacingOccurrences(of: "READER_DESKTOP=0", with: "READER_DESKTOP=1")
            try? text.write(to: config.envFileURL, atomically: true, encoding: .utf8)
        }
    }

    private func createEnvFileNatively(runtime: RuntimeCandidate) -> Bool {
        var randomBytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, randomBytes.count, &randomBytes) == errSecSuccess else {
            return false
        }
        let token = Data(randomBytes)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")

        let templateURL = runtime.rootURL.appendingPathComponent("config/reader.env.example")
        var content: String
        if let template = try? String(contentsOf: templateURL, encoding: .utf8) {
            content = template
                .replacingOccurrences(of: "READER_SERVICE_TOKEN=\n", with: "READER_SERVICE_TOKEN=\(token)\n")
                .replacingOccurrences(of: "READER_DESKTOP=0", with: "READER_DESKTOP=1")
        } else {
            content = """
            READER_SERVICE_TOKEN=\(token)
            READER_SERVICE_URL=http://127.0.0.1:17322
            FOLIO_PORT=17321
            DEEPSEEK_API_KEY=
            READER_ASSISTANT_MODEL=deepseek-flash
            READER_DESKTOP=1
            """
        }

        let fm = FileManager.default
        guard let data = content.data(using: .utf8) else { return false }
        if fm.fileExists(atPath: config.envFileURL.path) {
            return true
        }
        return fm.createFile(
            atPath: config.envFileURL.path,
            contents: data,
            attributes: [.posixPermissions: 0o600]
        )
    }

    private func launchManagedFolio(python: String, runtime: RuntimeCandidate) -> Bool {
        terminateManagedProcessSync()
        logLines.removeAll()
        prepareLogFile()

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: python)
        var args = ["scripts/folio.py", "start"]
        if runtime.isCheckout {
            args.append("--checkout")
        }
        proc.arguments = args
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
            // Isolate into its own process group so shutdown terminates both Python and wrangler cleanly.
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

    private func probeHealthy(url: URL, timeout: TimeInterval) -> Bool {
        let semaphore = DispatchSemaphore(value: 0)
        var healthy = false

        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.timeoutIntervalForRequest = timeout
        sessionConfig.timeoutIntervalForResource = timeout
        sessionConfig.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let session = URLSession(configuration: sessionConfig)

        var req = URLRequest(url: url)
        req.httpMethod = "GET"

        let task = session.dataTask(with: req) { _, response, error in
            if error == nil, let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
                healthy = true
            }
            semaphore.signal()
        }
        task.resume()
        _ = semaphore.wait(timeout: .now() + timeout + 0.25)
        session.invalidateAndCancel()
        return healthy
    }

    private func buildDiagnosticChecks(runtime: RuntimeCandidate?, envConfig: FolioEnvConfig) -> [RuntimeCheckItem] {
        let python = config.findExecutable(named: ["python3.12", "python3"], runtimeRoot: runtime?.rootURL)
        let node = config.findExecutable(named: ["node"], runtimeRoot: runtime?.rootURL)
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
                value: runtime.map { "\($0.label) (\($0.rootURL.lastPathComponent))" } ?? "未检测到 dist/server/wrangler.json",
                ok: runtime != nil
            ),
            RuntimeCheckItem(
                label: "Python",
                value: python ?? "未找到 python3.12",
                ok: python != nil
            ),
            RuntimeCheckItem(
                label: "Node.js",
                value: node ?? "未找到 node",
                ok: node != nil
            ),
        ]
    }

    private func defaultSetupCommand() -> String {
        if let repo = config.manifest?.checkoutRoot, !repo.isEmpty {
            return "cd \"\(repo)\" && python3.12 scripts/folio.py init && python3.12 scripts/folio.py install v\(AppConfig.appVersion)"
        }
        return "git clone https://github.com/Tauh8/folio-paper-reader.git && cd folio-paper-reader && python3.12 scripts/folio.py init && python3.12 scripts/folio.py install v\(AppConfig.appVersion)"
    }
}
