import CNav
import Foundation

/// Thin binding over the Rust navigation core, as on the web (web/core.js).
/// Every decision about routes, guidance, traffic and search is made there.
/// This type only moves UTF-8 text in and JSON text out, and frees what it
/// holds. A failed call returns `{"error":"..."}`; a failed constructor
/// throws ``NavError/refused(_:)`` with that JSON.
///
/// Plans, trips, guides and directories each lock while in use, so calls from
/// different threads are taken one at a time. Close each when finished, or
/// let it go out of scope.
public enum NavCore {
    /// Router body for `{from, to, mode, avoid?, alternates?}`.
    public static func routeRequest(_ input: String) -> String {
        bytes(input) { take(nav_route_request($0, $1)) }
    }

    /// Decode a router response for the request that produced it.
    public static func plan(request: String, response: String) throws -> Plan {
        Plan(try made(bytes(request) { r, rl in bytes(response) { nav_plan_new(r, rl, $0, $1) } }), release: { nav_plan_free($0) })
    }

    /// A journey's parts in travel order, as the core numbers them; `key` names them in JSON.
    public enum Stage: UInt32, CaseIterable, Sendable {
        case firstWalk = 0, road = 1, walk = 2
        public var key: String { ["firstWalk", "road", "walk"][Int(rawValue)] }
        public init?(key: String) {
            guard let stage = Stage.allCases.first(where: { $0.key == key }) else { return nil }
            self = stage
        }
    }

    /// Prepare to follow one stage of a saved journey, as JSON from ``Plan/journey(_:name:)``; its road by default.
    public static func guide(journey: String, stage: Stage = .road) throws -> Guide {
        try guide(journey: journey, code: stage.rawValue)
    }

    static func guide(journey: String, code: UInt32) throws -> Guide {
        Guide(try made(bytes(journey) { nav_guide_open($0, $1, code) }), release: { nav_guide_free($0) })
    }

    /// Check a whole saved trip with stops, as JSON from ``Trip/record(names:stays:index:)``, then follow one stage of part `part`.
    public static func guide(record: String, part: UInt32, stage: Stage) throws -> Guide {
        try guide(record: record, part: part, code: stage.rawValue)
    }

    static func guide(record: String, part: UInt32, code: UInt32) throws -> Guide {
        Guide(try made(bytes(record) { nav_guide_open_part($0, $1, part, code) }), release: { nav_guide_free($0) })
    }

    /// A trip with stops, built from separately planned legs with ``Trip/set(_:plan:index:)``.
    public static func trip() throws -> Trip {
        Trip(try made(nav_trip_new()), release: { nav_trip_free($0) })
    }

    /// The totals and leg times of a saved trip with stops, as JSON from ``Trip/record(names:stays:index:)``,
    /// in ``Trip/summary(stays:)``'s shape.
    public static func savedTripSummary(record: String) -> String {
        bytes(record) { take(nav_trip_saved_summary($0, $1)) }
    }

    /// Index the fixed town directory.
    public static func towns(rows: String) throws -> Towns {
        Towns(try made(bytes(rows) { nav_towns_new($0, $1) }), release: { nav_towns_free($0) })
    }

    /// Index the town list with a landmark list and an RVS1 street index, all
    /// uncompressed bytes; either list may be empty. `complete` marks the
    /// planner's full venue and street lists rather than the bundled subsets.
    public static func directory(towns: Data, landmarks: Data, streets: Data, complete: Bool = false) throws -> Directory {
        let handle = raw(towns) { t, tl in raw(landmarks) { l, ll in raw(streets) { nav_directory_new(t, tl, l, ll, $0, $1, complete) } } }
        return Directory(try made(handle), release: { nav_directory_free($0) })
    }

    public static func mapCorridor(_ route: String) -> String {
        bytes(route) { take(nav_map_corridor($0, $1)) }
    }

    public static func mapFollow(_ step: String) -> String {
        bytes(step) { take(nav_map_follow($0, $1)) }
    }

    public static func postcodeArea(_ query: String) -> String {
        bytes(query) { take(nav_postcode_area($0, $1)) }
    }

    /// Read a pairing link, hand-off link or bare key into `{"service","key"}`.
    public static func pairing(_ text: String, loopback: Bool = false) -> String {
        bytes(text) { take(nav_pairing($0, $1, loopback)) }
    }

    public static func postcodeMatch(pack: String, query: String) -> String {
        bytes(pack) { p, pl in bytes(query) { take(nav_postcode_match(p, pl, $0, $1)) } }
    }

    public enum TrafficSource: UInt32 { case wales = 0, scotland = 1 }

    public final class Plan: Owned, @unchecked Sendable {
        public func summary() throws -> String { try use { take(nav_plan_summary($0)) } }

        /// Match a snapshot as it stands at `now`, in milliseconds since the epoch.
        public func traffic(_ snapshot: String, now: Double, source: TrafficSource = .wales) throws -> String {
            try traffic(snapshot, now: now, code: source.rawValue)
        }

        func traffic(_ snapshot: String, now: Double, code: UInt32) throws -> String {
            try use { h in bytes(snapshot) { take(nav_plan_traffic(h, $0, $1, now, code)) } }
        }

        /// The walking request for option `index`'s first or final walk, for ``NavCore/routeRequest(_:)``.
        public func walkRequest(_ index: UInt32, stage: Stage) throws -> String {
            try walkRequest(index, code: stage.rawValue)
        }

