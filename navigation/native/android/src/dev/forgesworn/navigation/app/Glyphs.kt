package dev.forgesworn.navigation.app

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

// Pure helpers for guidance drawing and wording, with no Android imports, so
// a plain JVM test can run them (native/android-test).

// ---------- Formatting: under 1 km to the nearest 10 m (minimum 10), then one decimal under 10 km ----------
fun distance(m: Double) =
    if (m < 1000) "${max(10, (m / 10).roundToInt() * 10)} m"
    else String.format(Locale.UK, if (m < 10_000) "%.1f km" else "%.0f km", m / 1000)

/** Where a route starts or ends away from the pins: straight-line distances, not the walk. A leg of a trip names its stops. */
fun missedWay(start: Double, end: Double, from: String = "your start", to: String = "the destination"): String? = when {
    start > 0 && end > 0 -> "Starts about ${distance(start)} from $from and ends about ${distance(end)} from $to"
    start > 0 -> "Starts about ${distance(start)} from $from"
    end > 0 -> "Ends about ${distance(end)} from $to"
    else -> null
}

/** The ends of leg [leg] of [legs] as a route card names them: the start, a stop by number, or the destination. */
fun legEnds(leg: Int, legs: Int) = Pair(if (leg == 0) "your start" else "stop $leg", if (leg == legs - 1) "the destination" else "stop ${leg + 1}")

/** The named places nearest the map picker's pin, in words: "Near Butetown and Atlantic Wharf". */
fun nearWords(names: List<String>) = if (names.isEmpty()) "" else "Near " + names.take(2).joinToString(" and ")

fun duration(minutes: Double): String {
    val total = max(1, minutes.roundToInt())
    val h = total / 60
    return if (h > 0) "$h h ${total % 60} min" else "$total min"
}

fun clock(ms: Long): String = SimpleDateFormat("HH:mm", Locale.UK).format(Date(ms))

/** A turn glyph: which shape, whether it mirrors about x = 16, and a roundabout exit count. */
data class Glyph(val shape: String, val mirror: Boolean, val count: Int?)

/** Shapes on a 32 x 32 grid; M, L, Q and C only, so UIKit and Canvas draw them alike. */
val GLYPH_PATHS = mapOf(
    "straight" to "M16 28L16 5M8 13L16 5L24 13",
    "right" to "M9 28L9 16Q9 10 15 10L27 10M21 4L27 10L21 16",
    "sharp" to "M7 28L7 11Q7 2 14 7L26 17M25 9L26 17L17 18",
    "slight" to "M9 28L9 17L22 5M13 5L22 5L22 14",
    "reverse" to "M7 28L7 13C7 8.03 11.03 4 16 4C20.97 4 25 8.03 25 13L25 20M19 14L25 20L31 14",
    "fork" to "M8 28L8 22Q8 16 14 12L25 5M15 3L25 5L23 15",
    "merge" to "M8 28Q8 20 13 17Q18 14 18 8L18 4M11 11L18 4L25 11",
    "flag" to "M7 29L7 5L25 5L21 11L25 17L7 17",
    "circle" to "M16 29L16 26C10.49 25.97 6.04 21.49 6.05 15.98C6.06 10.46 10.54 6 16.05 6C21.56 6 26.04 10.46 26.05 15.98C26.06 21.49 21.61 25.97 16.1 26M16 6L16 3M6 16L3 16M26 16L29 16",
    "boat" to "M3 26Q6 30 10 26Q13 30 16 26Q20 30 23 26Q26 30 29 26M7 21L4 14L16 10L28 14L25 21M10 11L10 5L22 5L22 11",
    // Not an arrow: `away` gives a compass word and no heading.
    "offroute" to "M6 26L13 19M19 13L26 6M10 10L22 22",
)

// ---------- Lanes ----------
/** One lane of a junction, as the core gives it: its marked arrows, whether the route prefers it, and the arrow to follow. */
data class Lane(val directions: List<String>, val active: Boolean, val selected: String?)

