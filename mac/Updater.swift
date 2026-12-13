import AppKit
import Sparkle

@MainActor
final class UpdateDriver: NSObject, SPUUserDriver {
    private let version: String
    private let receipt: URL
    var publish: (([String: Any]) -> Void)?
    var prepare: ((@escaping (Bool) -> Void) -> Void)?
    private var updater: SPUUpdater?
    private var accept: ((SPUUserUpdateChoice) -> Void)?
    private var offeredVersion = ""
    private var offeredBuild = ""
    private var received: UInt64 = 0
    private var expected: UInt64 = 0
    private var transient: Task<Void, Never>?
    private(set) var state: [String: Any] = [:]

    init(version: String, support: URL) {
        self.version = version
        receipt = support.appendingPathComponent("pending-update.json")
        super.init()
    }

    func start() {
        let service = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: self, delegate: nil)
        updater = service
        do {
            try service.start()
            if FileManager.default.fileExists(atPath: receipt.path) {
                let saved = try JSONDecoder().decode([String:String].self, from: Data(contentsOf:receipt))
                let build = Bundle.main.object(forInfoDictionaryKey:"CFBundleVersion") as? String
                if saved["version"] == version && saved["build"] == build {
                    set("complete", "Updated to Dialogue V" + version)
                } else {
                    set("failure", "Update did not complete. Dialogue V" + version + " is installed.")
                }
                try FileManager.default.removeItem(at:receipt)
            } else { set("idle", "Dialogue V" + version + " is installed") }
        } catch { set("failure", error.localizedDescription) }
    }

    func action() {
        if let reply = accept { accept = nil; reply(.install) }
        else if updater?.canCheckForUpdates == true { updater?.checkForUpdates() }
    }

    private func set(_ phase: String, _ title: String) {
        transient?.cancel()
        state = ["phase":phase,"text":title,"version":version,"offered":offeredVersion]
        publish?(state)
        if phase == "complete" {
            transient = Task { [weak self] in
                do { try await Task.sleep(for:.seconds(5)) } catch { return }
                guard let self else { return }
                self.set("idle", "Dialogue V" + self.version + " is installed")
            }
        }
    }
    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        reply(SUUpdatePermissionResponse(automaticUpdateChecks:true, sendSystemProfile:false))
    }
    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) { set("checking","Checking for updates…") }
    func showUpdateFound(with appcastItem: SUAppcastItem, state updateState: SPUUserUpdateState,
                         reply: @escaping (SPUUserUpdateChoice) -> Void) {
        guard !appcastItem.isInformationOnlyUpdate else {
            set("failure","This update requires a separate installation."); reply(.dismiss); return
        }
        offeredVersion = appcastItem.displayVersionString
        offeredBuild = appcastItem.versionString
        accept = reply
        set("available","Dialogue V" + offeredVersion + " is available")
    }
    func showUpdateReleaseNotes(with downloadData: SPUDownloadData) {}
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: Error) {}
    func showUpdateNotFoundWithError(_ error: Error, acknowledgement: @escaping () -> Void) {
        set("current","No update is available"); acknowledgement()
    }
    func showUpdaterError(_ error: Error, acknowledgement: @escaping () -> Void) {
        accept = nil
        set("failure",error.localizedDescription); acknowledgement()
    }
    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        received = 0; expected = 0; set("downloading","Downloading update…")
    }
    func showDownloadDidReceiveExpectedContentLength(_ length: UInt64) { expected = length }
    func showDownloadDidReceiveData(ofLength length: UInt64) {
        received += length
        let amount = String(format:"%.1f", Double(received) / 1e6)
        let total = expected >= received ? String(format:" of %.1f",Double(expected) / 1e6) : ""
        set("downloading","Downloading " + amount + total + " MB")
    }
    func showDownloadDidStartExtractingUpdate() { set("installing","Preparing update…") }
    func showExtractionReceivedProgress(_ progress: Double) {}
    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        set("installing","Saving work and closing Dialogue…")
        do {
            try JSONEncoder().encode(["version":offeredVersion,"build":offeredBuild]).write(to: receipt, options:.atomic)
        } catch { set("failure","Could not record the update."); reply(.dismiss); return }
        guard let prepare else { reply(.dismiss); return }
        prepare { ok in
            if !ok {
                try? FileManager.default.removeItem(at:self.receipt)
                self.set("failure","Worker cleanup failed. Reopen Dialogue before retrying.")
            }
            reply(ok ? .install : .dismiss)
        }
    }
    func showInstallingUpdate(withApplicationTerminated terminated: Bool, retryTerminatingApplication: @escaping () -> Void) {
        set("installing","Installing update…")
        if !terminated { retryTerminatingApplication() }
    }
    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        acknowledgement() // The new process verifies its actual version and build.
    }
    func dismissUpdateInstallation() { accept = nil }
}
