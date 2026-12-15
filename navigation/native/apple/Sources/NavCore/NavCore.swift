import CNav
import Foundation

/// Thin binding over the Rust navigation core, as on the web (web/core.js).
/// Every decision about routes, guidance, traffic and search is made there.
/// This type only moves UTF-8 text in and JSON text out, and frees what it
/// holds. A failed call returns `{"error":"..."}`; a failed constructor
/// throws ``NavError/refused(_:)`` with that JSON.
///
/// Plans, guides and directories each lock while in use, so calls from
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

    /// Prepare to follow a saved journey, as JSON from ``Plan/journey(_:name:)``.
    public static func guide(journey: String) throws -> Guide {
        Guide(try made(bytes(journey) { nav_guide_new($0, $1) }), release: { nav_guide_free($0) })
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

    public static func postcodeArea(_ query: String) -> String {
        bytes(query) { take(nav_postcode_area($0, $1)) }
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

        /// The option at `index` as a saved journey to `name`.
        public func journey(_ index: UInt32, name: String) throws -> String {
            try use { h in bytes(name) { take(nav_plan_journey(h, index, $0, $1)) } }
        }
    }

    public final class Guide: Owned, @unchecked Sendable {
        public func info() throws -> String { try use { take(nav_guide_info($0)) } }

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

        func use<R>(_ body: (OpaquePointer) -> R) throws -> R {
            lock.lock()
            defer { lock.unlock() }
            guard let handle else { throw NavError.released }
            return body(handle)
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
