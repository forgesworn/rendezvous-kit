import Foundation

// The service's pure rules, with no UIKit so a plain Swift test can run them:
// the key's shape, the typed address, the consent key, the information file
// and the words for what can go wrong. They match web/service.js, the core's
// pairing parser and the Android host's ServiceRules.

/// A class of failure, each with its own words.
enum ServiceKind {
    case unreachable, timeout, key, redirect, redirectOther, notFound, notService, incompatible, busy, server, refused
    case certificate, https, address, keyShape, link
}

/// A failure of the service or of what was typed, carrying its class and the words to show.
struct ServiceFailure: LocalizedError {
    let kind: ServiceKind
    let message: String
    var errorDescription: String? { message }
}

/// What a service says about itself, kept to what the app reads. Dates are the service's own ISO 8601 text.
struct ServiceInfo: Codable, Equatable {
    var name = ""
    var version = ""
    var graph: String?
    var postcodes: String?
    var fullLists: String?
    var trafficWales: String?
    var trafficScotland: String?
    var credits: [String] = []

    /// Whether the service offers a feature as of this reading: routes always, the rest only when it said so.
    func offers(_ feature: String) -> Bool {
        switch feature {
        case "postcodes": return postcodes != nil
        case "fullLists": return fullLists != nil
        case "trafficWales": return trafficWales != nil
        case "trafficScotland": return trafficScotland != nil
        default: return feature == "routes"
        }
    }
}

/// One row under "What it offers": a name, whether it is offered, and a line of detail. Text carries every state.
struct FeatureRow: Equatable {
    let name: String
    let offered: Bool
    let detail: String
}

enum ServiceRules {
    static let defaultPath = "/rendezvous/"