        func walkRequest(_ index: UInt32, code: UInt32) throws -> String {
            try use { take(nav_plan_walk_request($0, index, code)) }
        }

        /// Check the router's answer to that request; returns the updated summary.
        public func walk(_ index: UInt32, stage: Stage, response: String) throws -> String {
            try walk(index, code: stage.rawValue, response: response)
        }

        func walk(_ index: UInt32, code: UInt32, response: String) throws -> String {
            try use { h in bytes(response) { take(nav_plan_walk(h, index, code, $0, $1)) } }
        }

        /// The option at `index` as a saved journey to `name`.
        public func journey(_ index: UInt32, name: String) throws -> String {
            try use { h in bytes(name) { take(nav_plan_journey(h, index, $0, $1)) } }
        }
    }

    public final class Trip: Owned, @unchecked Sendable {
        /// Copy option `index` of `plan`, with its checked walks, into leg `leg`: the next leg appends, an
        /// earlier one is replaced. Returns the summary with no stays.
        public func set(_ leg: UInt32, plan: Plan, index: UInt32) throws -> String {
            try use { t in try plan.use { take(nav_trip_set(t, leg, $0, index)) } }
        }

        /// Totals and each leg's times from minute 0, given the stays between legs as a JSON array of minutes.
        public func summary(stays: String) throws -> String {
            try use { h in bytes(stays) { take(nav_trip_summary(h, $0, $1)) } }
        }

        /// The planner's saved trip (version 2), given each leg's destination name as a JSON array.
        public func record(names: String, stays: String, index: UInt32) throws -> String {
            try use { h in bytes(names) { n, nl in bytes(stays) { take(nav_trip_record(h, n, nl, $0, $1, index)) } } }
        }
    }

    public final class Guide: Owned, @unchecked Sendable {
        public func info() throws -> String { try use { take(nav_guide_info($0)) } }

        /// The request for a new route for this stage from a position, for ``NavCore/routeRequest(_:)``.
        public func reroute(lat: Double, lon: Double) throws -> String {
            try use { take(nav_guide_reroute($0, lat, lon)) }
        }

        /// Follow the router's answer in place when it still fits the journey; returns the new ``info()``.
        public func replace(request: String, response: String) throws -> String {
            try use { h in bytes(request) { r, rl in bytes(response) { take(nav_guide_replace(h, r, rl, $0, $1)) } } }
        }

        /// One position: degrees, metres of accuracy, milliseconds since the epoch.
        public func fix(lat: Double, lon: Double, accuracy: Double, time: Double) throws -> String {
            try use { take(nav_guide_fix($0, lat, lon, accuracy, time)) }
        }

        public func reset() throws { try use { nav_guide_reset($0) } }
    }

    public final class Towns: Owned, @unchecked Sendable {
        public func search(_ query: String) throws -> String {
            try use { h in bytes(query) { take(nav_towns_search(h, $0, $1)) } }
        }
    }

    public final class Directory: Owned, @unchecked Sendable {
        /// Search on the device, given `{"text":"...","near":{"lat":..,"lon":..}}`; `near` is optional.
        public func search(_ query: String) throws -> String {
            try use { h in bytes(query) { take(nav_directory_search(h, $0, $1)) } }
        }
    }

    /// A core handle, released once. Every use holds the lock, so a handle
    /// may move between threads and actors; calls on it are taken in turn.
    public class Owned: @unchecked Sendable {
        private var handle: OpaquePointer?
        private let release: (OpaquePointer) -> Void
        private let lock = NSLock()

        init(_ handle: OpaquePointer, release: @escaping (OpaquePointer) -> Void) {
            self.handle = handle
            self.release = release
        }

        deinit { close() }

        func use<R>(_ body: (OpaquePointer) throws -> R) throws -> R {
            lock.lock()
            defer { lock.unlock() }
            guard let handle else { throw NavError.released }
            return try body(handle)
        }

        public func close() {
            lock.lock()
            defer { lock.unlock() }
            if let handle { release(handle) }
            handle = nil
        }
    }
}

public enum NavError: Error, Equatable {
    /// A constructor refused its input; the core's `{"error":"..."}`.
    case refused(String)
    /// The handle was already closed.
    case released
}

private func bytes<R>(_ text: String, _ body: (UnsafePointer<UInt8>?, Int) throws -> R) rethrows -> R {
    var text = text
    return try text.withUTF8 { try body($0.baseAddress, $0.count) }
}

private func raw<R>(_ data: Data, _ body: (UnsafePointer<UInt8>?, Int) throws -> R) rethrows -> R {
    try data.withUnsafeBytes { try body($0.bindMemory(to: UInt8.self).baseAddress, $0.count) }
}

private func take(_ buf: UnsafeMutablePointer<NavBuffer>?) -> String {
    guard let buf else { fatalError("The navigation core returned no buffer") }
    defer { nav_buffer_free(buf) }
    return String(decoding: UnsafeBufferPointer(start: buf.pointee.ptr, count: buf.pointee.len), as: UTF8.self)
}

/// A handle, or the reason the core gave, read on the same thread straight away.
private func made(_ handle: OpaquePointer?) throws -> OpaquePointer {
    if let handle { return handle }
    throw NavError.refused(take(nav_error()))
}
