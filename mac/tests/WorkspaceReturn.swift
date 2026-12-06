import Foundation
import Security

// Disposable, cross-process acceptance fixture; never included in the app bundle.
@main
struct WorkspaceReturnFixture {
    @MainActor static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        do {
            switch args.first {
            case "listen":
                let flow = WorkspaceLoopback()
                let reply = try await flow.wait(state: args[1], timeout: Double(args[2])!) { port in
                    FileHandle.standardOutput.write(Data("\(port)\n".utf8))
                    return true
                }
                print(reply.code)
            case "store", "reopen", "clear", "missing":
                guard let id = UUID(uuidString: args[1]) else { exit(2) }
                SecKeychainSetUserInteractionAllowed(false)
                let file = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
                    .appendingPathComponent(id.uuidString + ".keychain").path
                var scratch: SecKeychain?
                let password = id.uuidString
                let status = args[0] == "store"
                    ? SecKeychainCreate(file, UInt32(password.utf8.count), password, false, nil, &scratch)
                    : SecKeychainOpen(file, &scratch)
                guard status == errSecSuccess, let keychain = scratch,
                      SecKeychainUnlock(keychain, UInt32(password.utf8.count), password, true) == errSecSuccess else { exit(3) }
                var store = WorkspaceSessionStore(service: "studio.idealogue.Dialogue.DisposableTest." + id.uuidString, account: "fixture")
                store.keychain = keychain
                if args[0] == "store" {
                    guard try store.saved() == nil else { exit(2) }
                    try store.save("disposable-device-1")
                    try store.save("disposable-device-2")
                } else if args[0] == "reopen" {
                    guard try store.saved() == "disposable-device-2" else { exit(2) }
                } else if args[0] == "clear" {
                    try store.clear()
                } else {
                    let found = try store.saved()
                    guard SecKeychainDelete(keychain) == errSecSuccess, found == nil else { exit(2) }
                }
            default: exit(2)
            }
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription+"\n").utf8))
            exit(1)
        }
    }
}
