import Foundation

// Pure helpers for guidance drawing and wording, with Foundation only, so a
// plain Swift test can run them (scripts/ios-unit.mjs).

// MARK: - Formatting

func distance(_ m: Double) -> String {
    if m < 1000 { return "\(max(10, Int((m / 10).rounded()) * 10)) m" }
    return String(format: m < 10_000 ? "%.1f km" : "%.0f km", m / 1000)
}

/// Where a route starts or ends away from the pins: straight-line distances, not the walk.
/// The named places nearest the map picker's pin, in words: "Near Butetown and Atlantic Wharf".
func nearWords(_ names: [String]) -> String {
    names.isEmpty ? "" : "Near " + names.prefix(2).joined(separator: " and ")
}

func missedWay(_ start: Double, _ end: Double, from: String = "your start", to: String = "the destination") -> String? {
    switch (start > 0, end > 0) {
    case (true, true): return "Starts about \(distance(start)) from \(from) and ends about \(distance(end)) from \(to)"
    case (true, false): return "Starts about \(distance(start)) from \(from)"
    case (false, true): return "Ends about \(distance(end)) from \(to)"
    default: return nil
    }
}

func duration(_ minutes: Double) -> String {
    let total = max(1, Int(minutes.rounded()))
    return total >= 60 ? "\(total / 60) h \(total % 60) min" : "\(total) min"
}

func clock(_ date: Date) -> String {
    let format = DateFormatter()
    format.locale = Locale(identifier: "en_GB")
    format.dateFormat = "HH:mm"
    return format.string(from: date)
}

// MARK: - Trips with stops

extension Array {
    /// The element at `i`, or nil past either end.
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}
//
// The rules that need no screen, as web/stops.js has them: wording, ordering
// and checks. Every time, distance and note on a trip comes from the core;
// these only word them. Stops are numbered from 1 in travel order.

/// A chosen start, stop or destination; `at` is when a location fix gave it.
struct Place {
    let name: String
    let lat: Double
    let lon: Double
    var at: Date? = nil
}

/// A stop on the way: the place once chosen, and the planned stay in minutes.
struct Stop {
    var place: Place?
    var stay: Int
}

let maxStops = 4
/// The planned stays on offer, in minutes.
let stayOptions = [0, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120]

/// A stay as the planner words it: 0 "No stay", under 60 "n min", whole hours "h h".
func stayLabel(_ minutes: Int) -> String {
    if minutes <= 0 { return "No stay" }
    if minutes < 60 { return "\(minutes) min" }
    let (h, m) = (minutes / 60, minutes % 60)
    return m > 0 ? "\(h) h \(m) min" : "\(h) h"
}

/// Reversing needs both ends chosen, and never turns a position into a destination.
func canReverse(from: Place?, to: Place?) -> Bool {
    guard let from, to != nil else { return false }
    return from.at == nil
}

/// Start and destination swap, the stops run the other way and each keeps its own stay.
func reverseTrip(from: Place?, to: Place?, stops: [Stop]) -> (from: Place?, to: Place?, stops: [Stop]) {
    (to, from, Array(stops.reversed()))
}

/// Swap stop `i` with its neighbour (`by` is -1 for earlier, 1 for later); the stay travels with it.
func moveStop(_ stops: [Stop], _ i: Int, by: Int) -> [Stop] {
    let j = i + by
    guard stops.indices.contains(i), stops.indices.contains(j) else { return stops }
    var out = stops
    out.swapAt(i, j)
    return out
}

/// The same place to within about a metre.
func samePlace(_ a: Place?, _ b: Place?) -> Bool {
    guard let a, let b else { return false }
    return abs(a.lat - b.lat) < 1e-5 && abs(a.lon - b.lon) < 1e-5
}

/// The first problem with a trip's stops, or nil: the stop's index (from 0) and what to say under its field.
func stopProblem(from: Place?, _ stops: [Stop]) -> (index: Int, text: String)? {
    var before = from
    for (i, stop) in stops.enumerated() {
        guard let place = stop.place else { return (i, "Choose stop \(i + 1) from the list, or remove it.") }
        if samePlace(place, before) { return (i, "This is the same place as the one before it. Choose another, or remove it.") }
        before = place
    }
    return nil
}

