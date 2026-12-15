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

/** Where a route starts or ends away from the pins: straight-line distances, not the walk. */
fun missedWay(start: Double, end: Double): String? = when {
    start > 0 && end > 0 -> "Starts about ${distance(start)} from your start and ends about ${distance(end)} from the destination"
    start > 0 -> "Starts about ${distance(start)} from your start"
    end > 0 -> "Ends about ${distance(end)} from the destination"
    else -> null
}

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
