import Foundation

struct RuntimeManifest: Decodable {
    let version: String?
    let checkoutRoot: String?
    let builtAt: String?
}

struct RuntimeCandidate {
    let rootURL: URL
    let label: String
}

struct FolioEnvConfig {
    let webPort: Int
    var webURL: URL {
        URL(string: "http://127.0.0.1:\(webPort)/")!
    }

    var healthURL: URL {
        URL(string: "http://127.0.0.1:\(webPort)/api/health")!
    }
}

final class AppConfig {
    static let appName = "Folio"
    static let bundleIdentifier = Bundle.main.bundleIdentifier ?? "app.folio.reader"
    static let appVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.10.0"
    static let titlebarHeight: CGFloat = 49.0

    let homeDirectory: URL
    let envFileURL: URL
    let logsDirectory: URL
    let runtimeLogURL: URL
    let manifest: RuntimeManifest?

    init() {
        let fm = FileManager.default
        if let customHome = ProcessInfo.processInfo.environment["FOLIO_HOME"], !customHome.isEmpty {
            let expanded = (customHome as NSString).expandingTildeInPath
            self.homeDirectory = URL(fileURLWithPath: expanded, isDirectory: true).standardizedFileURL
        } else {
            self.homeDirectory = fm.homeDirectoryForCurrentUser
                .appendingPathComponent(".local/share/folio", isDirectory: true)
        }
        self.envFileURL = homeDirectory.appendingPathComponent("reader.env")
        self.logsDirectory = homeDirectory.appendingPathComponent("logs", isDirectory: true)
        self.runtimeLogURL = logsDirectory.appendingPathComponent("desktop-runtime.log")

        if let manifestURL = Bundle.main.url(forResource: "RuntimeManifest", withExtension: "json"),
           let data = try? Data(contentsOf: manifestURL),
           let decoded = try? JSONDecoder().decode(RuntimeManifest.self, from: data)
        {
            self.manifest = decoded
        } else {
            self.manifest = nil
        }
    }

    func loadEnvConfig() -> FolioEnvConfig {
        var values: [String: String] = [:]
        if let content = try? String(contentsOf: envFileURL, encoding: .utf8) {
            for line in content.components(separatedBy: .newlines) {
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }
                guard let eq = trimmed.firstIndex(of: "=") else { continue }
                let key = trimmed[..<eq].trimmingCharacters(in: .whitespaces)
                var val = trimmed[trimmed.index(after: eq)...].trimmingCharacters(in: .whitespaces)
                if (val.hasPrefix("\"") && val.hasSuffix("\"")) || (val.hasPrefix("'") && val.hasSuffix("'")) {
                    val = String(val.dropFirst().dropLast())
                }
                values[key] = val
            }
        }

        let port = Int(ProcessInfo.processInfo.environment["FOLIO_PORT"] ?? values["FOLIO_PORT"] ?? "") ?? 17321
        return FolioEnvConfig(webPort: (1...65535).contains(port) ? port : 17321)
    }

    func ensureDataDirectories() {
        let fm = FileManager.default
        let dirs = [
            homeDirectory,
            homeDirectory.appendingPathComponent("library", isDirectory: true),
            homeDirectory.appendingPathComponent("state", isDirectory: true),
            homeDirectory.appendingPathComponent("releases", isDirectory: true),
            logsDirectory,
        ]
        for dir in dirs {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        }
    }

    func discoverRuntime() -> RuntimeCandidate? {
        // 1. Optional self-contained bundled runtime inside Folio.app/Contents/Resources/runtime
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("runtime", isDirectory: true),
           let bundled = builtRuntime(at: bundled)
        {
            return RuntimeCandidate(rootURL: bundled, label: "内置运行时")
        }

        // 2. Installed release recorded in FOLIO_HOME/releases.json
        let releasesJSON = homeDirectory.appendingPathComponent("releases.json")
        if let data = try? Data(contentsOf: releasesJSON),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let current = obj["current"] as? String,
           !current.isEmpty
        {
            let releaseDir = homeDirectory
                .appendingPathComponent("releases", isDirectory: true)
                .appendingPathComponent(current, isDirectory: true)
            if let releaseDir = builtRuntime(at: releaseDir) {
                return RuntimeCandidate(
                    rootURL: releaseDir,
                    label: "已安装版本 \(String(current.prefix(8)))"
                )
            }
        }

        // 3. Explicit environment override for developers
        if let overrideRoot = ProcessInfo.processInfo.environment["FOLIO_APP_ROOT"], !overrideRoot.isEmpty {
            let url = URL(fileURLWithPath: (overrideRoot as NSString).expandingTildeInPath, isDirectory: true)
            if let url = builtRuntime(at: url) {
                return RuntimeCandidate(rootURL: url, label: "工作区 (FOLIO_APP_ROOT)")
            }
        }

        // 4. Checkout root recorded when building Folio.app
        if let checkout = manifest?.checkoutRoot, !checkout.isEmpty {
            let url = URL(fileURLWithPath: checkout, isDirectory: true)
            if let url = builtRuntime(at: url) {
                return RuntimeCandidate(rootURL: url, label: "本地构建工作区")
            }
        }

        // 5. Fallback: check if current bundle lives inside <repo>/desktop/build/Folio.app
        let bundleDir = Bundle.main.bundleURL.deletingLastPathComponent()
        let repoGuess = bundleDir.deletingLastPathComponent().deletingLastPathComponent()
        if let runtime = builtRuntime(at: repoGuess) {
            return RuntimeCandidate(rootURL: runtime, label: "项目工作区")
        }
        return nil
    }

    private func builtRuntime(at dir: URL) -> URL? {
        let fm = FileManager.default
        return [dir, dir.appendingPathComponent("desktop/build/runtime")].first { root in
            fm.isExecutableFile(atPath: root.appendingPathComponent("bin/folio").path)
                && fm.fileExists(atPath: root.appendingPathComponent("lib/libpdfium.dylib").path)
                && fm.fileExists(atPath: root.appendingPathComponent("client/index.html").path)
        }
    }

    func augmentedEnvironment(runtimeRoot: URL) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        // Finder has a minimal PATH. Include standard locations for optional OCR.
        env["PATH"] = (env["PATH"] ?? "/usr/bin:/bin") + ":/opt/homebrew/bin:/usr/local/bin"
        env["FOLIO_HOME"] = homeDirectory.path
        env["FOLIO_RUNTIME_ROOT"] = runtimeRoot.path
        env["READER_DESKTOP"] = "1"
        return env
    }
}