/// "2 of 3 requests were sent", with no full stop.
func sentCount(_ sent: Int, _ legs: Int) -> String {
    "\(sent) of \(legs) " + (sent == 1 ? "requests was sent" : "requests were sent")
}

private func sentence(_ text: String) -> String {
    guard let last = text.last else { return text }
    return ".!?".contains(last) ? text : text + "."
}

enum TripFailure { case cancelled, noRoute, service, unusable, lost, offline }

/// What the status says once a leg has failed or the traveller has cancelled; it always ends with the count.
func tripStatus(_ kind: TripFailure, leg: Int, legs: Int, sent: Int, host: String, reason: String = "") -> String {
    let count = sentCount(sent, legs) + "."
    switch kind {
    case .cancelled: return "Cancelled. \(sentCount(sent, legs)); the rest were not."
    case .noRoute: return "No route for leg \(leg) of \(legs): \(sentence(reason)) \(count)"
    case .service: return "Leg \(leg) of \(legs): \(sentence(reason)) \(count)"
    case .unusable: return "No usable route for leg \(leg) of \(legs). One of its points is too far from a road. \(count)"
    case .lost: return "Leg \(leg) of \(legs) could not reach \(host). \(count)"
    case .offline: return "You are offline. Finding a route needs a connection. \(count)"
    }
}

/// The trip's time line prefix for the stage a session is on, by the core's own fields.
func timeLinePrefix(_ info: [String: Any]) -> String {
    if info["stage"] as? String == "firstWalk" { return "First walk ends about " }
    if info["stop"] != nil { return "Arrive at stop \((info["part"] as? Int ?? 0) + 1) about " }
    return info["next"] != nil ? "Road route ends about " : "Arrive about "
}

/// "Start" or "Start leg k of n" for where guidance would resume.
func startLabel(resume part: Int?, legs: Int) -> String {
    part.map { "Start leg \($0 + 1) of \(legs)" } ?? "Start"
}

/// What the status says after Stop, from the session as it stood.
func stoppedStatus(_ info: [String: Any], atStop: Bool) -> String {
    let part = info["part"] as? Int ?? 0
    if atStop { return "Guidance stopped at stop \(part + 1) of \((info["parts"] as? Int ?? 1) - 1). Location is off." }
    return "Guidance stopped on leg \(part + 1) of \(info["parts"] as? Int ?? 1). Location is off."
}

/// What a leg row says: the core's figures worded for the screen.
struct LegWords {
    let name: String
    let time: String
    let detail: String
    let lines: [String]
    let chips: [String]
    let choice: String
    let label: String
    /// Whether the last chip is the traffic chip.
    var traffic = false
}

/// The trip screen's words, from the core's summary: totals, then one entry per leg.
struct TripWords {
    let time: String
    let distance: String
    let stays: String?
    let ferry: String?
    let spoken: String
    let legs: [LegWords]
}

