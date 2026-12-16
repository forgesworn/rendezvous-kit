package dev.forgesworn.navigation.app

// Plain JVM test of the pure helpers in Glyphs.kt: glyph choice for every
// manoeuvre type, leg distances, the announcement policy and haptic moments.
fun check(ok: Boolean, what: String) {
    if (!ok) throw AssertionError(what)
}

fun main() {
    val none = setOf(0, 25, 30, 31, 32, 33, 34, 35, 36)
    for (type in 0..38) {
        val g = glyphFor(type)
        if (type in none) check(g == null, "type $type draws nothing")
        else check(g != null && GLYPH_PATHS.containsKey(g.shape), "type $type has a glyph")
    }
    check(glyphFor(null) == null, "an absent type draws nothing")
    check(missedWay(0.0, 0.0) == null, "a route that reaches both ends misses nothing")
    check(missedWay(0.0, 120.2) == "Ends about 120 m from the destination", "a road that ends short")
    check(missedWay(1234.0, 40.0) == "Starts about 1.2 km from your start and ends about 40 m from the destination", "both ends")
    check(glyphFor(10) == Glyph("right", false, null), "right")
    check(glyphFor(15) == Glyph("right", true, null), "left is the right glyph mirrored")
    check(glyphFor(7)?.shape == "straight", "becomes shows straight")
    check(glyphFor(26, 2) == Glyph("circle", false, 2), "a roundabout shows its exit")
    check(glyphFor(27, 2)?.count == null, "an exit shows no count")
    check(glyphFor(25) == null, "merge with no side draws nothing")

    // The core's cumulative distances for bayDrives route 0.
    val between = legs(listOf(0.0, 269.6, 1036.2, 1717.6, 2325.8, 2434.4))
    check(between.map { it?.let(::distance) } == listOf("270 m", "770 m", "680 m", "610 m", "110 m", null), "leg distances: $between")

    // One announcement per prompt, none with the voice on.
    val heard = mutableListOf<String>()
    val announcer = Announcer { heard += it }
    announcer.prompt("Turn right.", voiceOn = false)
    announcer.prompt("Turn left.", voiceOn = true)
    check(heard == listOf("Turn right."), "announcements: $heard")

    check(buzzFor("now", false, false) == Buzz.NOW, "now buzzes")
    check(buzzFor(null, true, false) == Buzz.DEVIATION, "deviation buzzes")
    check(buzzFor(null, false, true) == Buzz.ARRIVED, "arrival buzzes")
    check(buzzFor("approach", false, false) == null, "other prompts do not")
    check(nearWords(emptyList()) == "", "no names, no words")
    check(nearWords(listOf("Butetown", "Atlantic Wharf", "Grangetown")) == "Near Butetown and Atlantic Wharf", "the two nearest names")
    // Lanes: the way to follow last and at full weight, left arrows mirrored, as web/glyphs.js.
    check(laneMarks(Lane(listOf("straight", "left"), true, "left")) == listOf(LaneMark("straight", false, true), LaneMark("right", true, false)), "the way to follow is drawn last")
    check(laneMarks(Lane(emptyList(), false, null)) == listOf(LaneMark("none", false, false)), "an unmarked lane is a dash")
    check(laneMarks(Lane(listOf("slight left", "uturn"), false, null)).map { it.shape } == listOf("slight right", "uturn"), "no thin arrows without a choice")
    check(listOf(Lane(emptyList(), true, "left"), Lane(emptyList(), false, "left"), Lane(emptyList(), false, null)).map(::laneKind) == listOf("preferred", "possible", "other"), "lane kinds")
    for (d in listOf("sharp left", "left", "slight left", "straight", "slight right", "right", "sharp right", "uturn"))
        check(LANE_ARROWS.containsKey(d.replace("left", "right")), "an arrow for $d")
    println("Android UI helpers passed: glyphs 0 to 38, leg distances, announcements, haptics, lanes")
}
