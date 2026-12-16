package dev.forgesworn.navigation

/**
 * Thin binding over the Rust navigation core, as on the web (web/core.js).
 * Every decision about routes, guidance, traffic and search is made there.
 * This class only moves UTF-8 text in and JSON text out, and frees what it
 * holds. A failed call returns `{"error":"..."}`; a failed constructor throws
 * [IllegalArgumentException] with that JSON as its message.
 *
 * Plans, trips, guides and directories are each locked while in use, so calls from
 * different threads are taken one at a time. Close each when finished.
 */
object NavCore {
    init {
        System.loadLibrary("navjni")
    }

    /** Router body for `{from, to, mode, avoid?, alternates?}`. */
    fun routeRequest(input: String): String = text(nRouteRequest(input.utf8()))

    /** Decode a router response for the request that produced it. */
    fun plan(request: String, response: String): Plan = Plan(nPlanNew(request.utf8(), response.utf8()))

    /** Prepare to follow one [stage] of a saved journey, as JSON from [Plan.journey]; its road by default. */
    fun guide(journey: String, stage: Stage = Stage.ROAD): Guide = guide(journey, stage.code)

    internal fun guide(journey: String, code: Int): Guide = Guide(nGuideOpen(journey.utf8(), code))

    /** Check a whole saved trip with stops, as JSON from [Trip.record], then follow one [stage] of part [part]. */
    fun guidePart(record: String, part: Int, stage: Stage): Guide = guidePart(record, part, stage.code)

    internal fun guidePart(record: String, part: Int, code: Int): Guide = Guide(nGuideOpenPart(record.utf8(), part, code))

    /** A trip with stops, built from separately planned legs with [Trip.set]. */
    fun trip(): Trip = Trip(nTripNew())

    /** The totals and leg times of a saved trip with stops, as JSON from [Trip.record], in [Trip.summary]'s shape. */
    fun savedTripSummary(record: String): String = text(nTripSavedSummary(record.utf8()))

    /** A journey's parts in travel order, as the core numbers them and names them in JSON. */
    enum class Stage(internal val code: Int, val key: String) {
        FIRST_WALK(0, "firstWalk"), ROAD(1, "road"), WALK(2, "walk");

        companion object {
            fun of(key: String): Stage? = entries.firstOrNull { it.key == key }
        }
    }

    /** Index the fixed town directory. */
    fun towns(rows: String): Towns = Towns(nTownsNew(rows.utf8()))

    /**
     * Index the town list with a landmark list and an RVS1 street index, all
     * uncompressed bytes; either list may be empty. [complete] marks the
     * planner's full venue and street lists rather than the bundled subsets.
     */
    fun directory(towns: ByteArray, landmarks: ByteArray, streets: ByteArray, complete: Boolean = false): Directory =
        Directory(nDirectoryNew(towns, landmarks, streets, complete))

    fun postcodeArea(query: String): String = text(nPostcodeArea(query.utf8()))

    /** The map squares to fetch along a route given as `[[lat,lon],...]`: `[[z,x,y],...]`, coarse levels first. */
    fun mapCorridor(route: String): String = text(nMapCorridor(route.utf8()))

    /** One step of the follow camera, as JSON: see the core's `map::follow`. */
    fun mapFollow(step: String): String = text(nMapFollow(step.utf8()))

    /** Read a pairing link, hand-off link or bare key into `{"service","key"}`; [loopback] lets plain http through for 127.0.0.1 and localhost. */
    fun pairing(text: String, loopback: Boolean = false): String = text(nPairing(text.utf8(), loopback))

    fun postcodeMatch(pack: String, query: String): String = text(nPostcodeMatch(pack.utf8(), query.utf8()))

    enum class TrafficSource(internal val code: Int) { WALES(0), SCOTLAND(1) }

    class Plan internal constructor(handle: Long) : Owned(handle, ::nPlanFree) {
        @Synchronized fun summary(): String = text(nPlanSummary(live()))

        /** Match a snapshot as it stands at [now], in milliseconds since the epoch. */
        fun traffic(snapshot: String, now: Double, source: TrafficSource = TrafficSource.WALES): String = traffic(snapshot, now, source.code)

        @Synchronized internal fun traffic(snapshot: String, now: Double, code: Int): String =
            text(nPlanTraffic(live(), snapshot.utf8(), now, code))

        /** The walking request for option [index]'s first or final walk, for [routeRequest]. */
        fun walkRequest(index: Int, stage: Stage): String = walkRequest(index, stage.code)

        @Synchronized internal fun walkRequest(index: Int, code: Int): String = text(nPlanWalkRequest(live(), index, code))

        /** Check the router's answer to that request; returns the updated summary. */
        fun walk(index: Int, stage: Stage, response: String): String = walk(index, stage.code, response)

        @Synchronized internal fun walk(index: Int, code: Int, response: String): String =
            text(nPlanWalk(live(), index, code, response.utf8()))

        /** The option at [index] as a saved journey to [name]. */
        @Synchronized fun journey(index: Int, name: String): String = text(nPlanJourney(live(), index, name.utf8()))
    }

    class Trip internal constructor(handle: Long) : Owned(handle, ::nTripFree) {
        /**
         * Copy option [index] of [plan], with its checked walks, into leg [leg]: the next leg appends, an earlier
         * one is replaced. Returns the summary with no stays.
         */
        fun set(leg: Int, plan: Plan, index: Int): String =
            synchronized(this) { synchronized(plan) { text(nTripSet(live(), leg, plan.live(), index)) } }

