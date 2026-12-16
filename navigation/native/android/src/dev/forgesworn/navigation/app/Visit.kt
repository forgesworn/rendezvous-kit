package dev.forgesworn.navigation.app

import android.content.Context
import android.os.Handler
import android.os.Looper
import dev.forgesworn.navigation.NavCore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

// The visit's state and the guidance. MainActivity only draws it.

/** A chosen start or destination; [at] is when a location fix gave it, else 0. */
data class Place(val name: String, val lat: Double, val lon: Double, val at: Long = 0)

/** A stop on the way: its field's text, the chosen place, the planned stay in minutes and the inline error. */
class Stop(val key: String, var text: String = "", var place: Place? = null, var stay: Int = 0, var error: String = "")

/** One leg of an open trip: its plan, the request that made it, its options as the core summarised them, and the one chosen. */
class Leg(val plan: NavCore.Plan, val req: JSONObject, var summary: JSONArray, var selected: Int, val from: Place, val to: Place)

/** An open trip with stops: the core's trip built from the legs, and what it was asked for. */
class OpenTrip(val core: NavCore.Trip, val legs: List<Leg>, val from: Place, val to: Place, val stops: List<Place>, val stays: List<Int>, val mode: String) {
    val names get() = stops.map { it.name } + to.name
}

/** A trip being found: how many requests have started, and the means to cancel it. */
class Finding(val legs: Int) {
    @Volatile var sent = 0
    val abort = Abort()
}

/** What the guidance screen shows, kept so a rebuilt screen can repaint it. */
class GuideText {
    var distance = ""
    var turn = ""
    /** The following step's text, its glyph type, and "after N m" when the core reports it as close. */
    var then = ""
    var thenType: Int? = null
    var thenAfter = ""
    var type: Int? = null
    var exit: Int? = null
    /** Planned arrival time, and the trip detail line. [eta] starts with [etaLabel]. */
    var eta = ""
    var etaLabel = "Arrive about "
    var remaining = ""
    var status = ""
    var waiting = false
    var away = false
    var uncertain = false
    /** The last confident position, for the map; NaN before the first fix. */
    var lat = Double.NaN
    var lon = Double.NaN
    /** The planned finish of a trip with stops, while the core gives the minutes after this stage. */
    var finish = ""
    /** The arrival line, shown in place of the trip once arrived. */
    var arrival = ""
    /** The lanes for the junction ahead, while the core reports one. */
    var lanes: LaneCue? = null
}

/** The report files fetched for the open routes, and how they were last judged. */
class Traffic(val held: Map<ReportSource, Held>) {
    var judged: Judged? = null
    /** For a trip with stops, one for each leg, judged by that leg's own plan. */
    var units: List<Judged> = emptyList()
}

/** What the traffic note says before anything is checked. */
const val TRAFFIC_NOTE = "Optional. Official reports for Wales and road works in Scotland."
const val TRAFFIC_NOTE_WALES = "Optional. Official reports for Wales."
const val TRAFFIC_NOTE_SCOTLAND = "Optional. Road works in Scotland."

/** The traffic sources this service offers. */
fun trafficSources() = reportSources.filter { Service.offered(if (it.core == NavCore.TrafficSource.WALES) "trafficWales" else "trafficScotland") }

/** The hint under the traffic button, by what the service offers. */
fun trafficHint(): String {
    val both = trafficSources().map { it.core }
    return when {
        NavCore.TrafficSource.WALES in both && NavCore.TrafficSource.SCOTLAND !in both -> TRAFFIC_NOTE_WALES
        NavCore.TrafficSource.SCOTLAND in both && NavCore.TrafficSource.WALES !in both -> TRAFFIC_NOTE_SCOTLAND
        else -> TRAFFIC_NOTE
    }
}

/**
 * What one visit holds, for the life of the process only, and the guidance
 * itself. The one thing written to storage is a route the person chose to
 * save (see [Saved]), and a refusal is never remembered as consent. Screens come and go (a theme or language change rebuilds them);
 * they draw from here and never own a request or the location.
 */
object Visit {
    val main = Handler(Looper.getMainLooper())
    /** Requests and route decoding, in turn. */
    val work = Executors.newSingleThreadExecutor()
    /** The town directory, never waiting behind a request. */
    val lookup = Executors.newSingleThreadExecutor()
    var screen: MainActivity? = null
    /** Told when guidance takes a new route, so the screen can fetch its map. */
    var newRoute: (() -> Unit)? = null

