package dev.forgesworn.navigation.app

import dev.forgesworn.navigation.NavCore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.roundToInt

// Official traffic reports, as the web host shows them (web/app.js): two
// shared files, the same for everyone, matched to the routes on the device.
// Reports are advisory and never change a route's time, order or reasons.

/** One report file. [area] names the region its outline covers. */
class ReportSource(
    val core: NavCore.TrafficSource,
    val area: String,
    val file: String,
    val limit: Int,
    val label: String,
    val stale: String,
)

val reportSources = listOf(
    ReportSource(NavCore.TrafficSource.WALES, "Wales", "traffic/wales-v1.json", 512 * 1024, "Welsh reports", "have expired"),
    ReportSource(NavCore.TrafficSource.SCOTLAND, "Scotland", "traffic/scotland-v1.json", 4 shl 20, "Scottish road works", "are out of date"),
)

/** What was fetched from one source: its bytes, or why there are none. */
class Held(var bytes: String? = null, var error: String? = null, var seen: Boolean = false)

/** How much of a route the usable sources cover, and which regions. */
class Cover(val full: Boolean, val areas: List<String>)

/** The reports along each route, as they stand at the time they were judged. */
class Judged(val routes: List<List<JSONObject>>, val cover: List<Cover?>, val note: String, val due: Long)

/**
 * Match what is held against the routes as they stand at [now]. Reports that
 * have ended drop out here, without another download; judge again at [Judged.due].
 */
fun judge(plan: NavCore.Plan, held: Map<ReportSource, Held>, count: Int, now: Long): Judged =
    judgeUnits(listOf(plan), listOf(count), held, now, "these routes")[0]

/**
 * The same, for a trip with stops: one unit for each leg, each judged by its own plan, from the one
 * download. A source that cannot be read for any leg is unusable for them all.
 */
fun judgeUnits(plans: List<NavCore.Plan>, counts: List<Int>, held: Map<ReportSource, Held>, now: Long, what: String): List<Judged> {
    val routes = counts.map { n -> List(n) { mutableListOf<JSONObject>() } }
    // The outlines never overlap, so the shares of usable sources add up.
    val shares = counts.map { DoubleArray(it) }
    val areas = counts.map { n -> List(n) { mutableListOf<String>() } }
    val notes = mutableListOf<String>()
    var due = Long.MAX_VALUE
    var usable = false
    for (source in reportSources) {
        val got = held[source] ?: continue
        got.error?.let { notes += it; continue }
        val results = runCatching { plans.map { parsed(it.traffic(got.bytes ?: "", now.toDouble(), source.core)) as JSONObject } }.getOrNull()
        if (results == null) {
            got.error = if (got.seen) "${source.label} ${source.stale}. Check again for current ones." else "No current ${source.label} are available."
            notes += got.error!!
            continue
        }
        results.forEachIndexed { u, result ->
            val found = result.getJSONArray("routes")
            val coverage = result.getJSONArray("coverage")
            for (i in 0 until counts[u]) {
                val list = found.optJSONArray(i) ?: JSONArray()
                for (j in 0 until list.length()) routes[u][i] += list.getJSONObject(j)
                // An area is named when it covers part of the route or reported on it.
                val share = coverage.optDouble(i, 0.0)
                if (share < 0.01 && list.length() == 0) continue
                shares[u][i] += share
                areas[u][i] += source.area
            }
            due = minOf(due, result.getDouble("expires").toLong(), if (result.isNull("nextChange") || !result.has("nextChange")) Long.MAX_VALUE else result.getDouble("nextChange").toLong())
        }
        val credit = results.last()
        notes += credit.getString("credit") + " Published " + ago(credit.getDouble("asOf").toLong(), now) + "."
        usable = true
        got.seen = true
    }
    for (unit in routes) for (list in unit) list.sortBy { it.optDouble("metres", 0.0) }
    // A route that no usable source covers gets no tag at all, and one partly
    // covered is told which part was checked.
    val cover = counts.mapIndexed { u, n -> List(n) { i -> if (areas[u][i].isEmpty()) null else Cover(shares[u][i] >= 0.99, areas[u][i].toList()) } }
    if (usable && cover.none { unit -> unit.any { it != null } }) notes += "No current official reports cover $what."
    val note = notes.joinToString(" ") + " Open Government Licence v3.0. Reports are advisory and never change a route time."
    return counts.indices.map { Judged(routes[it], cover[it], note, due) }
}

fun planned(r: JSONObject, now: Long) = r.optString("status") == "planned" || r.optDouble("start", Double.NaN) > now

/** The route's tag: only what the sources that cover it can support. */
fun reportTag(reports: List<JSONObject>, cover: Cover?, now: Long): String? {
    cover ?: return null
    val ahead = reports.count { planned(it, now) }
    val where = if (cover.full) "" else " in " + cover.areas.joinToString(" and ") + " (rest of route not covered)"
    if (reports.isEmpty()) return "No reports nearby$where"
    return "${reports.size} " + (if (reports.size == 1) "report" else "reports") + " nearby" + where + (if (ahead > 0) ", $ahead planned" else "")
}

fun reportLabel(r: JSONObject, now: Long): String = when {
    r.optString("source") == "scotland" && planned(r, now) -> if (r.optString("kind") == "closure") "Planned closure" else "Planned road works"
    r.optString("source") == "scotland" -> if (r.optString("kind") == "closure") "Road closed" else "Road works"
    else -> if (r.optString("kind") == "works") "Roadworks" else "Incident"
}

/** The report's line: what, how far along, and when. */
fun reportText(r: JSONObject, now: Long): String {
    val detail = r.optString("detail").takeIf { it.isNotEmpty() }?.let { ", $it" } ?: ""
    return r.optString("title") + detail + reportTimes(r, now)
}

private fun reportTimes(r: JSONObject, now: Long): String {
    r.optString("times").takeIf { it.isNotEmpty() }?.let { return " ($it)" }
    val start = r.optDouble("start", Double.NaN)
    if (start.isNaN()) return ""
    val end = when_(r.optDouble("end").toLong())
    return when {
        start > now -> " (planned from ${when_(start.toLong())} until $end)"
        r.optString("status") == "planned" -> " (planned from ${when_(start.toLong())}, not confirmed as started; until $end)"
        else -> " (until $end)"
    }
}

private fun ago(ms: Long, now: Long): String {
    val min = max(0, ((now - ms) / 60_000.0).roundToInt())
    return if (min < 1) "just now" else if (min < 90) "$min min ago" else "${(min / 60.0).roundToInt()} hours ago"
}

private fun when_(ms: Long): String = SimpleDateFormat("EEE d MMM, HH:mm", Locale.UK).format(Date(ms))
