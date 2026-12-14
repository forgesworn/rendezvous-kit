import Foundation

/** The visit's time rules, from build settings so the UI test can use seconds. */
enum Limits {
    private static func seconds(_ key: String, _ fallback: TimeInterval) -> TimeInterval {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String).flatMap(TimeInterval.init) ?? fallback
    }

    /// A start from the device's position is refused after this long.
    static let staleStart = seconds("NavigationStaleStart", 5 * 60)
    /// After this long in the background, the next return starts a new visit.
    static let idleVisit = seconds("NavigationIdleVisit", 30 * 60)
}

/** A chosen start or destination; `at` is when a location fix gave it. */
struct Place {
    let name: String
    let lat: Double
    let lon: Double
    var at: Date? = nil
}

/**
 * What one visit holds, for the life of the process only. Nothing is written
 * to storage, and a refusal is never remembered as consent.
 */
final class Trip {
    /// Core work that may take a moment runs here, in turn; screens update on the main queue.
    let work = DispatchQueue(label: "navigate.work", qos: .userInitiated)
    var to: Place?
    var from: Place?
    /// The destination and travel mode the current routes were requested for.
    var planTo: Place?
    var planFrom: Place?
    var planMode = "drive"
    var mode = "drive"
    var avoid: [String] = []
    var towns: NavCore.Towns?
    var plan: NavCore.Plan?
    var summary: [[String: Any]] = []
    var selected = 0
    var session: NavCore.Guide?
    var info: [String: Any] = [:]
    let locator = Locator()
    lazy var voice = Voice()
    var voiceOn = false
    var allowed = Set<String>()
    private var leftAt: Date?
    /// Guidance is following the position, in the foreground or the background.
    var following = false

    /// The app went to the background: screens stop location.
    func left() {
        leftAt = Date()
        NotificationCenter.default.post(name: Trip.paused, object: self)
    }

    /**
     * The app came back. After a long absence the visit ends first: consent
     * is asked again, a location start is dropped and guidance stops, so
     * nothing resumes location without consent. Then screens may resume.
     */
    func returned() {
        // Time spent guiding in the background is not an absence; guidance
        // whose location was turned off meanwhile is not guiding.
        if following, locator.watching { leftAt = nil }
        if let leftAt, Date().timeIntervalSince(leftAt) > Limits.idleVisit {
            allowed.removeAll()
            if from?.at != nil { from = nil }
            stopGuidance()
            NotificationCenter.default.post(name: Trip.expired, object: self)
        }
        leftAt = nil
        NotificationCenter.default.post(name: Trip.resumed, object: self)
    }

    /// Guidance that ends while the app is away starts the clock on a new visit from then.
    func endedAway() {
        if leftAt != nil { leftAt = Date() }
    }

    static let paused = Notification.Name("navigate.paused")
    static let resumed = Notification.Name("navigate.resumed")
    static let expired = Notification.Name("navigate.expired")

    /// The town directory shipped with the app, indexed on first use. Called on `work`.
    func directory() throws -> NavCore.Towns {
        if let towns { return towns }
        guard let url = Bundle.main.url(forResource: "cities.json", withExtension: "gz") else { throw Service.Failed(message: "The town list is missing.") }
        let data = try gunzip(Data(contentsOf: url), limit: 32 << 20)
        let made = try NavCore.towns(rows: String(decoding: data, as: UTF8.self))
        towns = made
        return made
    }

    func closePlan() {
        stopGuidance()
        let plan = self.plan
        self.plan = nil
        work.async { plan?.close() }
    }

    func stopGuidance() {
        following = false
        locator.stop()
        locator.background(false)
        let session = self.session
        self.session = nil
        session?.close()
        if voiceOn { voice.stop() }
    }
}