    var toText = ""
    var fromText = ""
    var to: Place? = null
    var from: Place? = null
    var mode = "drive"
    val avoid = linkedSetOf<String>()
    var places: NavCore.Directory? = null
    /**
     * The planner's full lists: idle, loading, failed or ready. Fetched only
     * after consent, held in memory for this process and never saved.
     */
    var fullLists = "idle"
    var fullListsError = ""
    var plan: NavCore.Plan? = null
    var planTo = ""
    var summary = JSONArray()
    var selected = 0
    var view = "plan"
    /** Your service screen: what it says, whether its form is open, whether Change service shows Connect, and the address typed. The key is never kept here. */
    /** A pairing link that arrived during guidance: kept in memory until guidance ends, then asked about. */
    var pendingLink: String? = null
    var svcStatus = ""
    var svcForm = false
    var svcChange = false
    var svcAddress = ""
    var svcBusy = false
    var svcError = ""
    /** The stops between the start and the destination, in travel order. */
    val stops = mutableListOf<Stop>()
    private var stopSeq = 0
    /** The open trip with stops, and the leg whose view is open (null on the trip itself). */
    var trip: OpenTrip? = null
    var leg: Int? = null
    /** The trip being found, and how its answers arrive: the network, or the gallery's fixtures. */
    var finder: Finding? = null
    var sender: (String, Abort) -> ByteArray = { body, abort -> Service.request("api/route", body, limit = 16 shl 20, timeout = 30_000, abort = abort) }
    /** Where Start picks a trip up after Stop: a part, and its stage unless it is the part's first. Held in memory only. */
    var resume: Pair<Int, NavCore.Stage?>? = null
    /** The trip's record and the part followed, while guidance follows a trip. */
    var record: String? = null
    var part = 0
    /** Where Start or Next opens guidance: a part, and its stage unless it is the part's first. */
    var goPart = 0
    var goStage: NavCore.Stage? = null
    /** Bumped when the trip's options or walks change, so its rows are drawn again. */
    var tripRev = 0
    val allowed = HashSet<String>()
    var planStatus = ""
    /** Inline errors under the destination and start fields. */
    var toError = ""
    var fromError = ""
    var routesStatus = ""
    var finding = false
    /** The saved route, read at launch and after each save or delete; null when there is none. */
    var saved: Saved.Journey? = null
    /** Set when a saved file was there but could not be read, so the card says so once. */
    var savedLost = false
    /** The saved route open in saved mode on Routes, with the core's details of it; there is no plan then. */
    var opened: Saved.Journey? = null
    var openedInfo: JSONObject? = null
    /** Whether the device reported no connection at launch. It is never found out by sending a request. */
    var offline = false
    /** Traffic reports for the open routes; null until checked. Never kept past them. */
    var traffic: Traffic? = null
    var trafficNote = TRAFFIC_NOTE
    var trafficBusy = false
    /** Bumped whenever the traffic shown changes, so the cards are drawn again. */
    var trafficRev = 0
    private var trafficRound = 0
    /** The time reports are judged at. Only the gallery pins it, so a shot never goes stale. */
    var pinned: Long? = null
    fun now(): Long = pinned ?: System.currentTimeMillis()
    private val rejudge = Runnable {
        judgeTraffic()
        render()
    }
    /** Routes to show: a plan from a request, or a saved route opened. */
    val hasRoutes get() = plan != null || opened != null || trip != null

    var session: NavCore.Guide? = null
    var info: JSONObject? = null
    var following = false
    /** Set when a stage of a journey with walks ends: the stage Next opens. Location is off until then. */
    var nextStage: NavCore.Stage? = null
    /** The part Next opens: another part at a stop, else the one being followed. */
    var nextPart: Int? = null
    /** The road's own gap to the destination as its stage opened, kept through a new route to the road's end. */
    private var stageGap = 0
    /** Whether a walk is being checked. */
    var checkingWalk = false
    /** Bumped when a walk check changes the summary, so the cards are drawn again. */
    var summaryRev = 0
    /** Whether guidance carries on out of sight, under the guidance notification. */
    var background = false
    var arrived = false
    val guide = GuideText()
    /** The step waiting for Android's permission answer: "location" or "follow". */
    var waitingFor: String? = null
    /** Set by the gallery, which feeds fixes without the location service. */
    var gallery = false
    /** The route to follow once permission is given. */
    var journey: String? = null
    lateinit var locator: Locator
    var voice: Voice? = null
    /** Told what a screen reader should hear, and when a haptic should fire; set by the screen. */
    var announcer: Announcer? = null
    var buzz: ((Buzz) -> Unit)? = null
    /** off, checking, on or none (no on-device English voice). */
    var voiceState = "off"
    /** When the app last went to the background, for ending a long-idle visit. */
    var leftAt = 0L
    /** The last position the core took while following, with its time: the start of a new route. */
    var lastFix: Triple<Double, Double, Double>? = null
    /** Whether a new route is being found. */
    var rerouting = false
    /** A new route's outcome, kept on screen over the fixes that follow it until [noticeUntil]. */
    private var notice = ""
    private var noticeUntil = 0L

    private fun render() {
        screen?.render()
    }

    private fun renderGuide() {
        screen?.renderGuide()
    }

    private lateinit var app: Context
    /** Whether the notification permission was asked for in this process, so it is asked once. */
    var askedNotifications = false

    /** The location service, made once for the process. */
    fun attach(context: Context) {
        app = context.applicationContext
        if (!::locator.isInitialized) {
            locator = Locator(app)
            launch()
        }
    }

    /**
     * Once a launch: whether the device says it is offline, and the saved route.
     * The connection state is the system's own record, read locally; without
     * the permission to read it the app takes the device to be online.
     */
    private fun launch() {
        offline = runCatching {
            val manager = app.getSystemService(android.net.ConnectivityManager::class.java)
            val net = manager.getNetworkCapabilities(manager.activeNetwork)
            net == null || !net.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
        }.getOrDefault(false)
        refreshSaved()
    }

    /** Read the saved route again. A file that no longer reads is removed, and said so once. */
    fun refreshSaved() {
        saved = Saved.read(app)
        savedLost = saved == null && Saved.exists(app)
        if (savedLost) Saved.forget(app)
    }

    /** Open the saved route in saved mode; false when it is gone or no longer reads. */
    fun openSaved(): Boolean {
        val now = Saved.read(app)
        // A trip is opened as the core totals it; a route as the core follows it.
        val details = now?.let {
            runCatching {
                if (it.trip) parsed(NavCore.savedTripSummary(it.journey)) as JSONObject
                else NavCore.guide(it.journey).use { g -> parsed(g.info()) as JSONObject }
            }.getOrNull()
        }
        if (now == null || details == null) {
            refreshSaved()
            return false
        }
        stopGuidance()
        clearTraffic()
        freePlans()
        opened = now
        openedInfo = details
        planTo = now.name
        summary = JSONArray()
        selected = 0
        planStatus = ""
        routesStatus = ""
        view = "routes"
        return true
    }

    /** Guidance ended from the notification or by swiping the app away. */
    fun stopFromOutside(context: Context, message: String) {
        if (session == null) return GuidanceService.stop(context)
        val words = stoppedWords(message)
        resume = resumePoint()
        stopGuidance()
        endedAway()
        if (view == "guide") view = if (hasRoutes) "routes" else "plan"
        routesStatus = words
        render()
    }

    /** Guidance that ends while the app is away starts the clock on a new visit from then. */
    private fun endedAway() {
        if (leftAt > 0) leftAt = System.currentTimeMillis()
    }