        /** Totals and each leg's times from minute 0, given the stays between legs as a JSON array of minutes. */
        @Synchronized fun summary(stays: String): String = text(nTripSummary(live(), stays.utf8()))

        /** The planner's saved trip (version 2), given each leg's destination name as a JSON array. */
        @Synchronized fun record(names: String, stays: String, index: Int): String =
            text(nTripRecord(live(), names.utf8(), stays.utf8(), index))
    }

    class Guide internal constructor(handle: Long) : Owned(handle, ::nGuideFree) {
        @Synchronized fun info(): String = text(nGuideInfo(live()))

        /** The request for a new route for this stage from a position, for [routeRequest]. */
        @Synchronized fun reroute(lat: Double, lon: Double): String = text(nGuideReroute(live(), lat, lon))

        /** Follow the router's answer in place when it still fits the journey; returns the new [info]. */
        @Synchronized fun replace(request: String, response: String): String =
            text(nGuideReplace(live(), request.utf8(), response.utf8()))

        /** One position: degrees, metres of accuracy, milliseconds since the epoch. */
        @Synchronized fun fix(lat: Double, lon: Double, accuracy: Double, time: Double): String =
            text(nGuideFix(live(), lat, lon, accuracy, time))

        @Synchronized fun reset() = nGuideReset(live())
    }

    class Towns internal constructor(handle: Long) : Owned(handle, ::nTownsFree) {
        @Synchronized fun search(query: String): String = text(nTownsSearch(live(), query.utf8()))
    }

    class Directory internal constructor(handle: Long) : Owned(handle, ::nDirectoryFree) {
        /** Search on the device, given `{"text":"...","near":{"lat":..,"lon":..}}`; `near` is optional. */
        @Synchronized fun search(query: String): String = text(nDirectorySearch(live(), query.utf8()))
    }

    /** A core handle, released once. */
    abstract class Owned internal constructor(private var handle: Long, private val release: (Long) -> Unit) : AutoCloseable {
        internal fun live(): Long {
            check(handle != 0L) { "Released" }
            return handle
        }

        @Synchronized override fun close() {
            if (handle != 0L) release(handle)
            handle = 0L
        }
    }

    private fun String.utf8(): ByteArray = toByteArray(Charsets.UTF_8)
    private fun text(bytes: ByteArray): String = String(bytes, Charsets.UTF_8)

    @JvmStatic private external fun nRouteRequest(input: ByteArray): ByteArray
    @JvmStatic private external fun nPlanNew(request: ByteArray, response: ByteArray): Long
    @JvmStatic private external fun nPlanSummary(plan: Long): ByteArray
    @JvmStatic private external fun nPlanWalkRequest(plan: Long, index: Int, stage: Int): ByteArray
    @JvmStatic private external fun nPlanWalk(plan: Long, index: Int, stage: Int, response: ByteArray): ByteArray
    @JvmStatic private external fun nPlanTraffic(plan: Long, snapshot: ByteArray, now: Double, source: Int): ByteArray
    @JvmStatic private external fun nPlanJourney(plan: Long, index: Int, name: ByteArray): ByteArray
    @JvmStatic private external fun nPlanFree(plan: Long)
    @JvmStatic private external fun nTripNew(): Long
    @JvmStatic private external fun nTripSet(trip: Long, leg: Int, plan: Long, index: Int): ByteArray
    @JvmStatic private external fun nTripSummary(trip: Long, stays: ByteArray): ByteArray
    @JvmStatic private external fun nTripRecord(trip: Long, names: ByteArray, stays: ByteArray, index: Int): ByteArray
    @JvmStatic private external fun nTripSavedSummary(record: ByteArray): ByteArray
    @JvmStatic private external fun nTripFree(trip: Long)
    @JvmStatic private external fun nGuideNew(journey: ByteArray): Long
    @JvmStatic private external fun nGuideOpen(journey: ByteArray, stage: Int): Long
    @JvmStatic private external fun nGuideOpenPart(record: ByteArray, part: Int, stage: Int): Long
    @JvmStatic private external fun nGuideInfo(session: Long): ByteArray
    @JvmStatic private external fun nGuideReroute(session: Long, lat: Double, lon: Double): ByteArray
    @JvmStatic private external fun nGuideReplace(session: Long, request: ByteArray, response: ByteArray): ByteArray
    @JvmStatic private external fun nGuideFix(session: Long, lat: Double, lon: Double, accuracy: Double, time: Double): ByteArray
    @JvmStatic private external fun nGuideReset(session: Long)
    @JvmStatic private external fun nGuideFree(session: Long)
    @JvmStatic private external fun nTownsNew(rows: ByteArray): Long
    @JvmStatic private external fun nTownsSearch(towns: Long, query: ByteArray): ByteArray
    @JvmStatic private external fun nTownsFree(towns: Long)
    @JvmStatic private external fun nDirectoryNew(towns: ByteArray, landmarks: ByteArray, streets: ByteArray, complete: Boolean): Long
    @JvmStatic private external fun nDirectorySearch(directory: Long, query: ByteArray): ByteArray
    @JvmStatic private external fun nDirectoryFree(directory: Long)
    @JvmStatic private external fun nPostcodeArea(query: ByteArray): ByteArray
    @JvmStatic private external fun nMapCorridor(route: ByteArray): ByteArray
    @JvmStatic private external fun nMapFollow(step: ByteArray): ByteArray
    @JvmStatic private external fun nPostcodeMatch(pack: ByteArray, query: ByteArray): ByteArray
    @JvmStatic private external fun nPairing(text: ByteArray, loopback: Boolean): ByteArray
}
