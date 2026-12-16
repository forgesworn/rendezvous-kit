import AVFoundation
import Compression
import CoreLocation
import Foundation
import Security

// Platform services for the iOS host, as web/host.js is for the web: the
// chosen service, device location and on-device voices. Nothing here keeps a
// position, a search or a route history.

/**
 * The service this app is connected to: its address, key and what it last said
 * about itself. All of it is set at run time by the person, or once from a test
 * build's seed, and kept on this device only. The address and what the service
 * said live in a file that is left out of backups; the key is in the Keychain,
 * this device only and never synchronised. The key is never logged, drawn in full
 * or put in a URL. A public build has none.
 */
enum Service {
    private static let lock = NSLock()
    private static var storedBase: URL?
    private static var storedKey: String?
    private static var storedInfo: ServiceInfo?
    private static var storedChecked = 0.0
    private static var storedRefused = false
    private static var started = false
    /// The gallery shows fixtures held in memory, so a state never reaches the person's own settings.
    private static var injected = false

    static var base: URL? { lock.withLock { storedBase } }
    static var key: String? { lock.withLock { storedKey } }
    /// What the service last said about itself; nil before the first check.
    static var info: ServiceInfo? { lock.withLock { storedInfo } }
    /// When `info` was read, in milliseconds since 1970; 0 before the first check.
    static var checked: Double { lock.withLock { storedChecked } }
    static var connected: Bool { lock.withLock { storedBase != nil && storedKey != nil } }
    static var host: String { base.map(ServiceRules.hostOf) ?? "" }

    /// Set when the service answered 401 or 403 to the key held; cleared by the next good answer.
    static var refused: Bool {
        get { lock.withLock { storedRefused } }
        set { lock.withLock { storedRefused = newValue } }
    }

    /// Plain http to this device itself: the check build alone. A public or test build never allows it.
    static let loopback: Bool = {
        #if DEBUG
        return Bundle.main.object(forInfoDictionaryKey: "NavigationLoopback") as? String == "YES"
        #else
        return false
        #endif
    }()

    /// Where the setup guide is read; empty hides the link.
    static let guideURL = Bundle.main.object(forInfoDictionaryKey: "NavigationGuideURL") as? String ?? ""

    // MARK: Storage

    private struct Stored: Codable {
        var seeded = false
        var address: String?
        var checked: Double?
        var info: ServiceInfo?
    }

    private static func folder() -> URL? {
        try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    }

    private static func file() -> URL? { folder()?.appendingPathComponent("service.json") }

    private static func read() -> Stored {
        guard let url = file(), let data = try? Data(contentsOf: url), let stored = try? JSONDecoder().decode(Stored.self, from: data) else { return Stored() }
        return stored
    }

    private static func write(_ stored: Stored) {
        guard var url = file(), let data = try? JSONEncoder().encode(stored) else { return }
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? url.setResourceValues(values)
    }

    // MARK: Keychain