    fun choose(which: String, place: Place) {
        when (which) {
            "to" -> { to = place; toText = place.name }
            "from" -> { from = place; fromText = place.name }
            else -> stop(which)?.let { it.place = place; it.text = place.name; it.error = "" }
        }
    }

    /**
     * A new visit after a long absence: consent is asked again and a location
     * start is dropped. Guidance running out of sight under its notification
     * is not an absence; paused guidance ends rather than taking location again.
     */
    fun expire() {
        if (following && background) return
        allowed.clear()
        if ((from?.at ?: 0) > 0) {
            from = null
            fromText = ""
        }
        if (session != null) {
            val ended = !arrived
            val where = resumePoint()
            val parts = info?.optInt("parts", 1) ?: 1
            if (ended) resume = where
            stopGuidance()
            // Back to the routes guided, planned or saved, so a saved route is never left open behind the plan screen.
            view = if (hasRoutes) "routes" else "plan"
            routesStatus = when {
                !ended -> ""
                where != null && record != null -> absenceStatus(where.first, parts)
                else -> "Guidance ended after a long time away. Start again when you are ready."
            }
        }
    }

    /**
     * The app went out of sight. The time away counts towards a new visit.
     * Guidance carries on only under a notification that can still show, so
     * turning notifications off mid-guidance pauses it; a pending "Use my
     * location" ends.
     */
    fun away() {
        leftAt = System.currentTimeMillis()
        if (following && background && !GuidanceService.allowed(app)) {
            background = false
            GuidanceService.stop(app)
        }
        if (following && !background) {
            stopLocation()
            guide.status = "Paused while the app was out of sight. Allow notifications for Navigate to keep guiding with the screen locked."
        } else if (!following && locator.watching) {
            locator.stop()
            planStatus = ""
        }
    }

    /** The app is in sight again: a long absence ends the visit, then paused guidance resumes. */
    fun back() {
        if (leftAt > 0 && System.currentTimeMillis() - leftAt > Config.IDLE_VISIT_MS) expire()
        leftAt = 0
        // The gallery feeds its own fixes and never reads the device's position.
        if (!following || gallery) return
        // Notifications allowed since guidance paused: it may now carry on out of sight.
        if (!background && GuidanceService.allowed(app)) {
            background = runCatching { GuidanceService.start(app) }.isSuccess
        }
        if (!locator.watching) watch()
    }

    fun findRoutes(req: JSONObject) {
        finding = true
        planStatus = "Finding routes…"
        val name = to?.name ?: "destination"
        work.execute {
            val outcome = runCatching {
                val body = NavCore.routeRequest(req.toString())
                parsed(body)
                val bytes = Service.request("api/route", body, limit = 16 shl 20, timeout = 30_000)
                NavCore.plan(req.toString(), String(bytes, Charsets.UTF_8))
            }
            main.post {
                finding = false
                outcome.onSuccess { openPlan(it, name) }
                outcome.onFailure {
                    planStatus = when {
                        it is Service.Offline -> "${it.message} Finding a route needs a connection."
                        it is ServiceFailure && it.kind != Kind.REFUSED -> it.message ?: ""
                        else -> "No route: ${reason(it)}"
                    }
                }
                render()
            }
        }
    }

    // ---------- Trips with stops ----------
    fun addStop(): Stop? {
        if (stops.size >= MAX_STOPS) return null
        return Stop("s" + stopSeq++).also { stops += it }
    }

    fun stop(which: String) = stops.firstOrNull { it.key == which }

    fun textOf(which: String) = when (which) { "to" -> toText; "from" -> fromText; else -> stop(which)?.text ?: "" }
    fun placeOf(which: String) = when (which) { "to" -> to; "from" -> from; else -> stop(which)?.place }
    fun errorOf(which: String) = when (which) { "to" -> toError; "from" -> fromError; else -> stop(which)?.error ?: "" }

    fun setError(which: String, text: String) {
        when (which) { "to" -> toError = text; "from" -> fromError = text; else -> stop(which)?.error = text }
    }

    /** Words typed into a field: whatever was chosen there is no longer chosen. */
    fun typed(which: String, text: String) {
        when (which) {
            "to" -> { toText = text; to = null; toError = "" }
            "from" -> { fromText = text; from = null; fromError = "" }
            else -> stop(which)?.let { it.text = text; it.place = null; it.error = "" }
        }
    }

    /** The place just before [which] on the way, which ranks nearby matches first. */
    fun before(which: String): Place? = when (which) {
        "to" -> from
        "from" -> to
        else -> {
            val i = stops.indexOfFirst { it.key == which }
            if (i > 0) stops[i - 1].place else from
        }
    }

    /** Request each leg in turn, one at a time, and open the trip when every leg has a usable route. */
    fun findTrip(points: List<Place>, stays: List<Int>) {
        val n = points.size - 1
        val how = mode
        val roads = if (how == "drive") avoid.toList() else emptyList()
        val run = Finding(n)
        finder = run
        finding = true
        planStatus = "Finding leg 1 of $n…"
        val stopPlaces = points.subList(1, points.size - 1)
        work.execute {
            val core = NavCore.trip()
            val plans = ArrayList<NavCore.Plan>()
            val reqs = ArrayList<JSONObject>()
            var message = ""
            try {
                var k = 0
                while (k < n && !run.abort.cancelled) {
                    val req = JSONObject()
                        .put("from", JSONObject().put("lat", points[k].lat).put("lon", points[k].lon))
                        .put("to", JSONObject().put("lat", points[k + 1].lat).put("lon", points[k + 1].lon))
                        .put("mode", how)
                        .put("alternates", true)
                    if (roads.isNotEmpty()) req.put("avoid", JSONArray(roads))
                    val body = NavCore.routeRequest(req.toString())
                    parsed(body)
                    run.sent++
                    val leg = k + 1
                    main.post { if (finder === run) { planStatus = "Finding leg $leg of $n…"; render() } }
                    val bytes = try {
                        sender(body, run.abort)
                    } catch (e: Exception) {
                        if (run.abort.cancelled) break
                        message = when {
                            e is Service.Offline -> tripStatus(if (offline) "offline" else "lost", leg, n, run.sent, Service.host)
                            e is ServiceFailure && e.kind != Kind.REFUSED -> tripStatus("service", leg, n, run.sent, Service.host, e.message ?: "No answer")
                            else -> tripStatus("noRoute", leg, n, run.sent, Service.host, e.message ?: "No answer")
                        }
                        break
                    }
                    if (run.abort.cancelled) break
                    // The core decides whether a leg has a usable option.
                    var made: NavCore.Plan? = null
                    try {
                        made = NavCore.plan(req.toString(), String(bytes, Charsets.UTF_8))
                        parsed(core.set(k, made, 0))
                    } catch (e: Exception) {
                        made?.close()
                        val why = reason(e)
                        message = if (unusableLeg(why)) tripStatus("unusable", leg, n, run.sent, Service.host) else tripStatus("noRoute", leg, n, run.sent, Service.host, why)
                        break
                    }
                    plans += made
                    reqs += req
                    k++
                }
                if (run.abort.cancelled) message = tripStatus("cancelled", 0, n, run.sent, Service.host)
            } catch (e: Exception) {
                message = tripStatus("noRoute", plans.size + 1, n, run.sent, Service.host, reason(e))
            }
            main.post {
                if (finder === run) finder = null
                finding = false
                if (message.isNotEmpty()) {
                    for (p in plans) p.close()
                    core.close()
                    planStatus = message
                } else {
                    openTrip(core, plans, reqs, points.first(), points.last(), stopPlaces, stays, how)
                }
                render()
            }
        }
    }