/// `summary` is the core's trip summary; `choices[k]` is how many options leg k has, `selected[k]` which is
/// chosen, `names[k]` the leg's destination. `traffic[k]` is a chip to add last, when a report has been matched.
func describeTrip(_ summary: [String: Any], names: [String], choices: [Int], selected: [Int], traffic: [String?] = []) -> TripWords {
    let rows = summary["legs"] as? [[String: Any]] ?? []
    let n = rows.count
    let time = duration(summary["durationMinutes"] as? Double ?? 0)
    let total = distance((summary["distanceKm"] as? Double ?? 0) * 1000)
    let waiting = Int((summary["waiting"] as? Double ?? 0).rounded())
    let stays = waiting > 0 ? "Includes \(stayLabel(waiting)) of stays" : nil
    let ferry = summary["ferry"] as? Bool == true ? "Includes a ferry. Check its times before you go." : nil
    var legs: [LegWords] = []
    for (k, leg) in rows.enumerated() {
        let last = k == n - 1
        let where_ = last ? "the destination" : "stop \(k + 1)"
        let legTime = duration(leg["minutes"] as? Double ?? 0)
        let km = distance((leg["km"] as? Double ?? 0) * 1000)
        let stay = Int((leg["stay"] as? Double ?? 0).rounded())
        let detail = km + (stay > 0 ? " · Stay \(stayLabel(stay))" : "")
        let count = k < choices.count ? choices[k] : 1
        let choice = count > 1 ? "Route \((k < selected.count ? selected[k] : 0) + 1) of \(count) · Change" : "Directions"
        let lines = [leg["walks"] as? String, leg["access"] as? String].compactMap { $0 }
        var chips = leg["warnings"] as? [String] ?? []
        let tagged = k < traffic.count ? traffic[k] : nil
        if let tag = tagged { chips.append(tag) }
        let name = k < names.count ? names[k] : ""
        var label = "Leg \(k + 1) of \(n), to \(where_), \(name). \(legTime), \(km)."
        if stay > 0 { label += " Stay \(stayLabel(stay))." }
        for line in lines { label += " " + sentence(line) }
        if !chips.isEmpty { label += " " + chips.joined(separator: ", ") + "." }
        label += " " + choice.replacingOccurrences(of: " · ", with: ". ") + "."
        legs.append(LegWords(name: name, time: legTime, detail: detail, lines: lines, chips: chips, choice: choice, label: label, traffic: tagged != nil))
    }
    let spoken = ["Trip", time, total, stays.map { $0.lowercased() }].compactMap { $0 }.joined(separator: ", ")
    return TripWords(time: time, distance: total, stays: stays, ferry: ferry, spoken: spoken, legs: legs)
}

// MARK: - Turn glyphs

/// A turn glyph: which shape, whether it mirrors about x = 16, and a roundabout exit count.
// MARK: Lanes

/// One lane of a junction, as the core gives it: its marked arrows, whether the route prefers it, and the arrow to follow.
struct Lane: Equatable {
    let directions: [String]
    let active: Bool
    let selected: String?
}

/// The core's cue for the junction ahead; `at` is the time of the fix it came with, in ms.
struct LaneCue {
    let order: Int
    let lanes: [Lane]
    let until: Double
    let choice: String
    let described: String
    let at: Double
    /// The lanes are at the turn itself, whose own distance says when.
    var atTurn = false
}

/// Lane arrows on the planner's 32 x 36 grid (docs/lanes.js), the same strings as web/glyphs.js.
/// A left arrow is the right one mirrored; Valhalla gives no side for a U-turn, so it is a plain U.
let laneArrows: [String: String] = [
    "straight": "M16 32L16 5M10 11L16 5L22 11",
    "right": "M16 32L16 19Q16 13 22 13L29 13M24 8L29 13L24 18",
    "slight right": "M16 32L16 20L28 6M20 6L28 6L28 14",
    "sharp right": "M16 32L16 12Q16 6 21 11L29 20M29 13L29 20L22 20",
    "uturn": "M12 5L12 11C12 16.33 20 16.33 20 11L20 5M16 21L16 32",
    // A lane with no marked arrow.
    "none": "M12 18L20 18",
]

struct LaneMark: Equatable {
    let shape: String
    let mirror: Bool
    let thin: Bool
}

/// One lane's strokes: the way to follow drawn last at full weight, the lane's other arrows thin.
func laneMarks(_ lane: Lane) -> [LaneMark] {
    let arrows = lane.selected.map { s in lane.directions.filter { $0 != s } + [s] } ?? lane.directions
    if arrows.isEmpty { return [LaneMark(shape: "none", mirror: false, thin: false)] }
    return arrows.map { LaneMark(shape: $0.replacingOccurrences(of: "left", with: "right"), mirror: $0.hasSuffix("left"), thin: lane.selected != nil && $0 != lane.selected) }
}

