package dev.forgesworn.navigation

import java.io.File
import kotlin.system.exitProcess

/**
 * Replays the vectors through [NavCore] and compares every output byte for
 * byte with the C harness's on this platform (navigation/native/build/native.tsv),
 * which in turn agrees with the WebAssembly core.
 */
/** Binary arguments travel as lower-case hex. */
private fun hex(text: String): ByteArray = ByteArray(text.length / 2) { text.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

fun main(args: Array<String>) {
    val lines = File(args.single()).readText(Charsets.UTF_8).trimEnd('\n').split('\n')
    val open = HashMap<String, NavCore.Owned>()
    var checked = 0
    var failures = 0
    fun expect(line: Int, got: String, want: String) {
        checked++
        if (got != want && failures++ < 5) System.err.println("line $line differs\n  got:  ${got.take(160)}\n  want: ${want.take(160)}")
    }
    fun made(line: Int, name: String, want: String, make: () -> NavCore.Owned) {
        try {
            open[name] = make()
            expect(line, "ok", want)
        } catch (e: IllegalArgumentException) {
            expect(line, e.message ?: "", want)
        }
    }
    fun <T> handle(name: String): T {
        @Suppress("UNCHECKED_CAST")
        return open[name] as T
    }
    for ((i, text) in lines.withIndex()) {
        val f = text.split('\t')
        val line = i + 1
        when (f[0]) {
            "route_request" -> expect(line, NavCore.routeRequest(f[1]), f[2])
            "plan_new" -> made(line, f[1], f[4]) { NavCore.plan(f[2], f[3]) }
            "plan_summary" -> expect(line, handle<NavCore.Plan>(f[1]).summary(), f[2])
            "plan_traffic" -> expect(line, handle<NavCore.Plan>(f[1]).traffic(f[2], f[3].toDouble(), f[4].toInt()), f[5])
            "plan_journey" -> expect(line, handle<NavCore.Plan>(f[1]).journey(f[2].toInt(), f[3]), f[4])
            "plan_walk_request" -> expect(line, handle<NavCore.Plan>(f[1]).walkRequest(f[2].toInt(), f[3].toInt()), f[4])
            "plan_walk" -> expect(line, handle<NavCore.Plan>(f[1]).walk(f[2].toInt(), f[3].toInt(), f[4]), f[5])
            "trip_new" -> made(line, f[1], f[2]) { NavCore.trip() }
            "trip_set" -> expect(line, handle<NavCore.Trip>(f[1]).set(f[2].toInt(), handle<NavCore.Plan>(f[3]), f[4].toInt()), f[5])
            "trip_summary" -> expect(line, handle<NavCore.Trip>(f[1]).summary(f[2]), f[3])
            "trip_record" -> expect(line, handle<NavCore.Trip>(f[1]).record(f[2], f[3], f[4].toInt()), f[5])
            "trip_saved_summary" -> expect(line, NavCore.savedTripSummary(f[1]), f[2])
            "guide_new" -> made(line, f[1], f[3]) { NavCore.guide(f[2]) }
            "guide_open" -> made(line, f[1], f[4]) { NavCore.guide(f[2], f[3].toInt()) }
            "guide_open_part" -> made(line, f[1], f[5]) { NavCore.guidePart(f[2], f[3].toInt(), f[4].toInt()) }
            "guide_info" -> expect(line, handle<NavCore.Guide>(f[1]).info(), f[2])
            "guide_reroute" -> expect(line, handle<NavCore.Guide>(f[1]).reroute(f[2].toDouble(), f[3].toDouble()), f[4])
            "guide_replace" -> expect(line, handle<NavCore.Guide>(f[1]).replace(f[2], f[3]), f[4])
            "guide_fix" -> expect(line, handle<NavCore.Guide>(f[1]).fix(f[2].toDouble(), f[3].toDouble(), f[4].toDouble(), f[5].toDouble()), f[6])
            "guide_reset" -> handle<NavCore.Guide>(f[1]).reset()
            "towns_new" -> made(line, f[1], f[3]) { NavCore.towns(f[2]) }
            "towns_search" -> expect(line, handle<NavCore.Towns>(f[1]).search(f[2]), f[3])
            "directory_new" -> made(line, f[1], f[6]) { NavCore.directory(f[2].toByteArray(Charsets.UTF_8), f[3].toByteArray(Charsets.UTF_8), hex(f[4]), f[5] == "1") }
            "directory_search" -> expect(line, handle<NavCore.Directory>(f[1]).search(f[2]), f[3])
            "plan_free", "trip_free", "guide_free", "towns_free", "directory_free" -> open.remove(f[1])!!.close()
            "postcode_area" -> expect(line, NavCore.postcodeArea(f[1]), f[2])
            "map_corridor" -> expect(line, NavCore.mapCorridor(f[1]), f[2])
            "map_follow" -> expect(line, NavCore.mapFollow(f[1]), f[2])
            "pairing" -> expect(line, NavCore.pairing(f[2], f[1] == "1"), f[3])
            "postcode_match" -> expect(line, NavCore.postcodeMatch(f[1], f[2]), f[3])
            else -> error("line $line: unknown operation ${f[0]}")
        }
    }
    check(open.isEmpty()) { "Handles left open: ${open.keys}" }
    // A released handle refuses further use instead of reaching freed memory.
    val released = NavCore.towns("[[\"Cardiff\",\"GB\",51.48,-3.18]]").also { it.close() }
    check(runCatching { released.search("Cardiff") }.exceptionOrNull()?.message == "Released")
    released.close()
    println("JVM: ${checked - failures} of $checked outputs match the C harness byte for byte over ${lines.size} calls")
    exitProcess(if (failures == 0) 0 else 1)
}