    /** Cancel the trip being found: the request in flight is dropped, counted as sent, and no other starts. */
    fun cancelFinding() {
        finder?.abort?.cancel()
    }

    /** Take a found trip as the open routes. */
    fun openTrip(core: NavCore.Trip, plans: List<NavCore.Plan>, reqs: List<JSONObject>, start: Place, end: Place, via: List<Place>, stays: List<Int>, how: String) {
        stopGuidance()
        clearTraffic()
        freePlans()
        opened = null
        openedInfo = null
        val legs = plans.mapIndexed { k, p ->
            Leg(p, reqs[k], parsed(p.summary()) as JSONArray, 0, if (k == 0) start else via[k - 1], if (k == plans.size - 1) end else via[k])
        }
        trip = OpenTrip(core, legs, start, end, via, stays, how)
        planTo = end.name
        summary = JSONArray()
        selected = 0
        planStatus = ""
        routesStatus = ""
        view = "routes"
        tripRev++
    }

    /** The trip as the core totals it, from the options as chosen. */
    fun tripSummary(): JSONObject? {
        val t = trip ?: return null
        return runCatching { parsed(t.core.summary(JSONArray(t.stays).toString())) as JSONObject }.getOrNull()
    }

    /** Open one leg as the routes screen shows a single route: its cards, walks and directions. */
    fun openLeg(k: Int) {
        val t = trip
        if (t != null) {
            val l = t.legs[k]
            plan = l.plan
            summary = l.summary
            selected = l.selected
            planTo = l.to.name
        }
        leg = k
        routesStatus = ""
        summaryRev++
    }

    fun closeLeg() {
        syncLeg()
        val saved = trip == null
        leg = null
        if (!saved) {
            plan = null
            summary = JSONArray()
            selected = 0
            planTo = trip?.to?.name ?: ""
        }
        routesStatus = ""
        tripRev++
    }

    /** The open leg's chosen option and checked walks go back into the trip. */
    fun syncLeg() {
        val t = trip ?: return
        val k = leg ?: return
        val l = t.legs[k]
        l.summary = summary
        l.selected = selected
        runCatching { parsed(t.core.set(k, l.plan, l.selected)) }
        // A change to this leg can remove the stage a stopped trip would resume at.
        if (resume?.first == k) resume = k to null
        tripRev++
    }

    /** The trip's record, built now from the options as chosen. */
    fun tripRecord(): String? {
        val t = trip ?: return null
        return runCatching {
            val text = t.core.record(JSONArray(t.names).toString(), JSONArray(t.stays).toString(), 0)
            parsed(text)
            text
        }.getOrNull()
    }

    /** Open a plan made from fixture bytes, as the gallery does. */
    fun galleryPlan(made: NavCore.Plan, name: String) = openPlan(made, name)

    // ---------- Walks ----------
    /**
     * Ask the router for a walking route between the chosen road route and a
     * pin, after consent; the core keeps it only if it meets both points.
     */
    fun checkWalk(stage: NavCore.Stage) {
        val made = plan ?: return
        val index = selected
        val first = stage == NavCore.Stage.FIRST_WALK
        val gap = summary.getJSONObject(index).getJSONArray("gaps").getDouble(if (first) 0 else 1)
        val req = runCatching { made.walkRequest(index, stage) }.getOrElse { return }
        checkingWalk = true
        val stopAt = leg?.takeIf { trip != null && it < trip!!.legs.size - 1 }?.let { it + 1 }
        routesStatus = when {
            first -> "Checking the path to the road…"
            stopAt != null -> "Checking the path to stop $stopAt…"
            else -> "Checking the path to your destination…"
        }
        work.execute {
            val outcome = runCatching {
                val bytes = Service.request("api/route", NavCore.routeRequest(req), limit = 4 shl 20, timeout = 30_000)
                String(bytes, Charsets.UTF_8)
            }
            main.post {
                checkingWalk = false
                if (plan !== made) return@post
                outcome.mapCatching { tookWalk(made, index, stage, it) }.onFailure {
                    routesStatus = if (it is Service.Offline) "${it.message} Checking a walk needs a connection."
                    else if (it is ServiceFailure && it.kind != Kind.REFUSED) it.message ?: ""
                    else "Could not confirm a walking connection. Check access across the ${distance(gap)} gap."
                }
                render()
            }
        }
    }

    /** Add a walk from fixture bytes, as the gallery does. */
    fun galleryWalk(stage: NavCore.Stage, response: String) = plan?.let { tookWalk(it, selected, stage, response) }

