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

    /// The route being followed; the last position the core took while
    /// following, with its time; and whether this guidance has sent a
    /// position for a new route.
    var journey: String?
    var lastFix: (lat: Double, lon: Double, at: Date)?
    var rerouted = false
    var rerouting = false

    /// The request for a new route from the last position to this route's end,
    /// by the same mode and avoiding the same roads; nil without a position to
    /// start from. Asked for every time, and never sent unasked.
    func rerouteRequest() -> String? {
        // Only a current position is sent: not one from before a pause.
        guard following, !rerouting, let here = lastFix, abs(here.at.timeIntervalSinceNow) <= 20, let journey,
              let made = try? parsed(journey) as? [String: Any],
              let path = made["path"] as? [[Double]], let end = path.last, end.count >= 2,
              let mode = made["mode"] as? String, ["drive", "bike", "foot"].contains(mode) else { return nil }
        var request = "{\"from\":{\"lat\":\(number(here.lat)),\"lon\":\(number(here.lon))},\"to\":{\"lat\":\(number(end[0])),\"lon\":\(number(end[1]))},\"mode\":\"\(mode)\""
        let avoid = (made["avoid"] as? [String] ?? []).filter { ["tolls", "motorways", "ferries"].contains($0) }
        if !avoid.isEmpty { request += ",\"avoid\":[" + avoid.map { "\"\($0)\"" }.joined(separator: ",") + "]" }
        return request + "}"
    }

    /// Ask for a new route and, if the guidance that asked is still
    /// following, follow it in place of the current one with location still
    /// running. `done` runs on the main queue with the new route's details,
    /// or the error; it does not run for guidance that has ended.
    func reroute(_ request: String, done: @escaping (Result<[String: Any], Error>) -> Void) {
        guard let asked = session, let journey, let name = (try? parsed(journey) as? [String: Any])?["name"] as? String else { return }
        rerouting = true
        // The position is sent from here on, whatever the answer.
        rerouted = true
        Task { @MainActor [self] in
            let outcome = await Task.detached { try await Trip.newRoute(request, name: name) }.result
            guard session === asked, following else { return }
            rerouting = false
            do {
                let next = try outcome.get()
                let made = try NavCore.guide(journey: next)
                let details = try parsed(made.info()) as? [String: Any] ?? [:]
                session = made
                info = details
                self.journey = next
                asked.close()
                done(.success(details))
            } catch { done(.failure(error)) }
        }
    }

    /// Ask the service for `request` and return its fastest route as a journey named `name`.
    static func newRoute(_ request: String, name: String) async throws -> String {
        let body = NavCore.routeRequest(request)
        _ = try parsed(body)
        let bytes = try await Service.request("api/route", body: body, limit: 16 << 20, timeout: 30)
        let plan = try NavCore.plan(request: request, response: String(decoding: bytes, as: UTF8.self))
        defer { plan.close() }
        return try plan.journey(0, name: name)
    }

    func stopGuidance() {
        following = false
        journey = nil
        lastFix = nil
        rerouted = false
        rerouting = false
        locator.stop()
        locator.background(false)
        let session = self.session
        self.session = nil
        session?.close()
        if voiceOn { voice.stop() }
    }
}
