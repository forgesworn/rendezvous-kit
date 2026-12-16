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
    check(legEnds(0, 3) == Pair("your start", "stop 1") && legEnds(1, 3) == Pair("stop 1", "stop 2") && legEnds(2, 3) == Pair("stop 2", "the destination"), "a leg's ends")
    check(missedWay(70.0, 40.0, "stop 1", "stop 2") == "Starts about 70 m from stop 1 and ends about 40 m from stop 2", "a leg between stops names them")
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
    tripChecks()
    println("Android UI helpers passed: glyphs 0 to 38, leg distances, announcements, haptics, lanes, trips with stops")
}

/** Trips with stops (Stops.kt): the planner's rules and the words, as web/stops.js and its tests have them. */
fun tripChecks() {
    check(listOf(0, 5, 20, 60, 90, 120).map(::stayLabel) == listOf("No stay", "5 min", "20 min", "1 h", "1 h 30 min", "2 h"), "stay labels")
    check(STAY_OPTIONS.size == 11, "eleven stays on offer")
    check(tripBlockLabel("Arrive at stop 1 about 10:20", "7 min · 3.2 km left", "Finish about 16:10, with stays") ==
        "Arrive at stop 1 about 10:20. 7 min and 3.2 km left. Finish about 16:10, with stays.", "the accessible trip block")
    check(tripBlockLabel("Arrive at stop 2 about 10:20", "7 min · 3.2 km left", "") == "Arrive at stop 2 about 10:20. 7 min and 3.2 km left.", "the block with no finish")
    check(tripBlockLabel("Arrive about 10:20", "7 min · 3.2 km left", "") == null, "no block off a stop leg")

    // reverseTripKeepsStays: [A, s1(20), s2(0), B] becomes [B, s2(0), s1(20), A].
    val (from, to, via) = reverseTrip("A", "B", listOf("s1" to 20, "s2" to 0))
    check(from == "B" && to == "A" && via == listOf("s2" to 0, "s1" to 20), "reversing swaps the ends and takes the stops back with their stays: $via")
    check(canReverse(true, true, false), "reverse with a searched start")
    check(!canReverse(true, true, true), "never from a position")
    check(!canReverse(false, true, false) && !canReverse(true, false, false), "both ends first")

    // moveStopKeepsStay: moving stop 2 earlier takes its stay with it; the ends do not move.
    val stops = listOf("one" to 20, "two" to 0, "three" to 5)
    check(moveStop(stops, 1, -1) == listOf("two" to 0, "one" to 20, "three" to 5), "move earlier")
    check(moveStop(stops, 1, 1) == listOf("one" to 20, "three" to 5, "two" to 0), "move later")
    check(moveStop(stops, 0, -1) == stops && moveStop(stops, 2, 1) == stops, "no move past the ends")

    check(stopProblem(1.0 to 1.0, listOf(2.0 to 2.0, null)) == 1 to "Choose stop 2 from the list, or remove it.", "an empty stop")
    check(stopProblem(1.0 to 1.0, listOf(1.0 to 1.0)) == 0 to "This is the same place as the one before it. Choose another, or remove it.", "the same place twice")
    check(stopProblem(1.0 to 1.0, listOf(2.0 to 2.0, 3.0 to 3.0)) == null, "a good trip")

    // The counts that end a failure or a cancel.
    check(sentCount(1, 3) == "1 of 3 requests was sent" && sentCount(2, 3) == "2 of 3 requests were sent", "request counts")
    check(tripStatus("noRoute", 2, 3, 2, "h", "Service unavailable (400)") == "No route for leg 2 of 3: Service unavailable (400). 2 of 3 requests were sent.", "no route")
    check(tripStatus("unusable", 2, 3, 2, "h") == "No usable route for leg 2 of 3. One of its points is too far from a road. 2 of 3 requests were sent.", "unusable")
    check(tripStatus("lost", 2, 3, 2, "dl.example") == "Leg 2 of 3 could not reach dl.example. 2 of 3 requests were sent.", "lost")
    check(tripStatus("cancelled", 0, 3, 2, "h") == "Cancelled. 2 of 3 requests were sent; the rest were not.", "cancelled")
    check(unusableLeg("A pin is more than 500 m from a road") && unusableLeg("No usable route") && !unusableLeg("Bad Request"), "unusable legs")

    // timeLinePrefixForTrips, over the fields the core reports for bayStops.
    check(timeLinePrefix("firstWalk", false, 0, true) == "First walk ends about ", "part 0 first walk")
    check(timeLinePrefix("road", false, 0, true) == "Road route ends about ", "part 0 road, a final walk to follow")
    check(timeLinePrefix("walk", true, 0, true) == "Arrive at stop 1 about ", "part 0 final walk ends at stop 1")
    check(timeLinePrefix("road", true, 1, true) == "Arrive at stop 2 about ", "part 1 road ends at stop 2")
    check(timeLinePrefix("road", false, 2, false) == "Arrive about ", "the last part")
    check(timeLinePrefix("road", false, 0, false) == "Arrive about ", "a two-point journey")
    check(timeLinePrefix("road", false, 0, true) == "Road route ends about ", "a journey's road before its walk")

    check(startLabel(null, 3) == "Start" && startLabel(1, 3) == "Start leg 2 of 3", "start labels")
    check(stoppedStatus(1, 3, false) == "Guidance stopped on leg 2 of 3. Location is off.", "stopped on a leg")
    check(stoppedStatus(0, 3, true) == "Guidance stopped at stop 1 of 2. Location is off.", "stopped at a stop")
    check(absenceStatus(1, 3) == "Guidance ended after a long time away. Start leg 2 of 3 when you are ready.", "long absence")
    check(finishLine("16:10") == "Finish about 16:10, with stays" && finishLine(null) == null, "the finish line, only from the core's minutes")

    // tripTotalsFromTheCore: the rendered strings for bayStops with stays [20, 0].
    val words = describeTrip(
        40.0, 7.018356609518742, 20.0, true,
        listOf(
            LegFacts(10.0, 2.751455060442428, 20, emptyList(), "First walk · 161 m · 2 min · Final walk · 156 m · 2 min", null),
            LegFacts(3.0, 1.0908774248876745, 0, emptyList(), null, "Unrouted · 66 m at start · 42 m at finish. Allow extra time."),
            LegFacts(7.0, 3.17602412418864, 0, listOf("Ferry", "Tolls", "Rough surface"), null, null),
        ),
        listOf("Senedd", "Harbour Road", "Cardiff Castle"), listOf(1, 2, 1), listOf(0, 0, 0),
    )
    check(words.time == "40 min" && words.distance == "7.0 km", "totals: ${words.time} ${words.distance}")
    check(words.stays == "Includes 20 min of stays" && words.ferry == "Includes a ferry. Check its times before you go.", "notes")
    check(words.spoken == "Trip, 40 min, 7.0 km, includes 20 min of stays", "spoken totals: ${words.spoken}")
    check(words.legs.map { it.time } == listOf("10 min", "3 min", "7 min"), "leg times")
    check(words.legs.map { it.detail } == listOf("2.8 km · Stay 20 min", "1.1 km", "3.2 km"), "leg details: ${words.legs.map { it.detail }}")
    check(words.legs.map { it.choice } == listOf("Directions", "Route 1 of 2 · Change", "Directions"), "choices")
    check(words.legs[2].chips == listOf("Ferry", "Tolls", "Rough surface"), "warnings are the core's, in its words")
    check(words.legs[0].label.startsWith("Leg 1 of 3, to stop 1, Senedd. 10 min, 2.8 km. Stay 20 min."), "leg label: ${words.legs[0].label}")
    check(words.legs[2].label.startsWith("Leg 3 of 3, to the destination, Cardiff Castle."), "last leg label")
    // Leg rows are single buttons: the label holds every visible word.
    for (leg in words.legs) {
        check(leg.label.contains(leg.name) && leg.label.contains(leg.time), "the label names the row")
        for (line in leg.lines + leg.chips) check(leg.label.contains(line.trimEnd('.')), "the label holds $line")
    }
    // Another option for leg 2: 1.2 km, the same minutes.
    val chosen = describeTrip(40.0, 7.1, 20.0, true, listOf(LegFacts(3.0, 1.2, 0, emptyList(), null, null)), listOf("Harbour Road"), listOf(2), listOf(1))
    check(chosen.legs[0].detail == "1.2 km" && chosen.legs[0].choice == "Route 2 of 2 · Change", "a changed option: ${chosen.legs[0].detail}")
    check(legFigure(3.0, 1.1, false) == "In this trip: 3 min · 1.1 km" && legFigure(10.0, 2.75, true) == "In this trip: 10 min · 2.8 km, with walks", "the leg figure")

    serviceRules()
}