    private fun tookWalk(made: NavCore.Plan, index: Int, stage: NavCore.Stage, response: String) {
        summary = parsed(made.walk(index, stage, response)) as JSONArray
        summaryRev++
        syncLeg()
        routesStatus = if (stage == NavCore.Stage.FIRST_WALK) "First walk added." else "Final walk added."
    }

    private fun openPlan(made: NavCore.Plan, name: String) {
        stopGuidance()
        clearTraffic()
        freePlans()
        plan = made
        opened = null
        openedInfo = null
        planTo = name
        summary = parsed(made.summary()) as JSONArray
        selected = 0
        planStatus = ""
        routesStatus = ""
        view = "routes"
    }

    /**
     * Release the routes on screen: a trip's legs and the trip they were copied into, or the one plan.
     * The one place a plan is freed, so a leg view's alias never frees a plan its trip still uses.
     */
    fun freePlans() {
        trip?.let { t ->
            for (l in t.legs) l.plan.close()
            t.core.close()
        } ?: plan?.close()
        plan = null
        trip = null
        leg = null
        resume = null
        record = null
    }

    fun closePlan() {
        stopGuidance()
        clearTraffic()
        freePlans()
        opened = null
        openedInfo = null
        routesStatus = ""
        view = "plan"
    }

    /** Forget what was answered, downloaded or matched for a service that has gone or changed. */
    fun dropServiceData() {
        allowed.clear()
        if (fullLists != "idle") {
            val old = places
            places = null
            fullLists = "idle"
            fullListsError = ""
            lookup.execute { synchronized(Visit) { old?.close() } }
        }
        if (plan != null || trip != null) clearTraffic()
    }

    // ---------- Traffic reports ----------
    /** Forget the reports and anything still on its way. Called before the plan they were matched to is closed. */
    fun clearTraffic(note: String = trafficHint()) {
        trafficRound++
        main.removeCallbacks(rejudge)
        traffic = null
        trafficNote = note
        trafficBusy = false
        trafficRev++
    }

    /** Say something under the traffic section, without touching the reports. */
    fun noteTraffic(text: String) {
        trafficNote = text
        trafficRev++
    }

    /**
     * Download the two shared files, each on its own so one failing never hides the other, then
     * match them to the routes on this device. Called only after consent; nothing about the routes is sent.
     */
    fun checkTraffic() {
        // A trip is checked once for all its legs; a single route is its own plan.
        val asked: Any = trip ?: plan ?: return
        val round = ++trafficRound
        main.removeCallbacks(rejudge)
        trafficBusy = true
        trafficNote = "Checking…"
        trafficRev++
        work.execute {
            val sources = trafficSources()
        val got = sources.map { source -> runCatching { String(Service.request(source.file, limit = source.limit, timeout = 15_000), Charsets.UTF_8) } }
            main.post {
                // Answers for routes that have gone, or a newer check, are dropped.
                if (round != trafficRound || (trip ?: plan) !== asked) return@post
                val held = LinkedHashMap<ReportSource, Held>()
                sources.forEachIndexed { i, source ->
                    held[source] = got[i].fold({ Held(bytes = it) }, { Held(error = source.label + " unavailable: " + (it.message ?: "no answer")) })
                }
                traffic = Traffic(held)
                trafficBusy = false
                judgeTraffic()
                render()
            }
        }
    }

    /** Match what is held against the routes as they stand now. Reports that have ended drop out here, without another download. */
    fun judgeTraffic() {
        val held = traffic ?: return
        main.removeCallbacks(rejudge)
        val at = now()
        val t = trip
        val judged = if (t != null) {
            val units = judgeUnits(t.legs.map { it.plan }, t.legs.map { it.summary.length() }, held.held, at, "this trip")
            held.units = units
            units.first()
        } else {
            val current = plan ?: return
            judge(current, held.held, summary.length(), at).also { held.judged = it }
        }
        trafficNote = judged.note
        trafficRev++
        if (judged.due != Long.MAX_VALUE && pinned == null) main.postDelayed(rejudge, minOf(Int.MAX_VALUE.toLong(), maxOf(0L, judged.due - at) + 50))
    }

    /** The reports for the route on show: the open leg's own in a trip, else the one plan's. */
    fun judgedHere(): Judged? {
        val held = traffic ?: return null
        if (trip == null) return held.judged
        return leg?.let { held.units.getOrNull(it) }
    }

    /** Each leg's traffic chip for the option chosen in it, and the kind of its first report; empty until checked. */
    fun legTraffic(): List<Pair<String?, String?>> {
        val t = trip ?: return emptyList()
        val held = traffic ?: return emptyList()
        val at = now()
        return t.legs.mapIndexed { k, l ->
            val unit = held.units.getOrNull(k) ?: return@mapIndexed null to null
            val reports = unit.routes.getOrNull(l.selected) ?: emptyList()
            reportTag(reports, unit.cover.getOrNull(l.selected), at) to reports.firstOrNull()?.optString("kind")
        }
    }

    /** Gallery: reports from fixture bytes, judged at [at]. */
    fun galleryTraffic(wales: String, scotland: String, at: Long) {
        pinned = at
        traffic = Traffic(mapOf(reportSources[0] to Held(bytes = wales), reportSources[1] to Held(bytes = scotland)))
        judgeTraffic()
    }

    /** Gallery: judge again at a later time, as the device would when reports have expired. */
    fun galleryLater(at: Long) {
        pinned = at
        judgeTraffic()
    }

    fun lookUpPostcode(which: String, area: String, q: String) {
        planStatus = "Looking up the postcode…"
        // A late answer must not replace what has been typed or chosen since.
        val typed = textOf(which)
        work.execute {
            val outcome = runCatching {
                val pack = gunzip(Service.request("postal/$area.json.gz", limit = 8 shl 20))
                parsed(NavCore.postcodeMatch(String(pack, Charsets.UTF_8), q)) as JSONArray
            }
            main.post {
                if (textOf(which) != typed) {
                    planStatus = ""
                    return@post render()
                }
                outcome.onFailure { planStatus = "Postcode lookup failed: ${it.message}" }
                outcome.onSuccess { hits ->
                    if (hits.length() == 0) planStatus = "That postcode is not in the list."
                    else {
                        val hit = hits.getJSONObject(0)
                        choose(which, Place(hit.getString("name"), hit.getDouble("lat"), hit.getDouble("lon")))
                        planStatus = ""
                    }
                }
                render()
            }
        }
    }

