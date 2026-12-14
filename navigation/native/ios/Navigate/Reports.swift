import Foundation

// Official traffic reports, as the web host shows them (web/app.js): two
// shared files, the same for everyone, matched to the routes on the device.
// Reports are advisory and never change a route's time, order or reasons.

/// One report file. `area` names the region its outline covers.
struct ReportSource: Hashable {
    let core: NavCore.TrafficSource
    let area: String
    let file: String
    let limit: Int
    let label: String
    let stale: String
}

let reportSources = [
    ReportSource(core: .wales, area: "Wales", file: "traffic/wales-v1.json", limit: 512 * 1024, label: "Welsh reports", stale: "have expired"),
    ReportSource(core: .scotland, area: "Scotland", file: "traffic/scotland-v1.json", limit: 4 << 20, label: "Scottish road works", stale: "are out of date"),
]

/// What was fetched from one source: its bytes, or why there are none.
final class Held {
    var bytes: String?
    var error: String?
    var seen = false
    init(bytes: String? = nil, error: String? = nil) {
        self.bytes = bytes
        self.error = error
    }
}

/// How much of a route the usable sources cover, and which regions.
struct Cover {
    let full: Bool
    let areas: [String]
}

/// The reports along each route, as they stand at the time they were judged.
struct Judged {
    let routes: [[[String: Any]]]
    let cover: [Cover?]
    let note: String
    /// Judge again then, in milliseconds since 1970.
    let due: Double
}

/// Match what is held against the routes as they stand at `now` (milliseconds).
/// Reports that have ended drop out here, without another download.
func judge(_ plan: NavCore.Plan, _ held: [ReportSource: Held], count: Int, now: Double) -> Judged {
    var routes = Array(repeating: [[String: Any]](), count: count)
    // The outlines never overlap, so the shares of usable sources add up.
    var shares = Array(repeating: 0.0, count: count)
    var areas = Array(repeating: [String](), count: count)
    var notes: [String] = []
    var due = Double.infinity
    var usable = false
    for source in reportSources {
        guard let got = held[source] else { continue }
        if let error = got.error {
            notes.append(error)
            continue
        }
        guard let result = (try? plan.traffic(got.bytes ?? "", now: now, source: source.core)).flatMap({ try? parsed($0) }) as? [String: Any],
              let found = result["routes"] as? [[[String: Any]]], let coverage = result["coverage"] as? [Double] else {
            let error = got.seen ? "\(source.label) \(source.stale). Check again for current ones." : "No current \(source.label) are available."
            got.error = error
            notes.append(error)
            continue
        }
        for i in 0..<count {
            let list = i < found.count ? found[i] : []
            routes[i] += list
            // An area is named when it covers part of the route or reported on it.
            let share = i < coverage.count ? coverage[i] : 0
            if share < 0.01, list.isEmpty { continue }
            shares[i] += share
            areas[i].append(source.area)
        }
        notes.append("\(result["credit"] as? String ?? "") Published \(ago(result["asOf"] as? Double ?? now, now)).")
        due = min(due, result["expires"] as? Double ?? .infinity, result["nextChange"] as? Double ?? .infinity)
        usable = true
        got.seen = true
    }
    routes = routes.map { $0.sorted { ($0["metres"] as? Double ?? 0) < ($1["metres"] as? Double ?? 0) } }
    // A route that no usable source covers gets no tag at all, and one partly
    // covered is told which part was checked.
    let cover: [Cover?] = (0..<count).map { areas[$0].isEmpty ? nil : Cover(full: shares[$0] >= 0.99, areas: areas[$0]) }
    if usable, cover.allSatisfy({ $0 == nil }) { notes.append("No current official reports cover these routes.") }
    let note = notes.joined(separator: " ") + " Open Government Licence v3.0. Reports are advisory and never change a route time."
    return Judged(routes: routes, cover: cover, note: note, due: due)
}

func planned(_ r: [String: Any], _ now: Double) -> Bool {
    r["status"] as? String == "planned" || (r["start"] as? Double ?? -.infinity) > now
}

/// The route's tag: only what the sources that cover it can support.
func reportTag(_ reports: [[String: Any]], _ cover: Cover?, now: Double) -> String? {
    guard let cover else { return nil }
    let ahead = reports.filter { planned($0, now) }.count
    let place = cover.full ? "" : " in " + cover.areas.joined(separator: " and ") + " (rest of route not covered)"
    if reports.isEmpty { return "No reports nearby" + place }
    return "\(reports.count) " + (reports.count == 1 ? "report" : "reports") + " nearby" + place + (ahead > 0 ? ", \(ahead) planned" : "")
}

func reportLabel(_ r: [String: Any], now: Double) -> String {
    let closure = r["kind"] as? String == "closure"
    if r["source"] as? String == "scotland" {
        return planned(r, now) ? (closure ? "Planned closure" : "Planned road works") : (closure ? "Road closed" : "Road works")
    }
    return r["kind"] as? String == "works" ? "Roadworks" : "Incident"
}

/// The report's line: what, and when.
func reportText(_ r: [String: Any], now: Double) -> String {
    let detail = (r["detail"] as? String).flatMap { $0.isEmpty ? nil : ", " + $0 } ?? ""
    return (r["title"] as? String ?? "") + detail + reportTimes(r, now)
}

private func reportTimes(_ r: [String: Any], _ now: Double) -> String {
    if let times = r["times"] as? String, !times.isEmpty { return " (\(times))" }
    guard let start = r["start"] as? Double else { return "" }
    let end = moment(r["end"] as? Double ?? start)
    if start > now { return " (planned from \(moment(start)) until \(end))" }
    if r["status"] as? String == "planned" { return " (planned from \(moment(start)), not confirmed as started; until \(end))" }
    return " (until \(end))"
}

private func ago(_ ms: Double, _ now: Double) -> String {
    let min = max(0, Int(((now - ms) / 60_000).rounded()))
    return min < 1 ? "just now" : min < 90 ? "\(min) min ago" : "\(Int((Double(min) / 60).rounded())) hours ago"
}

private let momentFormat: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_GB")
    f.dateFormat = "EEE d MMM, HH:mm"
    return f
}()

private func moment(_ ms: Double) -> String { momentFormat.string(from: Date(timeIntervalSince1970: ms / 1000)) }
