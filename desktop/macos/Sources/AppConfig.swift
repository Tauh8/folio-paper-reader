import Foundation

struct RuntimeManifest: Decodable {
    let version: String?
    let checkoutRoot: String?
    let builtAt: String?
}

struct RuntimeCandidate {
    let rootURL: URL
    let isCheckout: Bool
    let label: String
}

struct FolioEnvConfig {
    let webPort: Int
    let serviceURL: URL
    let serviceToken: String
    let desktopEnabled: Bool
    let raw: [String: String]

    var webURL: URL {
        URL(string: "http://127.0.0.1:\(webPort)/")!
    }

    var healthURL: URL {
        // Probing /api/library/catalog verifies both the web server and the Python FastAPI backend are ready.
        URL(string: "http://127.0.0.1:\(webPort)/api/library/catalog")!
    }
}

final class AppConfig {
    static let appName = "Folio"
    static let bundleIdentifier = Bundle.main.bundleIdentifier ?? "app.folio.reader"
    static let appVersion = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.3.0"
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

        let port = Int(values["FOLIO_PORT"] ?? "") ?? 17321
        let serviceString = values["READER_SERVICE_URL"] ?? "http://127.0.0.1:17322"
        let serviceURL = URL(string: serviceString) ?? URL(string: "http://127.0.0.1:17322")!
        let token = values["READER_SERVICE_TOKEN"] ?? ""
        let desktop = (values["READER_DESKTOP"] ?? "1") == "1"

        return FolioEnvConfig(
            webPort: (1...65535).contains(port) ? port : 17321,
            serviceURL: serviceURL,
            serviceToken: token,
            desktopEnabled: desktop,
            raw: values
        )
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
        let fm = FileManager.default

        // 1. Optional self-contained bundled runtime inside Folio.app/Contents/Resources/runtime
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("runtime", isDirectory: true),
           isBuiltRuntime(at: bundled)
        {
            return RuntimeCandidate(rootURL: bundled, isCheckout: true, label: "内置运行时")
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
            if isBuiltRuntime(at: releaseDir) {
                return RuntimeCandidate(
                    rootURL: releaseDir,
                    isCheckout: false,
                    label: "已安装版本 \(String(current.prefix(8)))"
                )
            }
        }

        // 3. Explicit environment override for developers
        if let overrideRoot = ProcessInfo.processInfo.environment["FOLIO_APP_ROOT"], !overrideRoot.isEmpty {
            let url = URL(fileURLWithPath: (overrideRoot as NSString).expandingTildeInPath, isDirectory: true)
            if isBuiltRuntime(at: url) {
                return RuntimeCandidate(rootURL: url, isCheckout: true, label: "工作区 (FOLIO_APP_ROOT)")
            }
        }

        // 4. Checkout root recorded when building Folio.app
        if let checkout = manifest?.checkoutRoot, !checkout.isEmpty {
            let url = URL(fileURLWithPath: checkout, isDirectory: true)
            if isBuiltRuntime(at: url) {
                return RuntimeCandidate(rootURL: url, isCheckout: true, label: "本地构建工作区")
            }
        }

        // 5. Fallback: check if current bundle lives inside <repo>/desktop/build/Folio.app
        let bundleDir = Bundle.main.bundleURL.deletingLastPathComponent()
        let repoGuess = bundleDir.deletingLastPathComponent().deletingLastPathComponent()
        if fm.fileExists(atPath: repoGuess.appendingPathComponent("scripts/folio.py").path),
           isBuiltRuntime(at: repoGuess)
        {
            return RuntimeCandidate(rootURL: repoGuess, isCheckout: true, label: "项目工作区")
        }

        return nil
    }

    private func isBuiltRuntime(at dir: URL) -> Bool {
        let fm = FileManager.default
        let serverIndex = dir.appendingPathComponent("dist/server/index.js").path
        let wrangler = dir.appendingPathComponent("dist/server/wrangler.json").path
        let launcher = dir.appendingPathComponent("scripts/folio.py").path
        return (fm.fileExists(atPath: serverIndex) || fm.fileExists(atPath: wrangler)) && fm.fileExists(atPath: launcher)
    }

    func augmentedEnvironment(runtimeRoot: URL? = nil) -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        var extraPaths: [String] = []

        if let root = runtimeRoot {
            let bundledBin = root.appendingPathComponent("bin").path
            if FileManager.default.fileExists(atPath: bundledBin) {
                extraPaths.append(bundledBin)
            }
            let bundledPyBin = root.appendingPathComponent("python/bin").path
            if FileManager.default.fileExists(atPath: bundledPyBin) {
                extraPaths.append(bundledPyBin)
                env["PYTHONDONTWRITEBYTECODE"] = "1"
                env["PYTHONNOUSERSITE"] = "1"
            }
            let venvBin = root.appendingPathComponent(".venv-reader/bin").path
            if FileManager.default.fileExists(atPath: venvBin) {
                extraPaths.append(venvBin)
            }
        }

        // Finder-launched GUI apps inherit a minimal PATH; probe standard macOS toolchain locations.
        extraPaths.append(contentsOf: [
            "\(home)/.local/bin",
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "\(home)/.volta/bin",
            "\(home)/.asdf/shims",
            "\(home)/.fnm/current/bin",
        ])

        // Probe nvm Node versions (prefer Node 22+ descending).
        let nvmDir = "\(home)/.nvm/versions/node"
        if let versions = try? FileManager.default.contentsOfDirectory(atPath: nvmDir) {
            let sorted = versions
                .filter { $0.hasPrefix("v") }
                .sorted { lhs, rhs in
                    lhs.compare(rhs, options: .numeric) == .orderedDescending
                }
            for ver in sorted {
                extraPaths.append("\(nvmDir)/\(ver)/bin")
            }
        }

        let currentPath = env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"
        var combined: [String] = []
        var seen = Set<String>()
        for entry in extraPaths + currentPath.split(separator: ":").map(String.init) {
            guard !entry.isEmpty, !seen.contains(entry) else { continue }
            if FileManager.default.fileExists(atPath: entry) {
                combined.append(entry)
                seen.insert(entry)
            }
        }

        env["PATH"] = combined.joined(separator: ":")
        env["FOLIO_HOME"] = homeDirectory.path
        env["READER_DESKTOP"] = "1"
        return env
    }

    func findExecutable(named names: [String], runtimeRoot: URL? = nil) -> String? {
        let env = augmentedEnvironment(runtimeRoot: runtimeRoot)
        let paths = (env["PATH"] ?? "").split(separator: ":").map(String.init)
        let fm = FileManager.default
        for name in names {
            for dir in paths {
                let candidate = "\(dir)/\(name)"
                if fm.isExecutableFile(atPath: candidate) {
                    return candidate
                }
            }
        }
        return nil
    }
}