private const val FIXTURE_KEY = "fixture-key-do-not-use-00000000000000000000"

private fun refused(loopback: Boolean, text: String): String? = try { ServiceRules.normalise(text, loopback); null } catch (e: ServiceFailure) { e.message }

/** The service's pure rules: the typed address, the consent key and each class of failure, with example.org values. */
private fun serviceRules() {
    val https = "This app connects only over HTTPS. Use an address that starts with https://."
    val address = "Enter the address as setup shows it, such as https://nav.example.org/rendezvous/."
    // Check 12: the normaliser.
    check(ServiceRules.normalise("nav.example.org/rendezvous", false) == "https://nav.example.org/rendezvous/", "a bare name with a path")
    check(ServiceRules.normalise("nav.example.org", false) == "https://nav.example.org/rendezvous/", "a bare name takes the usual path")
    check(ServiceRules.normalise("  HTTPS://Nav.Example.org:8443/a/b  ", false) == "https://nav.example.org:8443/a/b/", "case, port and slash")
    check(ServiceRules.normalise("https://nav.example.org:443/rendezvous/", false) == "https://nav.example.org/rendezvous/", "the default port is dropped")
    check(refused(false, "https://nav.example.org/rendezvous/?a=1") == address, "a query is refused")
    check(refused(false, "https://nav.example.org/rendezvous/#x") == address, "a fragment is refused")
    check(refused(false, "https://user:pw@nav.example.org/") == address, "credentials are refused")
    check(refused(false, "not a url") == address, "not a URL")
    check(refused(false, "https://nav.example.org/../x/") == address, "a dot segment is refused")
    // Check 3: http only for loopback, and only when the check build asks.
    check(refused(false, "http://nav.example.org/rendezvous/") == https, "http refused")
    check(refused(false, "http://127.0.0.1/rendezvous/") == https, "loopback http refused with the flag off")
    check(refused(false, "http://localhost:5000/rendezvous/") == https, "localhost http refused with the flag off")
    check(ServiceRules.normalise("http://127.0.0.1:5000/rendezvous/", true) == "http://127.0.0.1:5000/rendezvous/", "loopback http accepted in the check build")
    check(refused(true, "http://nav.example.org/rendezvous/") == https, "another host's http still refused in the check build")
    // Key shape.
    check(ServiceRules.isKey(FIXTURE_KEY) && !ServiceRules.isKey(FIXTURE_KEY.dropLast(1)) && !ServiceRules.isKey(FIXTURE_KEY + "=") && !ServiceRules.isKey(""), "key shape")
    check(ServiceRules.ending(FIXTURE_KEY) == "Ending 0000", "the key is shown by its last four")
    // Check 7: consent is remembered for one host and one kind.
    check(ServiceRules.consentKey("nav.example.org", "route") != ServiceRules.consentKey("other.example.org", "route"), "another host")
    check(ServiceRules.consentKey("nav.example.org", "route") != ServiceRules.consentKey("nav.example.org", "stops"), "another kind")
    check(ServiceRules.consentKey("nav.example.org", "postcode", "CF") != ServiceRules.consentKey("nav.example.org", "postcode", "NP"), "another area")
    // Check 8: each class says its own words, and none says "Service unavailable (".
    val host = "nav.example.org"
    val said = listOf(
        ServiceRules.statusKind(401, false) to "$host did not accept this key. If the key was changed, open the new pairing link.",
        ServiceRules.statusKind(403, false) to "$host did not accept this key. If the key was changed, open the new pairing link.",
        ServiceRules.statusKind(404, true) to "No service answers at https://nav.example.org/rendezvous/. Check the address, including the part after the name, such as /rendezvous/.",
        ServiceRules.statusKind(429, false) to "$host is busy. Try again in a minute.",
        ServiceRules.statusKind(500, false) to "$host had a problem (500). Try again later.",
        Kind.TIMEOUT to "$host did not answer in time. Try again in a minute.",
        Kind.UNREACHABLE to "$host cannot be reached. Check your connection, and that the service is running.",
        Kind.CERTIFICATE to "The certificate of $host is not trusted, so nothing was sent. The service needs a certificate from a public authority, such as Let's Encrypt.",
        Kind.REDIRECT_OTHER to "$host tried to send this request on to localhost:5001. This app does not follow redirects, so nothing was sent there.",
        Kind.REDIRECT to "$host answered with a redirect. This app does not follow redirects, so nothing was sent on.",
        Kind.NOT_SERVICE to "$host answered, but not as a navigation service does. Check the address.",
        Kind.INCOMPATIBLE to "$host runs a version of the service this app cannot use. Whoever runs it can update it.",
    )
    for ((kind, words) in said) {
        val got = ServiceRules.text(kind, host, if (kind == Kind.SERVER) 500 else 0, "https://nav.example.org/rendezvous/", "localhost:5001")
        check(got == words, "$kind said: $got")
        check(!got.contains("Service unavailable ("), "$kind never says Service unavailable")
    }
    check(ServiceRules.statusKind(400, false) == Kind.REFUSED && ServiceRules.text(Kind.REFUSED, host, 400) == "$host refused this request (400).", "a router refusal")
    // What it offers: every row, the missing ones in words, and a stale Welsh file.
    val now = java.time.Instant.parse("2026-12-16T14:05:00Z").toEpochMilli()
    val all = ServiceRules.featureRows("2026-12-12", "2026-12-16", "2026-12-12", "2026-12-16T14:00:00Z", "2026-12-16T13:00:00Z", now)
    check(all.map { it.offered } == listOf(true, true, true, true, true), "every feature offered")
    check(all[0].detail == "Map data from 12 Dec 2026" && all[1].detail == "GeoNames, 16 Dec 2026" && all[2].detail == "12 Dec 2026", "dates")
    val few = ServiceRules.featureRows(null, null, null, "2026-12-16T10:00:00Z", null, now)
    check(few[1].detail == "Not offered by this service" && !few[1].offered && !few[4].offered && few[0].detail == "", "absent features say so")
    check(few[3].offered && few[3].detail.startsWith("Not updated since "), "a Welsh file over an hour old is stale")
    check(all[3].detail.startsWith("Last updated "), "a fresh Welsh file")
}