    /** One position for the start, labelled with its time so an old one is recognisable. */
    fun locate() {
        planStatus = "Finding your position…"
        val typed = fromText
        locator.once { lat, lon, ok ->
            if (fromText != typed) planStatus = ""
            else if (!ok) planStatus = "No position available. Search for a start instead."
            else {
                val now = System.currentTimeMillis()
                choose("from", Place("Your location at ${clock(now)}", lat, lon, at = now))
                planStatus = "Start set to your location."
            }
            render()
        }
    }

    // ---------- Guidance ----------
    private val noFix = Runnable {
        guide.status = "Still waiting for a position. Check that location is on."
        GuidanceService.update(app)
        renderGuide()
    }

    /**
     * Start following [journey] from [stage], or from its first stage: the
     * first walk when it has one. Returns why it cannot, or null.
     */
    fun startGuidance(journey: String?, quiet: Boolean = false, stage: NavCore.Stage? = null, record: String? = null, part: Int = 0): String? {
        stopGuidance()
        val made = runCatching {
            if (record != null) {
                // A trip is followed one part at a time; a part opens at its first walk when it has one.
                if (stage != null) NavCore.guidePart(record, part, stage)
                else runCatching { NavCore.guidePart(record, part, NavCore.Stage.FIRST_WALK) }.getOrElse { NavCore.guidePart(record, part, NavCore.Stage.ROAD) }
            } else {
                val open = stage ?: if (runCatching { JSONObject(journey!!).has("firstWalk") }.getOrDefault(false)) NavCore.Stage.FIRST_WALK else NavCore.Stage.ROAD
                NavCore.guide(journey!!, open)
            }
        }.getOrElse { return reason(it) }
        this.record = record
        this.part = part
        resume = null
        val details = parsed(made.info()) as JSONObject
        session = made
        info = details
        stageGap = if (details.optString("stage") == "road") details.optInt("endGap", 0) else 0
        this.journey = journey
        following = true
        arrived = false
        planStatus = ""
        routesStatus = ""
        val first = details.getJSONArray("steps").getJSONObject(0)
        guide.distance = ""
        guide.turn = first.getString("text")
        guide.type = first.optInt("type", -1).takeIf { first.has("type") }
        guide.exit = first.optInt("roundaboutExit", 0).takeIf { first.has("roundaboutExit") }
        setThen(0, null)
        guide.etaLabel = etaLabel(details)
        guide.eta = guide.etaLabel + clock(System.currentTimeMillis() + (details.getDouble("minutes") * 60_000).toLong())
        setFinish(details, details.getDouble("minutes"))
        // Before the first fix the trip shows the plan: its time and whole distance.
        guide.remaining = duration(details.getDouble("minutes")) + " · " + distance(details.getDouble("metres"))
        guide.status = "Waiting for your position…"
        guide.waiting = true
        guide.away = false
        setLanes(null)
        guide.uncertain = false
        guide.arrival = ""
        guide.lat = Double.NaN
        guide.lon = Double.NaN
        view = "guide"
        if (quiet) {
            gallery = true
            return null
        }
        watch()
        // With notifications allowed, guidance carries on with the screen
        // locked, and the notification shows the next turn. Without them it
        // pauses whenever the app is out of sight.
        background = GuidanceService.allowed(app)
        if (background) GuidanceService.start(app)
        return null
    }

    /** What the time line says: the end of this stage when another follows it. */
    private fun etaLabel(details: JSONObject) =
        timeLinePrefix(details.optString("stage"), details.has("stop"), details.optInt("part", 0), details.has("next"))

    /** The trip's finish, from the core's minutes after this stage; nothing on the last part or while a ferry is ahead. */
    private fun setFinish(details: JSONObject, minutes: Double) {
        val after = details.optDouble("afterMinutes", Double.NaN)
        val last = details.optInt("part", 0) >= details.optInt("parts", 1) - 1
        guide.finish = if (record == null || last || after.isNaN()) "" else
            finishLine(clock(now() + ((minutes + after) * 60_000).toLong())) ?: ""
    }

    /**
     * The core's request for a new route from the last position to this
     * stage's end, by the same mode and avoiding the same roads; null unless
     * off route with a current position to start from. Asked for every time,
     * and never sent unasked.
     */
    fun rerouteRequest(): String? {
        if (!following || !guide.away || rerouting) return null
        val here = lastFix ?: return null
        // Only a current position is sent: not one from before a pause.
        if (abs(System.currentTimeMillis() - here.third) > 20_000) return null
        return runCatching { session?.reroute(here.first, here.second) }.getOrNull()
    }

    /**
     * Find a new route for [req] and follow it in place, with location still
     * running, if the core finds it still fits the journey. Only the guidance
     * that asked, and is still following, takes the answer.
     */
    fun reroute(req: String) {
        val asked = session ?: return
        rerouting = true
        notice = ""
        guide.status = "Finding a new route…"
        renderGuide()
        work.execute {
            val outcome = runCatching {
                val bytes = Service.request("api/route", NavCore.routeRequest(req), limit = 16 shl 20, timeout = 30_000)
                String(bytes, Charsets.UTF_8)
            }
            main.post {
                if (session !== asked || !following) return@post
                rerouting = false
                outcome.mapCatching { parsed(asked.replace(req, it)) as JSONObject }
                    .onSuccess { took(it) }
                    .onFailure { refusedReroute(it) }
                GuidanceService.update(app)
                renderGuide()
            }
        }
    }

    private fun refusedReroute(e: Throwable) = show(
        when {
            e is Service.Offline -> "${e.message} Head back to the route; a new one needs a connection."
            e is ServiceFailure && e.kind != Kind.REFUSED -> e.message ?: ""
            reason(e) == "No suitable replacement" -> "No new route that keeps to this journey. Head back to the route."
            else -> "No new route: ${reason(e)}"
        },
        Long.MAX_VALUE,
    )

