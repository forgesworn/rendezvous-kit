import Foundation
import Network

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

/**
 * A trip with stops being looked at: each leg's plan kept alive, with the option chosen for it,
 * and the core's trip they are copied into. The core makes every total and note; this only holds them.
 */
final class Itinerary {
    struct Leg {
        let plan: NavCore.Plan
        var summary: [[String: Any]]
        var selected: Int
        let from: Place
        let to: Place
    }

    let core: NavCore.Trip
    var legs: [Leg] = []
    let from: Place
    let stops: [Place]
    let to: Place
    let stays: [Int]
    let mode: String

    init(core: NavCore.Trip, from: Place, stops: [Place], to: Place, stays: [Int], mode: String) {
        self.core = core
        self.from = from
        self.stops = stops
        self.to = to
        self.stays = stays
        self.mode = mode
    }

    /// Each leg's destination: the stops, then the destination.
    var names: [String] { stops.map(\.name) + [to.name] }

    var staysJSON: String { "[" + stays.map(String.init).joined(separator: ",") + "]" }

    /// Add the next leg's plan, its first option chosen.
    func append(_ plan: NavCore.Plan, from: Place, to: Place) throws {
        _ = try core.set(UInt32(legs.count), plan: plan, index: 0)
        legs.append(Leg(plan: plan, summary: ((try? parsed(plan.summary())) as? [[String: Any]]) ?? [], selected: 0, from: from, to: to))
    }

    /// The core's totals and leg times for the options as chosen, with the stays.
    func summary() -> [String: Any] {
        ((try? core.summary(stays: staysJSON)).flatMap { try? parsed($0) }) as? [String: Any] ?? [:]
    }

    /// A leg's chosen option or checked walks changed: the core copies its option again.
    func sync(_ k: Int, summary: [[String: Any]], selected: Int) {
        guard legs.indices.contains(k) else { return }
        legs[k].summary = summary
        legs[k].selected = selected
        _ = try? core.set(UInt32(k), plan: legs[k].plan, index: UInt32(selected))
    }

    /// The trip as the core saves and follows it, built now from the options as chosen.
    func record() throws -> String {
        let names = String(decoding: try JSONSerialization.data(withJSONObject: self.names), as: UTF8.self)
        return try core.record(names: names, stays: staysJSON, index: 0)
    }

    /// Release every plan and the trip they were copied into.
    func close() {
        for leg in legs { leg.plan.close() }
        core.close()
    }
}

/// A saved trip opened without a connection: the core's totals for it, and what each part draws.
struct OpenedTrip {
    let summary: [String: Any]
    let names: [String]
    let paths: [[(Double, Double)]]
    let mode: String
}

/// The report files fetched for the open routes, and how they were last judged.
final class Traffic {
    let held: [ReportSource: Held]
    var judged: Judged?
    /// A trip's reports, one judgement for each leg by its own plan.
    var legs: [Judged] = []
    init(_ held: [ReportSource: Held]) { self.held = held }
}

