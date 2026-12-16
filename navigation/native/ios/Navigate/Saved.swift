import Foundation

/**
 * The one saved journey, for guidance without a connection. It is kept in
 * Application Support, excluded from backups and protected while the device
 * is locked, until it is deleted or replaced. Nothing else about a trip is
 * ever written. It is either a route (the core's journey JSON) or a trip with
 * stops (the core's version 2 record, which has the stay times and the chosen
 * route for each leg); never progress through either.
 */
enum Saved {
    /// A saved journey: the core's journey JSON, or a trip's record, its name and mode, and when it was saved.
    struct Journey {
        /// The route's journey JSON; empty for a trip.
        let journey: String
        /// A trip with stops: the core's record, with the stay times and the chosen route for each leg.
        var record: String? = nil
        let name: String
        let mode: String
        let savedAt: Date
        /// The stops of a trip; 0 for a route.
        var stops = 0
        var isTrip: Bool { record != nil }
    }

    private static func file() throws -> URL {
        let folder = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return folder.appendingPathComponent("saved-journey.json")
    }

    /// Whether a file is there, readable or not, so an unreadable one can be told from none.
    static func exists() -> Bool {
        guard let url = try? file() else { return false }
        return FileManager.default.fileExists(atPath: url.path)
    }

    /// The core is the judge of a usable trip: every part must open on its road.
    private static func checkTrip(_ record: String) -> (name: String, mode: String, stops: Int)? {
        guard let held = (try? JSONSerialization.jsonObject(with: Data(record.utf8))) as? [String: Any],
              held["version"] as? Int == 2, let parts = held["parts"] as? [[String: Any]], parts.count >= 2, parts.count <= maxStops + 1,
              let name = parts.last?["name"] as? String, let mode = parts.last?["mode"] as? String else { return nil }
        for part in parts.indices {
            guard let guide = try? NavCore.guide(record: record, part: UInt32(part), stage: .road) else { return nil }
            guide.close()
        }
        return (name, mode, parts.count - 1)
    }

    /// The saved journey, or nil when there is none or it no longer reads as one.
    static func read() -> Journey? {
        guard let url = try? file(), let data = try? Data(contentsOf: url),
              let held = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let savedAt = held["savedAt"] as? Double else { return nil }
        if let record = held["record"] as? String {
            guard let trip = checkTrip(record) else { return nil }
            return Journey(journey: "", record: record, name: trip.name, mode: trip.mode, savedAt: Date(timeIntervalSince1970: savedAt / 1000), stops: trip.stops)
        }
        guard let journey = held["journey"] as? String,
              // The core is the judge of a usable journey, as it is when one is followed.
              let guide = try? NavCore.guide(journey: journey) else { return nil }
        guide.close()
        guard let info = (try? JSONSerialization.jsonObject(with: Data(journey.utf8))) as? [String: Any],
              let name = info["name"] as? String, let mode = info["mode"] as? String else { return nil }
        return Journey(journey: journey, name: name, mode: mode, savedAt: Date(timeIntervalSince1970: savedAt / 1000))
    }

    /// Save `journey`, replacing any saved one; written whole or not at all.
    static func write(_ journey: String, now: Date = Date()) throws {
        try NavCore.guide(journey: journey).close()
        try store(["savedAt": (now.timeIntervalSince1970 * 1000).rounded(), "journey": journey])
    }

    /// Save a trip's `record`, replacing any saved one; written whole or not at all.
    static func write(record: String, now: Date = Date()) throws {
        guard checkTrip(record) != nil else { throw Failed.unusable }
        try store(["savedAt": (now.timeIntervalSince1970 * 1000).rounded(), "record": record])
    }

    enum Failed: Error, LocalizedError {
        case unusable
        var errorDescription: String? { "This trip cannot be saved." }
    }

    private static func store(_ held: [String: Any]) throws {
        var url = try file()
        try JSONSerialization.data(withJSONObject: held).write(to: url, options: [.atomic, .completeFileProtection])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
    }

    /// Delete the saved journey.
    static func forget() throws {
        let url = try file()
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }
}