    private static func keyQuery() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "navigation.service", kSecAttrAccount as String: "key"]
    }

    /// Replace the key: this device only, after the first unlock, never synchronised.
    private static func storeKey(_ secret: String) -> Bool {
        var wipe = keyQuery()
        wipe[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
        SecItemDelete(wipe as CFDictionary)
        var add = keyQuery()
        add[kSecValueData as String] = Data(secret.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        add[kSecAttrSynchronizable as String] = false
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    private static func loadKey() -> String? {
        var query = keyQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func deleteKey() {
        var wipe = keyQuery()
        wipe[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
        SecItemDelete(wipe as CFDictionary)
    }

    /// The check build writes whether a key is held, for its harness to read from outside; it is never the key.
    private static func probe() {
        guard loopback, let url = folder()?.appendingPathComponent("service-probe.json") else { return }
        var query = keyQuery()
        query[kSecAttrSynchronizable as String] = kSecAttrSynchronizableAny
        let held = SecItemCopyMatching(query as CFDictionary, nil) == errSecSuccess
        try? Data("{\"keychain\":\(held)}".utf8).write(to: url, options: .atomic)
    }

    // MARK: State

    /// Read what is stored. On the first run of a test or check build only, its seed becomes the service, as if paired.
    static func start(seed: Bool = true) {
        let begin = lock.withLock { () -> Bool in
            if started || injected { return false }
            started = true
            return true
        }
        guard begin else { return }
        var stored = read()
        if !stored.seeded {
            stored.seeded = true
            write(stored)
            #if DEBUG
            if seed, let address = Bundle.main.object(forInfoDictionaryKey: "NavigationSeedService") as? String, !address.isEmpty,
               let secret = Bundle.main.object(forInfoDictionaryKey: "NavigationSeedKey") as? String, !secret.isEmpty,
               let url = URL(string: address), ServiceRules.isKey(secret) {
                keep(url, secret, nil, 0)
            }
            #endif
            if !connected { deleteKey() }
            probe()
            return
        }
        guard let address = stored.address, let url = URL(string: address), let secret = loadKey(), ServiceRules.isKey(secret) else {
            // An address without its key, or a key without its address (the Keychain outlives a reinstall), is nothing.
            clear()
            return
        }
        lock.withLock {
            storedBase = url
            storedKey = secret
            storedInfo = stored.info
            storedChecked = stored.checked ?? 0
        }
        probe()
    }

    /// Make `url` with `secret` the service, replacing any other, and keep it.
    @discardableResult
    static func keep(_ url: URL, _ secret: String, _ details: ServiceInfo?, _ at: Double) -> Bool {
        guard ServiceRules.isKey(secret), storeKey(secret) else { return false }
        var stored = read()
        stored.seeded = true
        stored.address = url.absoluteString
        stored.info = details
        stored.checked = at
        write(stored)
        lock.withLock {
            storedBase = url
            storedKey = secret
            storedInfo = details
            storedChecked = at
            storedRefused = false
        }
        probe()
        return true
    }

    /// Record a fresh answer from the service already connected.
    static func refresh(_ details: ServiceInfo, _ at: Double) {
        var stored = read()
        stored.info = details
        stored.checked = at
        write(stored)
        lock.withLock {
            storedInfo = details
            storedChecked = at
        }
    }

    /// Remove the address, key and everything cached from the service. A forgotten service does not come back from a seed.
    static func clear() {
        lock.withLock {
            storedBase = nil
            storedKey = nil
            storedInfo = nil
            storedChecked = 0
            storedRefused = false
        }
        write(Stored(seeded: true))
        deleteKey()
        probe()
    }

    #if DEBUG
    /// The gallery's state: fixtures held in memory only, never stored, and never replaced by a seed.
    static func inject(_ url: URL?, _ secret: String?, _ details: ServiceInfo?, _ at: Double = 0) {
        lock.withLock {
            injected = true
            storedBase = url
            storedKey = secret
            storedInfo = details
            storedChecked = at
            storedRefused = false
        }
    }
    #endif

    /// Whether the service offers `feature` as of its last check: routes always, the rest only when it said so.
    static func offers(_ feature: String) -> Bool { info?.offers(feature) == true }

    /// Whether a feature may be used: connected, and either not yet checked or offered when checked.
    static func offered(_ feature: String) -> Bool { connected && (info == nil || offers(feature)) }

    // MARK: Requests

    /// No connection, or the service could not be reached or did not answer.
    struct Offline: LocalizedError {
        let message: String
        /// `.unreachable` or `.timeout`.
        var kind: ServiceKind = .unreachable
        var errorDescription: String? { message }
    }

    struct Failed: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    /// No cookies, no cache, no redirects, and a User-Agent that names no device.
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        // A fixed language rather than the device's list, which would set it apart. The key is set on each request, never here.
        config.httpAdditionalHeaders = ["User-Agent": "Navigate", "Accept-Language": "en"]
        return URLSession(configuration: config, delegate: Bounded.shared, delegateQueue: nil)
    }()

    /// A bounded response from the connected service, within `timeout` in all. See `fetch`.
    static func request(_ path: String, body: String? = nil, limit: Int = 4 << 20, timeout: TimeInterval = 20) async throws -> Data {
        guard let url = base, let secret = key else { throw ServiceRules.failure(.unreachable, host: "The service") }
        return try await fetch(url, secret, path, body: body, limit: limit, timeout: timeout)
    }

    /**
     * A bounded response from the service at `url` with its `secret`, within `timeout` in all. The key
     * travels in the Authorization header of this request only. No cookies, no redirects, no cache.
     */
    static func fetch(_ url: URL, _ secret: String, _ path: String, body: String? = nil, limit: Int = 4 << 20, timeout: TimeInterval = 20) async throws -> Data {
        let host = ServiceRules.hostOf(url)
        let target = URL(string: path, relativeTo: url)!.absoluteURL
        // The one place a request is made: plain http only to loopback in the check build.
        guard target.scheme == "https" || (loopback && target.scheme == "http" && ["127.0.0.1", "localhost"].contains(target.host ?? "")) else {
            throw ServiceRules.failure(.https)
        }
        var request = URLRequest(url: target, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeout)
        request.setValue("Navigate", forHTTPHeaderField: "User-Agent")
        request.setValue("en", forHTTPHeaderField: "Accept-Language")
        request.setValue("Bearer \(secret)", forHTTPHeaderField: "Authorization")
        if let body {
            request.httpMethod = "POST"
            request.httpBody = Data(body.utf8)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let task = session.dataTask(with: request)
        // The request's own timeout is between packets; this is the whole response.
        let deadline = DispatchWorkItem { Bounded.shared.expire(task) }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: deadline)
        defer { deadline.cancel() }
        let context = Bounded.Context(url: url, host: host, target: target, info: path.hasSuffix("info.json"))
        // A cancelled task ends its transfer too, so a trip that is cancelled stops the leg in flight.
        return try await withTaskCancellationHandler {
            try await Bounded.shared.fetch(task, limit: limit, context: context)
        } onCancel: {
            Bounded.shared.abandon(task)
        }
    }

    /// What a refused answer says, by its status. A router's own refusal is a failure of the answer, not of the connection.
    static func refusal(_ status: Int) -> ServiceFailure {
        ServiceRules.failure(ServiceRules.statusKind(status, info: false), host: host, status: status)
    }

    /// Collects a response up to its limit, refuses redirects and maps failures to messages.
    private final class Bounded: NSObject, URLSessionDataDelegate, @unchecked Sendable {
        static let shared = Bounded()

        struct Context {
            let url: URL
            let host: String
            let target: URL
            let info: Bool
        }

        private let lock = NSLock()
        private var pending: [Int: (limit: Int, data: Data, context: Context, done: CheckedContinuation<Data, Error>)] = [:]

        func fetch(_ task: URLSessionDataTask, limit: Int, context: Context) async throws -> Data {
            try await withCheckedThrowingContinuation { done in
                lock.lock()
                pending[task.taskIdentifier] = (limit, Data(), context, done)
                lock.unlock()
                task.resume()
            }
        }

        private func context(_ task: URLSessionTask) -> Context? {
            lock.lock()
            defer { lock.unlock() }
            return pending[task.taskIdentifier]?.context
        }

        /// Cancelled by the caller: answer now and cancel the transfer.
        func abandon(_ task: URLSessionTask) {
            finish(task, .failure(CancellationError()))
            task.cancel()
        }

        /// Past its deadline: answer now and cancel the transfer.
        func expire(_ task: URLSessionTask) {
            let host = context(task)?.host ?? ""
            finish(task, .failure(Offline(message: ServiceRules.text(.timeout, host: host), kind: .timeout)))
            task.cancel()
        }

        private func finish(_ task: URLSessionTask, _ result: Result<Data, Error>) {
            lock.lock()
            let entry = pending.removeValue(forKey: task.taskIdentifier)
            lock.unlock()
            entry?.done.resume(with: result)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            lock.lock()
            let limit = pending[dataTask.taskIdentifier]?.limit ?? 0
            let known = pending[dataTask.taskIdentifier]?.context
            lock.unlock()
            guard let known else { return completionHandler(.cancel) }
            let current = Service.base?.absoluteString == known.url.absoluteString
            if (300..<400).contains(status) {
                // The target is read to say where the request would have gone; it is never contacted.
                let there = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Location")
                    .flatMap { URL(string: $0, relativeTo: known.target) }.map { ServiceRules.hostOf($0.absoluteURL) }
                let failure = there.flatMap { $0.isEmpty || $0 == known.host ? nil : $0 }.map { ServiceRules.failure(.redirectOther, host: known.host, target: $0) }
                    ?? ServiceRules.failure(.redirect, host: known.host)
                finish(dataTask, .failure(failure))
                return completionHandler(.cancel)
            }
            if !(200..<300).contains(status) {
                let kind = ServiceRules.statusKind(status, info: known.info)
                if kind == .key, current { Service.refused = true }
                finish(dataTask, .failure(ServiceRules.failure(kind, host: known.host, status: status, address: known.url.absoluteString)))
                return completionHandler(.cancel)
            }
            if current { Service.refused = false }
            if response.expectedContentLength > limit {
                finish(dataTask, .failure(Failed(message: "Response too large")))
                return completionHandler(.cancel)
            }
            completionHandler(.allow)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            lock.lock()
            guard var entry = pending[dataTask.taskIdentifier] else { return lock.unlock() }
            entry.data.append(data)
            let over = entry.data.count > entry.limit
            pending[dataTask.taskIdentifier] = entry
            lock.unlock()
            if over {
                finish(dataTask, .failure(Failed(message: "Response too large")))
                dataTask.cancel()
            }
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            if let error {
                let host = context(task)?.host ?? ""
                switch (error as? URLError)?.code {
                case .serverCertificateUntrusted?, .serverCertificateHasBadDate?, .serverCertificateHasUnknownRoot?, .serverCertificateNotYetValid?,
                     .secureConnectionFailed?, .clientCertificateRejected?, .clientCertificateRequired?:
                    return finish(task, .failure(ServiceRules.failure(.certificate, host: host)))
                case .timedOut?:
                    return finish(task, .failure(Offline(message: ServiceRules.text(.timeout, host: host), kind: .timeout)))
                default:
                    return finish(task, .failure(Offline(message: ServiceRules.text(.unreachable, host: host))))
                }
            }
            lock.lock()
            let data = pending[task.taskIdentifier]?.data ?? Data()
            lock.unlock()
            finish(task, .success(data))
        }
    }
}

/// Undo gzip when a static host serves the stored file as-is, within `limit`
/// bytes. One member only, checked against the length and CRC-32 in the last
/// eight bytes: the app's own files are single members. Apple's decoder does
/// not say where the first member ends, so a differing second member or
/// trailing bytes fail the check, but an exact repeat of the first member
/// would pass with the first member's data.
func gunzip(_ data: Data, limit: Int = 32 << 20) throws -> Data {
    let bytes = [UInt8](data)
    guard bytes.count >= 18, bytes[0] == 0x1f, bytes[1] == 0x8b else { return data }
    let damaged = Service.Failed(message: "Damaged compressed data")
    // Deflate only, and no reserved flag bits.
    guard bytes[2] == 8, bytes[3] & 0xE0 == 0 else { throw damaged }
    let flags = bytes[3]
    var at = 10
    func skipText() throws {
        while at < bytes.count, bytes[at] != 0 { at += 1 }
        guard at < bytes.count else { throw damaged }
        at += 1
    }
    if flags & 4 != 0 {
        guard at + 2 <= bytes.count else { throw damaged }
        at += 2 + (Int(bytes[at]) | Int(bytes[at + 1]) << 8)
    }
    if flags & 8 != 0 { try skipText() }
    if flags & 16 != 0 { try skipText() }
    if flags & 2 != 0 { at += 2 }
    guard at < bytes.count - 8 else { throw damaged }

    // Apple's ZLIB stream is raw DEFLATE, the body of a gzip member.
    let stream = UnsafeMutablePointer<compression_stream>.allocate(capacity: 1)
    defer { stream.deallocate() }
    guard compression_stream_init(stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else { throw damaged }
    defer { compression_stream_destroy(stream) }
    let size = 64 * 1024
    let buffer = UnsafeMutablePointer<UInt8>.allocate(capacity: size)
    defer { buffer.deallocate() }
    var out = Data()
    try bytes.withUnsafeBufferPointer { all in
        stream.pointee.src_ptr = all.baseAddress! + at
        stream.pointee.src_size = all.count - 8 - at
        var status: compression_status
        repeat {
            let before = stream.pointee.src_size
            stream.pointee.dst_ptr = buffer
            stream.pointee.dst_size = size
            status = compression_stream_process(stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
            guard status != COMPRESSION_STATUS_ERROR else { throw damaged }
            let made = size - stream.pointee.dst_size
            // Truncated input must not spin: no output and no input used is the end of it.
            guard status == COMPRESSION_STATUS_END || made > 0 || stream.pointee.src_size < before else { throw damaged }
            out.append(buffer, count: made)
            guard out.count <= limit else { throw Service.Failed(message: "Unpacked data too large") }
        } while status == COMPRESSION_STATUS_OK
    }
    // The trailer: CRC-32 and length, little-endian.
    let trailer = bytes.suffix(8).map(UInt32.init)
    let crc = trailer[0] | trailer[1] << 8 | trailer[2] << 16 | trailer[3] << 24
    let length = trailer[4] | trailer[5] << 8 | trailer[6] << 16 | trailer[7] << 24
    guard length == UInt32(truncatingIfNeeded: out.count), crc == crc32(out) else { throw damaged }
    return out
}

/// CRC-32 as gzip uses it (IEEE 802.3, reflected).
private let crcTable: [UInt32] = (0..<256).map { n in
    var c = UInt32(n)
    for _ in 0..<8 { c = c & 1 != 0 ? 0xEDB8_8320 ^ (c >> 1) : c >> 1 }
    return c
}

func crc32(_ data: Data) -> UInt32 {
    var c: UInt32 = 0xFFFF_FFFF
    crcTable.withUnsafeBufferPointer { table in
        data.withUnsafeBytes { raw in
            for byte in raw.bindMemory(to: UInt8.self) { c = table[Int((c ^ UInt32(byte)) & 0xFF)] ^ (c >> 8) }
        }
    }
    return c ^ 0xFFFF_FFFF
}

/// Parse the core's JSON, turning its `{"error": ...}` into an error, as web/core.js does.
func parsed(_ text: String) throws -> Any {
    let value = try JSONSerialization.jsonObject(with: Data(text.utf8), options: [.fragmentsAllowed])
    if let object = value as? [String: Any], let error = object["error"] as? String { throw Service.Failed(message: error) }
    return value
}

/// A refused constructor's message, from the JSON NavError carries.
func reason(_ error: Error) -> String {
    if case let NavError.refused(json) = error,
       let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
       let message = object["error"] as? String { return message }
    return error.localizedDescription
}

/**
 * Device location through Core Location, asked for only when guidance or
 * "Use my location" first needs it. Fixes go straight to the caller and are
 * not stored. Core Location chooses its own sources, which can include
 * Apple's Wi-Fi positioning; the app itself sends nothing.
 */
final class Locator: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var onFix: ((Double, Double, Double, Double) -> Void)?
    private var onAnswer: ((Bool) -> Void)?
    private var expiry: DispatchWorkItem?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        manager.activityType = .automotiveNavigation
        // The app pauses location itself out of sight; iOS must not pause it at a junction.
        manager.pausesLocationUpdatesAutomatically = false
    }

    /// Tune Core Location to how the journey is made.
    func use(mode: String) {
        manager.activityType = mode == "drive" ? .automotiveNavigation : .otherNavigation
    }

    /// During guidance only: carry on with the screen locked or another app in
    /// front, under iOS's blue location indicator. "While using" permission covers
    /// this because guidance starts in the foreground.
    func background(_ on: Bool) {
        manager.allowsBackgroundLocationUpdates = on
        manager.showsBackgroundLocationIndicator = on
    }

    var watching: Bool { onFix != nil }
    /// Told when location is turned off for the app while following.
    var onDenied: (() -> Void)?

    /// Precise location while the app is in use, asking once if not yet decided.
    func permit(_ done: @escaping (Bool) -> Void) {
        switch manager.authorizationStatus {
        case .notDetermined:
            onAnswer = done
            manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse, .authorizedAlways:
            if manager.accuracyAuthorization == .fullAccuracy { return done(true) }
            // Approximate location cannot guide: ask for precise location for this use.
            manager.requestTemporaryFullAccuracyAuthorization(withPurposeKey: "Guidance") { [weak self] _ in
                DispatchQueue.main.async { done(self?.manager.accuracyAuthorization == .fullAccuracy) }
            }
        default:
            done(false)
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined, let done = onAnswer else { return }
        onAnswer = nil
        let allowed = [CLAuthorizationStatus.authorizedWhenInUse, .authorizedAlways].contains(manager.authorizationStatus)
        guard allowed, manager.accuracyAuthorization != .fullAccuracy else { return done(allowed) }
        // Precise was turned off in the first prompt: ask for it for this use.
        manager.requestTemporaryFullAccuracyAuthorization(withPurposeKey: "Guidance") { [weak self] _ in
            DispatchQueue.main.async { done(self?.manager.accuracyAuthorization == .fullAccuracy) }
        }
    }

    /// Follow the position until `stop`, replacing any earlier watch or pending `once`.
    func watch(_ onFix: @escaping (_ lat: Double, _ lon: Double, _ accuracy: Double, _ time: Double) -> Void) {
        stop()
        self.onFix = onFix
        manager.startUpdatingLocation()
    }

    /// One fresh fix within 50 m for choosing a start, then stop. At `timeout`
    /// the best fresh fix within 200 m answers, or nil. A later `watch` or
    /// `stop` ends it, and it then never answers.
    func once(timeout: TimeInterval = 20, _ done: @escaping (CLLocationCoordinate2D?) -> Void) {
        var best: (point: CLLocationCoordinate2D, accuracy: Double)?
        watch { [weak self] lat, lon, accuracy, time in
            // The system may first hand over a position it kept from earlier,
            // or a quick, rough one from nearby networks.
            guard abs(Date().timeIntervalSince1970 * 1000 - time) <= 30_000 else { return }
            let point = CLLocationCoordinate2D(latitude: lat, longitude: lon)
            guard accuracy <= 50 else {
                if accuracy <= 200, accuracy < best?.accuracy ?? .infinity { best = (point, accuracy) }
                return
            }
            self?.stop()
            done(point)
        }
        let expire = DispatchWorkItem { [weak self] in
            self?.stop()
            done(best?.point)
        }
        expiry = expire
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: expire)
    }

    func stop() {
        expiry?.cancel()
        expiry = nil
        manager.stopUpdatingLocation()
        onFix = nil
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        for location in locations {
            guard let onFix else { return }
            // A negative accuracy marks the coordinates as invalid.
            guard location.horizontalAccuracy >= 0, CLLocationCoordinate2DIsValid(location.coordinate) else { continue }
            onFix(location.coordinate.latitude, location.coordinate.longitude, location.horizontalAccuracy, location.timestamp.timeIntervalSince1970 * 1000)
        }
    }

    /// Location turned off for the app: stop asking. A pending `once` answers
    /// at once with whatever it has; guidance then shows it is waiting.
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        guard (error as? CLError)?.code == .denied else { return }
        if let expiry { return expiry.perform() }
        let following = watching
        stop()
        if following { onDenied?() }
    }
}

/// Speak with the device's own English voices, British first. iOS synthesises on the device.
/// Other audio is lowered only while a direction is spoken.
final class Voice: NSObject, AVSpeechSynthesizerDelegate {
    private let synth = AVSpeechSynthesizer()

    override init() {
        super.init()
        synth.delegate = self
    }
    private let voice: AVSpeechSynthesisVoice? = AVSpeechSynthesisVoice.speechVoices()
        .filter { voice in
            guard voice.language.hasPrefix("en") else { return false }
            if #available(iOS 17, *) { return !voice.voiceTraits.contains(.isNoveltyVoice) }
            return true
        }
        // British first, then the best quality installed.
        .sorted { ($0.language == "en-GB" ? 0 : 1, -$0.quality.rawValue) < ($1.language == "en-GB" ? 0 : 1, -$1.quality.rawValue) }
        .first
    private var release: DispatchWorkItem?

    var usable: Bool { voice != nil }

    func say(_ text: String) {
        guard let voice else { return }
        release?.cancel()
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
        try? AVAudioSession.sharedInstance().setActive(true)
        synth.stopSpeaking(at: .immediate)
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        synth.speak(utterance)
    }

    func stop() {
        synth.stopSpeaking(at: .immediate)
        restoreOthers()
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        if !synthesizer.isSpeaking { restoreOthers() }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        if !synthesizer.isSpeaking { restoreOthers() }
    }

    /// Give other audio its volume back. The session refuses while speech is
    /// still winding down, so this waits a moment and tries a few times.
    private func restoreOthers(attempt: Int = 0) {
        release?.cancel()
        let item = DispatchWorkItem { [weak self] in
            guard let self, !synth.isSpeaking else { return }
            do { try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
            catch { if attempt < 4 { restoreOthers(attempt: attempt + 1) } }
        }
        release = item
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: item)
    }
}
