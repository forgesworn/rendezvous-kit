package dev.forgesworn.navigation.app

import kotlin.math.abs
import kotlin.math.roundToInt

// Pure helpers for trips with stops: wording, ordering and the rules that need
// no screen, with no Android imports so a plain JVM test can run them
// (native/android-test). Every time, distance and note on a trip comes from
// the core; this file only words them, as web/stops.js does.

const val MAX_STOPS = 4

/** The planned stays on offer, in minutes. */
val STAY_OPTIONS = listOf(0, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120)

/** A stay as the planner words it: 0 "No stay", under 60 "n min", whole hours "h h". */
fun stayLabel(minutes: Int): String {
    if (minutes <= 0) return "No stay"
    if (minutes < 60) return "$minutes min"
    val h = minutes / 60
    val m = minutes % 60
    return if (m > 0) "$h h $m min" else "$h h"
}

/** Reversing needs both ends chosen, and never turns a position into a destination. */
fun canReverse(hasFrom: Boolean, hasTo: Boolean, fromIsPosition: Boolean) = hasFrom && hasTo && !fromIsPosition

/** Start and destination swap and the stops run the other way; each stop keeps its own stay. */
fun <P, S> reverseTrip(from: P, to: P, stops: List<S>): Triple<P, P, List<S>> = Triple(to, from, stops.reversed())

/** Swap stop [i] with its neighbour ([by] is -1 for earlier, 1 for later); the stay travels with it. */
fun <T> moveStop(stops: List<T>, i: Int, by: Int): List<T> {
    val j = i + by
    if (i < 0 || i >= stops.size || j < 0 || j >= stops.size) return stops
    val out = stops.toMutableList()
    out[i] = stops[j]
    out[j] = stops[i]
    return out
}

/** The same place to within about a metre. */
fun samePlace(a: Pair<Double, Double>?, b: Pair<Double, Double>?) =
    a != null && b != null && abs(a.first - b.first) < 1e-5 && abs(a.second - b.second) < 1e-5

/** The first problem with a trip's stops: its index and words, or null. Numbers are the traveller's, from 1. */
fun stopProblem(from: Pair<Double, Double>?, stops: List<Pair<Double, Double>?>): Pair<Int, String>? {
    var before = from
    for ((i, place) in stops.withIndex()) {
        if (place == null) return i to "Choose stop ${i + 1} from the list, or remove it."
        if (samePlace(place, before)) return i to "This is the same place as the one before it. Choose another, or remove it."
        before = place
    }
    return null
}

/** "2 of 3 requests were sent", with no full stop. */
fun sentCount(sent: Int, legs: Int) = "$sent of $legs " + if (sent == 1) "requests was sent" else "requests were sent"

private fun sentence(text: String) = if (text.isNotEmpty() && text.last() in ".!?") text else "$text."

/** What the status says once a leg has failed or the traveller has cancelled. */
fun tripStatus(kind: String, leg: Int, legs: Int, sent: Int, host: String, reason: String = ""): String {
    val count = sentCount(sent, legs) + "."
    return when (kind) {
        "cancelled" -> "Cancelled. ${sentCount(sent, legs)}; the rest were not."
        "noRoute" -> "No route for leg $leg of $legs: ${sentence(reason)} $count"
        "unusable" -> "No usable route for leg $leg of $legs. One of its points is too far from a road. $count"
        "service" -> "Leg $leg of $legs: ${sentence(reason)} $count"
        "lost" -> "Leg $leg of $legs could not reach $host. $count"
        "offline" -> "You are offline. Finding a route needs a connection. $count"
        else -> error(kind)
    }
}

/** Whether the core calls a leg's answer unusable: a pin too far from a road. */
fun unusableLeg(message: String) = Regex("more than 500 m from a road|^No usable route").containsMatchIn(message)

/**
 * The trip's time line prefix for the stage a session is on, by the core's own
 * fields: [stop] is whether the stage ends at a stop, [part] is the core's number.
 */
fun timeLinePrefix(stage: String, hasStop: Boolean, part: Int, hasNext: Boolean) = when {
    stage == "firstWalk" -> "First walk ends about "
    hasStop -> "Arrive at stop ${part + 1} about "
    hasNext -> "Road route ends about "
    else -> "Arrive about "
}

/** "Start" or "Start leg k of n" for where guidance would resume. */
fun startLabel(resumePart: Int?, legs: Int) = if (resumePart != null) "Start leg ${resumePart + 1} of $legs" else "Start"

