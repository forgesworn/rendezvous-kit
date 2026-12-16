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

func missedWay(_ start: Double, _ end: Double) -> String? {
    switch (start > 0, end > 0) {
    case (true, true): return "Starts about \(distance(start)) from your start and ends about \(distance(end)) from the destination"
    case (true, false): return "Starts about \(distance(start)) from your start"
    case (false, true): return "Ends about \(distance(end)) from the destination"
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
