import Foundation

/**
 * The one saved journey, for guidance without a connection. It is kept in
 * Application Support, excluded from backups and protected while the device
 * is locked, until it is deleted or replaced. Nothing else about a trip is
 * ever written.
 */
enum Saved {
    /// A saved journey: the core's journey JSON, its name and mode, and when it was saved.
    struct Journey {
        let journey: String
        let name: String
        let mode: String
        let savedAt: Date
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

    /// The saved journey, or nil when there is none or it no longer reads as one.
    static func read() -> Journey? {
        guard let url = try? file(), let data = try? Data(contentsOf: url),
              let held = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let journey = held["journey"] as? String, let savedAt = held["savedAt"] as? Double,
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
        var url = try file()
        let held: [String: Any] = ["savedAt": (now.timeIntervalSince1970 * 1000).rounded(), "journey": journey]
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