/** What the status says after Stop, from the session as it stood. */
fun stoppedStatus(part: Int, parts: Int, atStop: Boolean) =
    if (atStop) "Guidance stopped at stop ${part + 1} of ${parts - 1}. Location is off."
    else "Guidance stopped on leg ${part + 1} of $parts. Location is off."

/** The status after a long absence, naming the leg Start keeps. */
fun absenceStatus(part: Int, parts: Int) = "Guidance ended after a long time away. Start leg ${part + 1} of $parts when you are ready."

/** What the finish line says, from the planned finish time, or null when the core gave none. */
fun finishLine(clock: String?) = clock?.let { "Finish about $it, with stays" }

/**
 * The one node a screen reader gets for the trip block on a stop leg (spec 9.4): the time line, what is
 * left and the finish line, as sentences. Null when the time line does not name a stop, so other
 * guidance keeps its own nodes. [remaining] is the visible line, such as "7 min · 3.2 km left".
 */
fun tripBlockLabel(eta: String, remaining: String, finish: String): String? {
    if (!eta.startsWith("Arrive at stop ")) return null
    val parts = remaining.removeSuffix(" left").split(" · ").filter { it.isNotEmpty() }
    val left = if (parts.size == 2) "${parts[0]} and ${parts[1]} left." else if (parts.isEmpty()) null else parts.joinToString(", ") + " left."
    return listOfNotNull("$eta.", left, if (finish.isEmpty()) null else "$finish.").joinToString(" ")
}

/** The core's facts about one leg of a summary. */
class LegFacts(val minutes: Double, val km: Double, val stay: Int, val warnings: List<String>, val walks: String?, val access: String?)

/** One leg row, worded. [label] is the whole row for a screen reader. */
class LegWords(val name: String, val time: String, val detail: String, val lines: List<String>, val chips: List<String>, val choice: String, val label: String)

class TripWords(val time: String, val distance: String, val stays: String?, val ferry: String?, val spoken: String, val legs: List<LegWords>)

/**
 * Words for the trip screen from the core's summary: totals, one entry per
 * leg. [choices] is how many options each leg has, [selected] which is chosen,
 * [names] each leg's destination, [traffic] a leg's chip once reports are checked.
 */
fun describeTrip(
    minutes: Double, km: Double, waiting: Double, ferry: Boolean, legs: List<LegFacts>,
    names: List<String>, choices: List<Int>, selected: List<Int>, traffic: List<String?> = emptyList(),
): TripWords {
    val n = legs.size
    val time = duration(minutes)
    val total = distance(km * 1000)
    val stays = if (waiting > 0) "Includes ${stayLabel(waiting.roundToInt())} of stays" else null
    val words = ArrayList<LegWords>()
    legs.forEachIndexed { k, leg ->
        val where = if (k == n - 1) "the destination" else "stop ${k + 1}"
        val legTime = duration(leg.minutes)
        val legKm = distance(leg.km * 1000)
        val detail = legKm + if (leg.stay > 0) " · Stay ${stayLabel(leg.stay)}" else ""
        val choice = if (choices[k] > 1) "Route ${selected[k] + 1} of ${choices[k]} · Change" else "Directions"
        val lines = listOfNotNull(leg.walks, leg.access).filter { it.isNotEmpty() }
        val chips = leg.warnings + listOfNotNull(traffic.getOrNull(k))
        val label = "Leg ${k + 1} of $n, to $where, ${names[k]}. $legTime, $legKm." +
            (if (leg.stay > 0) " Stay ${stayLabel(leg.stay)}." else "") +
            lines.joinToString("") { " " + sentence(it) } +
            (if (chips.isNotEmpty()) " " + chips.joinToString(", ") + "." else "") +
            " " + choice.replace(" · ", ". ") + "."
        words += LegWords(names[k], legTime, detail, lines, chips, choice, label)
    }
    return TripWords(
        time, total, stays,
        if (ferry) "Includes a ferry. Check its times before you go." else null,
        listOfNotNull("Trip", time, total, stays?.replaceFirstChar { it.lowercase() }).joinToString(", "),
        words,
    )
}

/** The line a leg view gives for the trip's own figure for it. */
fun legFigure(minutes: Double, km: Double, hasWalks: Boolean) = "In this trip: ${duration(minutes)} · ${distance(km * 1000)}" + if (hasWalks) ", with walks" else ""