/**
 * What one visit holds, for the life of the process only. The one thing
 * written to storage is a route the person chose to save (see `Saved`), and
 * a refusal is never remembered as consent.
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
    var places: NavCore.Directory?
    /// The planner's full lists: idle, loading, failed or ready. Fetched only
    /// after consent, held in memory for this visit and never saved.
    var fullLists = "idle"
    var fullListsError = ""
    var plan: NavCore.Plan?
    var summary: [[String: Any]] = []
    var selected = 0
    var session: NavCore.Guide?
    var info: [String: Any] = [:]
    let locator = Locator()
    lazy var voice = Voice()
    var voiceOn = false
    var allowed = Set<String>()
    /// A pairing link that arrived while it could not be asked about (guidance, a dialog, a trip being found). In memory only.
    var pendingLink: String? { didSet { NotificationCenter.default.post(name: Trip.linkChanged, object: self) } }
    static let linkChanged = Notification.Name("navigate.link")
    /// The saved route, read at launch and after each save or delete; nil when there is none.
    var saved: Saved.Journey?
    /// Set when a saved file was there but could not be read, so the card says so once.
    var savedLost = false
    /// The saved route open in saved mode on Routes, with the core's details of it; there is no plan then.
    var opened: Saved.Journey?
    var openedInfo: [String: Any] = [:]
    /// The saved trip with stops open on Routes, in place of `openedInfo`.
    var openedTrip: OpenedTrip?
    /// The trip with stops open on Routes, in memory only; nil for a single route.
    var itinerary: Itinerary?
    /// Where Start resumes after Stop in a trip: the part, and its stage when it was mid-part. Never saved.
    var resume: (part: Int, stage: NavCore.Stage?)?
    /// The trip's record being followed, built when guidance starts.
    var record: String?
    /// How a leg's request is answered. The network, except in the gallery, which gives fixture answers.
    var seam: ((String) async -> (status: Int, data: Data))?
    /// Whether the device reported no connection at launch. It is never found out by sending a request.
    var offline = false
    /// Posted when the saved route, or what the device says of its connection, changes.
    static let savedChanged = Notification.Name("navigate.saved")
    /// Traffic reports for the open routes; nil until checked. Never kept past them.
    var traffic: Traffic?
    static let trafficPrompt = "Optional. Official reports for Wales and road works in Scotland."
    var trafficNote = Trip.trafficPrompt
    var trafficBusy = false
    /// Posted when the traffic shown changes.
    static let trafficChanged = Notification.Name("navigate.traffic")
    private var trafficRound = 0
    private var rejudge: DispatchWorkItem?
    /// The time reports are judged at, in milliseconds. Only the gallery pins it, so a shot never goes stale.
    var pinned: Double?
    func now() -> Double { pinned ?? Date().timeIntervalSince1970 * 1000 }
    private var monitor: NWPathMonitor?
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

    /// The town, landmark and town-centre street lists shipped with the app,
    /// indexed on first use. Called on `work`.
    func directory() throws -> NavCore.Directory {
        if let places { return places }
        let made = try NavCore.directory(towns: bundled("cities.json"), landmarks: bundled("landmarks.json"), streets: bundled("centres.bin"))
        places = made
        return made
    }

    /// The full lists with the bundled towns. Called on `work`, where searches
    /// run, so none meets a released list. The bundled lists go first, so
    /// only one set is held.
    func useFullLists(venues: Data, streets: Data) throws {
        let towns = try bundled("cities.json")
        places = nil
        places = try NavCore.directory(towns: towns, landmarks: venues, streets: streets, complete: true)
    }

    private func bundled(_ name: String) throws -> Data {
        guard let url = Bundle.main.url(forResource: name, withExtension: "gz") else { throw Service.Failed(message: "The place lists are missing.") }
        return try gunzip(Data(contentsOf: url), limit: 32 << 20)
    }

    init() {
        refreshSaved()
        #if DEBUG
        // The gallery sets the connection itself, so an answer from the system must not undo it.
        if UserDefaults.standard.string(forKey: "NavGallery") != nil { return }
        #endif
        // The system's own record of the connection, read once at launch: it answers without a request.
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            DispatchQueue.main.async {
                guard let self, self.monitor != nil else { return }
                self.monitor?.cancel()
                self.monitor = nil
                self.offline = path.status != .satisfied
                self.refreshSaved()
            }
        }
        self.monitor = monitor
        monitor.start(queue: DispatchQueue(label: "navigate.path"))
    }

    /// Read the saved route again. A file that no longer reads is removed, and said so once.
    func refreshSaved() {
        saved = Saved.read()
        savedLost = saved == nil && Saved.exists()
        if savedLost { try? Saved.forget() }
        NotificationCenter.default.post(name: Trip.savedChanged, object: self)
    }

    /// Open the saved journey in saved mode; false when it is gone or no longer reads.
    func openSaved() -> Bool {
        guard let now = Saved.read() else {
            refreshSaved()
            return false
        }
        if let record = now.record {
            guard let summary = (try? parsed(NavCore.savedTripSummary(record: record))) as? [String: Any],
                  let held = (try? JSONSerialization.jsonObject(with: Data(record.utf8))) as? [String: Any],
                  let parts = held["parts"] as? [[String: Any]] else {
                refreshSaved()
                return false
            }
            closePlan()
            opened = now
            openedTrip = OpenedTrip(summary: summary, names: parts.map { $0["name"] as? String ?? "" },
                                    paths: parts.map { ($0["path"] as? [[Double]] ?? []).map { ($0[0], $0[1]) } }, mode: now.mode)
        } else {
            guard let guide = try? NavCore.guide(journey: now.journey) else {
                refreshSaved()
                return false
            }
            defer { guide.close() }
            guard let details = (try? parsed(guide.info())) as? [String: Any] else {
                refreshSaved()
                return false
            }
            closePlan()
            opened = now
            openedInfo = details
        }
        planTo = nil
        planFrom = nil
        planMode = now.mode
        summary = []
        selected = 0
        return true
    }

    // MARK: Traffic reports

    /// Forget the reports and anything still on its way. Called before the plan they were matched to is closed.
    func clearTraffic(note: String = trafficHint()) {
        trafficRound += 1
        rejudge?.cancel()
        rejudge = nil
        traffic = nil
        trafficNote = note
        trafficBusy = false
        NotificationCenter.default.post(name: Trip.trafficChanged, object: self)
    }

    /// Forget what was answered, downloaded or matched for a service that has gone or changed.
    func dropServiceData() {
        allowed.removeAll()
        if fullLists != "idle" {
            fullLists = "idle"
            fullListsError = ""
            // The lists are released where searches run, so none meets a released list.
            work.async { [self] in places = nil }
        }
        if plan != nil || itinerary != nil { clearTraffic() }
    }

    /// Say something under the traffic section, without touching the reports.
    func noteTraffic(_ text: String) {
        trafficNote = text
        NotificationCenter.default.post(name: Trip.trafficChanged, object: self)
    }

    /// Download the two shared files, each on its own so one failing never hides the other, then match them
    /// to the routes on this device. Called only after consent; nothing about the routes is sent.
    func checkTraffic() {
        // A trip's check is one for all its legs; the two files are fetched once and nothing is sent about any leg.
        guard let asked: AnyObject = itinerary ?? plan else { return }
        trafficRound += 1
        let round = trafficRound
        rejudge?.cancel()
        trafficBusy = true
        trafficNote = "Checking…"
        NotificationCenter.default.post(name: Trip.trafficChanged, object: self)
        let sources = trafficSources()
        Task { @MainActor [self] in
            let got = await Task.detached { () async -> [Result<String, Error>] in
                var out: [Result<String, Error>] = []
                for source in sources {
                    do { out.append(.success(String(decoding: try await Service.request(source.file, limit: source.limit, timeout: 15), as: UTF8.self))) }
                    catch { out.append(.failure(error)) }
                }
                return out
            }.value
            // Answers for routes that have gone, or a newer check, are dropped.
            guard round == trafficRound, (itinerary ?? plan) === asked else { return }
            var held: [ReportSource: Held] = [:]
            for (source, result) in zip(sources, got) {
                switch result {
                case let .success(text): held[source] = Held(bytes: text)
                case let .failure(error): held[source] = Held(error: "\(source.label) unavailable: \(error.localizedDescription)")
                }
            }
            traffic = Traffic(held)
            trafficBusy = false
            judgeTraffic()
        }
    }

    /// Match what is held against the routes as they stand now. Reports that have ended drop out here, without another download.
    func judgeTraffic() {
        guard let held = traffic else { return }
        rejudge?.cancel()
        rejudge = nil
        let at = now()
        let judged: Judged
        if let itinerary {
            held.legs = judgeUnits(itinerary.legs.map { ($0.plan, $0.summary.count) }, held.held, now: at, subject: "this trip")
            guard let first = held.legs.first else { return }
            judged = first
        } else {
            guard let plan else { return }
            judged = judge(plan, held.held, count: summary.count, now: at)
            held.judged = judged
        }
        trafficNote = judged.note
        if judged.due.isFinite, pinned == nil {
            let item = DispatchWorkItem { [weak self] in self?.judgeTraffic() }
            rejudge = item
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0, (judged.due - at) / 1000) + 0.05, execute: item)
        }
        NotificationCenter.default.post(name: Trip.trafficChanged, object: self)
    }

    #if DEBUG
    /// Gallery: reports from fixture bytes, judged at `at`.
    func galleryTraffic(wales: String, scotland: String, at: Double) {
        pinned = at
        traffic = Traffic([reportSources[0]: Held(bytes: wales), reportSources[1]: Held(bytes: scotland)])
        judgeTraffic()
    }

    /// Gallery: judge again at a later time, as the device would when reports have expired.
    func galleryLater(at: Double) {
        pinned = at
        judgeTraffic()
    }
    #endif

    func closePlan() {
        clearTraffic()
        opened = nil
        openedInfo = [:]
        openedTrip = nil
        stopGuidance()
        let plan = self.plan
        let itinerary = self.itinerary
        self.plan = nil
        self.itinerary = nil
        resume = nil
        record = nil
        work.async {
            plan?.close()
            itinerary?.close()
        }
    }

    /// The route being followed; the last position the core took while
    /// following, with its time; and whether a new route is being found.
    var journey: String?
    var lastFix: (lat: Double, lon: Double, at: Date)?
    var rerouting = false

    /// The core's request for a new route from the last position to this
    /// stage's end, by the same mode and avoiding the same roads; nil without
    /// a current position to start from. Asked for every time, and never sent unasked.
    func rerouteRequest() -> String? {
        // Only a current position is sent: not one from before a pause.
        guard following, !rerouting, let here = lastFix, abs(here.at.timeIntervalSinceNow) <= 20, let session else { return nil }
        return try? session.reroute(lat: here.lat, lon: here.lon)
    }

    /// Ask for a new route and, if the guidance that asked is still
    /// following, follow it in place with location still running, when the
    /// core finds it still fits the journey. `done` runs on the main queue
    /// with the new details, or the error; it does not run for guidance that has ended.
    func reroute(_ request: String, done: @escaping (Result<[String: Any], Error>) -> Void) {
        guard let asked = session else { return }
        rerouting = true
        Task { @MainActor [self] in
            let outcome = await Task.detached { try await Trip.answer(request, limit: 16 << 20) }.result
            guard session === asked, following else { return }
            rerouting = false
            do {
                let details = try parsed(asked.replace(request: request, response: outcome.get())) as? [String: Any] ?? [:]
                info = details
                done(.success(details))
            } catch { done(.failure(error)) }
        }
    }

    /// The service's answer to the route request `request`.
    static func answer(_ request: String, limit: Int) async throws -> String {
        let body = NavCore.routeRequest(request)
        _ = try parsed(body)
        let bytes = try await Service.request("api/route", body: body, limit: limit, timeout: 30)
        return String(decoding: bytes, as: UTF8.self)
    }

    // MARK: Walks

    /// Whether a walk is being checked.
    var checkingWalk = false

    /// Ask for a walking route across one gap of the chosen route, after
    /// consent; the core adds it only if it meets both points. `done` runs on
    /// the main queue, with nil once it is added, while the plan is still open.
    func checkWalk(_ stage: NavCore.Stage, done: @escaping (Error?) -> Void) {
        guard let plan, !checkingWalk, let request = try? plan.walkRequest(UInt32(selected), stage: stage) else { return }
        let index = selected
        checkingWalk = true
        Task { @MainActor [self] in
            let outcome = await Task.detached { try await Trip.answer(request, limit: 4 << 20) }.result
            checkingWalk = false
            guard self.plan === plan else { return }
            do {
                try tookWalk(plan, index, stage, outcome.get())
                done(nil)
            } catch { done(error) }
        }
    }

    /// Add a walk from the router's `response`, as a check or the gallery does.
    func tookWalk(_ plan: NavCore.Plan, _ index: Int, _ stage: NavCore.Stage, _ response: String) throws {
        summary = try parsed(plan.walk(UInt32(index), stage: stage, response: response)) as? [[String: Any]] ?? summary
    }

    func stopGuidance() {
        following = false
        journey = nil
        lastFix = nil
        rerouting = false
        locator.stop()
        locator.background(false)
        let session = self.session
        self.session = nil
        session?.close()
        if voiceOn { voice.stop() }
    }
}
