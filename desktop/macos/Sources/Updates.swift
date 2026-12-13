import AppKit
import Sparkle

// Sparkle owns all I/O, signature checks and installation. The web client can
// only answer the current user-driver callback, never supply a path or feed.
@MainActor
final class Updates: NSObject, SPUUserDriver, SPUUpdaterDelegate {
    private lazy var updater = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: self, delegate: self)
    private let defaults = UserDefaults.standard
    private var cancel: (() -> Void)?
    private var choice: ((SPUUserUpdateChoice) -> Void)?
    private var phase = "idle"
    private var version = ""
    private var summary = ""
    private var total: UInt64 = 0
    private var bytes: UInt64 = 0
    private var progress = 0.0
    private var manual = false
    private var dismissed = ""
    private var lastRefresh = Date.distantPast
    private var message = ""
    private var started = false
    var emit: (([String: Any]) -> Void)?

    func start() {
        do {
            _ = updater.clearFeedURLFromUserDefaults()
            try updater.start()
            started = true
            // Sparkle schedules subsequent checks and coalesces active sessions.
            if updater.automaticallyChecksForUpdates && !updater.sessionInProgress {
                updater.checkForUpdatesInBackground()
            }
        } catch {
            message = error.localizedDescription
            refresh()
        }
    }

    func refresh() {
        lastRefresh = Date()
        emit?([
            "phase": phase, "manual": manual, "version": version, "summary": summary,
            "bytes": total, "progress": progress, "message": message,
            "automatic": updater.automaticallyChecksForUpdates,
            "download": updater.automaticallyDownloadsUpdates,
            "beta": defaults.bool(forKey: "folio.beta"),
            "lastCheck": updater.lastUpdateCheckDate?.timeIntervalSince1970 ?? 0
        ])
    }

    private func showPhase(_ value: String) {
        phase = value
        refresh()
    }

    func act(_ action: String, value: Bool = false) {
        switch action {
        case "automatic":
            updater.automaticallyChecksForUpdates = value
        case "download":
            updater.automaticallyDownloadsUpdates = value
        case "beta":
            defaults.set(value, forKey: "folio.beta")
            updater.resetUpdateCycleAfterShortDelay()
        case "check":
            manual = true
            if !started {
                showPhase("error")
            } else if updater.sessionInProgress {
                if phase == "idle" { showPhase("checking") }
                else { refresh() }
            } else {
                message = ""
                showPhase("checking")
                updater.checkForUpdates()
            }
            return
        case "cancel" where phase == "checking" || phase == "downloading":
            let stop = cancel
            cancel = nil
            manual = false
            showPhase("idle")
            stop?()
            return
        case "close", "later":
            guard ["available", "ready", "current", "error"].contains(phase) else { return }
            if phase == "available" {
                if action == "later" {
                    defaults.set(version, forKey: "folio.snoozeVersion")
                    defaults.set(Date().addingTimeInterval(86400), forKey: "folio.snoozeUntil")
                } else {
                    dismissed = version
                }
            }
            let reply = choice
            choice = nil
            manual = false
            showPhase("idle")
            reply?(.dismiss)
            return
        case "install" where phase == "available", "restart" where phase == "ready":
            guard let reply = choice else { return }
            choice = nil
            manual = true
            showPhase(phase == "available" ? "preparing" : "restarting")
            reply(.install)
            return
        default:
            return
        }
        refresh()
    }

    func allowedChannels(for updater: SPUUpdater) -> Set<String> {
        defaults.bool(forKey: "folio.beta") ? ["beta"] : []
    }

    func updater(_ updater: SPUUpdater, shouldProceedWithUpdate item: SUAppcastItem, updateCheck: SPUUpdateCheck) throws {
        let tag = "v" + item.displayVersionString
        let arch = updater.feedURL?.lastPathComponent == "folio-x86_64.xml" ? "x86_64" : "arm64"
        guard tag.range(of: #"^v\d+\.\d+\.\d+(-beta\.\d+)?$"#, options: .regularExpression) != nil,
              item.fileURL?.absoluteString == "https://github.com/Tauh8/folio-paper-reader/releases/download/\(tag)/Folio-\(tag)-macos-\(arch).dmg" else {
            throw URLError(.badURL)
        }
    }

    func updater(_ updater: SPUUpdater, shouldDownloadReleaseNotesForUpdate updateItem: SUAppcastItem) -> Bool { false }

    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor check: SPUUpdateCheck, error: Error?) {
        if manual && phase == "checking" {
            // A manual check can join a scheduled check whose no-update
            // callback is reported as SUNoUpdateError by Sparkle.
            let noUpdate = error == nil || (error as NSError?)?.code == 1001
            message = noUpdate ? "" : error?.localizedDescription ?? ""
            showPhase(noUpdate ? "current" : "error")
        }
        refresh()
    }

    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        reply(SUUpdatePermissionResponse(automaticUpdateChecks: updater.automaticallyChecksForUpdates, sendSystemProfile: false))
    }

    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) {
        cancel = cancellation
        manual = true
        showPhase("checking")
    }

    func showUpdateFound(with item: SUAppcastItem, state: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void) {
        cancel = nil
        manual = manual || state.userInitiated
        version = item.displayVersionString
        total = item.contentLength
        summary = String((item.itemDescription ?? "").prefix(600))
        message = ""
        progress = 0
        let snoozed = defaults.string(forKey: "folio.snoozeVersion") == version &&
            (defaults.object(forKey: "folio.snoozeUntil") as? Date ?? .distantPast) > Date()
        if !manual && (dismissed == version || snoozed) && state.stage != .installing {
            reply(.dismiss)
            return
        }
        choice = reply
        showPhase(state.stage == .installing ? "ready" : "available")
    }

    func showUpdateReleaseNotes(with downloadData: SPUDownloadData) {}
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: Error) {}

    func showUpdateNotFoundWithError(_ error: Error, acknowledgement: @escaping () -> Void) {
        cancel = nil
        if manual { showPhase("current") }
        acknowledgement()
    }

    func showUpdaterError(_ error: Error, acknowledgement: @escaping () -> Void) {
        cancel = nil
        if manual {
            message = error.localizedDescription
            showPhase("error")
        }
        acknowledgement()
    }

    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        cancel = cancellation
        bytes = 0
        progress = 0
        showPhase("downloading")
    }

    func showDownloadDidReceiveExpectedContentLength(_ expectedContentLength: UInt64) { total = expectedContentLength }
    func showDownloadDidReceiveData(ofLength length: UInt64) {
        bytes += length
        if total > 0 { progress = min(1, Double(bytes) / Double(total)) }
        if Date().timeIntervalSince(lastRefresh) > 0.1 { refresh() }
    }

    func showDownloadDidStartExtractingUpdate() {
        cancel = nil
        progress = 0
        showPhase("extracting")
    }

    func showExtractionReceivedProgress(_ value: Double) {
        progress = max(0, min(1, value))
        if Date().timeIntervalSince(lastRefresh) > 0.1 { refresh() }
    }

    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        choice = reply
        showPhase("ready")
    }

    func showInstallingUpdate(withApplicationTerminated applicationTerminated: Bool, retryTerminatingApplication: @escaping () -> Void) {
        showPhase("restarting")
    }

    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        showPhase("idle")
        acknowledgement()
    }

    func dismissUpdateInstallation() {
        cancel = nil
        choice = nil
        if !["current", "error", "checking"].contains(phase) {
            manual = false
            showPhase("idle")
        }
    }
}
