import Capacitor
import Foundation
import Security

private actor StreamTaskRegistry {
    private var tasks: [String: Task<Void, Never>] = [:]

    func set(_ id: String, task: Task<Void, Never>) {
        tasks[id]?.cancel()
        tasks[id] = task
    }

    func cancel(_ id: String) {
        tasks[id]?.cancel()
        tasks.removeValue(forKey: id)
    }

    func remove(_ id: String) {
        tasks.removeValue(forKey: id)
    }
}

/// Splits out any incomplete trailing UTF-8 sequence (1..3 bytes) so multi-byte CJK
/// characters split across network packets never decode into replacement characters.
private func splitCompleteUtf8Prefix(_ bytes: [UInt8]) -> (complete: [UInt8], remainder: [UInt8]) {
    let count = bytes.count
    if count == 0 { return ([], []) }

    let maxLookback = min(3, count)
    for back in 1...maxLookback {
        let idx = count - back
        let b = bytes[idx]
        if (b & 0x80) == 0x00 {
            return (bytes, [])
        }
        if (b & 0xC0) == 0xC0 {
            let expectedLen: Int
            if (b & 0xE0) == 0xC0 {
                expectedLen = 2
            } else if (b & 0xF0) == 0xE0 {
                expectedLen = 3
            } else if (b & 0xF8) == 0xF0 {
                expectedLen = 4
            } else {
                return (bytes, [])
            }
            if back < expectedLen {
                return (Array(bytes[0..<idx]), Array(bytes[idx..<count]))
            }
            return (bytes, [])
        }
    }
    return (bytes, [])
}

@objc(UnboundBridgePlugin)
public class UnboundBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "UnboundBridgePlugin"
    public let jsName = "UnboundBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startStream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "abortStream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vaultInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vaultSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vaultGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vaultDelete", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "vaultListKeys", returnType: CAPPluginReturnPromise),
    ]

    private let registry = StreamTaskRegistry()
    private let keychainService = "app.unbound.story.vault"
    private lazy var streamSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }()

    @objc func startStream(_ call: CAPPluginCall) {
        guard let streamId = call.getString("streamId"), !streamId.isEmpty else {
            call.reject("Missing streamId")
            return
        }
        guard let urlString = call.getString("url"), let url = URL(string: urlString) else {
            call.reject("Invalid url")
            return
        }

        let method = (call.getString("method") ?? "GET").uppercased()
        let headers = call.getObject("headers") ?? [:]
        let body = call.getString("body")
        let timeoutMs = call.getDouble("timeoutMs") ?? 300_000

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = max(5.0, timeoutMs / 1000.0)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.httpShouldHandleCookies = false

        for (key, value) in headers {
            if let str = value as? String {
                request.setValue(str, forHTTPHeaderField: key)
            }
        }
        if let body {
            request.httpBody = Data(body.utf8)
        }

        let task = Task { [weak self] in
            guard let self else { return }
            defer {
                Task { await self.registry.remove(streamId) }
            }

            do {
                let (asyncBytes, response) = try await self.streamSession.bytes(for: request)
                var status = 0
                var responseHeaders: [String: String] = [:]
                if let httpResp = response as? HTTPURLResponse {
                    status = httpResp.statusCode
                    for (k, v) in httpResp.allHeaderFields {
                        responseHeaders[String(describing: k).lowercased()] = String(describing: v)
                    }
                }

                self.notifyListeners("streamOpen", data: [
                    "streamId": streamId,
                    "status": status,
                    "headers": responseHeaders,
                ])

                var pending: [UInt8] = []
                pending.reserveCapacity(4096)

                for try await byte in asyncBytes {
                    if Task.isCancelled { break }
                    pending.append(byte)

                    if byte == 0x0A || pending.count >= 4096 {
                        let (complete, remainder) = splitCompleteUtf8Prefix(pending)
                        pending = remainder
                        if !complete.isEmpty {
                            let text = String(decoding: complete, as: UTF8.self)
                            self.notifyListeners("streamChunk", data: [
                                "streamId": streamId,
                                "chunk": text,
                            ])
                        }
                    }
                }

                if !Task.isCancelled && !pending.isEmpty {
                    let text = String(decoding: pending, as: UTF8.self)
                    self.notifyListeners("streamChunk", data: [
                        "streamId": streamId,
                        "chunk": text,
                    ])
                }

                self.notifyListeners("streamDone", data: ["streamId": streamId])
            } catch is CancellationError {
                self.notifyListeners("streamDone", data: ["streamId": streamId])
            } catch {
                if Task.isCancelled {
                    self.notifyListeners("streamDone", data: ["streamId": streamId])
                } else {
                    self.notifyListeners("streamError", data: [
                        "streamId": streamId,
                        "message": error.localizedDescription,
                    ])
                }
            }
        }

        Task { [registry] in
            await registry.set(streamId, task: task)
        }
        call.resolve(["streamId": streamId])
    }

    @objc func abortStream(_ call: CAPPluginCall) {
        guard let streamId = call.getString("streamId"), !streamId.isEmpty else {
            call.resolve()
            return
        }
        Task { [registry] in
            await registry.cancel(streamId)
            call.resolve()
        }
    }

    @objc func vaultInfo(_ call: CAPPluginCall) {
        call.resolve([
            "backend": "ios-keychain",
            "hardwareBacked": true,
        ])
    }

    @objc func vaultSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty,
              let value = call.getString("value") else {
            call.reject("Missing key or value")
            return
        }

        let data = Data(value.utf8)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: key,
        ]

        let deleteStatus = SecItemDelete(query as CFDictionary)
        if deleteStatus != errSecSuccess && deleteStatus != errSecItemNotFound {
            call.reject("Keychain delete before update failed: \(deleteStatus)")
            return
        }

        var addQuery = query
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

        let status = SecItemAdd(addQuery as CFDictionary, nil)
        if status == errSecSuccess {
            call.resolve()
        } else {
            call.reject("Keychain write failed: \(status)")
        }
    }

    @objc func vaultGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing key")
            return
        }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: key,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]

        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            call.resolve(["value": NSNull()])
        } else if status == errSecSuccess, let data = item as? Data {
            call.resolve(["value": String(decoding: data, as: UTF8.self)])
        } else {
            call.reject("Keychain read failed: \(status)")
        }
    }

    @objc func vaultDelete(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.isEmpty else {
            call.reject("Missing key")
            return
        }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: key,
        ]

        let status = SecItemDelete(query as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            call.resolve()
        } else {
            call.reject("Keychain delete failed: \(status)")
        }
    }

    @objc func vaultListKeys(_ call: CAPPluginCall) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]

        var items: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &items)
        if status == errSecItemNotFound {
            call.resolve(["keys": []])
            return
        }
        guard status == errSecSuccess, let records = items as? [[String: Any]] else {
            call.reject("Keychain list failed: \(status)")
            return
        }
        let keys = records.compactMap { $0[kSecAttrAccount as String] as? String }.sorted()
        call.resolve(["keys": keys])
    }
}
