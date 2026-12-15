// Plain Swift test of Glyphs.swift: glyph choice for every manoeuvre type,
// leg distances, the announcement policy and haptic moments.
import Foundation

func check(_ ok: Bool, _ what: String) {
    if !ok { print("FAIL: " + what); exit(1) }
}

let none: Set<Int> = [0, 25, 30, 31, 32, 33, 34, 35, 36]
for type in 0...38 {
    let g = glyphFor(type)
    if none.contains(type) { check(g == nil, "type \(type) draws nothing") } else { check(g != nil && glyphPaths[g!.shape] != nil, "type \(type) has a glyph") }
}
check(glyphFor(nil) == nil, "an absent type draws nothing")
check(missedWay(0, 0) == nil, "a route that reaches both ends misses nothing")
check(missedWay(0, 120.2) == "Ends about 120 m from the destination", "a road that ends short")
check(missedWay(1234, 40) == "Starts about 1.2 km from your start and ends about 40 m from the destination", "both ends")
check(glyphFor(10) == Glyph(shape: "right", mirror: false, count: nil), "right")
check(glyphFor(15) == Glyph(shape: "right", mirror: true, count: nil), "left is the right glyph mirrored")
check(glyphFor(7)?.shape == "straight", "becomes shows straight")
check(glyphFor(26, roundaboutExit: 2) == Glyph(shape: "circle", mirror: false, count: 2), "a roundabout shows its exit")
check(glyphFor(27, roundaboutExit: 2)?.count == nil, "an exit shows no count")
check(glyphFor(25) == nil, "merge with no side draws nothing")

// The core's cumulative distances for bayDrives route 0.
let between = legs([0, 269.6, 1036.2, 1717.6, 2325.8, 2434.4]).map { $0.map(distance) }
check(between == ["270 m", "770 m", "680 m", "610 m", "110 m", nil], "leg distances: \(between)")

var heard: [String] = []
let announcer = Announcer { heard.append($0) }
announcer.prompt("Turn right.", voiceOn: false)
announcer.prompt("Turn left.", voiceOn: true)
check(heard == ["Turn right."], "announcements: \(heard)")

check(buzzFor(prompt: "now", deviation: false, arrived: false) == .now, "now buzzes")
check(buzzFor(prompt: nil, deviation: true, arrived: false) == .deviation, "deviation buzzes")
check(buzzFor(prompt: nil, deviation: false, arrived: true) == .arrived, "arrival buzzes")
check(buzzFor(prompt: "approach", deviation: false, arrived: false) == nil, "other prompts do not")
check(nearWords([]) == "", "no names, no words")
check(nearWords(["Butetown", "Atlantic Wharf", "Grangetown"]) == "Near Butetown and Atlantic Wharf", "the two nearest names")
// Lanes: the way to follow last and at full weight, left arrows mirrored, as web/glyphs.js.
check(laneMarks(Lane(directions: ["straight", "left"], active: true, selected: "left")) == [LaneMark(shape: "straight", mirror: false, thin: true), LaneMark(shape: "right", mirror: true, thin: false)], "the way to follow is drawn last")
check(laneMarks(Lane(directions: [], active: false, selected: nil)) == [LaneMark(shape: "none", mirror: false, thin: false)], "an unmarked lane is a dash")
check(laneMarks(Lane(directions: ["slight left", "uturn"], active: false, selected: nil)).map(\.shape) == ["slight right", "uturn"], "no thin arrows without a choice")
check([Lane(directions: [], active: true, selected: "left"), Lane(directions: [], active: false, selected: "left"), Lane(directions: [], active: false, selected: nil)].map(laneKind) == ["preferred", "possible", "other"], "lane kinds")
for d in ["sharp left", "left", "slight left", "straight", "slight right", "right", "sharp right", "uturn"] {
    check(laneArrows[d.replacingOccurrences(of: "left", with: "right")] != nil, "an arrow for \(d)")
}
print("iOS UI helpers passed: glyphs 0 to 38, leg distances, announcements, haptics, lanes")