    /// 32 random bytes as 43 base64url characters, and nothing else.
    static func isKey(_ text: String) -> Bool {
        text.utf8.count == 43 && text.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x41 && $0 <= 0x5A) || ($0 >= 0x61 && $0 <= 0x7A) || $0 == 0x5F || $0 == 0x2D }
    }

    /// A remembered answer is for one service and one kind of disclosure.
    static func consentKey(_ host: String, _ kind: String, _ arg: String? = nil) -> String {
        host + "|" + kind + (arg.map { ":" + $0 } ?? "")
    }

    /// The last four characters of a key, for telling an old key from a new one.
    static func ending(_ key: String) -> String { "Ending " + key.suffix(4) }

    static func text(_ kind: ServiceKind, host: String = "", status: Int = 0, address: String = "", target: String = "") -> String {
        switch kind {
        case .unreachable: return "\(host) cannot be reached. Check your connection, and that the service is running."
        case .timeout: return "\(host) did not answer in time. Try again in a minute."
        case .key: return "\(host) did not accept this key. If the key was changed, open the new pairing link."
        case .redirect: return "\(host) answered with a redirect. This app does not follow redirects, so nothing was sent on."
        case .redirectOther: return "\(host) tried to send this request on to \(target). This app does not follow redirects, so nothing was sent there."
        case .notFound: return "No service answers at \(address). Check the address, including the part after the name, such as /rendezvous/."
        case .notService: return "\(host) answered, but not as a navigation service does. Check the address."
        case .incompatible: return "\(host) runs a version of the service this app cannot use. Whoever runs it can update it."
        case .busy: return "\(host) is busy. Try again in a minute."
        case .server: return "\(host) had a problem (\(status)). Try again later."
        case .refused: return "\(host) refused this request (\(status))."
        case .certificate: return "The certificate of \(host) is not trusted, so nothing was sent. The service needs a certificate from a public authority, such as Let's Encrypt."
        case .https: return "This app connects only over HTTPS. Use an address that starts with https://."
        case .address: return "Enter the address as setup shows it, such as https://nav.example.org/rendezvous/."
        case .keyShape: return "This key is not complete. Paste it again, or open the pairing link."
        case .link: return "This pairing link is not complete. Ask whoever runs the service for a new one."
        }
    }

    static func failure(_ kind: ServiceKind, host: String = "", status: Int = 0, address: String = "", target: String = "") -> ServiceFailure {
        ServiceFailure(kind: kind, message: text(kind, host: host, status: status, address: address, target: target))
    }

    /// The class a response status belongs to. `info` marks the service's own information file.
    static func statusKind(_ status: Int, info: Bool) -> ServiceKind {
        if status == 401 || status == 403 { return .key }
        if status == 404 && info { return .notFound }
        if status == 429 { return .busy }
        if status >= 500 { return .server }
        return .refused
    }

    private static func loopbackHost(_ host: String) -> Bool { host == "127.0.0.1" || host == "localhost" }

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: .regularExpression) != nil
    }

    /// `host[:port]` of a base URL, as consents and statuses name it: the port only when it is not the scheme's own.
    static func hostOf(_ url: URL) -> String {
        guard let host = url.host else { return "" }
        let own = url.scheme == "http" ? 80 : 443
        if let port = url.port, port != own { return "\(host):\(port)" }
        return host
    }

    /**
     * The address a person types, as the service's base URL: https (plain http
     * only for loopback when `loopback` is set), no credentials, query or
     * fragment, a final slash, and the usual path when none is given.
     */
    static func normalise(_ typed: String, loopback: Bool) throws -> URL {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty || text.contains(where: { $0.isWhitespace }) { throw failure(.address) }
        let withScheme = text.contains("://") ? text : "https://" + text
        guard let parts = URLComponents(string: withScheme), let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http" else { throw failure(.address) }
        if parts.user != nil || parts.password != nil || parts.query != nil || parts.fragment != nil || (parts.host ?? "").isEmpty || withScheme.contains("\\") { throw failure(.address) }
        let host = (parts.host ?? "").lowercased()
        if scheme == "http" && !(loopback && loopbackHost(host)) { throw failure(.https) }
        guard matches(host, "^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$") else { throw failure(.address) }
        var path = parts.path
        if path.isEmpty || path == "/" { path = defaultPath }
        if !path.hasSuffix("/") { path += "/" }
        guard matches(path, "^/([A-Za-z0-9._~-]+/)*$"), !path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else { throw failure(.address) }
        let own = scheme == "http" ? 80 : 443
        let shown = parts.port.flatMap { $0 == own ? nil : ":\($0)" } ?? ""
        guard let url = URL(string: "\(scheme)://\(host)\(shown)\(path)") else { throw failure(.address) }
        return url
    }

    /// Plain text only: control and bidirectional characters and angle brackets become spaces, runs of space one, then bounded.
    static func plain(_ text: String, _ max: Int) -> String {
        let cleaned = text.unicodeScalars.map { s -> Character in
            let v = s.value
            let bad = v <= 0x1F || (0x7F...0x9F).contains(v) || v == 0x2028 || v == 0x2029 || (0x202A...0x202E).contains(v) || (0x2066...0x2069).contains(v) || v == 0x3C || v == 0x3E
            return bad ? " " : Character(s)
        }
        let collapsed = String(cleaned).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return String(collapsed.prefix(max))
    }

    /// The service's information file, kept to what the app reads (16 KB at most, checked by the caller's limit).
    static func readInfo(_ bytes: Data, host: String) throws -> ServiceInfo {
        guard let raw = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any], let api = raw["api"] else { throw failure(.notService, host: host) }
        guard let number = api as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.intValue == 1, number.doubleValue == 1 else { throw failure(.incompatible, host: host) }
        guard let offered = raw["features"] as? [String: Any], offered["routes"] as? Bool == true else { throw failure(.notService, host: host) }
        func dated(_ feature: String, _ field: String) -> String? {
            guard let d = (offered[feature] as? [String: Any])?[field] as? String, !d.isEmpty else { return nil }
            return plain(d, 40)
        }
        var info = ServiceInfo()
        info.name = plain(raw["name"] as? String ?? "", 40)
        info.version = plain(((raw["software"] as? [String: Any])?["version"] as? String) ?? "", 40)
        if let d = (raw["graph"] as? [String: Any])?["date"] as? String, !d.isEmpty { info.graph = plain(d, 40) }
        info.postcodes = dated("postcodes", "date")
        info.fullLists = dated("fullLists", "date")
        info.trafficWales = dated("trafficWales", "updated")
        info.trafficScotland = dated("trafficScotland", "updated")
        info.credits = ((raw["credits"] as? [Any]) ?? []).prefix(12).map { plain(($0 as? String) ?? "", 200) }
        return info
    }

    // MARK: Dates

    private static func millis(_ text: String) -> Double? {
        let full = ISO8601DateFormatter()
        full.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = full.date(from: text) { return d.timeIntervalSince1970 * 1000 }
        let whole = ISO8601DateFormatter()
        if let d = whole.date(from: text) { return d.timeIntervalSince1970 * 1000 }
        let day = ISO8601DateFormatter()
        day.formatOptions = [.withFullDate]
        if text.count >= 10, let d = day.date(from: String(text.prefix(10))) { return d.timeIntervalSince1970 * 1000 }
        return nil
    }

    private static func format(_ pattern: String, _ ms: Double, utc: Bool) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = pattern
        if utc { f.timeZone = TimeZone(identifier: "UTC") }
        return f.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    static func day(_ text: String) -> String { millis(text).map { format("d MMM yyyy", $0, utc: true) } ?? text }
    static func stamp(_ text: String) -> String { millis(text).map { format("d MMM, HH:mm", $0, utc: false) } ?? text }

    /// `d MMM yyyy, HH:mm` for the Checked fact.
    static func checkedAt(_ ms: Double) -> String { format("d MMM yyyy, HH:mm", ms, utc: false) }

    /// `HH:mm` for the Test connection status.
    static func clock(_ ms: Double) -> String { format("HH:mm", ms, utc: false) }

    /// The five rows. Welsh reports are stale after an hour, Scottish after 48 hours.
    static func featureRows(_ info: ServiceInfo, now: Double) -> [FeatureRow] {
        let none = "Not offered by this service"
        func traffic(_ name: String, _ updated: String?, _ longest: Double) -> FeatureRow {
            guard let updated else { return FeatureRow(name: name, offered: false, detail: none) }
            let old = millis(updated).map { now - $0 > longest } ?? false
            return FeatureRow(name: name, offered: true, detail: (old ? "Not updated since " : "Last updated ") + stamp(updated))
        }
        return [
            FeatureRow(name: "Routes, with lanes and walks", offered: true, detail: info.graph.map { "Map data from " + day($0) } ?? ""),
            info.postcodes.map { FeatureRow(name: "Postcodes", offered: true, detail: "GeoNames, " + day($0)) } ?? FeatureRow(name: "Postcodes", offered: false, detail: none),
            info.fullLists.map { FeatureRow(name: "Full place lists", offered: true, detail: day($0)) } ?? FeatureRow(name: "Full place lists", offered: false, detail: none),
            traffic("Welsh traffic reports", info.trafficWales, 3_600_000),
            traffic("Scottish road works", info.trafficScotland, 48 * 3_600_000),
        ]
    }
}
