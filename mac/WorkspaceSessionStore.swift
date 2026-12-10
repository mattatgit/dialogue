import Foundation
import Security

private struct WorkspaceKeychainError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

struct WorkspaceSessionStore {
    let service: String
    let account: String
    #if DIALOGUE_WORKSPACE_LOOPBACK || !DIALOGUE_WORKSPACE_PILOT
    // Production uses the local login Keychain. Tests can supply a separate temporary keychain.
    var keychain: SecKeychain? = nil
    #endif
    private var key: [String:Any] {
        var query: [String:Any] = [kSecClass as String:kSecClassGenericPassword, kSecAttrService as String:service,
         kSecAttrAccount as String:account]
        #if DIALOGUE_WORKSPACE_LOOPBACK || !DIALOGUE_WORKSPACE_PILOT
        if let keychain { query[kSecMatchSearchList as String] = [keychain] }
        #else
        query[kSecAttrSynchronizable as String] = false
        query[kSecUseDataProtectionKeychain as String] = true
        #endif
        return query
    }

    func saved() throws -> String? {
        var query = key; query[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary,&result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data, let raw = String(data:data,encoding:.utf8) else {
            throw WorkspaceKeychainError(message: "Dialogue could not read the saved credential from Keychain.")
        }
        return raw
    }
    func save(_ raw: String) throws {
        let data = Data(raw.utf8)
        var fields = key
        fields[kSecValueData as String] = data
        #if DIALOGUE_WORKSPACE_LOOPBACK || !DIALOGUE_WORKSPACE_PILOT
        if let keychain {
            fields.removeValue(forKey:kSecMatchSearchList as String)
            fields[kSecUseKeychain as String] = keychain
        }
        #else
        fields[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        #endif
        var status = SecItemAdd(fields as CFDictionary,nil)
        if status == errSecDuplicateItem { status = SecItemUpdate(key as CFDictionary,[kSecValueData as String:data] as CFDictionary) }
        guard status == errSecSuccess else { throw WorkspaceKeychainError(message: "Dialogue could not save the credential in Keychain.") }
    }
    func clear() throws {
        let result = SecItemDelete(key as CFDictionary)
        guard result == errSecSuccess || result == errSecItemNotFound else { throw WorkspaceKeychainError(message: "Could not remove the saved credential.") }
    }
}