    /** The gallery's reroute states: finding one, or the router's [response] taken. */
    fun galleryReroute(response: String?) {
        if (response == null) {
            rerouting = true
            guide.status = "Finding a new route…"
            return
        }
        val req = rerouteRequest() ?: return
        runCatching { parsed(session!!.replace(req, response)) as JSONObject }.onSuccess { took(it) }.onFailure { refusedReroute(it) }
    }

    /** Follow the new route the core took in place, as [details]; location keeps running. */
    private fun took(details: JSONObject) {
        info = details
        newRoute?.invoke()
        val first = details.getJSONArray("steps").getJSONObject(0)
        guide.away = false
        guide.distance = ""
        guide.turn = first.getString("text")
        guide.type = first.optInt("type", -1).takeIf { first.has("type") }
        guide.exit = first.optInt("roundaboutExit", 0).takeIf { first.has("roundaboutExit") }
        setThen(0, null)
        guide.eta = guide.etaLabel + clock(System.currentTimeMillis() + (details.getDouble("minutes") * 60_000).toLong())
        setFinish(details, details.getDouble("minutes"))
        guide.remaining = duration(details.getDouble("minutes")) + " · " + distance(details.getDouble("metres"))
        show("New route ready.", System.currentTimeMillis() + 4_000)
        say("New route ready.")
        announcer?.prompt("New route ready.", voiceState == "on")
        buzz?.invoke(Buzz.ARRIVED)
        main.postDelayed({ if (guide.status == "New route ready." && !noticed()) { guide.status = ""; renderGuide() } }, 4_100)
    }

    private fun show(text: String, until: Long) {
        notice = text
        noticeUntil = until
        guide.status = text
    }

    private fun noticed() = notice.isNotEmpty() && System.currentTimeMillis() < noticeUntil

    /** Follow the position; also used to resume after the app returns to the foreground. */
    fun watch() {
        if (!locator.watch(::onFix)) {
            guide.status = "Location is unavailable. Stop guidance to read the directions."
            return
        }
        waitForFix()
    }

    private fun waitForFix() {
        main.removeCallbacks(noFix)
        main.postDelayed(noFix, 20_000)
    }

    private fun say(text: String) {
        if (voiceState == "on") voice?.say(text)
    }

    /** The step after [step], with "after N m" only when the core reports it as close. */
    private fun setThen(step: Int, next: JSONObject?) {
        val steps = info?.getJSONArray("steps")
        val following = if (steps != null && step + 1 < steps.length()) steps.getJSONObject(step + 1) else null
        guide.then = following?.getString("text") ?: ""
        guide.thenType = following?.takeIf { it.has("type") }?.getInt("type")
        guide.thenAfter = if (following != null && next != null) " after " + distance(next.getDouble("metres")) else ""
    }

    /** Feed one fix, as the location service would. The gallery uses this; so does [onFix]. */
    fun feed(lat: Double, lon: Double, accuracy: Double, time: Double) = onFix(lat, lon, accuracy, time)

    private fun onFix(lat: Double, lon: Double, accuracy: Double, time: Double) {
        // A fix still queued when location stopped is ignored.
        val active = session ?: return
        if (!following || !(gallery || locator.watching)) return
        if (!time.isFinite() || abs(System.currentTimeMillis() - time) > 20_000) {
            guide.status = "Waiting for a fresh position."
            setLanes(null)
            GuidanceService.update(app)
            return renderGuide()
        }
        waitForFix()
        guide.waiting = false
        val out = runCatching { parsed(active.fix(lat, lon, accuracy, time)) as JSONObject }.getOrNull()
        if (out != null) lastFix = Triple(lat, lon, time)
        if (out == null || runCatching { follow(out, time) }.isFailure) {
            guide.status = "Waiting for a fresh position."
            setLanes(null)
        }
        if (following) GuidanceService.update(app)
        if (arrived) render() else renderGuide()
    }

    /** A lane cue lasts 5 s from its fix, so a lost signal never leaves an old junction up.
     *  The gallery keeps it, so a shot taken later still shows the state it built. */
    private val laneExpiry = Runnable {
        guide.lanes = null
        if (following) renderGuide()
    }

    private fun setLanes(cue: LaneCue?) {
        main.removeCallbacks(laneExpiry)
        guide.lanes = cue
        if (cue != null && !gallery) main.postDelayed(laneExpiry, max(0L, 5000L - abs(System.currentTimeMillis() - cue.at.toLong())))
    }

    private fun laneCue(lane: JSONObject?, time: Double): LaneCue? {
        lane ?: return null
        val rows = lane.getJSONArray("lanes")
        val lanes = (0 until rows.length()).map { i ->
            val row = rows.getJSONObject(i)
            val ways = row.getJSONArray("directions")
            Lane((0 until ways.length()).map { ways.getString(it) }, row.getBoolean("active"), row.optString("selected").takeIf { row.has("selected") })
        }
        return LaneCue(lane.getInt("order"), lanes, lane.getDouble("until"), lane.getString("choice"), lane.getString("described"), time, lane.optBoolean("atTurn"))
    }