/// Preferred for the route, also possible, or outside the route.
func laneKind(_ lane: Lane) -> String {
    lane.active ? "preferred" : lane.selected != nil ? "possible" : "other"
}

struct Glyph: Equatable {
    let shape: String
    let mirror: Bool
    let count: Int?
}

/// Shapes on a 32 x 32 grid; M, L, Q and C only, so UIKit and Canvas draw them alike.
let glyphPaths: [String: String] = [
    "straight": "M16 28L16 5M8 13L16 5L24 13",
    "right": "M9 28L9 16Q9 10 15 10L27 10M21 4L27 10L21 16",
    "sharp": "M7 28L7 11Q7 2 14 7L26 17M25 9L26 17L17 18",
    "slight": "M9 28L9 17L22 5M13 5L22 5L22 14",
    "reverse": "M7 28L7 13C7 8.03 11.03 4 16 4C20.97 4 25 8.03 25 13L25 20M19 14L25 20L31 14",
    "fork": "M8 28L8 22Q8 16 14 12L25 5M15 3L25 5L23 15",
    "merge": "M8 28Q8 20 13 17Q18 14 18 8L18 4M11 11L18 4L25 11",
    "flag": "M7 29L7 5L25 5L21 11L25 17L7 17",
    "circle": "M16 29L16 26C10.49 25.97 6.04 21.49 6.05 15.98C6.06 10.46 10.54 6 16.05 6C21.56 6 26.04 10.46 26.05 15.98C26.06 21.49 21.61 25.97 16.1 26M16 6L16 3M6 16L3 16M26 16L29 16",
    "boat": "M3 26Q6 30 10 26Q13 30 16 26Q20 30 23 26Q26 30 29 26M7 21L4 14L16 10L28 14L25 21M10 11L10 5L22 5L22 11",
    // Not an arrow: `away` gives a compass word and no heading.
    "offroute": "M6 26L13 19M19 13L26 6M10 10L22 22",
]

private let glyphTable: [Int: (String, Bool)] = {
    var table: [Int: (String, Bool)] = [:]
    func add(_ shape: String, _ mirror: Bool, _ types: [Int]) { for type in types { table[type] = (shape, mirror) } }
    add("straight", false, [1, 7, 8, 17, 22])
    add("slight", false, [2, 9])
    add("slight", true, [3, 16])
    add("flag", false, [4, 5, 6])
    add("right", false, [10])
    add("right", true, [15])
    add("sharp", false, [11])
    add("sharp", true, [14])
    add("reverse", false, [12])
    add("reverse", true, [13])
    add("fork", false, [18, 20, 23])
    add("fork", true, [19, 21, 24])
    add("circle", false, [26, 27])
    add("boat", false, [28, 29])
    add("merge", false, [37])
    add("merge", true, [38])
    return table
}()

/// The glyph for a manoeuvre type, or nil where none is drawn (0, 25, 30 to 36, absent).
func glyphFor(_ type: Int?, roundaboutExit: Int? = nil) -> Glyph? {
    guard let type, let (shape, mirror) = glyphTable[type] else { return nil }
    return Glyph(shape: shape, mirror: mirror, count: type == 26 && (roundaboutExit ?? 0) > 0 ? roundaboutExit : nil)
}

/// Each step's own length: the next step's start less this one's; nil on the last.
func legs(_ starts: [Double]) -> [Double?] {
    starts.enumerated().map { i, m in i + 1 < starts.count ? starts[i + 1] - m : nil }
}

// MARK: - Policy

/// What VoiceOver is told: one announcement per prompt, nothing while the voice speaks.
struct Announcer {
    let speak: (String) -> Void
    func prompt(_ text: String, voiceOn: Bool) { if !voiceOn { speak(text) } }
}

/// Haptic moments. Only these fire, and only in the foreground.
enum Buzz { case now, deviation, arrived, select }

func buzzFor(prompt: String?, deviation: Bool, arrived: Bool) -> Buzz? {
    if arrived { return .arrived }
    if deviation { return .deviation }
    if prompt == "now" { return .now }
    return nil
}