/** The core's cue for the junction ahead; [at] is the time of the fix it came with, in ms. */
/** [atTurn]: the lanes are at the turn itself, whose own distance says when. */
class LaneCue(val order: Int, val lanes: List<Lane>, val until: Double, val choice: String, val described: String, val at: Double, val atTurn: Boolean = false)

/** Lane arrows on the planner's 32 x 36 grid (docs/lanes.js), the same strings as web/glyphs.js.
 *  A left arrow is the right one mirrored; Valhalla gives no side for a U-turn, so it is a plain U. */
val LANE_ARROWS = mapOf(
    "straight" to "M16 32L16 5M10 11L16 5L22 11",
    "right" to "M16 32L16 19Q16 13 22 13L29 13M24 8L29 13L24 18",
    "slight right" to "M16 32L16 20L28 6M20 6L28 6L28 14",
    "sharp right" to "M16 32L16 12Q16 6 21 11L29 20M29 13L29 20L22 20",
    "uturn" to "M12 5L12 11C12 16.33 20 16.33 20 11L20 5M16 21L16 32",
    // A lane with no marked arrow.
    "none" to "M12 18L20 18",
)

data class LaneMark(val shape: String, val mirror: Boolean, val thin: Boolean)

/** One lane's strokes: the way to follow drawn last at full weight, the lane's other arrows thin. */
fun laneMarks(lane: Lane): List<LaneMark> {
    val arrows = lane.selected?.let { s -> lane.directions.filter { it != s } + s } ?: lane.directions
    if (arrows.isEmpty()) return listOf(LaneMark("none", false, false))
    return arrows.map { LaneMark(it.replace("left", "right"), it.endsWith("left"), lane.selected != null && it != lane.selected) }
}

/** Preferred for the route, also possible, or outside the route. */
fun laneKind(lane: Lane) = when {
    lane.active -> "preferred"
    lane.selected != null -> "possible"
    else -> "other"
}

private val TABLE: Map<Int, Pair<String, Boolean>> = buildMap {
    fun add(shape: String, mirror: Boolean, vararg types: Int) = types.forEach { put(it, shape to mirror) }
    add("straight", false, 1, 7, 8, 17, 22)
    add("slight", false, 2, 9)
    add("slight", true, 3, 16)
    add("flag", false, 4, 5, 6)
    add("right", false, 10)
    add("right", true, 15)
    add("sharp", false, 11)
    add("sharp", true, 14)
    add("reverse", false, 12)
    add("reverse", true, 13)
    add("fork", false, 18, 20, 23)
    add("fork", true, 19, 21, 24)
    add("circle", false, 26, 27)
    add("boat", false, 28, 29)
    add("merge", false, 37)
    add("merge", true, 38)
}

/** The glyph for a manoeuvre type, or null where none is drawn (0, 25, 30 to 36, absent). */
fun glyphFor(type: Int?, roundaboutExit: Int? = null): Glyph? {
    val (shape, mirror) = TABLE[type ?: return null] ?: return null
    return Glyph(shape, mirror, if (type == 26 && roundaboutExit != null && roundaboutExit > 0) roundaboutExit else null)
}

/** Each step's own length: the next step's start less this one's; null on the last. */
fun legs(starts: List<Double>): List<Double?> = starts.mapIndexed { i, m -> if (i + 1 < starts.size) starts[i + 1] - m else null }

/**
 * What the screen reader is told. One announcement per prompt, nothing for
 * distance-only changes, and nothing while the voice speaks.
 */
class Announcer(private val speak: (String) -> Unit) {
    fun prompt(text: String, voiceOn: Boolean) {
        if (!voiceOn) speak(text)
    }
}

/** Haptic moments. Only these fire, and only in the foreground. */
enum class Buzz { NOW, DEVIATION, ARRIVED, SELECT }

fun buzzFor(prompt: String?, deviation: Boolean, arrived: Boolean): Buzz? = when {
    arrived -> Buzz.ARRIVED
    deviation -> Buzz.DEVIATION
    prompt == "now" -> Buzz.NOW
    else -> null
}
