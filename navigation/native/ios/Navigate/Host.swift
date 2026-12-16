import AVFoundation
import Compression
import CoreLocation
import Foundation

// Platform services for the iOS host, as web/host.js is for the web: the
// chosen service, device location and on-device voices. Nothing here keeps a
// position, a search or a route history.

/** The routing and data service, fixed when the app is built from the NAV_SERVICE build setting. */
enum Service {
    static let base: URL = {
        let value = Bundle.main.object(forInfoDictionaryKey: "NavigationService") as? String ?? ""
        guard let url = URL(string: value), let scheme = url.scheme, let host = url.host else { fatalError("Bad service URL") }
        let local = scheme == "http" && ["127.0.0.1", "localhost"].contains(host)
        precondition((scheme == "https" || local) && url.user == nil && url.password == nil && url.query == nil && url.fragment == nil,
                     "Use an HTTPS service without credentials.")
        return url
    }()

    static var host: String { base.host.map { $0 + (base.port.map { ":\($0)" } ?? "") } ?? "" }

    /// No connection, or the service could not be reached or did not answer.
    struct Offline: LocalizedError {
        let message: String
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
        // A fixed language rather than the device's list, which would set it apart.
        config.httpAdditionalHeaders = ["User-Agent": "Navigate", "Accept-Language": "en"]
        return URLSession(configuration: config, delegate: Bounded.shared, delegateQueue: nil)
    }()

    /// A bounded response from the service, within `timeout` in all.
    static func request(_ path: String, body: String? = nil, limit: Int = 4 << 20, timeout: TimeInterval = 20) async throws -> Data {
        var request = URLRequest(url: URL(string: path, relativeTo: base)!.absoluteURL, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: timeout)
        request.setValue("Navigate", forHTTPHeaderField: "User-Agent")
        request.setValue("en", forHTTPHeaderField: "Accept-Language")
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
        // A cancelled task ends its transfer too, so a trip that is cancelled stops the leg in flight.
        return try await withTaskCancellationHandler {
            try await Bounded.shared.fetch(task, limit: limit)
        } onCancel: {
            Bounded.shared.abandon(task)
        }
    }

    /// What a refused answer says: a router's refusal is a failure of the answer, not of the connection.
    static func refusal(_ status: Int) -> Failed {
        Failed(message: status == 429 ? "The service is busy. Try again in a minute." : "Service unavailable (\(status)).")
    }

    /// Collects a response up to its limit, refuses redirects and maps failures to messages.
    private final class Bounded: NSObject, URLSessionDataDelegate, @unchecked Sendable {
        static let shared = Bounded()
        private let lock = NSLock()
        private var pending: [Int: (limit: Int, data: Data, done: CheckedContinuation<Data, Error>)] = [:]

        func fetch(_ task: URLSessionDataTask, limit: Int) async throws -> Data {
            try await withCheckedThrowingContinuation { done in
                lock.lock()
                pending[task.taskIdentifier] = (limit, Data(), done)
                lock.unlock()
                task.resume()
            }
        }

        /// Cancelled by the caller: answer now and cancel the transfer.
        func abandon(_ task: URLSessionTask) {
            finish(task, .failure(CancellationError()))
            task.cancel()
        }

        /// Past its deadline: answer now and cancel the transfer.
        func expire(_ task: URLSessionTask) {
            finish(task, .failure(Offline(message: "The service did not answer in time.")))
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
            lock.unlock()
            if !(200..<300).contains(status) {
                finish(dataTask, .failure(Service.refusal(status)))
                return completionHandler(.cancel)
            }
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
                let timedOut = (error as? URLError)?.code == .timedOut
                return finish(task, .failure(Offline(message: timedOut ? "The service did not answer in time." : "The service cannot be reached.")))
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