    private fun follow(out: JSONObject, time: Double) {
        guide.uncertain = false
        guide.away = false
        setLanes(if (out.getString("state") == "following") laneCue(out.optJSONObject("lane"), time) else null)
        when (out.getString("state")) {
            "uncertain" -> {
                guide.uncertain = true
                guide.status = "Position unclear. Waiting for a better signal."
                if (out.has("prompt")) {
                    say("Waiting for a clearer position.")
                    announcer?.prompt("Waiting for a clearer position.", voiceState == "on")
                }
            }
            "away" -> {
                val direction = out.getString("direction")
                guide.away = true
                guide.distance = "Off route"
                guide.turn = "Head $direction to rejoin the route."
                guide.type = null
                guide.exit = null
                guide.then = ""
                guide.thenAfter = ""
                out.optJSONArray("point")?.let { guide.lat = it.getDouble(0); guide.lon = it.getDouble(1) }
                guide.status = when {
                    rerouting -> "Finding a new route…"
                    noticed() -> notice
                    // With no service there is nothing to ask, so the hint is left out.
                    !Service.connected -> ""
                    else -> "You can ask for a new route from here. That sends your position."
                }
                if (out.optBoolean("deviation")) {
                    say("Off route. Head $direction to rejoin.")
                    announcer?.prompt("Off route. Head $direction to rejoin.", voiceState == "on")
                    buzz?.invoke(Buzz.DEVIATION)
                }
            }
            else -> {
                val until = out.getDouble("until")
                guide.distance = if (until > 0) distance(until) else ""
                guide.turn = out.getString("text")
                guide.type = out.takeIf { it.has("type") }?.getInt("type")
                guide.exit = out.takeIf { it.has("roundaboutExit") }?.getInt("roundaboutExit")
                setThen(out.getInt("step"), out.optJSONObject("next"))
                out.optJSONArray("point")?.let { guide.lat = it.getDouble(0); guide.lon = it.getDouble(1) }
                guide.eta = guide.etaLabel + clock(System.currentTimeMillis() + (out.getDouble("minutes") * 60_000).toLong())
                info?.let { setFinish(it, out.getDouble("minutes")) }
                guide.remaining = duration(out.getDouble("minutes")) + " · " + distance(out.getDouble("remaining")) + " left"
                // Back on a route: a failure no longer applies; "New route ready." stays its 4 seconds.
                guide.status = if (notice == "New route ready." && noticed()) notice else { notice = ""; "" }
                val arrivedNow = out.getString("state") == "arrived"
                if (out.has("prompt")) {
                    say(out.getString("speech"))
                    announcer?.prompt(out.getString("speech"), voiceState == "on")
                }
                buzzFor(out.optString("prompt").takeIf { it.isNotEmpty() }, false, false)?.let { buzz?.invoke(it) }
                if (arrivedNow) arrive()
            }
        }
    }

    /**
     * The end of this stage. Location stops; with another stage to follow,
     * the end note says what to do and Next opens it, starting location again.
     */
    private fun arrive() {
        stopLocation()
        following = false
        setLanes(null)
        endedAway()
        val details = info ?: JSONObject()
        val next = details.optString("next").takeIf { it.isNotEmpty() }
        val note = details.optString("endNote")
        arrived = next == null
        // The core says where a stop leads; inside a part the next stage follows this one.
        nextStage = next?.let {
            if (details.has("nextStage")) NavCore.Stage.of(details.getString("nextStage"))
            else {
                val stages = details.getJSONArray("stages")
                val at = (0 until stages.length()).indexOfFirst { stages.getString(it) == details.getString("stage") }
                NavCore.Stage.of(stages.getString(at + 1))
            }
        }
        nextPart = if (next == null) null else if (details.has("nextPart")) details.getInt("nextPart") else part
        val rerouted = details.optBoolean("rerouted")
        guide.distance = if (next != null) "" else "Arrived"
        guide.turn = when {
            next != null -> note
            rerouted && (stageGap > 0 || details.optInt("endGap", 0) > 0) -> "The new route ends near the original one. Check access to the destination."
            stageGap > 0 -> "The road ends about $stageGap m from the destination. Check the way in."
            else -> "You have arrived."
        }
        guide.type = 4
        guide.exit = null
        guide.then = ""
        guide.thenAfter = ""
        guide.status = ""
        guide.finish = ""
        guide.arrival = "Location stopped. This app did not send your position while you followed the route, except with a new route you asked for."
        val spoken = if (next != null) note else "You have arrived."
        say(spoken)
        announcer?.prompt(spoken, voiceState == "on")
        buzz?.invoke(Buzz.ARRIVED)
    }

    /** Where Start would pick a trip up: what Next would open at a stage end, else the stage in progress; null once arrived. */
    fun resumePoint(): Pair<Int, NavCore.Stage?>? {
        if (record == null || session == null || arrived) return null
        val np = nextPart
        val ns = nextStage
        if (np != null && ns != null) return np to ns
        val details = info ?: return null
        return details.optInt("part", 0) to NavCore.Stage.of(details.optString("stage"))
    }

    /** What Routes says after guidance ends by Stop; a trip names the leg or stop it was on. */
    fun stoppedWords(plain: String): String {
        val details = info
        if (record == null || details == null || session == null) return plain
        if (arrived) return plain
        return stoppedStatus(details.optInt("part", 0), details.optInt("parts", 1), details.has("nextPart") && nextStage != null)
    }

    /** Guidance ended by Stop, on the screen or from the notification: back to the routes, ready to resume. */
    fun stopByPerson(): String {
        val done = arrived
        val words = if (done) "You arrived. Location is off." else stoppedWords("Guidance stopped. Location is off.")
        resume = resumePoint()
        stopGuidance()
        view = if (hasRoutes) "routes" else "plan"
        routesStatus = words
        return words
    }

    fun stopLocation() {
        locator.stop()
        main.removeCallbacks(noFix)
        if (::app.isInitialized) GuidanceService.stop(app)
    }

    fun stopGuidance() {
        gallery = false
        nextStage = null
        nextPart = null
        setLanes(null)
        stopLocation()
        following = false
        lastFix = null
        rerouting = false
        notice = ""
        background = false
        arrived = false
        session?.close()
        session = null
        voice?.stop()
    }

    fun toggleVoice(context: Context) {
        when (voiceState) {
            "checking" -> return
            "on" -> {
                voiceState = "off"
                voice?.stop()
            }
            else -> {
                val ready = voice?.takeIf { it.usable }
                if (ready != null) voiceState = "on"
                else {
                    // Look again: a voice may have been installed since.
                    voice?.close()
                    voiceState = "checking"
                    guide.status = "Checking voices…"
                    voice = Voice(context.applicationContext) { usable ->
                        main.post {
                            voiceState = if (usable) "on" else "none"
                            guide.status = ""
                            if (!usable) guide.status = "No English on-device voice, so directions stay on screen."
                            renderGuide()
                        }
                    }
                }
            }
        }
        renderGuide()
    }
}
